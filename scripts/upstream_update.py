#!/usr/bin/env python3
"""Automatic upstream update: the merge decision, and the update of UPSTREAM.md.

`decide(diff, conflicts, ci)` is a pure function. It takes the difference between the old and the new
mirror branch (`git diff --no-renames --full-index --no-ext-diff --no-textconv`), the list of files in conflict
when merging into `main`, and the CI result (`success`, `failure`, `cancelled`, `skipped`). It answers
"merge" or "stop", with every reason.

It stops on:
- `conflict`: the merge into `main` conflicts;
- `ci`: the CI is not green (red, cancelled or not run); a CI skipped because another reason already
  stops the update adds nothing;
- `outside`: the difference touches a file outside `upstream/cloudflare/` and `upstream/vibe-security/`;
- `binary`: a binary file changes (unreadable, so not checkable);
- `symlink`: a symbolic link appears or changes target, new or existing (it may point outside the folder);
- `unreadable`: the text received is not a git diff;
- `network`, `write`, `command`: a script gains a network call, a file write or a system command
  (see below).

Script heuristics, deliberately conservative: when in doubt, stop and let a human read.
- A script is: a code extension (`.js`, `.cjs`, `.mjs`, `.ts`, `.py`, `.rb`, `.go`...), a shell
  extension (`.sh`, `.bash`, `.ps1`, `.bat`...), a `Dockerfile`, a `Makefile`, an executable file
  (made executable, or already executable: the mode is read from `new mode`, `new file mode` and the
  `index a..b <mode>` line) or a file that gains a `#!` line. The rest (Markdown, JSON, YAML, text) is
  instructions or data: never run by our skills, it does not stop. A Markdown instruction may quote
  commands the agent will run: the spec accepts that risk, covered by the CI and the
  `upstream-<date>` tag that allows a rollback.
- Only added lines count: removing a network call does not stop.
- A file moved without any change does not count: same content (full blob id), same mode and same type
  of file as a file deleted by the same update. A moved symbolic link still stops (its relative target
  changes), and so does a file moved and edited.
- An added line that is only a comment does not count: `//` or a `/* ... */` closed on the same line
  in C-like languages (JS, TS, Go, Rust, Java, Kotlin, Swift, PHP), `--` in Lua, `#` in Python, Ruby,
  Perl, shells, Dockerfiles, Makefiles and extensionless executables (a `#!` line is not a comment).
  Everything else still counts: code followed by a comment, a line inside a multi-line block comment
  (a diff cannot tell it from a string), `#` in JS (private fields).
- `network`: `fetch(`, `XMLHttpRequest`, `WebSocket`, the modules `http`, `https`, `net`, `tls`,
  `dgram`, `dns`, `axios`, `urllib`, `requests`, `socket`, `httpx`, `curl`, `wget`, `nc`, `ssh`, and
  any literal URL (`http://`, `https://`, `ws://`, `ftp://`).
- `write`: a write that visibly targets something outside the working folder. Cloudflare's scripts
  write their own outputs all the time, so an ordinary write (`writeFile`, `mkdir`, `rm`,
  `open(..., "w")`, `shutil.*`...) to a path held in a variable merges. What stops:
  - any added line naming the home folder (`os.homedir`, `process.env.HOME`, `USERPROFILE`,
    `APPDATA`, `expanduser`, `Path.home`, `os.environ['HOME']`, `$HOME`, a `~/` literal), even
    without a write call, since it can redirect an existing write;
  - any added line with a literal system path (`/etc`, `/usr`, `/bin`, `/var`, `/home`, `/Users`,
    `/root`, `/Library`, `/System`, `/private`, `/opt`, `/proc`, `/sys`...; `/tmp` and `/dev/null`
    are allowed) or a Windows drive (`C:\\`);
  - a write call on a line that also climbs out with `..`.
- `command`: `child_process`, `exec`, `spawn`, `fork`, `eval`, `Function`, dynamic `require` or
  `import`, `vm`, `subprocess`, `os.system`, `os.popen`, `__import__`, `importlib`, `pickle`,
  `ctypes`. `exec(` counts even as `RegExp.exec`: accepted false positive. In a shell file, a
  `Dockerfile`, a `Makefile` or an executable without a code extension, every added line that is
  neither empty nor a comment is a command, and making a file executable is one.

Consequence: a change to a Cloudflare script that adds a network call or a system command opens a PR
instead of merging; ordinary writes to their own output folders merge.

Command line (used by `.github/workflows/upstream-update.yml`):
  upstream_update.py decide --diff FILE --conflicts FILE --ci RESULT --report FILE
      prints `merge` or `stop` on standard output, and the reasons in Markdown (French) in --report.
  upstream_update.py set-base-commit --upstream-md UPSTREAM.md --folder upstream/cloudflare/ \\
      --sha SHA --date YYYY-MM-DD
      replaces the base commit of this folder in the sources table.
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

WRITE_CALL = [
    r"\b(writeFile|appendFile|createWriteStream|mkdir|mkdtemp|rm|rmdir|unlink|rename|copyFile|cp|"
    r"symlink|link|truncate|ftruncate|chmod|chown|lchown|utimes|writev?|openSync)(Sync)?\s*\(",
    r"""\bopen\s*\([^)]*,\s*(mode\s*=\s*)?[rbt]?['"][^'"]*[wax+][^'"]*['"]""",
    r"\bfs(\.promises)?\.open\s*\(",
    r"\.(write_text|write_bytes|mkdir|touch|unlink|rmdir|rename|symlink_to|hardlink_to|chmod)\s*\(",
    r"\bos\.(remove|unlink|rmdir|removedirs|rename|renames|replace|makedirs|mkdir|symlink|link|chmod|chown|"
    r"truncate|write|open|mkfifo|mknod)\b",
    r"\bshutil\.(copy\w*|move|rmtree|make_archive|unpack_archive|chown)\b",
]

