"""Tests of scripts/check_structure.py, run through its command line on throwaway git repositories."""
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import json
import textwrap
import unittest

PLUGINS = ("security", "element-security")
MARKER = "security-skills hook (UPSTREAM.md)"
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

    def link(self, rel, target):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.symlink_to(target)

    def skill(self, plugin, folder, front):
        self.write(f"plugins/{plugin}/skills/{folder}/SKILL.md", f"---\n{front}\n---\n\nBody.\n")

    def write_plugins(self):
        """A valid layout of our two plugins: manifests, one command, one hidden brick."""
        self.write(".claude-plugin/marketplace.json", json.dumps({
            "name": "security-skills",
            "plugins": [{"name": p, "source": f"./plugins/{p}"} for p in PLUGINS],
        }))
        for p in PLUGINS:
            self.write(f"plugins/{p}/.claude-plugin/plugin.json", json.dumps({"name": p}))
        self.write("plugins/security/skills/quick/SKILL.md",
                   "---\nname: quick\ndescription: Quick audit.\n---\n\n"
                   'Call the Skill tool with "element-security:checklist".\n')
        self.skill("element-security", "checklist",
                   "name: checklist\ndescription: Common checklist.\nuser-invocable: false")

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

    def list_hooks(self, *paths):
        self.repo.write("UPSTREAM.md", UPSTREAM_MD.format(hooks="\n".join(f"- `{p}` : raison." for p in paths)))

    def test_change_listed_as_a_hook_passes(self):
        self.repo.write("upstream/cloudflare/skills/plan-units.cjs", f"module.exports = 2; // {MARKER}\n")
        self.repo.write("UPSTREAM.md", UPSTREAM_MD.format(
            hooks="- `upstream/cloudflare/skills/plan-units.cjs` : le plafond ne retire plus rien en silence."))
        self.repo.commit("hook")
        self.assertPasses(self.repo.check())

    def test_a_listed_hook_that_no_longer_differs_from_the_mirror_fails(self):
        self.list_hooks("upstream/cloudflare/skills/plan-units.cjs")
        self.repo.commit("stale hook")
        result = self.repo.check()
        self.assertFails(result)
        self.assertIn("upstream/cloudflare/skills/plan-units.cjs", result.stdout)

    def test_a_listed_hook_without_its_marker_fails(self):
        self.repo.write("upstream/cloudflare/skills/plan-units.cjs", "module.exports = 2;\n")
        self.list_hooks("upstream/cloudflare/skills/plan-units.cjs")
        self.repo.commit("hook without marker")
        result = self.repo.check()
        self.assertFails(result)
        self.assertIn("upstream/cloudflare/skills/plan-units.cjs", result.stdout)
        self.assertIn(MARKER, result.stdout)

    def test_a_listed_file_of_ours_must_exist_and_needs_no_marker(self):
        self.repo.write("upstream/cloudflare/skills/ours/rubrics.cjs", "module.exports = {};\n")
        self.list_hooks("upstream/cloudflare/skills/ours/rubrics.cjs", "upstream/cloudflare/skills/ours/GONE.md")
        self.repo.commit("added files")
        result = self.repo.check()
        self.assertFails(result)
        self.assertIn("upstream/cloudflare/skills/ours/GONE.md", result.stdout)
        self.assertNotIn("upstream/cloudflare/skills/ours/rubrics.cjs:", result.stdout)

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
        self.repo.write_plugins()
        self.repo.commit("ours")
        self.assertPasses(self.repo.check())

    def link(self, rel, target):
        path = self.repo.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        os.symlink(target, path)

    def test_a_link_from_a_skill_into_the_mirror_passes(self):
        self.repo.write_plugins()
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



class CheckPluginsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = FakeRepo(pathlib.Path(tmp.name))
        self.repo.write_plugins()
        self.repo.commit("plugins")

    def assertFailsNaming(self, *needles):
        result = self.repo.check()
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        for needle in needles:
            self.assertIn(needle, result.stdout)

    def test_valid_plugins_pass(self):
        result = self.repo.check()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_skill_name_must_match_its_folder(self):
        self.repo.skill("security", "quick", "name: fast\ndescription: Quick audit.")
        self.assertFailsNaming("plugins/security/skills/quick/SKILL.md", "fast")

    def test_skill_needs_a_description(self):
        self.repo.skill("security", "quick", "name: quick")
        self.assertFailsNaming("plugins/security/skills/quick/SKILL.md", "description")

    def test_a_brick_must_be_hidden_from_the_menu(self):
        self.repo.skill("element-security", "checklist", "name: checklist\ndescription: Common checklist.")
        self.assertFailsNaming("plugins/element-security/skills/checklist/SKILL.md", "user-invocable: false")

    def test_reference_to_an_unknown_skill_fails(self):
        self.repo.write("plugins/security/skills/quick/SKILL.md",
                        "---\nname: quick\ndescription: Quick.\n---\n\n"
                        'Call the Skill tool with "element-security:checklist", then "element-security:nope".\n'
                        "See also /security:quick and https://example.invalid/security:x.\n")
        result = self.repo.check()
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("element-security:nope", result.stdout)
        self.assertNotIn("element-security:checklist", result.stdout)
        self.assertNotIn("security:quick", result.stdout)

    def test_relative_link_to_a_missing_file_fails(self):
        self.repo.write("plugins/element-security/skills/checklist/SKILL.md",
                        "---\nname: checklist\ndescription: C.\nuser-invocable: false\n---\n\n"
                        "Read [web](web-sessions.md#csrf) and [gone](missing.md). Online: [x](https://example.invalid/a.md).\n")
        self.repo.write("plugins/element-security/skills/checklist/web-sessions.md", "# Web\n")
        result = self.repo.check()
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("missing.md", result.stdout)
        self.assertNotIn("web-sessions.md", result.stdout)

    def test_symlink_into_the_mirror_passes_and_links_through_it_resolve(self):
        self.repo.link("plugins/element-security/skills/checklist/cloudflare", "../../../../upstream/cloudflare/skills")
        self.repo.write("plugins/element-security/skills/checklist/SKILL.md",
                        "---\nname: checklist\ndescription: C.\nuser-invocable: false\n---\n\n"
                        "Read [script](cloudflare/plan-units.cjs).\n")
        self.repo.commit("link")
        result = self.repo.check()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_a_second_skill_inside_a_skill_folder_fails(self):
        # Codex scans an installed skill folder recursively, through links: a SKILL.md
        # in it becomes a second skill.
        self.repo.link("plugins/security/skills/quick/vibe", "../../../../upstream/vibe-security")
        self.repo.commit("link")
        self.assertFailsNaming("plugins/security/skills/quick/vibe/SKILL.md", "Codex")

    def test_a_second_skill_inside_a_hidden_folder_passes(self):
        # Codex skips hidden folders: the linked skill travels with the command, unseen.
        self.repo.link("plugins/security/skills/quick/.vibe", "../../../../upstream/vibe-security")
        self.repo.commit("link")
        result = self.repo.check()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_npx_skills_finds_exactly_the_plugin_skills(self):
        result = self.repo.check()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("npx skills : 2 skill(s) (checklist, quick)", result.stdout)

    def test_a_skill_outside_the_plugins_that_npx_skills_would_install_fails(self):
        # npx skills also reads skills/, .agents/skills/, .claude/skills/ and a SKILL.md at the root.
        self.repo.write(".claude/skills/notes/SKILL.md", "---\nname: notes\ndescription: Local notes.\n---\n")
        self.assertFailsNaming(".claude/skills/notes/SKILL.md", "npx skills")

    def test_a_skill_at_the_root_hides_the_plugins_from_npx_skills(self):
        self.repo.write("SKILL.md", "---\nname: root\ndescription: Root skill.\n---\n")
        self.assertFailsNaming("npx skills ne trouverait pas le skill quick")

    def test_absolute_symlink_fails(self):
        self.repo.link("plugins/element-security/skills/checklist/vibe-security",
                       str(self.repo.root / "upstream" / "vibe-security"))
        self.repo.commit("link")
        self.assertFailsNaming("plugins/element-security/skills/checklist/vibe-security", "relatif")

    def test_a_skill_name_used_in_both_plugins_fails(self):
        # npx skills installs every skill under its bare name: the first one wins.
        self.repo.skill("security", "verify", "name: verify\ndescription: Verify a finding.")
        self.repo.skill("element-security", "verify",
                        "name: verify\ndescription: Method.\nuser-invocable: false")
        self.repo.write("plugins/security/skills/quick/SKILL.md",
                        "---\nname: quick\ndescription: Quick.\n---\n\n"
                        'Call "element-security:checklist" and "element-security:verify".\n')
        self.assertFailsNaming("verify", "security:verify", "element-security:verify")

    def test_a_brick_no_command_calls_fails(self):
        self.repo.skill("element-security", "verify-finding",
                        "name: verify-finding\ndescription: Method.\nuser-invocable: false")
        self.assertFailsNaming("element-security:verify-finding", "aucune commande")

    def test_a_brick_called_by_another_brick_only_is_still_an_orphan(self):
        self.repo.skill("element-security", "verify-finding",
                        "name: verify-finding\ndescription: Method.\nuser-invocable: false")
        self.repo.write("plugins/element-security/skills/checklist/SKILL.md",
                        "---\nname: checklist\ndescription: C.\nuser-invocable: false\n---\n\n"
                        'Then call "element-security:verify-finding".\n')
        self.assertFailsNaming("element-security:verify-finding", "aucune commande")

    def test_a_brick_called_from_a_command_file_passes(self):
        self.repo.skill("element-security", "verify-finding",
                        "name: verify-finding\ndescription: Method.\nuser-invocable: false")
        self.repo.write("plugins/security/skills/quick/steps.md",
                        'Call the Skill tool with "element-security:verify-finding".\n')
        result = self.repo.check()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_marketplace_must_list_both_plugins(self):
        self.repo.write(".claude-plugin/marketplace.json", json.dumps({
            "name": "security-skills", "plugins": [{"name": "security", "source": "./plugins/security"}]}))
        self.assertFailsNaming(".claude-plugin/marketplace.json", "element-security")

    def test_plugin_manifest_must_name_its_plugin_without_a_pinned_version(self):
        self.repo.write("plugins/security/.claude-plugin/plugin.json", json.dumps({"name": "sec", "version": "1.0.0"}))
        self.assertFailsNaming("plugins/security/.claude-plugin/plugin.json", "sec", "version")


if __name__ == "__main__":
    unittest.main()
