#!/usr/bin/env python3
"""Structure check of the repository, run by the CI.

Three groups of checks, each a function that returns its errors (in French, for the people who read the CI):
- `check_mirror`: the files under `upstream/` equal those of the mirror branch, except the hooks listed in the
  "Points d'accroche" section of UPSTREAM.md; and each listed hook is still one (see `check_listed_hooks`).
- `check_links`: each tracked symbolic link outside `upstream/` is relative and leads to a file of the repository (an
  installed plugin only carries the links that stay in the repository, see docs/adr/0001).
- `check_plugins`: the two plugins are consistent: manifests, skill names, cross references, hidden and called bricks,
  what `npx skills` and Codex would discover.
"""
import argparse
import functools
import json
import os
import pathlib
import re
import subprocess
import sys

MIRROR_DIR = "upstream"
HOOKS_HEADING = "## Points d'accroche"
# One entry: "- `path/of/the/file` : reason", one for each modified upstream file.
HOOK_ENTRY = re.compile(r"^[-*]\s+`([^`]+)`")
# The comment that each call from an upstream file into our code carries (UPSTREAM.md).
HOOK_MARKER = "security-skills hook (UPSTREAM.md)"

PLUGINS = ("security", "element-security")
FRONTMATTER = re.compile(r"^---\n(.*?)\n---\n", re.S)
FRONTMATTER_FIELD = re.compile(r"^([A-Za-z][\w-]*):\s*(.*?)\s*$")
SKILL_REF = re.compile(r"(?<![\w:-])((?:element-security|security):[a-z][a-z-]*)")
URL = re.compile(r"\b[a-z][a-z0-9+.-]*://\S+")
MD_LINK = re.compile(r"\[[^\]]*\]\(([^)\s]+)[^)]*\)")
FENCE = re.compile(r"^```.*?^```", re.S | re.M)
CODEX_SCAN_DEPTH = 6


def git(root, *args):
    return subprocess.run(["git", *args], cwd=root, check=True, capture_output=True, text=True).stdout


# --- Shared reads: each file is read once.

def listed_hooks(root):
    """Paths listed in the "Points d'accroche" section of UPSTREAM.md."""
    upstream_md = root / "UPSTREAM.md"
    if not upstream_md.is_file():
        return set()
    hooks, in_section = set(), False
    for line in upstream_md.read_text(encoding="utf-8").splitlines():
        if line.startswith("## "):
            in_section = line.strip() == HOOKS_HEADING
        elif in_section and (m := HOOK_ENTRY.match(line)):
            hooks.add(m.group(1))
    return hooks


def read_marketplace(root):
    """The plugin entries of .claude-plugin/marketplace.json, and the error that made it unreadable (or None)."""
    try:
        plugins = json.loads((root / ".claude-plugin" / "marketplace.json").read_text(encoding="utf-8"))["plugins"]
        if not isinstance(plugins, list) or not all(isinstance(p, dict) for p in plugins):
            raise TypeError("plugins is not a list of objects")
        return plugins, None
    except (OSError, ValueError, KeyError, TypeError) as e:
        return [], e


@functools.lru_cache(maxsize=None)
def frontmatter(skill_md):
    """The top-level `key: value` fields of the frontmatter of a SKILL.md, or None without a frontmatter."""
    m = FRONTMATTER.match(skill_md.read_text(encoding="utf-8"))
    if not m:
        return None
    fields = {}
    for line in m.group(1).splitlines():
        if field := FRONTMATTER_FIELD.match(line):
            fields.setdefault(field.group(1), field.group(2))
    return fields


def skill_name(skill_md):
    """The `name` of a SKILL.md (first word, without quotes), or None."""
    fields = frontmatter(skill_md) or {}
    words = fields.get("name", "").split()
    return words[0].strip("\"'") if words else None


# --- Mirror: upstream/ and its hooks.

