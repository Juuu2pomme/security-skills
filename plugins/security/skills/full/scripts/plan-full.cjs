#!/usr/bin/env node
"use strict";

/**
 * The plan of /security:full: the steps of the audit, the estimate, the questions to ask before the start, and the
 * output directory. It runs Cloudflare's advise.cjs (through the `.cloudflare` link of this skill) and keeps the base
 * audit, or, with --deep, the base audit and the advanced passes. It adds our steps: the repository map first
 * (repo-map.cjs), the chain search last (chain-search.cjs). The second check of each step is ours (second-check.cjs):
 * the findings of medium and above go to the verification method, 5 in one agent (second-check.cjs BATCH), the low
 * ones to Cloudflare's checker, 10 in one agent. The estimate counts the check agents of the unit review with the first
 * size, and states both.
 * It reads the repository only and starts no agent.
 *
 * Usage:
 *   node plan-full.cjs --repo <dir> [--deep] [--out <dir>] [--scope <path> ...] [--exclude <path> ...] [--json]
 *                      [--accept-symlinks | --skip-symlinks]
 *
 *   --repo <dir>       the checkout to audit
 *   --deep             add Cloudflare's advanced passes (lifecycle, entry points, dependency parsers, history lens,
 *                      variant search, chain step). Not advise.cjs `--request deep`, which is the six-phase audit
 *   --out <dir>        the output directory. Default: ~/security-audits/<repo name>/<YYYY-MM-DD>-full, with -2, -3...
 *                      when that directory exists. Never inside the audited repository
 *   --scope, --exclude, --accept-symlinks, --skip-symlinks
 *                      passed to advise.cjs as they are
 *   --json             print the plan as JSON
 *
 * Exit status: 0 done. 11 the repository has tracked symbolic links and the user has not chosen --accept-symlinks or
 * --skip-symlinks (advise.cjs prints them). 2 usage error, or an output directory inside the repository.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const CLOUDFLARE = path.join(__dirname, "..", ".cloudflare");
const ADVISE = path.join(CLOUDFLARE, "advise.cjs");
const { COST } = require(ADVISE);
const { LIMITS: MERGE_LIMITS } = require(path.join(CLOUDFLARE, "unit-review", "merge-units.cjs"));
const SECOND_CHECK = require("./second-check.cjs");
const { readOptions, usage } = require("./common.cjs");
const EXIT_SYMLINKS = 11;

// The names of the steps of advise.cjs that this script reads, in one place: the unit review, whose agents it counts
// again, and the passes that /security:full runs only with --deep. Every other step of advise.cjs is the base audit,
// so that a step that a new upstream version adds is run by default.
const CLOUDFLARE_STEPS = Object.freeze({
  unitReview: "unit review + second check",
  advanced: Object.freeze(["lifecycle pass", "entry-point pass", "dependency parsers", "history lens", "variant search", "chain step"]),
});
const ADVANCED_STEPS = new Set(CLOUDFLARE_STEPS.advanced);
// The questions of advise.cjs that belong to an advanced pass.
const ADVANCED_QUESTIONS = [/^May the dependency-parser step/];
// The first question of advise.cjs, which we write again with the totals of the steps that we keep.
const START_QUESTION = /^May I start about \d+ agent processes/;
/** Minutes as hours, to one decimal, as advise.cjs gives them. */
const hoursOf = (minutes) => Math.round((minutes / 60) * 10) / 10;

// Our step before the unit review (scripts/repo-map.cjs): one agent maps the whole repository, and the unit packets
// and the cross-unit prompts point to its map.
const MAP_STEP = Object.freeze({ step: "repository map", doc: "scripts/repo-map.cjs", agents: 1, hours: hoursOf(COST.agentMinutes), pass: "base",
  why: "one agent reads the whole repository before it is divided into units: the identities the code acts with and their rights, the tools an LLM can call, the places where text is written then read by a prompt, and the outputs. Each unit reviewer and the cross-unit pass get the map, so that a chain whose parts sit in several units is seen" });

