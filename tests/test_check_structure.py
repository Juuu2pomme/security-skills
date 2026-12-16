"""Tests of scripts/check_structure.py, run through its command line on throwaway git repositories."""
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest

SCRIPT = pathlib.Path(__file__).resolve().parent.parent / "scripts" / "check_structure.py"

GIT_ENV = {
    **os.environ,
    "GIT_AUTHOR_NAME": "test",
    "GIT_AUTHOR_EMAIL": "test@example.invalid",
    "GIT_COMMITTER_NAME": "test",
    "GIT_COMMITTER_EMAIL": "test@example.invalid",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_CONFIG_NOSYSTEM": "1",
}

UPSTREAM_MD = textwrap.dedent(
    """\
    # Upstream

    ## Points d'accroche

    {hooks}
    """
)


class FakeRepo:
    """A repository shaped like ours: an orphan `upstream` branch merged into `main`."""

    def __init__(self, root: pathlib.Path):
        self.root = root
        self.git("init", "-q", "-b", "upstream")
        self.write("upstream/cloudflare/LICENSE", "MIT\n")
        self.write("upstream/cloudflare/skills/plan-units.cjs", "module.exports = 1;\n")
        self.write("upstream/vibe-security/SKILL.md", "# vibe\n")
        self.commit("mirror")
        self.git("checkout", "-q", "--orphan", "main")
        self.git("rm", "-rq", "--cached", ".")
        shutil.rmtree(root / "upstream")
        self.write("UPSTREAM.md", UPSTREAM_MD.format(hooks="Aucun pour l'instant."))
        self.commit("init")
        self.git("merge", "-q", "--allow-unrelated-histories", "--no-edit", "upstream")

    def git(self, *args):
        return subprocess.run(
            ["git", "-c", "commit.gpgsign=false", *args],
            cwd=self.root, env=GIT_ENV, check=True, capture_output=True, text=True,
        )

    def write(self, rel, text):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def commit(self, message):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message)

    def check(self, *args):
        return subprocess.run(
            [sys.executable, str(SCRIPT), *args],
            cwd=self.root, env=GIT_ENV, capture_output=True, text=True,
        )


class CheckStructureTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = FakeRepo(pathlib.Path(tmp.name))

    def assertPasses(self, result):
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def assertFails(self, result):
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)

    def test_untouched_mirror_passes(self):
        self.assertPasses(self.repo.check())

    def test_unlisted_change_to_an_upstream_file_fails_and_names_it(self):
        self.repo.write("upstream/cloudflare/skills/plan-units.cjs", "module.exports = 2;\n")
        self.repo.commit("hook")
        result = self.repo.check()
        self.assertFails(result)
        self.assertIn("upstream/cloudflare/skills/plan-units.cjs", result.stdout)

    def test_change_listed_as_a_hook_passes(self):
        self.repo.write("upstream/cloudflare/skills/plan-units.cjs", "module.exports = 2;\n")
        self.repo.write("UPSTREAM.md", UPSTREAM_MD.format(
            hooks="- `upstream/cloudflare/skills/plan-units.cjs` : le plafond ne retire plus rien en silence."))
        self.repo.commit("hook")
        self.assertPasses(self.repo.check())

    def test_files_added_or_deleted_under_a_mirror_folder_fail(self):
        self.repo.write("upstream/vibe-security/ours.md", "# ours\n")
        self.repo.git("rm", "-q", "upstream/cloudflare/LICENSE")
        self.repo.write("upstream/cloudflare/untracked.cjs", "1;\n")
        result = self.repo.check()
        self.assertFails(result)
        for path in ("upstream/vibe-security/ours.md", "upstream/cloudflare/LICENSE",
                     "upstream/cloudflare/untracked.cjs"):
            self.assertIn(path, result.stdout)

    def test_path_mentioned_outside_the_hooks_section_does_not_count(self):
        self.repo.write("upstream/cloudflare/skills/plan-units.cjs", "module.exports = 2;\n")
        self.repo.write("UPSTREAM.md", "# Upstream\n\n## Sources\n\n- `upstream/cloudflare/skills/plan-units.cjs`\n\n"
                        + UPSTREAM_MD.format(hooks="Aucun pour l'instant.").split("\n", 2)[2])
        self.repo.commit("mention")
        self.assertFails(self.repo.check())

    def test_our_own_files_outside_the_mirror_are_free(self):
        self.repo.write("plugins/security/skills/quick/SKILL.md", "---\nname: quick\n---\n")
        self.repo.commit("ours")
        self.assertPasses(self.repo.check())

    def link(self, rel, target):
        path = self.repo.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        os.symlink(target, path)

    def test_a_link_from_a_skill_into_the_mirror_passes(self):
        self.link("plugins/security/skills/full/cloudflare", "../../../../upstream/cloudflare/skills")
        self.repo.commit("link")
        self.assertPasses(self.repo.check())

    def test_a_broken_link_fails_and_names_it(self):
        self.link("plugins/security/skills/full/cloudflare", "../../../../upstream/cloudflare/gone")
        self.repo.commit("link")
        result = self.repo.check()
        self.assertFails(result)
        self.assertIn("plugins/security/skills/full/cloudflare", result.stdout)

    def test_a_link_that_leaves_the_repository_fails(self):
        outside = tempfile.TemporaryDirectory()
        self.addCleanup(outside.cleanup)
        self.link("plugins/security/skills/full/cloudflare", outside.name)
        self.repo.commit("link")
        result = self.repo.check()
        self.assertFails(result)
        self.assertIn("plugins/security/skills/full/cloudflare", result.stdout)

    def test_missing_mirror_branch_fails_with_a_readable_message(self):
        result = self.repo.check("--upstream-ref", "origin/upstream")
        self.assertFails(result)
        self.assertIn("origin/upstream", result.stdout)
        self.assertNotIn("Traceback", result.stderr)


if __name__ == "__main__":
    unittest.main()