# Names of the home folder, and literal paths outside the working folder: they stop on any added
# line, write call or not, because they can redirect a write that already exists.
OUTSIDE_PATH = [
    r"\b(homedir|expanduser)\s*\(",
    r"\bPath\.home\s*\(",
    r"\bprocess\.env\.(HOME|USERPROFILE|APPDATA|LOCALAPPDATA)\b",
    r"""\b(environ|getenv|env)\s*[\[(.]\s*['"]?(HOME|USERPROFILE|APPDATA|LOCALAPPDATA)\b""",
    r"[$%]\{?(HOME|USERPROFILE|APPDATA|LOCALAPPDATA)\b",
    r"""['"`]~(/|\\|['"`])""",
    r"""['"`]/(etc|usr|bin|sbin|lib|lib64|var|opt|root|home|Users|Library|System|Applications|private|"""
    r"""proc|sys|boot|srv|mnt|Volumes)\b""",
    r"""['"`][A-Za-z]:\\""",
]

# A write call that climbs out of its folder with `..`.
CLIMB_OUT = r"""['"`]\.\.([/\\]|['"`])"""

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

RISK_FAMILIES = (("network", NETWORK), ("command", COMMAND))

SLASH_COMMENT_EXTENSIONS = {
    ".js", ".cjs", ".mjs", ".jsx", ".ts", ".cts", ".mts", ".tsx",
    ".go", ".rs", ".java", ".kt", ".swift", ".php",
}
DASH_COMMENT_EXTENSIONS = {".lua"}
HASH_COMMENT_EXTENSIONS = {".py", ".pyw", ".rb", ".pl"} | (SHELL_EXTENSIONS - {".bat", ".cmd"})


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
    # Whole files added or deleted only: "new" or "deleted", the mode, and the full blob id.
    status: str = ""
    mode: str = ""
    blob: str = ""


