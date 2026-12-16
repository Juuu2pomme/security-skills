#!/usr/bin/env python3
"""Contrôle de structure du dépôt.

Vérifie que les fichiers sous `upstream/` sont identiques à ceux de la branche miroir,
sauf ceux listés dans la section « Points d'accroche » de UPSTREAM.md, et que les deux
plugins sont cohérents (voir `check_plugins`).
"""
import argparse
import json
import os
import pathlib
import re
import subprocess
import sys

MIRROR_DIR = "upstream"
HOOKS_HEADING = "## Points d'accroche"
# Une entrée : « - `chemin/du/fichier` : raison », une par fichier amont modifié.
HOOK_ENTRY = re.compile(r"^[-*]\s+`([^`]+)`")


def git(root, *args):
    return subprocess.run(["git", *args], cwd=root, check=True, capture_output=True, text=True).stdout


def listed_hooks(root):
    """Chemins listés dans la section « Points d'accroche » de UPSTREAM.md."""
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


def changed_upstream_files(root, ref):
    """Fichiers sous MIRROR_DIR qui diffèrent de `ref` (modifiés, ajoutés, supprimés, non suivis)."""
    changed = git(root, "diff", "--name-only", "--no-renames", ref, "--", MIRROR_DIR).splitlines()
    changed += git(root, "ls-files", "--others", "--exclude-standard", "--", MIRROR_DIR).splitlines()
    return sorted(set(changed))


PLUGINS = ("security", "element-security")
FRONTMATTER = re.compile(r"^---\n(.*?)\n---\n", re.S)
SKILL_REF = re.compile(r"(?<![\w:-])((?:element-security|security):[a-z][a-z-]*)")
URL = re.compile(r"\b[a-z][a-z0-9+.-]*://\S+")
MD_LINK = re.compile(r"\[[^\]]*\]\(([^)\s]+)[^)]*\)")
FENCE = re.compile(r"^```.*?^```", re.S | re.M)


def plugin_files(root):
    """Fichiers propres aux plugins, sans suivre les liens symboliques (le contenu amont n'est pas le nôtre)."""
    for dirpath, dirnames, filenames in os.walk(root / "plugins"):
        dirnames[:] = sorted(d for d in dirnames if not os.path.islink(os.path.join(dirpath, d)))
        for name in sorted(filenames):
            path = pathlib.Path(dirpath) / name
            if not path.is_symlink():
                yield path


def check_manifests(root, errors):
    """Le marketplace liste chaque plugin à sa place ; chaque plugin.json porte son nom, sans version figée.

    Une version figée gèlerait les utilisateurs sur leur copie en cache malgré les fusions amont.
    """
    marketplace = root / ".claude-plugin" / "marketplace.json"
    try:
        listed = {p.get("name"): p.get("source") for p in json.loads(marketplace.read_text(encoding="utf-8"))["plugins"]}
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:
        errors.append(f".claude-plugin/marketplace.json: illisible ({e})")
        listed = {}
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


def check_symlinks(root, errors):
    """Liens symboliques des plugins (vers `upstream/`, voir docs/adr/0001) : relatifs, valides, dans le dépôt.

    À l'installation, Claude Code et `npx skills` recopient la cible d'un lien qui reste dans le dépôt
    et ignorent les autres.
    """
    real_root = os.path.realpath(root)
    for dirpath, dirnames, filenames in os.walk(root / "plugins"):
        for name in dirnames + filenames:
            path = os.path.join(dirpath, name)
            if not os.path.islink(path):
                continue
            rel = pathlib.Path(path).relative_to(root).as_posix()
            target = os.readlink(path)
            resolved = os.path.realpath(path)
            if os.path.isabs(target):
                errors.append(f"{rel}: lien symbolique absolu ({target}), il doit être relatif")
            elif os.path.commonpath([real_root, resolved]) != real_root:
                errors.append(f"{rel}: lien symbolique hors du dépôt ({target})")
            elif not os.path.exists(resolved):
                errors.append(f"{rel}: lien symbolique cassé ({target})")
        dirnames[:] = [d for d in dirnames if not os.path.islink(os.path.join(dirpath, d))]


def check_references(root, skills, errors):
    """Références `plugin:skill` connues et liens Markdown relatifs qui mènent à un fichier."""
    for md in plugin_files(root):
        if md.suffix != ".md":
            continue
        rel = md.relative_to(root).as_posix()
        text = md.read_text(encoding="utf-8")
        for ref in SKILL_REF.findall(URL.sub("", text)):
            if ref not in skills:
                errors.append(f"{rel}: référence inconnue {ref}")
        for target in MD_LINK.findall(FENCE.sub("", text)):
            if re.match(r"^([a-z][a-z0-9+.-]*:|#|/)", target):
                continue
            if not (md.parent / target.split("#", 1)[0]).exists():
                errors.append(f"{rel}: lien vers un fichier absent {target}")


def plugin_skills(root, errors):
    """Skills des plugins, `plugin:dossier` -> SKILL.md, après contrôle de leur frontmatter."""
    skills = {}
    for plugin in PLUGINS:
        for skill_md in sorted((root / "plugins" / plugin / "skills").glob("*/SKILL.md")):
            rel = skill_md.relative_to(root).as_posix()
            folder = skill_md.parent.name
            m = FRONTMATTER.match(skill_md.read_text(encoding="utf-8"))
            if not m:
                errors.append(f"{rel}: frontmatter absent")
                continue
            name = re.search(r"^name:\s*(\S+)", m.group(1), re.M)
            if not name or name.group(1) != folder:
                errors.append(f"{rel}: name ({name.group(1) if name else 'absent'}) différent du dossier ({folder})")
            if not re.search(r"^description:", m.group(1), re.M):
                errors.append(f"{rel}: description absente")
            if plugin.startswith("element-") and not re.search(r"^user-invocable:\s*false\s*$", m.group(1), re.M):
                errors.append(f"{rel}: une brique doit porter user-invocable: false (masquée du menu /)")
            skills[f"{plugin}:{folder}"] = skill_md
    return skills


def check_plugins(root):
    """Erreurs de cohérence des plugins : manifestes, noms, références croisées, briques masquées, liens symboliques."""
    errors = []
    if not (root / "plugins").is_dir():
        return errors
    check_manifests(root, errors)
    skills = plugin_skills(root, errors)
    check_references(root, skills, errors)
    check_symlinks(root, errors)
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--upstream-ref", default="upstream", help="référence de la branche miroir")
    args = parser.parse_args()

    root = pathlib.Path(git(pathlib.Path.cwd(), "rev-parse", "--show-toplevel").strip())
    ref_exists = subprocess.run(
        ["git", "rev-parse", "--verify", "--quiet", f"{args.upstream_ref}^{{commit}}"],
        cwd=root, capture_output=True,
    ).returncode == 0
    if not ref_exists:
        print(f"[ERROR] branche miroir introuvable : {args.upstream_ref} (en CI, la récupérer avant le contrôle)")
        return 1

    errors = []
    hooks = listed_hooks(root)
    changed = changed_upstream_files(root, args.upstream_ref)
    print(f"[INFO] {len(changed)} fichier(s) sous {MIRROR_DIR}/ diffèrent de {args.upstream_ref}, "
          f"{len(hooks)} point(s) d'accroche listé(s)")
    for path in changed:
        if path in hooks:
            continue
        errors.append(f"{path}: diffère de {args.upstream_ref} sans figurer dans les points d'accroche")

    errors += check_plugins(root)

    for e in errors:
        print(f"[ERROR] {e}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