// Our second check (scripts/second-check.cjs): the findings of medium and above go to the verification method in
// batches, the low ones to Cloudflare's checker. The estimate states both batch sizes.
const VERIFY = Object.freeze({ method: "element-security:verify-finding", from: SECOND_CHECK.METHOD_FLOOR, batch: SECOND_CHECK.BATCH, low: "Cloudflare's checker", low_batch: MERGE_LIMITS.checkFindings });
const CHECK_TEXT = `then the second check of its new findings: ${VERIFY.from} and above by the verification method, 1 agent for each ${VERIFY.batch}; low by ${VERIFY.low}, 1 agent for each ${VERIFY.low_batch}; none without a new finding (${COST.checkAgents} counted)`;
// Our chain search (scripts/chain-search.cjs), the last step of the base audit, after every second check.
const CHAIN_STEP = Object.freeze({ step: "chain search", doc: "scripts/chain-search.cjs", agents: 1, hours: hoursOf(COST.agentMinutes), pass: "base", check: CHECK_TEXT,
  why: "after the second checks, one agent looks for attacks that join two or more weaknesses: the confirmed findings, the primitives, the findings that a check refuted or found not to be security (a weakness that a control stops in one place can be a link of another attack), the chains that the checkers proposed, and the chains of the repository map. Then the final report" });

function parseArgs(argv) {
  const opts = { repo: null, deep: false, out: null, json: false, help: false, pass: [] };
  const flags = ["--deep", "--json", "--accept-symlinks", "--skip-symlinks"];
  const help = readOptions(argv, 0, { flags, values: ["--repo", "--out", "--scope", "--exclude"] }, (arg, value) => {
    if (arg === "--deep" || arg === "--json") opts[arg.slice(2)] = true;
    else if (arg === "--repo" || arg === "--out") opts[arg.slice(2)] = path.resolve(value);
    else if (value === true) opts.pass.push(arg);
    else opts.pass.push(arg, value);
  });
  if (help) return { ...opts, help: true };
  if (!opts.repo) throw new Error("--repo is required");
  return opts;
}

/** The advice of Cloudflare's advise.cjs, as JSON, or its exit status when it stops. */
function runAdvise(opts) {
  const r = spawnSync(process.execPath, [ADVISE, "--repo", opts.repo, "--json", ...opts.pass], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return { status: r.status === null ? 2 : r.status, stderr: r.stderr };
  return { status: 0, advice: JSON.parse(r.stdout), stderr: r.stderr };
}

/** The total agents and hours of the steps, with the formula of advise.cjs (COST): 1 check agent after each pass. */
function totals(steps) {
  const agents = steps.reduce((n, s) => n + (typeof s.agents === "number" ? s.agents : 0) + (s.check ? COST.checkAgents : 0), 0);
  return { agents, hours: hoursOf(COST.fixedMinutes + (COST.agentMinutes * agents) / COST.parallel) };
}

/** The real path of a path that may not exist yet: the real path of its deepest existing parent, and the rest. */
function realPath(p) {
  const rest = [];
  let dir = path.resolve(p);
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) { rest.unshift(path.basename(dir)); dir = path.dirname(dir); }
  return path.join(fs.realpathSync(dir), ...rest);
}