def changed_upstream_files(root, ref):
    """Files under MIRROR_DIR that differ from `ref` (modified, added, deleted, untracked)."""
    changed = git(root, "diff", "--name-only", "--no-renames", ref, "--", MIRROR_DIR).splitlines()
    changed += git(root, "ls-files", "--others", "--exclude-standard", "--", MIRROR_DIR).splitlines()
    return sorted(set(changed))


def check_listed_hooks(root, ref, hooks, changed):
    """Each listed hook is still one: an upstream file that differs from the mirror and carries HOOK_MARKER, or a
    file of ours (absent from the mirror) that exists."""
    errors = []
    in_mirror = set(git(root, "ls-tree", "-r", "--name-only", ref, "--", MIRROR_DIR).splitlines())
    for path in sorted(hooks):
        if path not in in_mirror:
            if not (root / path).is_file():
                errors.append(f"{path}: listé dans les points d'accroche, absent du dépôt")
        elif path not in changed:
            errors.append(f"{path}: listé dans les points d'accroche, identique à {ref}")
        elif not (root / path).is_file():
            errors.append(f"{path}: listé dans les points d'accroche, supprimé du dépôt")
        elif HOOK_MARKER not in (root / path).read_text(encoding="utf-8", errors="replace"):
            errors.append(f"{path}: listé dans les points d'accroche, sans le marqueur « {HOOK_MARKER} »")
    return errors


def check_mirror(root, ref):
    """Both directions between upstream/ and the hooks of UPSTREAM.md."""
    hooks = listed_hooks(root)
    changed = changed_upstream_files(root, ref)
    print(f"[INFO] {len(changed)} fichier(s) sous {MIRROR_DIR}/ diffèrent de {ref}, {len(hooks)} point(s) d'accroche listé(s)")
    errors = [f"{path}: diffère de {ref} sans figurer dans les points d'accroche" for path in changed if path not in hooks]
    return errors + check_listed_hooks(root, ref, hooks, set(changed))


# --- Links.

def check_links(root):
    """Tracked symbolic links outside MIRROR_DIR that are absolute, broken, or leave the repository."""
    errors = []
    for line in git(root, "ls-files", "-s").splitlines():
        meta, path = line.split("\t", 1)
        if not meta.startswith("120000") or path.startswith(f"{MIRROR_DIR}/"):
            continue
        target = (root / path).resolve()
        if os.path.isabs(os.readlink(root / path)):
            errors.append(f"{path}: lien absolu, il doit être relatif")
        elif not target.is_relative_to(root.resolve()):
            errors.append(f"{path}: lien qui sort du dépôt")
        elif not target.exists():
            errors.append(f"{path}: lien cassé")
    return errors


# --- Plugins.

def plugin_files(root):
    """Files of the plugins themselves, without following symbolic links (upstream content is not ours)."""
    for dirpath, dirnames, filenames in os.walk(root / "plugins"):
        dirnames[:] = sorted(d for d in dirnames if not os.path.islink(os.path.join(dirpath, d)))
        for name in sorted(filenames):
            path = pathlib.Path(dirpath) / name
            if not path.is_symlink():
                yield path


def check_manifests(root, marketplace, errors):
    """The marketplace lists each plugin at its place; each plugin.json carries its name, without a pinned version.

    A pinned version would freeze users on their cached copy despite the upstream merges.
    """
    plugins, error = marketplace
    if error:
        errors.append(f".claude-plugin/marketplace.json: illisible ({error})")
    listed = {p.get("name"): p.get("source") for p in plugins}
    for plugin in PLUGINS:
        if listed and listed.get(plugin) != f"./plugins/{plugin}":
            errors.append(f".claude-plugin/marketplace.json: {plugin} absent ou source différente de ./plugins/{plugin}")
        manifest = f"plugins/{plugin}/.claude-plugin/plugin.json"
        try:
            data = json.loads((root / manifest).read_text(encoding="utf-8"))
        except (OSError, ValueError) as e:
            errors.append(f"{manifest}: illisible ({e})")
            continue
        if data.get("name") != plugin:
            errors.append(f"{manifest}: name ({data.get('name')}) différent de {plugin}")
        if "version" in data:
            errors.append(f"{manifest}: version figée, à retirer (le commit sert de version)")


