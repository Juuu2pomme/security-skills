#!/usr/bin/env python3
"""Mise à jour automatique de l'amont : la décision de fusion, et la mise à jour de UPSTREAM.md.

`decide(diff, conflicts, ci)` est une fonction pure. Elle reçoit la différence entre l'ancienne et la
nouvelle branche miroir (`git diff --no-renames --no-ext-diff --no-textconv`), la liste des fichiers
en conflit lors de la fusion dans `main` et le résultat de la CI (`success`, `failure`, `cancelled`,
`skipped`). Elle répond « fusionner » ou « s'arrêter », avec chaque raison.

Elle s'arrête si :
- `conflict` : la fusion dans `main` est en conflit ;
- `ci` : la CI n'est pas verte (rouge, annulée ou pas lancée) ; une CI sautée parce qu'une autre
  raison arrête déjà la mise à jour n'ajoute rien ;
- `outside` : la différence touche un fichier hors de `upstream/cloudflare/` et `upstream/vibe-security/` ;
- `binary` : un fichier binaire change (illisible, donc non vérifiable) ;
- `symlink` : un lien symbolique apparaît ou change de cible (il peut pointer hors du dossier) ;
- `unreadable` : le texte reçu n'est pas une différence git ;
- `network`, `write`, `command` : un script gagne un appel réseau, une écriture de fichier ou une
  commande système (voir plus bas).

Heuristiques des scripts, volontairement prudentes : dans le doute, on s'arrête et un humain relit.
- Est un script : une extension de code (`.js`, `.cjs`, `.mjs`, `.ts`, `.py`, `.rb`, `.go`...), une
  extension de shell (`.sh`, `.bash`, `.ps1`, `.bat`...), un `Dockerfile`, un `Makefile`, un fichier
  rendu exécutable ou un fichier qui gagne une ligne `#!`. Le reste (Markdown, JSON, YAML, texte) est
  de la consigne ou de la donnée : jamais exécuté par nos skills, il ne bloque pas. Une consigne
  Markdown peut citer des commandes que l'agent lancera : le cahier des charges accepte ce risque,
  couvert par la CI et l'étiquette `upstream-<date>` qui permet de revenir en arrière.
- Seules les lignes ajoutées comptent : retirer un appel réseau ne bloque pas.
- Les commentaires comptent aussi : un commentaire qui cite `fetch(` bloque. C'est voulu.
- `network` : `fetch(`, `XMLHttpRequest`, `WebSocket`, les modules `http`, `https`, `net`, `tls`,
  `dgram`, `dns`, `axios`, `urllib`, `requests`, `socket`, `httpx`, `curl`, `wget`, `nc`, `ssh`, et
  toute URL littérale (`http://`, `https://`, `ws://`, `ftp://`).
- `write` : toute écriture, création, suppression, copie ou changement de droits de fichier
  (`writeFile`, `appendFile`, `createWriteStream`, `mkdir`, `rm`, `rename`, `chmod`, `open(..., "w")`,
  `Path.write_text`, `shutil.*`, `os.remove`...). Une différence ne permet pas de prouver qu'une
  écriture reste dans le dossier de sortie : toute écriture ajoutée compte comme une écriture hors de
  ce dossier.
- `command` : `child_process`, `exec`, `spawn`, `fork`, `eval`, `Function`, `require` ou `import`
  dynamiques, `vm`, `subprocess`, `os.system`, `os.popen`, `__import__`, `importlib`, `pickle`,
  `ctypes`. `exec(` compte même quand c'est `RegExp.exec` : faux positif accepté. Dans un shell, un
  `Dockerfile`, un `Makefile` ou un fichier exécutable sans extension de code, toute ligne ajoutée
  qui n'est ni vide ni un commentaire est une commande, et rendre un fichier exécutable en est une.

Conséquence : les scripts de Cloudflare écrivent des fichiers, appellent le réseau et lancent git ;
presque toute modification d'un de ces scripts ouvre une PR au lieu de fusionner. Seules les
mises à jour de consignes, de données et de scripts sans ces appels fusionnent seules.

Ligne de commande (utilisée par `.github/workflows/upstream-update.yml`) :
  upstream_update.py decide --diff FICHIER --conflicts FICHIER --ci RÉSULTAT --report FICHIER
      écrit `merge` ou `stop` sur la sortie standard, et les raisons en Markdown dans --report.
  upstream_update.py set-base-commit --upstream-md UPSTREAM.md --folder upstream/cloudflare/ \\
      --sha SHA --date AAAA-MM-JJ
      remplace le commit de base de ce dossier dans le tableau des sources.
"""
import argparse
import codecs
import dataclasses
import pathlib
import posixpath
import re
import sys

