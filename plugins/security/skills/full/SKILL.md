---
name: full
description: "Full security audit of a repository: a map of the whole repository, then Cloudflare's base audit (one reviewer for each unit of files, second check, cross-unit pass, dependency check), with --deep for its advanced passes. States the agents and the time and asks before it starts; writes the report outside the audited repository."
argument-hint: "[--deep] [--out <dir>] [--scope <path>] [--exclude <path>]"
disable-model-invocation: true
---

# /security:full

You drive the full audit of Cloudflare's security-audit skill on the user's repository. The procedure and the scripts are Cloudflare's: they sit in the `cloudflare/` directory beside this file. This file says which of their steps to run, what to ask first, where to write, and how to report.

`FULL_DIR` is the directory that holds this file. The checkout is the repository of the session, or the path the user names.

## Arguments

- `--deep`: also run Cloudflare's advanced passes (lifecycle pass, entry-point pass, dependency parsers, history lens, variant search, chain step). Pass it to `plan-full.cjs`, never to `advise.cjs`: there, `--request deep` means the six-phase audit, which this command does not offer.
- `--out <dir>`: another output directory. Default: `~/security-audits/<repo name>/<YYYY-MM-DD>-full`.
- `--scope <path>`, `--exclude <path>`: audit a part of the repository. Give the same options to `plan-units.cjs` later.

Ask about any other argument before you start.

## 1. Where the code comes from

When the checkout is not the user's own code (a clone of a third-party project, a dependency, a download), tell the user that the audit reads code that may be hostile, with agents that can run commands as the user, and recommend Cloudflare's container kit: `upstream/cloudflare/containers/README.md` in https://github.com/Juuu2pomme/security-skills. Continue when the user chooses to.

## 2. Plan and estimate, before any agent

```bash
node "$FULL_DIR/scripts/plan-full.cjs" --repo <checkout> [--deep] [--out <dir>] [--scope <path>]...
```

It runs Cloudflare's `advise.cjs`, keeps the steps of the base audit (and the advanced passes with `--deep`), and prints the output directory, the steps in order with their agents and hours, the passes left out, Cloudflare's warnings, and the questions to ask.

- Exit 11: git tracks symbolic links in the checkout. Show the user the list it printed, ask whether to follow them, and run it again with `--accept-symlinks` or `--skip-symlinks`. Give the same flag to `plan-units.cjs` and `scan-deps.cjs` later.
- Exit 2: show the error. An output directory inside the checkout is refused: ask for another `--out`.

Show the user, in French: the output directory, each step with its agents and hours, the passes left out and that `--deep` adds them, the warnings (the container warning once, with the kit of step 1), and every question under `Ask the user`. The first question asks whether to start the agents: it is the user's go or no-go. The others are Cloudflare's: sending the names and versions of the public dependencies to OSV, fetching dependency sources, context repositories, a second unit pass, a threat model draft. Wait for the answers. When the user declines to start, stop: write nothing.

## 3. Pinned copy of Cloudflare's skill

```bash
OUT="<the output directory that plan-full.cjs printed>"
mkdir -p "$OUT"
cp -RL "$FULL_DIR/cloudflare" "$OUT/skill"
SKILL_DIR="$OUT/skill"
```

Use `$SKILL_DIR` for every later command, so that every step runs one version of the scripts (`UNIT-REVIEW.md`, `Quick start`, step 1).

## 4. Run the steps

Be the driver that `$SKILL_DIR/UNIT-REVIEW.md` describes in `In an agent session`, from its step 1: its step 0 (advise) is step 2 of this file. Read each section below when you reach its step, not before.

Run the steps that `plan-full.cjs` listed, in its order, and no other. The scripts print `next:` hints: follow one only when its step is in the plan. Never run a pass under `Left out`.