def plugin_skills(root, errors):
    """Skills of the plugins, `plugin:folder` -> SKILL.md, after checking their frontmatter."""
    skills = {}
    for plugin in PLUGINS:
        for skill_md in sorted((root / "plugins" / plugin / "skills").glob("*/SKILL.md")):
            rel = skill_md.relative_to(root).as_posix()
            folder = skill_md.parent.name
            fields = frontmatter(skill_md)
            if fields is None:
                errors.append(f"{rel}: frontmatter absent")
                continue
            name = skill_name(skill_md)
            if name != folder:
                errors.append(f"{rel}: name ({name or 'absent'}) différent du dossier ({folder})")
            if "description" not in fields:
                errors.append(f"{rel}: description absente")
            if plugin.startswith("element-") and fields.get("user-invocable") != "false":
                errors.append(f"{rel}: une brique doit porter user-invocable: false (masquée du menu /)")
            skills[f"{plugin}:{folder}"] = skill_md
    return skills


def check_unique_names(skills, errors):
    """A skill name serves once, across both plugins.

    `npx skills` installs each skill under its bare name, without a namespace: the first one found wins and the other
    disappears silently (hence `verify-finding` for the brick).
    """
    owners = {}
    for ref in skills:
        owners.setdefault(ref.split(":", 1)[1], []).append(ref)
    for name, refs in sorted(owners.items()):
        if len(refs) > 1:
            errors.append(f"nom de skill {name} utilisé plusieurs fois ({', '.join(refs)}) : "
                          "npx skills n'a pas d'espace de noms")


def check_nested_skills(root, skills, errors):
    """A skill folder holds no other visible SKILL.md.

    `npx skills` copies the whole folder, links dereferenced, and Codex then walks it recursively (6 levels, links
    followed, hidden folders skipped): one more SKILL.md there becomes a second skill. A linked upstream skill therefore
    sits under a hidden folder (`full/.cloudflare`).
    """
    for skill_md in skills.values():
        folder = skill_md.parent
        for dirpath, dirnames, filenames in os.walk(folder, followlinks=True):
            depth = len(pathlib.Path(dirpath).relative_to(folder).parts)
            dirnames[:] = [] if depth >= CODEX_SCAN_DEPTH else sorted(d for d in dirnames if not d.startswith("."))
            if depth and "SKILL.md" in filenames:
                rel = (pathlib.Path(dirpath) / "SKILL.md").relative_to(root).as_posix()
                errors.append(f"{rel}: Codex le verrait comme un skill de plus une fois installé "
                              "(le placer sous un dossier caché)")


def skill_dirs_in(container, max_depth):
    """Skill folders under `container`, as `npx skills` finds them: it stops at the first SKILL.md, without following
    folder links or entering node_modules, .git, __pycache__."""
    found = []
    for child in sorted(container.iterdir()) if container.is_dir() else []:
        if not child.is_dir() or child.is_symlink():
            continue
        if (child / "SKILL.md").is_file():
            found.append(child / "SKILL.md")
        elif max_depth > 1 and child.name not in ("node_modules", ".git", "__pycache__"):
            found += skill_dirs_in(child, max_depth - 1)
    return found