MIRROR_DIRS = ("upstream/cloudflare/", "upstream/vibe-security/")

SCRIPT_EXTENSIONS = {
    ".js", ".cjs", ".mjs", ".jsx", ".ts", ".cts", ".mts", ".tsx",
    ".py", ".pyw", ".rb", ".pl", ".php", ".lua", ".go", ".rs", ".java", ".kt", ".swift",
}
SHELL_EXTENSIONS = {".sh", ".bash", ".zsh", ".ksh", ".fish", ".ps1", ".psm1", ".bat", ".cmd"}
SHELL_NAMES = {"Dockerfile", "Containerfile", "Makefile", "makefile", "GNUmakefile", "Justfile", "justfile"}

NETWORK = [
    r"\bfetch\s*\(",
    r"\b(XMLHttpRequest|WebSocket|EventSource)\b",
    r"""\b(require|import)\s*\(?\s*['"](node:)?(http|https|http2|net|tls|dgram|dns)['"]""",
    r"""\bfrom\s+['"](node:)?(http|https|http2|net|tls|dgram|dns)['"]""",
    r"\b(axios|undici|node-fetch|got)\b",
    r"\b(urllib|urllib2|urllib3|http\.client|httpx|aiohttp|smtplib|ftplib|telnetlib|xmlrpc|paramiko|websockets?)\b",
    r"\b(import|from)\s+(requests|socket)\b",
    r"\b(requests\.(get|post|put|patch|delete|head|request|Session)|socket\.(socket|create_connection))\b",
    r"\b(curl|wget|nc|ncat|netcat|ssh|scp|sftp|rsync|ftp|telnet|Invoke-WebRequest|Invoke-RestMethod)\b",
    r"/dev/(tcp|udp)/",
    r"\b(https?|wss?|ftp)://",
]

WRITE = [
    r"\b(writeFile|appendFile|createWriteStream|mkdir|mkdtemp|rm|rmdir|unlink|rename|copyFile|cp|"
    r"symlink|link|truncate|ftruncate|chmod|chown|lchown|utimes|writev?|openSync)(Sync)?\s*\(",
    r"""\bopen\s*\([^)]*,\s*(mode\s*=\s*)?[rbt]?['"][^'"]*[wax+][^'"]*['"]""",
    r"\bfs(\.promises)?\.open\s*\(",
    r"\.(write_text|write_bytes|mkdir|touch|unlink|rmdir|rename|symlink_to|hardlink_to|chmod)\s*\(",
    r"\bos\.(remove|unlink|rmdir|removedirs|rename|renames|replace|makedirs|mkdir|symlink|link|chmod|chown|"
    r"truncate|write|open|mkfifo|mknod)\b",
    r"\bshutil\.(copy\w*|move|rmtree|make_archive|unpack_archive|chown)\b",
]

