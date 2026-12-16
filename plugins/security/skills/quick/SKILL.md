---
name: quick
description: Quick security audit of a repository in about five minutes, by a single agent that sees the whole codebase. Runs the stack's dependency audit, plus gitleaks and Semgrep when installed, verifies critical and high findings lightly, and writes a report in French outside the audited repository. Use when the user wants a fast security check of their app, asks "is my app safe?", or wants an audit before shipping.
---

# Quick security audit

One agent, the whole repository, about five minutes. No subagents, no Docker, no tool the user must install. The report goes outside the repository.

## Inputs

- **Repository**: the git root of the current directory, unless the user names another path.
- **Output directory**: `~/security-audits/<repo>/<YYYY-MM-DD>-quick` by default, where `<repo>` is the name of the repository's root folder and the date is today's. If that directory exists, append `-2`, `-3` and so on. The user may choose another directory (in words, or with `--out <dir>`). Refuse any directory inside the audited repository, and offer the default instead: a list of open flaws must never be committed.
- **Language**: the report is in French unless the user asks for another language.

## Step 0: safety

- Read the code; never run it. Do not install dependencies, run the project's scripts, tests or build, or start its servers. The only commands you run are listed in step 2, plus read-only `git` and file reads.
- If the code was not written by the user or their team (a repository cloned from someone else, a student's project handed in, a client's code, a package), warn the user before reading further: hostile code can carry instructions aimed at an agent that has a shell. Suggest running the audit inside Cloudflare's container kit, kept in this project at <https://github.com/Juuu2pomme/security-skills/tree/main/upstream/cloudflare/containers>, and continue only once the user agrees.
- Never run anything against a production server, database or service without the user's explicit agreement (see the deployment question in the checklist).

## Step 1: map the repository

1. Record the commit (`git rev-parse --short HEAD`), the branch, and whether the working tree has uncommitted changes.
2. List the tracked files (`git ls-files`). Read the manifests and lockfiles, the framework and hosting config, the database schema and migrations, CI workflows.
3. List the entry points: routes, API handlers, Server Actions, webhooks, scheduled jobs, queue consumers, and every call to a model.
4. Call the Skill tool with "element-security:checklist". Pick the sheets by stack as it says and read them. Keep its severity scale and finding fields for the rest of this audit.

On a large repository (more than about 2,000 tracked files), favour entry points, auth, data access, payments, secrets and model calls, and list in the report what you did not read.

## Step 2: run the tools

Make a scratch directory with `mktemp -d`, write raw tool output there, never in the output directory, and delete it at the end: raw output can contain secret values. Run the tools while you read the code.

**Dependency audit, always.** For each lockfile, run the stack's own audit if its tool is present (`command -v`). These commands send package names and versions to the registry or to OSV; say so in the report.

| Lockfile | Command |
|---|---|
| `package-lock.json`, `npm-shrinkwrap.json` | `npm audit --package-lock-only --json` |
| `pnpm-lock.yaml` | `pnpm audit --json` |
| `yarn.lock` | Yarn 1: `yarn audit --json`; Yarn 2 and later: `yarn npm audit --all --recursive --json` |
| `bun.lock` | `bun audit --json` |
| `composer.lock` | `composer audit --format=json` |
| `requirements*.txt`, `poetry.lock`, `uv.lock`, `Pipfile.lock` | `pip-audit` if installed |
| `go.sum` | `govulncheck -json ./...` if installed |
| `Cargo.lock` | `cargo audit --json` if installed |
| `Gemfile.lock` | `bundle-audit check --update` if installed |
| any of the above | `osv-scanner scan source -r . --format json` if installed, as a fallback |

A non-zero exit code from an audit command usually means "vulnerabilities found", not failure: read the output. When no tool is available for a lockfile, write it in the report with the tool that would cover it. Never install a tool.

**Optional scanners.** Run each only if it is installed; the report says which ones were missing.

- gitleaks, which also scans git history: `gitleaks git --redact --no-banner --report-format json --report-path "$SCRATCH/gitleaks.json" .` (versions before 8.19: `gitleaks detect --source . --redact --no-banner --report-format json --report-path "$SCRATCH/gitleaks.json"`).
- Semgrep: `semgrep scan --config p/default --metrics=off --quiet --json --output "$SCRATCH/semgrep.json"`. It downloads its rules; if it cannot, note it.

Scanner hits are leads, not findings. Confirm each in the code before reporting it, and count the ones you dismissed.

## Step 3: review the code

Walk each entry point with the checklist sheets: who can call it, which check enforces that, what data it reads or changes. Follow the data, not the file order: an AI chain or a missing ownership check often spans several files. Note each candidate finding with its file and line.

## Step 4: light verification of critical and high findings

For every candidate rated critique or haute:

1. **Restate it**: root cause, trigger (the exact request or input), concrete impact, and the attacker level needed (anonymous visitor, any signed-up user, user of another tenant, admin, someone with access to the infrastructure). If you cannot restate it clearly, it is not ready to report.
2. **Trace the data** from the entry point to the dangerous action along the real path: middleware, route guards, validation, ORM scopes, RLS policies, framework defaults, configuration. Name each protection on the way and say whether it stops the attack, with its file and line.

Then give the light verdict:

- `vrai positif` : the path is open from the entry point to the action.
- `faux positif` : a protection on the real path stops it. Move the finding to the "Écartées" section with that protection's file and line.
- `à confirmer` : the answer depends on something the repository does not show, usually the deployment fact. Keep the finding at its severity and say what is missing.

Shortcuts that are not allowed: reporting a pattern because it looks dangerous without tracing it; assuming a protection exists without reading it; concluding from similar code elsewhere; rating a finding critical because its class sounds serious.

Findings rated moyenne or basse are not verified: their verdict is `non vérifiée`.

## Step 5: the deployment fact

Give every finding its deployment fact, as the checklist's deployment question sheet says. Do not run anything against production yourself; leave the fact as an open question unless the user agrees to a read-only check.

## Step 6: write the report

1. Create the output directory (`mkdir -p`, then `chmod 700`).
2. Write `RAPPORT.md` there, following [the report template](report-template.md).
3. Check the report holds no secret value: file, line, variable name and kind of secret only.
4. Delete the scratch directory.
5. Tell the user the full path of the report, the number of findings by severity, and the two or three fixes to make first. No secret value in the chat either.