| Step of the plan | Section of `UNIT-REVIEW.md` |
|---|---|
| repository map | none: `Repository map` below, before the plan of the units |
| unit review + second check | `Steps` 1 to 3, `Failures`, then `Second check` with `--check-severity low`. Give `plan-units.cjs` `--instructions "$OUT/map/unit-instructions.md"` |
| cross-unit pass, round 1 and round 2 | `Cross-unit pass`, then `Second check of new findings`. Give the `cross-unit.cjs` command that writes the prompts of round 1 and of round 2 `--instructions "$OUT/map/cross-unit-instructions.md"`, and no other `cross-unit.cjs` command: there, `--instructions` would replace the instructions of another pass |
| dependency check | `Dependency check` |
| lifecycle pass, entry-point pass, dependency parsers, history lens, variant search (`--deep`) | their sections, each followed by the second check of its new findings |
| chain step (`--deep`) | `Chain step` |

- **Agents.** Start them as `UNIT-REVIEW.md` (`In an agent session`, step 2) and `DELEGATION.md` (`Notes for each harness`) say for your harness: read-only reviewers, the model of the session, effort high. In Claude Code, the `general-purpose` agent type with an explicit model. In Codex, `delegate/run-agents.cjs --harness codex`.
- **Repository map.** Our step, before the plan of the units: one agent reads the whole repository and maps the identities the code acts with and their rights, the tools a model can call, the places where text is written then read by a prompt, the outputs, and the chains across files. The unit packets and the cross-unit prompts point to the map, so that a chain whose parts sit in several units is seen.
  1. `node "$FULL_DIR/scripts/repo-map.cjs" prompt --repo <checkout> --out "$OUT/map" --skill "$SKILL_DIR"`, with the `--scope` and `--exclude` options of the plan.
  2. Start one read-only agent, as for a unit, with the prompt `$OUT/map/prompt/map.md` (data marker `=== MAP DATA ===`). Save its reply in `$OUT/map/replies/map.txt`. With `delegate/run-agents.cjs`: `--packets "$OUT/map/prompt" --replies "$OUT/map/replies" --marker "=== MAP DATA ==="`.
  3. `node "$FULL_DIR/scripts/repo-map.cjs" accept --reply "$OUT/map/replies/map.txt" --out "$OUT/map" --skill "$SKILL_DIR"` writes `$OUT/map/REPO-MAP.md` and the two instruction files. Exit 3: the reply holds no map; run the agent again once; when it fails again, plan the units and run the cross-unit pass without `--instructions`, and name the missing map as a gap in the report.
  4. The reviewers read `REPO-MAP.md` outside the checkout. With `delegate/run-agents.cjs`, give the unit review and the cross-unit pass `--read "$OUT/map"`.
- **OSV.** Give `scan-deps.cjs` `--advisories --yes` only when the user agreed to send the package names. Without that answer, run it without `--advisories` and name the missing vulnerability check in the report. Fetch dependency sources only when the user agreed.
- **Second unit pass.** Only when the user said yes (`Second unit pass`).

## 5. Final report

```bash
node "$SKILL_DIR/unit-review/final-report.cjs" --out "$OUT" --repo <checkout>
```

It writes `$OUT/FINAL-REPORT.md` and `$OUT/final.json`, in English. Exit 3 means the report names gaps. In a base audit, the gap `The variant search did not run` comes from the passes left out, not from a failure: say so, and that `--deep` runs it.

Then write `$OUT/RAPPORT.md`, in French unless the user asked for another language: the same report, translated from `final.json` and `FINAL-REPORT.md`, in the same order (findings by severity with file, line, attacker, impact and fix; primitives; facts for the owners; refuted and not security, one line each; gaps), with a header that gives the repository, the commit, the date, the mode (base or deep), the passes left out, the path of the repository map, the model, and the rubrics left out or cut, unit by unit (`lenses.rubrics_left_out` in `final.json`, the line `Rubrics left out or cut` of `FINAL-REPORT.md`): they are blind spots of the audit, so name each unit and each rubric. Translate only: add no finding, drop none, change no severity or verdict. Never copy a secret value: the file and the line are enough.

## 6. Tell the user

In French: the absolute paths of `RAPPORT.md` and `FINAL-REPORT.md`, the count of findings by severity, the most severe findings in one line each, and the gaps.

## Rules

- Write nothing in the audited checkout: every file goes to `$OUT`. Commit nothing.
- Run no command against a deployed system.
- Give `--yes` to a script that sends data over the network only after the user's agreement for that data.