COMMAND = [
    r"\bchild_process\b",
    r"\b(exec|execSync|execFile|execFileSync|spawn|spawnSync|fork|execa|execvp?e?|spawnv?p?e?)\s*\(",
    r"\b(eval|Function)\s*\(",
    r"\bnew\s+Function\b",
    r"""\brequire\s*\(\s*[^'"\s)]""",
    r"\bimport\s*\(",
    r"""\b(require|import)\s*\(?\s*['"](node:)?(vm|worker_threads|cluster|module)['"]""",
    r"\bprocess\.(binding|dlopen)\b",
    r"\b(subprocess|pty|ctypes|cffi|importlib|runpy|marshal|pickle|shlex)\b",
    r"\bos\.(system|popen|exec\w*|spawn\w*|fork\w*|posix_spawn\w*|kill)\b",
    r"(?<![.\w])compile\s*\(",
    r"\b__import__\b",
]

RISK_FAMILIES = (("network", NETWORK), ("write", WRITE), ("command", COMMAND))


@dataclasses.dataclass(frozen=True)
class Reason:
    kind: str
    path: str = ""
    detail: str = ""


@dataclasses.dataclass(frozen=True)
class Decision:
    merge: bool
    reasons: tuple = ()


@dataclasses.dataclass
class FileChange:
    path: str
    added: list = dataclasses.field(default_factory=list)
    executable: bool = False
    symlink: bool = False
    binary: bool = False


def _header_path(rest):
    """Path of a `diff --git a/P b/P` header (no renames, so both sides are equal)."""
    if rest.startswith('"'):
        quoted = re.match(r'"((?:[^"\\]|\\.)*)"', rest).group(1)
        raw = codecs.escape_decode(quoted.encode("utf-8"))[0].decode("utf-8", "replace")
        return raw[2:]
    length = (len(rest) - 5) // 2
    return rest[2:2 + length]


def parse_diff(diff):
    files, current, in_hunk = [], None, False
    for line in diff.splitlines():
        if line.startswith("diff --git "):
            current, in_hunk = FileChange(_header_path(line[len("diff --git "):])), False
            files.append(current)
        elif current is None:
            continue
        elif line.startswith("@@"):
            in_hunk = True
        elif in_hunk:
            if line.startswith("+"):
                current.added.append(line[1:])
        elif line.startswith(("new file mode ", "new mode ")) or re.match(r"index \S+ \d{6}$", line.rstrip()):
            # `index a..b <mode>` carries the mode of a file whose mode did not change.
            mode = line.rstrip().rsplit(" ", 1)[-1]
            current.executable = mode == "100755"
            current.symlink = mode == "120000"
        elif line.startswith(("Binary files ", "GIT binary patch")):
            current.binary = True
    return files


def _kind_of_file(change):
    """'script', 'shell' (every line is a command) or 'other'."""
    name = posixpath.basename(change.path)
    ext = posixpath.splitext(name)[1].lower()
    if ext in SHELL_EXTENSIONS or name in SHELL_NAMES:
        return "shell"
    if ext in SCRIPT_EXTENSIONS:
        return "script"
    if change.executable or any(line.startswith("#!") for line in change.added):
        return "shell"
    return "other"


def _first_command_line(lines):
    for line in lines:
        stripped = line.strip()
        if stripped and not stripped.startswith(("#", "//", "REM ", "rem ", "::")):
            return stripped[:160]
    return None


def _first_match(patterns, lines):
    for line in lines:
        if any(re.search(p, line) for p in patterns):
            return line.strip()[:160]
    return None


def decide(diff, conflicts, ci):
    reasons = [Reason("conflict", path) for path in conflicts]
    changes = parse_diff(diff)
    if diff.strip() and not changes:
        reasons.append(Reason("unreadable", detail=diff.strip().splitlines()[0][:160]))
    for change in changes:
        if not change.path.startswith(MIRROR_DIRS):
            reasons.append(Reason("outside", change.path))
            continue
        if change.binary:
            reasons.append(Reason("binary", change.path))
            continue
        if change.symlink:
            reasons.append(Reason("symlink", change.path, change.added[0] if change.added else ""))
            continue
        file_kind = _kind_of_file(change)
        if file_kind == "other":
            continue
        for kind, patterns in RISK_FAMILIES:
            line = _first_match(patterns, change.added)
            if line is not None:
                reasons.append(Reason(kind, change.path, line))
        if file_kind == "shell" and not any(r.kind == "command" and r.path == change.path for r in reasons):
            line = _first_command_line(change.added)
            if line is not None or change.executable:
                reasons.append(Reason("command", change.path, line or "fichier rendu exécutable"))
    # A CI skipped because the update already stopped adds nothing; otherwise anything but green stops.
    if ci != "success" and not (ci == "skipped" and reasons):
        reasons.append(Reason("ci", detail=ci or "inconnu"))
    return Decision(merge=not reasons, reasons=tuple(reasons))


