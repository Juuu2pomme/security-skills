#!/usr/bin/env python3
"""Contrôle de structure du dépôt.

Vérifie que les fichiers sous `upstream/` sont identiques à ceux de la branche miroir,
sauf ceux listés dans la section « Points d'accroche » de UPSTREAM.md, et que chaque lien
symbolique suivi hors de `upstream/` mène à un fichier du dépôt (un plugin installé n'emporte
que les liens qui restent dans le dépôt).
"""
import argparse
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


def broken_links(root):
    """Liens symboliques suivis hors de MIRROR_DIR qui sont cassés ou sortent du dépôt."""
    errors = []
    for line in git(root, "ls-files", "-s").splitlines():
        meta, path = line.split("\t", 1)
        if not meta.startswith("120000") or path.startswith(f"{MIRROR_DIR}/"):
            continue
        target = (root / path).resolve()
        if not target.is_relative_to(root.resolve()):
            errors.append(f"{path}: lien qui sort du dépôt")
        elif not target.exists():
            errors.append(f"{path}: lien cassé")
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

    errors += broken_links(root)

    for e in errors:
        print(f"[ERROR] {e}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