function inside(child, parent) {
  const rel = path.relative(realPath(parent), realPath(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function localDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** --out, or ~/security-audits/<repo name>/<date>-full, with -2, -3... when a run of the day already has it. */
function outputDir(opts) {
  if (opts.out) return opts.out;
  const base = path.join(os.homedir(), "security-audits", path.basename(realPath(opts.repo)), `${localDate()}-full`);
  let out = base;
  for (let n = 2; fs.existsSync(out); n += 1) out = `${base}-${n}`;
  return out;
}

function plan(opts) {
  const out = outputDir(opts);
  if (inside(out, opts.repo)) throw new Error(`the output directory ${out} is inside the audited repository: choose another one with --out`);
  const run = runAdvise(opts);
  if (run.status !== 0) return run;
  const a = run.advice;
  const steps = a.steps.filter((s) => opts.deep || !ADVANCED_STEPS.has(s.step)).map((s) => ({ ...s, pass: ADVANCED_STEPS.has(s.step) ? "deep" : "base" }));
  const leftOut = a.steps.filter((s) => !steps.some((k) => k.step === s.step)).map((s) => s.step);
  for (const s of steps) {
    if (s.check) s.check = CHECK_TEXT;
    // Cloudflare counts the check agents of the unit review in its agents: 1 for each 10 expected findings.
    if (s.step === CLOUDFLARE_STEPS.unitReview && typeof s.agents === "number") {
      s.agents = a.units + Math.max(1, Math.ceil((a.units * COST.findingsPerUnit) / VERIFY.batch));
      s.second_check = `the second check is 1 agent for each ${VERIFY.batch} expected findings (${COST.findingsPerUnit} for each unit), as if all were ${VERIFY.from} or above`;
    }
  }
  steps.unshift({ ...MAP_STEP });
  steps.push({ ...CHAIN_STEP });
  const { agents, hours } = totals(steps);
  const questions = a.questions.filter((q) => !START_QUESTION.test(q) && (opts.deep || !ADVANCED_QUESTIONS.some((re) => re.test(q))));
  questions.unshift(`May I start about ${agents} agent processes, ${COST.parallel} at a time, for about ${hours} hours at effort medium (high takes longer)? This counts ${VERIFY.batch} findings of ${VERIFY.from} severity and above in each agent of the second check.`);
  return { status: 0, stderr: run.stderr, plan: { repo: a.repo, out, mode: opts.deep ? "deep" : "base", units: a.units, files: a.files, agents, hours, second_check: { ...VERIFY }, steps, left_out: leftOut, questions, warnings: a.warnings, symlinks: a.symlinks, accept_symlinks: a.accept_symlinks, skip_symlinks: a.skip_symlinks, threat_model: a.threat_model } };
}

function render(p) {
  const lines = [`plan-full: ${p.mode} audit, ${p.units} units, ${p.files} files. Threat model: ${p.threat_model || "no"}.`, `Output directory: ${p.out}`];
  for (const w of p.warnings) lines.push(`Warning: ${w}`);
  const v = p.second_check;
  lines.push(`Second check: ${v.from} and above by ${v.method}, ${v.batch} findings per agent; low by ${v.low}, ${v.low_batch} per agent.`);
  lines.push("", "Run, in this order:");
  const flag = p.accept_symlinks ? "--accept-symlinks" : p.skip_symlinks ? "--skip-symlinks" : null;
  if (flag && p.symlinks.length) lines.push(`  Give ${flag} to unit-review/plan-units.cjs and deps/scan-deps.cjs: the user answered the question on the ${p.symlinks.length} symbolic links.`);
  p.steps.forEach((s, i) => lines.push(`  ${i + 1}. ${s.step} (${s.doc}): ${typeof s.agents === "number" ? `${s.agents} agent${s.agents === 1 ? "" : "s"}` : s.agents}${s.hours ? `, about ${s.hours} h` : ""}${s.second_check ? `; ${s.second_check}` : ""}${s.check ? `; ${s.check}` : ""}. Why: ${s.why}.`));
  if (p.left_out.length) lines.push("", `Left out (add --deep): ${p.left_out.join(", ")}.`);
  lines.push("", "Ask the user:", ...p.questions.map((q) => `  - ${q}`));
  return `${lines.join("\n")}\n`;
}

function main(argv) {
  let opts;
  try { opts = parseArgs(argv); } catch (error) { process.stderr.write(`plan-full: ${error.message}\n`); return 2; }
  if (opts.help) { process.stdout.write(usage(__filename)); return 0; }
  let result;
  try { result = plan(opts); } catch (error) { process.stderr.write(`plan-full: ${error.message}\n`); return 2; }
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) return result.status;
  process.stdout.write(opts.json ? `${JSON.stringify(result.plan, null, 2)}\n` : render(result.plan));
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { ADVANCED_STEPS, VERIFY, parseArgs };