REASON_TEXT = {
    "conflict": "conflit de fusion dans `{path}`",
    "ci": "CI pas verte ({detail})",
    "outside": "fichier hors des dossiers miroirs : `{path}`",
    "binary": "fichier binaire, illisible : `{path}`",
    "symlink": "lien symbolique ajouté ou modifié : `{path}` vers `{detail}`",
    "unreadable": "différence illisible : {detail}",
    "network": "appel réseau ajouté dans `{path}` : `{detail}`",
    "write": "écriture de fichier ajoutée dans `{path}` : `{detail}`",
    "command": "commande système ajoutée dans `{path}` : `{detail}`",
}


def describe(reason):
    """The reason as one line of French, for the pull request and the Telegram alert."""
    detail = reason.detail.replace("`", "'")
    return REASON_TEXT[reason.kind].format(path=reason.path, detail=detail)


def set_base_commit(upstream_md, folder, sha, iso_date):
    """UPSTREAM.md with the base commit of `folder` replaced in the sources table."""
    if not re.fullmatch(r"[0-9a-f]{40}", sha) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", iso_date):
        raise ValueError(f"commit ou date invalide : {sha} {iso_date}")
    year, month, day = iso_date.split("-")
    row = re.compile(r"^(\|\s*`" + re.escape(folder) + r"`\s*\|.*\|\s*)`[0-9a-f]{40}` \(\d{2}/\d{2}/\d{4}\)(\s*\|\s*)$",
                     re.MULTILINE)
    text, count = row.subn(lambda m: f"{m.group(1)}`{sha}` ({day}/{month}/{year}){m.group(2)}", upstream_md)
    if count != 1:
        raise ValueError(f"ligne de {folder} introuvable dans le tableau des sources")
    return text


def main(argv=None):
    parser = argparse.ArgumentParser(description="Mise à jour automatique de l'amont.")
    sub = parser.add_subparsers(dest="command", required=True)
    p_decide = sub.add_parser("decide", help="décide fusionner ou s'arrêter")
    p_decide.add_argument("--diff", required=True, type=pathlib.Path)
    p_decide.add_argument("--conflicts", required=True, type=pathlib.Path, help="un chemin par ligne")
    p_decide.add_argument("--ci", required=True)
    p_decide.add_argument("--report", required=True, type=pathlib.Path)
    p_base = sub.add_parser("set-base-commit", help="met à jour le commit de base d'un dossier")
    p_base.add_argument("--upstream-md", required=True, type=pathlib.Path)
    p_base.add_argument("--folder", required=True)
    p_base.add_argument("--sha", required=True)
    p_base.add_argument("--date", required=True)
    args = parser.parse_args(argv)

    if args.command == "decide":
        diff = args.diff.read_text(encoding="utf-8", errors="replace")
        conflicts = [p for p in args.conflicts.read_text(encoding="utf-8").splitlines() if p.strip()]
        decision = decide(diff, conflicts, args.ci)
        lines = [f"- {describe(r)}" for r in decision.reasons]
        args.report.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
        print("merge" if decision.merge else "stop")
        return 0

    text = args.upstream_md.read_text(encoding="utf-8")
    args.upstream_md.write_text(set_base_commit(text, args.folder, args.sha, args.date), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
