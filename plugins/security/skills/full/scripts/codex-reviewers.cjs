#!/usr/bin/env node
"use strict";

/**
 * Starts the reviewers of /security:full under Codex: Cloudflare's delegate/run-agents.cjs with --harness codex, so
 * that each reviewer is a `codex exec` in its read-only sandbox (no write, no network). It adds two locks to
 * Cloudflare's procedure:
 *
 * - `run` starts no reviewer before a self-test of the same launcher and model passed in this audit directory.
 * - Inside the sandbox of a Codex session (CODEX_SANDBOX or CODEX_SANDBOX_NETWORK_DISABLED set), a nested
 *   `codex exec` cannot start (DELEGATION.md of Cloudflare, `Notes for each harness`): it stops before any agent and
 *   says how to go on, instead of failing in the self-test.
 *
 * It never passes --write: a reviewer of a unit, a check, or a pass only reads.
 *
 * Usage:
 *   node codex-reviewers.cjs self-test --out <audit dir> --repo <dir> --model <id> [--launcher <cmd>] [--skill <dir>] [--yes]
 *   node codex-reviewers.cjs run --out <audit dir> --packets <dir> --replies <dir> --marker <line> --repo <dir>
 *        --model <id> [--launcher <cmd>] [--skill <dir>] [--read <dir>]... [--only <name>]... [--parallel <n>]
 *        [--timeout <s>] [--retries <n>] [--yes]
 *
 *   --out       the audit directory: the self-test writes in <out>/codex-self-test, and records its pass there
 *   --launcher  the command that starts Codex (default `codex`), for example "codex --profile audit"
 *   --skill     Cloudflare's skill directory, the pinned copy of the run (default: the `.cloudflare` link of this skill)
 *   the other options go to run-agents.cjs unchanged
 *
 * Exit status: the one of run-agents.cjs (0 done, 3 prompts without a reply, 4 not approved: give --yes after the
 * user approves, 5 the self-test failed), and 5 when `run` finds no passed self-test, 6 inside the sandbox of a Codex
 * session, 2 usage error.
 */

const childProcess = require("child_process");
const fs = require("fs");
const path = require("path");

const EXIT = Object.freeze({ usage: 2, noSelfTest: 5, sandboxed: 6 });
const SINGLE = ["--out", "--packets", "--replies", "--marker", "--repo", "--model", "--launcher", "--skill", "--parallel", "--timeout", "--retries"];
const REPEATED = ["--read", "--only"];
const PATHS = ["out", "packets", "replies", "repo", "skill", "read"];
const NEED = { "self-test": ["out", "repo", "model"], run: ["out", "packets", "replies", "marker", "repo", "model"] };

function parseArgs(argv) {
  const opts = { command: argv[0], read: [], only: [], yes: false, help: false };
  if (["--help", "-h", undefined].includes(opts.command)) return { ...opts, help: true };
  if (!NEED[opts.command]) throw new Error(`unknown command ${opts.command}: self-test or run`);
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return { ...opts, help: true };
    if (arg === "--yes") { opts.yes = true; continue; }
    if (![...SINGLE, ...REPEATED].includes(arg)) throw new Error(`unknown argument ${arg}`);
    if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
    const key = arg.slice(2);
    const value = PATHS.includes(key) ? path.resolve(argv[i + 1]) : argv[i + 1];
    if (REPEATED.includes(arg)) opts[key].push(value); else opts[key] = value;
    i += 1;
  }
  for (const key of NEED[opts.command]) if (!opts[key]) throw new Error(`--${key} is required`);
  opts.launcher = opts.launcher || "codex";
  opts.skill = opts.skill || path.join(__dirname, "..", ".cloudflare");
  return opts;
}

const selfTestDir = (opts) => path.join(opts.out, "codex-self-test");
const passFile = (opts) => path.join(selfTestDir(opts), "passed.json");

function insideCodexSandbox() {
  return Boolean(process.env.CODEX_SANDBOX || process.env.CODEX_SANDBOX_NETWORK_DISABLED);
}

const SANDBOXED = [
  "codex-reviewers: this command runs inside the sandbox of your Codex session, where a nested `codex exec` cannot start",
  "(no network, read-only state directory). No agent was started.",
  "Run this same command again outside the sandbox: Codex asks the user to approve that one command (escalated permissions).",
  "Do not move the whole session to --sandbox danger-full-access, except inside a disposable container or VM, as Cloudflare says.",
  "Each reviewer still runs in the read-only sandbox of `codex exec`.",
].join("\n");

/** Cloudflare's run-agents.cjs in Codex mode, its output passed through; returns its exit status. */
function runAgents(opts, args) {
  const script = path.join(opts.skill, "delegate", "run-agents.cjs");
  if (!fs.existsSync(script)) throw new Error(`Cloudflare's launcher is not in ${script}: give --skill the copy of Cloudflare's skill`);
  const r = childProcess.spawnSync(process.execPath, [script, "--harness", "codex", "--launcher", opts.launcher, "--model", opts.model,
    "--repo", opts.repo, ...args, ...(opts.yes ? ["--yes"] : [])], { stdio: "inherit" });
  return r.status === null ? 1 : r.status;
}

function selfTest(opts) {
  fs.rmSync(passFile(opts), { force: true });
  const status = runAgents(opts, ["--self-test", "--replies", selfTestDir(opts)]);
  if (status === 0) {
    fs.writeFileSync(passFile(opts), `${JSON.stringify({ launcher: opts.launcher, model: opts.model, at: new Date().toISOString() }, null, 2)}\n`);
  }
  return status;
}

function run(opts) {
  let passed = null;
  try { passed = JSON.parse(fs.readFileSync(passFile(opts), "utf8")); } catch { passed = null; }
  if (!passed || passed.launcher !== opts.launcher || passed.model !== opts.model) {
    const seen = passed ? ` (the last pass was for launcher "${passed.launcher}" and model ${passed.model})` : "";
    process.stderr.write(`codex-reviewers: no passed self-test for launcher "${opts.launcher}" and model ${opts.model} in ${selfTestDir(opts)}${seen}. `
      + "Run the self-test first; start no reviewer while it fails.\n");
    return EXIT.noSelfTest;
  }
  const args = ["--packets", opts.packets, "--replies", opts.replies, "--marker", opts.marker];
  for (const key of ["parallel", "timeout", "retries"]) if (opts[key]) args.push(`--${key}`, opts[key]);
  for (const dir of opts.read) args.push("--read", dir);
  for (const name of opts.only) args.push("--only", name);
  return runAgents(opts, args);
}

function main(argv) {
  let opts;
  try { opts = parseArgs(argv); } catch (error) { process.stderr.write(`codex-reviewers: ${error.message}\n`); return EXIT.usage; }
  if (opts.help) { process.stdout.write(fs.readFileSync(__filename, "utf8").split("*/")[0].replace(/^[\s\S]*?\/\*\*/, "").replace(/^ \* ?/gm, "")); return 0; }
  if (insideCodexSandbox()) { process.stderr.write(`${SANDBOXED}\n`); return EXIT.sandboxed; }
  try {
    return opts.command === "self-test" ? selfTest(opts) : run(opts);
  } catch (error) {
    process.stderr.write(`codex-reviewers: ${error.message}\n`);
    return EXIT.usage;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { parseArgs };
