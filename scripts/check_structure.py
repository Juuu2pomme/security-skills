#!/usr/bin/env python3
"""Contrôle de structure du dépôt.

Vérifie que les fichiers sous `upstream/` sont identiques à ceux de la branche miroir,
sauf ceux listés dans la section « Points d'accroche » de UPSTREAM.md, que chaque lien
symbolique suivi hors de `upstream/` est relatif et mène à un fichier du dépôt (un plugin installé
n'emporte que les liens qui restent dans le dépôt, voir docs/adr/0001), et que les deux plugins
sont cohérents (voir `check_plugins`).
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


HOOK_MARKER = "security-skills hook (UPSTREAM.md)"


def mirror_files(root, ref):
    """Files under MIRROR_DIR in the mirror branch `ref`."""
    return set(git(root, "ls-tree", "-r", "--name-only", ref, "--", MIRROR_DIR).splitlines())


def stale_hooks(root, ref, hooks, changed):
    """Listed hooks that are no longer hooks: an upstream file equal to the mirror or without HOOK_MARKER,
    a file of ours that is gone."""
    errors = []
    in_mirror = mirror_files(root, ref)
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


def check_references(root, skills, errors):
    """Références `plugin:skill` connues, liens Markdown relatifs qui mènent à un fichier,
    et chaque brique appelée par au moins une commande (une brique que rien n'appelle est morte)."""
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
    """Erreurs de cohérence des plugins : manifestes, noms uniques, références croisées, briques masquées et appelées."""
    errors = []
    if not (root / "plugins").is_dir():
        return errors
    check_manifests(root, errors)
    skills = plugin_skills(root, errors)
    check_unique_names(skills, errors)
    nested_skills(root, skills, errors)
    check_npx_discovery(root, skills, errors)
    check_references(root, skills, errors)
    return errors


def check_unique_names(skills, errors):
    """Un nom de skill sert une seule fois, tous plugins confondus.

    `npx skills` installe chaque skill sous son nom nu, sans espace de noms : le premier
    trouvé gagne, et l'autre disparaît sans bruit (d'où `verify-finding` pour la brique).
    """
    owners = {}
    for ref in skills:
        owners.setdefault(ref.split(":", 1)[1], []).append(ref)
    for name, refs in sorted(owners.items()):
        if len(refs) > 1:
            errors.append(f"nom de skill {name} utilisé plusieurs fois ({', '.join(refs)}) : "
                          "npx skills n'a pas d'espace de noms")


def skill_name(skill_md):
    m = FRONTMATTER.match(skill_md.read_text(encoding="utf-8"))
    name = m and re.search(r"^name:\s*(\S+)", m.group(1), re.M)
    return name.group(1).strip("\"'") if name and re.search(r"^description:", m.group(1), re.M) else None


def skill_dirs_in(container, max_depth):
    """Dossiers de skill sous `container`, comme `npx skills` : on s'arrête au premier SKILL.md,
    sans suivre les liens de dossier ni entrer dans node_modules, .git, __pycache__."""
    found = []
    for child in sorted(container.iterdir()) if container.is_dir() else []:
        if not child.is_dir() or child.is_symlink():
            continue
        if (child / "SKILL.md").is_file():
            found.append(child / "SKILL.md")
        elif max_depth > 1 and child.name not in ("node_modules", ".git", "__pycache__"):
            found += skill_dirs_in(child, max_depth - 1)
    return found


def npx_skills_discovery(root):
    """Les skills que `npx skills add <dépôt>` proposerait, nom -> SKILL.md, le premier nom trouvé gagnant.

    Reproduit `src/skills/discovery.ts` de vercel-labs/skills (commit aa68c18) : un SKILL.md à la racine
    masque tout le reste ; sinon les dossiers de skills (`skills/`, `.<outil>/skills/`, ...) sur 3 niveaux,
    puis `<source>/skills/*` de chaque plugin du marketplace, sur 1 niveau.
    """
    if (root / "SKILL.md").is_file():
        return {skill_name(root / "SKILL.md") or "?": root / "SKILL.md"}
    containers = [root / "skills", root / "agent" / "skills", root / "data" / "skills"]
    containers += sorted(p for p in root.glob(".*/skills") if p.parent.name != ".git")
    containers += sorted(root.glob(".*/*/skills"))
    candidates = skill_dirs_in(root, 1)
    for container in containers:
        candidates += skill_dirs_in(container, 3)
    try:
        plugins = json.loads((root / ".claude-plugin" / "marketplace.json").read_text(encoding="utf-8"))["plugins"]
    except (OSError, ValueError, KeyError, TypeError):
        plugins = []
    for plugin in plugins:
        source = plugin.get("source") if isinstance(plugin, dict) else None
        if isinstance(source, str) and source.startswith("./"):
            candidates += skill_dirs_in(root / source / "skills", 1)
    discovered = {}
    for skill_md in candidates:
        name = skill_name(skill_md)
        if name and name not in discovered:
            discovered[name] = skill_md
    return discovered


def check_npx_discovery(root, skills, errors):
    """`npx skills` propose exactement les skills des deux plugins, ni plus ni moins."""
    discovered = npx_skills_discovery(root)
    print(f"[INFO] npx skills : {len(discovered)} skill(s) ({', '.join(sorted(discovered))})")
    ours = {ref.split(":", 1)[1] for ref in skills}
    for name, skill_md in sorted(discovered.items()):
        if name not in ours:
            errors.append(f"{skill_md.relative_to(root).as_posix()}: npx skills installerait ce skill ({name}), "
                          "qui n'est dans aucun plugin")
    for name in sorted(ours - set(discovered)):
        errors.append(f"npx skills ne trouverait pas le skill {name}")


CODEX_SCAN_DEPTH = 6


def nested_skills(root, skills, errors):
    """Un dossier de skill ne contient pas d'autre SKILL.md visible.

    `npx skills` copie le dossier entier, liens déréférencés, et Codex le parcourt ensuite
    récursivement (6 niveaux, liens suivis, dossiers cachés écartés) : un SKILL.md de plus
    y devient un second skill. On place donc un skill amont lié sous un dossier caché
    (`full/.cloudflare`).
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


def broken_links(root):
    """Liens symboliques suivis hors de MIRROR_DIR qui sont absolus, cassés ou sortent du dépôt."""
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
    errors += stale_hooks(root, args.upstream_ref, hooks, set(changed))

    errors += broken_links(root)
    errors += check_plugins(root)

    for e in errors:
        print(f"[ERROR] {e}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