def npx_skills_discovery(root, marketplace):
    """The skills that `npx skills add <repo>` would offer, name -> SKILL.md, the first name found winning.

    Reproduces `src/skills/discovery.ts` of vercel-labs/skills (commit aa68c18): a SKILL.md at the root hides
    everything else; otherwise the skill folders (`skills/`, `.<tool>/skills/`, ...) over 3 levels, then
    `<source>/skills/*` of each plugin of the marketplace, over 1 level. A skill needs a name and a description.
    """
    if (root / "SKILL.md").is_file():
        return {skill_name(root / "SKILL.md") or "?": root / "SKILL.md"}
    containers = [root / "skills", root / "agent" / "skills", root / "data" / "skills"]
    containers += sorted(p for p in root.glob(".*/skills") if p.parent.name != ".git")
    containers += sorted(root.glob(".*/*/skills"))
    candidates = skill_dirs_in(root, 1)
    for container in containers:
        candidates += skill_dirs_in(container, 3)
    for plugin in marketplace[0]:
        source = plugin.get("source")
        if isinstance(source, str) and source.startswith("./"):
            candidates += skill_dirs_in(root / source / "skills", 1)
    discovered = {}
    for skill_md in candidates:
        name = skill_name(skill_md)
        if name and "description" in (frontmatter(skill_md) or {}) and name not in discovered:
            discovered[name] = skill_md
    return discovered


def check_npx_discovery(root, skills, marketplace, errors):
    """`npx skills` offers exactly the skills of the two plugins, no more, no fewer."""
    discovered = npx_skills_discovery(root, marketplace)
    print(f"[INFO] npx skills : {len(discovered)} skill(s) ({', '.join(sorted(discovered))})")
    ours = {ref.split(":", 1)[1] for ref in skills}
    for name, skill_md in sorted(discovered.items()):
        if name not in ours:
            errors.append(f"{skill_md.relative_to(root).as_posix()}: npx skills installerait ce skill ({name}), "
                          "qui n'est dans aucun plugin")
    for name in sorted(ours - set(discovered)):
        errors.append(f"npx skills ne trouverait pas le skill {name}")


def check_references(root, skills, errors):
    """Known `plugin:skill` references, relative Markdown links that lead to a file, and each brick called by at least
    one command (a brick that nothing calls is dead)."""
    called = set()
    for md in plugin_files(root):
        if md.suffix != ".md":
            continue
        rel = md.relative_to(root).as_posix()
        text = md.read_text(encoding="utf-8")
        for ref in SKILL_REF.findall(URL.sub("", text)):
            if ref not in skills:
                errors.append(f"{rel}: référence inconnue {ref}")
            elif rel.startswith("plugins/security/"):
                called.add(ref)
        for target in MD_LINK.findall(FENCE.sub("", text)):
            if re.match(r"^([a-z][a-z0-9+.-]*:|#|/)", target):
                continue
            if not (md.parent / target.split("#", 1)[0]).exists():
                errors.append(f"{rel}: lien vers un fichier absent {target}")
    for ref, skill_md in skills.items():
        if ref.startswith("element-security:") and ref not in called:
            errors.append(f"{skill_md.relative_to(root).as_posix()}: brique {ref} appelée par aucune commande")


def check_plugins(root):
    """Consistency of the plugins: manifests, unique names, cross references, hidden and called bricks, discovery."""
    errors = []
    if not (root / "plugins").is_dir():
        return errors
    marketplace = read_marketplace(root)
    check_manifests(root, marketplace, errors)
    skills = plugin_skills(root, errors)
    check_unique_names(skills, errors)
    check_nested_skills(root, skills, errors)
    check_npx_discovery(root, skills, marketplace, errors)
    check_references(root, skills, errors)
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--upstream-ref", default="upstream", help="the mirror branch")
    args = parser.parse_args()

    root = pathlib.Path(git(pathlib.Path.cwd(), "rev-parse", "--show-toplevel").strip())
    ref_exists = subprocess.run(
        ["git", "rev-parse", "--verify", "--quiet", f"{args.upstream_ref}^{{commit}}"],
        cwd=root, capture_output=True,
    ).returncode == 0
    if not ref_exists:
        print(f"[ERROR] branche miroir introuvable : {args.upstream_ref} (en CI, la récupérer avant le contrôle)")
        return 1

    errors = check_mirror(root, args.upstream_ref) + check_links(root) + check_plugins(root)
    for e in errors:
        print(f"[ERROR] {e}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