def _header_path(rest):
    """Path of a `diff --git a/P b/P` header (no renames, so both sides are equal)."""
    if rest.startswith('"'):
        quoted = re.match(r'"((?:[^"\\]|\\.)*)"', rest).group(1)
        raw = codecs.escape_decode(quoted.encode("utf-8"))[0].decode("utf-8", "replace")
        return raw[2:]
    length = (len(rest) - 5) // 2
    return rest[2:2 + length]


# The `index` line of a whole file added or deleted, with full blob ids (`--full-index`). An
# abbreviated id is not accepted as proof that two files are identical.
FULL_INDEX = re.compile(r"index (?P<old>[0-9a-f]{40,64})\.\.(?P<new>[0-9a-f]{40,64})")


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
        elif line.startswith("deleted file mode "):
            current.status, current.mode = "deleted", line.rstrip().rsplit(" ", 1)[-1]
        elif current.status and (ids := FULL_INDEX.fullmatch(line.rstrip())):
            current.blob = ids["old"] if current.status == "deleted" else ids["new"]
        elif line.startswith(("new file mode ", "new mode ")) or re.match(r"index \S+ \d{6}$", line.rstrip()):
            # `index a..b <mode>` carries the mode of a file whose mode did not change.
            mode = line.rstrip().rsplit(" ", 1)[-1]
            current.executable = mode == "100755"
            current.symlink = mode == "120000"
            if line.startswith("new file mode "):
                current.status, current.mode = "new", mode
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


def _is_unchanged_move(change, deleted):
    """True when `change` is one of the `deleted` files at a new path: same content, mode and type."""
    if change.status != "new" or not change.blob or change.symlink:
        return False

    def file_type(path):
        ext = posixpath.splitext(posixpath.basename(path))[1].lower()
        return ext, _kind_of_file(dataclasses.replace(change, path=path))

    return any(
        (old.blob, old.mode) == (change.blob, change.mode) and file_type(old.path) == file_type(change.path)
        for old in deleted
    )


def _is_pure_comment(line, ext):
    """True when the whole line is a comment in the language of `ext` ('' for extensionless files)."""
    stripped = line.strip()
    if ext in SLASH_COMMENT_EXTENSIONS:
        if stripped.startswith("//"):
            return True
        if stripped.startswith("/*"):
            close = stripped.find("*/", 2)
            return close != -1 and not stripped[close + 2:].strip()
        return False
    if ext in DASH_COMMENT_EXTENSIONS:
        return stripped.startswith("--")
    if ext in HASH_COMMENT_EXTENSIONS or ext == "":
        return stripped.startswith("#") and not stripped.startswith("#!")
    return False


def _code_lines(change):
    """The added lines of `change` minus those that are only a comment."""
    name = posixpath.basename(change.path)
    ext = posixpath.splitext(name)[1].lower()
    return [line for line in change.added if not _is_pure_comment(line, ext)]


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


def _first_outside_write(lines):
    """The first added line that names a place outside the working folder, or climbs out of it."""
    for line in lines:
        if any(re.search(p, line) for p in OUTSIDE_PATH):
            return line.strip()[:160]
        if re.search(CLIMB_OUT, line) and any(re.search(p, line) for p in WRITE_CALL):
            return line.strip()[:160]
    return None


def decide(diff, conflicts, ci):
    reasons = [Reason("conflict", path) for path in conflicts]
    changes = parse_diff(diff)
    if diff.strip() and not changes:
        reasons.append(Reason("unreadable", detail=diff.strip().splitlines()[0][:160]))
    deleted = [change for change in changes if change.status == "deleted"]
    for change in changes:
        if not change.path.startswith(MIRROR_DIRS):
            reasons.append(Reason("outside", change.path))
            continue
        if _is_unchanged_move(change, deleted):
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
        code = _code_lines(change)
        for kind, patterns in RISK_FAMILIES:
            line = _first_match(patterns, code)
            if line is not None:
                reasons.append(Reason(kind, change.path, line))
        line = _first_outside_write(code)
        if line is not None:
            reasons.append(Reason("write", change.path, line))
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
    "write": "écriture hors du dossier de travail ajoutée dans `{path}` : `{detail}`",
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
