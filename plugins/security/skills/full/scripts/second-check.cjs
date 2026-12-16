#!/usr/bin/env node
"use strict";

/**
 * The second check of /security:full. Each finding of medium severity and above goes to a new agent that did not find
 * it, with the verification method of element-security:verify-finding, in batches. Each low finding keeps Cloudflare's
 * second check (unit-review/verify.md). The verdicts go back into Cloudflare's merge, which puts them on the findings.
 *
 * Usage:
 *   node second-check.cjs prompts --findings <file> --out <dir> [--report <findings.json>] [--repo <dir>]
 *                                 [--skill <dir>] [--method <dir>] [--batch <n>]
 *   node second-check.cjs accept --check <dir> --replies <dir> --out <dir>
 *
 *   prompts     writes one prompt for each batch of findings of medium and above (v001.md, ...: the method) and for
 *               each group of 10 low findings (l001.md, ...: Cloudflare's checker), and batches.json. Each prompt has
 *               the data line `=== FINDINGS TO CHECK ===`. Give each prompt to one read-only agent.
 *   accept      reads the replies (v001.json, l001.json, ... or .txt, .md, or the event stream of a harness), turns the
 *               verdicts of the method into rows of Cloudflare's checker, and writes them to --out as check-001.json,
 *               ..., in the groups of Cloudflare's merge, so that the merge that wrote --findings, run again with
 *               `--verdicts <out> --check-severity low`, puts each verdict on its finding. It also writes
 *               verify-verdicts.json in --check: the whole verdict of the method for each finding (its production
 *               fact, its path) and the chains that the checkers found, for the chain search and the report.
 *   --findings  the findings to check: report/findings.json of merge-units.cjs, or a cross-unit.json of a pass.
 *               Only the findings without a verdict are checked, as in Cloudflare's merge
 *   --report    the findings.json of the unit review, for the scope and the threat model (default: --findings)
 *   --repo      the checkout: a prompt gives the threat model file of the plan
 *   --skill     Cloudflare's skill directory, the pinned copy of the run (default: the `.cloudflare` link of this skill)
 *   --method    the directory of the element-security:verify-finding skill (default: found beside this skill)
 *   --batch     findings in one prompt of the method (default BATCH)
 *
 * Exit status: 0 done. 3 (accept) at least one prompt has no usable reply: the other verdicts are written, and its
 * findings stay without a verdict until its agent runs again. 2 usage or file error.
 * The script reads files only. It runs no agent and no command.
 */

const fs = require("fs");
const path = require("path");

// Findings of the method in one prompt: the method traces each one along its path, so a prompt holds fewer of them
// than a prompt of Cloudflare's checker (10).
const BATCH = 5;
// The lowest severity that goes to the method.
const METHOD_FLOOR = "medium";
const EXIT_MISSING = 3;
const TEXT = 1200;

const CHECKERS = { method: "verify-finding", cloudflare: "cloudflare" };

function parseArgs(argv) {
  const opts = { command: argv[0], findings: null, report: null, out: null, repo: null, skill: null, method: null, check: null, replies: null, batch: BATCH, help: false };
  if (["--help", "-h", undefined].includes(opts.command)) return { ...opts, help: true };
  if (!["prompts", "accept"].includes(opts.command)) throw new Error(`unknown command ${opts.command}: prompts or accept`);
  const keys = { "--findings": "findings", "--report": "report", "--out": "out", "--repo": "repo", "--skill": "skill", "--method": "method", "--check": "check", "--replies": "replies", "--batch": "batch" };
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return { ...opts, help: true };
    const key = keys[arg];
    if (!key) throw new Error(`unknown argument ${arg}`);
    if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
    opts[key] = key === "batch" ? Number(argv[i + 1]) : path.resolve(argv[i + 1]);
    i += 1;
  }
  if (!Number.isInteger(opts.batch) || opts.batch < 1) throw new Error("--batch: a positive whole number");
  const need = opts.command === "prompts" ? ["findings", "out"] : ["check", "replies", "out"];
  for (const k of need) if (!opts[k]) throw new Error(`--${k} is required`);
  opts.skill = opts.skill || path.join(__dirname, "..", ".cloudflare");
  opts.report = opts.report || opts.findings;
  return opts;
}

const readJson = (file, what) => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (error) { throw new Error(`cannot read the ${what} ${file} (${error.code || error.message})`); }
};
const cloudflare = (skill, file) => require(path.join(skill, file));

/** The directory of the verification method: --method, or where an install puts it beside this skill. */
function methodDir(opts) {
  const candidates = opts.method ? [opts.method] : [
    path.join(__dirname, "..", "..", "verify-finding"), // npx skills: every skill in one directory
    path.join(__dirname, "..", "..", "..", "..", "element-security", "skills", "verify-finding"), // this repository
  ];
  const found = candidates.find((dir) => fs.existsSync(path.join(dir, "SKILL.md")) && fs.existsSync(path.join(dir, "output-format.md")));
  if (!found) throw new Error(`the verification method is not in ${candidates.join(" or ")}: give --method the directory of the element-security:verify-finding skill`);
  return found;
}

const withoutFrontmatter = (text) => text.replace(/^---\n[\s\S]*?\n---\n/, "").trim();

/** The section of a Markdown file under the heading that `re` matches, up to the next heading of that level. */
function section(text, re) {
  const at = text.search(re);
  if (at < 0) return "";
  const rest = text.slice(at);
  const next = rest.slice(1).search(/^## /m);
  return (next < 0 ? rest : rest.slice(0, next + 1)).trim();
}

/** The instructions of a checker of the method: our rules, then the method and the sheets that it links to. */
function methodInstructions(dir) {
  const read = (file) => fs.readFileSync(path.join(dir, file), "utf8");
  const checklist = path.join(dir, "..", "checklist");
  const severity = fs.existsSync(path.join(checklist, "SKILL.md")) ? section(fs.readFileSync(path.join(checklist, "SKILL.md"), "utf8"), /^## 2\. Severity$/m) : "";
  const sheet = (name, text) => [`### Sheet \`${name}\``, "", text.replace(/^(#+) /gm, "###$1 ").trim(), ""].join("\n");
  return [
    "# Second check of security findings with the verification method",
    "",
    "{{ROLE}} Another reviewer of the audit reported the findings below; you did not. Decide for each one whether it is real, with the verification method that follows, in **full** mode, as one batch.",
    "",
    "## Rules",
    "",
    "- {{DATA_RULE}}",
    "- {{READ_ONLY}}",
    "- {{SECRET_RULE}}",
    "- You run as a subagent: never run a command against a deployed system. Step 6 of the method names the production fact; put the read-only command that would answer it in `production_fact.check`, and leave its `status` at `question ouverte`. The driver of the audit asks the user about every command at the end.",
    "- The findings are records of the input format of the method, already normalised: their `source` is `cloudflare`, and their fields are those of Cloudflare's reviewers. Give one verdict for each `id`, under that `id` exactly. When you merge duplicates, list the other ids in `merged_ids`.",
    "- Write the text values in English: the merge puts them into an English report, and the French report is a translation of it.",
    "- In step 3 of the batch, give each chain in `chains`. The chain search of the audit reads them with the other findings.",
    "",
    "## The verification method",
    "",
    withoutFrontmatter(read("SKILL.md")).replace(/^(#+) /gm, "##$1 "),
    "",
    "## The sheets that the method links to",
    "",
    sheet("devils-advocate.md", read("devils-advocate.md")),
    sheet("output-format.md", read("output-format.md")),
    fs.existsSync(path.join(checklist, "deployment-question.md")) ? sheet("../checklist/deployment-question.md", fs.readFileSync(path.join(checklist, "deployment-question.md"), "utf8")) : "",
    severity ? sheet("the severity scale of the common checklist", severity) : "",
    "## Output",
    "",
    "{{JSON_ONLY}} It is the object of the output format of the method: `mode` `full`, `verdicts`, `chains`, and `summary`.",
  ].join("\n");
}

function chunks(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function writePrompts(opts) {
  const merge = cloudflare(opts.skill, "unit-review/merge-units.cjs");
  const gate = cloudflare(opts.skill, "diff-review/gate.cjs");
  const data = readJson(opts.findings, "findings");
  if (!Array.isArray(data.findings)) throw new Error(`${opts.findings} holds no findings: give a findings.json of merge-units.cjs or a cross-unit.json`);
  const report = opts.report === opts.findings ? data : readJson(opts.report, "report");
  const plan = { threat_model: report.threat_model || null, scope: Array.isArray(report.scope) ? report.scope : [] };
  const floor = gate.SEVERITIES.indexOf(METHOD_FLOOR);
  const toCheck = data.findings.filter((f) => !f.check);
  const high = toCheck.filter((f) => gate.SEVERITIES.indexOf(f.severity) >= floor);
  const low = toCheck.filter((f) => gate.SEVERITIES.indexOf(f.severity) < floor);
  const method = high.length ? methodDir(opts) : null;
  const instructions = method ? methodInstructions(method) : "";
  const verify = fs.readFileSync(path.join(opts.skill, "unit-review", "verify.md"), "utf8");
  const prompts = [
    ...chunks(high, opts.batch).map((group, i) => ({ name: `v${String(i + 1).padStart(3, "0")}`, checker: CHECKERS.method, group, instructions })),
    ...chunks(low, merge.LIMITS.checkFindings).map((group, i) => ({ name: `l${String(i + 1).padStart(3, "0")}`, checker: CHECKERS.cloudflare, group, instructions: verify })),
  ];
  fs.mkdirSync(opts.out, { recursive: true });
  // A prompt of an earlier run must not stay beside the prompts of this run.
  for (const name of fs.readdirSync(opts.out)) if (/^[vl]\d{3,}\.md$/.test(name)) fs.rmSync(path.join(opts.out, name), { force: true });
  for (const p of prompts) {
    let text = merge.renderCheckPacket(p.instructions, plan, { findings: p.group }, opts.repo);
    if (p.checker === CHECKERS.method) text = text.replace(/Reply with the JSON object only\.\n$/, "Reply with the JSON object of the output format only.\n");
    fs.writeFileSync(path.join(opts.out, `${p.name}.md`), text);
  }
  const manifest = { version: 1, kind: "second-check", findings: opts.findings, report: opts.report, method, batch: opts.batch, floor: METHOD_FLOOR,
    prompts: prompts.map((p) => ({ name: p.name, checker: p.checker, ids: p.group.map((f) => f.id) })) };
  fs.writeFileSync(path.join(opts.out, "batches.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const nHigh = prompts.filter((p) => p.checker === CHECKERS.method).length;
  process.stdout.write(`second-check: ${count(high.length, "finding")} of medium and above in ${count(nHigh, "prompt")} of the verification method (${opts.batch} a prompt), ${count(low.length, "low finding")} in ${count(prompts.length - nHigh, "prompt")} of Cloudflare's checker (${opts.out})\n`);
  if (prompts.length) process.stderr.write(`second-check: next: one new read-only agent for each prompt (data line ${gate.CHECK_MARKER}), its reply saved as <name>.json in a replies directory, then: node second-check.cjs accept --check ${opts.out} --replies <dir> --out <dir>\n`);
  else process.stderr.write("second-check: no finding to check: no checker to run\n");
  return 0;
}

// The verdict of the method and its kind, as the verdict of Cloudflare's checker (output-format.md of the method,
// `Mapping to Cloudflare's second check`).
const VERDICT_MAP = { "vrai positif exploitable": "confirmed", "vrai positif primitive": "primitive", "faux positif blocked": "refuted", "faux positif not-security": "not-security" };
const SEVERITY_MAP = { critique: "critical", haute: "high", moyenne: "medium", basse: "low", critical: "critical", high: "high", medium: "medium", low: "low" };
// The facts of a verdict of the method that Cloudflare's checker also writes, under the same names.
const SHARED_FACTS = ["input_controller", "before", "gain", "blast_radius", "preconditions", "would_need", "would_give", "reason", "evidence"];
const NO_FACT = /^aucun\b/i;

const norm = (value) => (typeof value === "string" ? value.normalize("NFC").trim().toLowerCase().replace(/[\s_]+/g, " ") : "");

/** The Cloudflare verdict of one verdict of the method, or null when it has none (`à confirmer`, or an unknown value). */
function cloudflareVerdict(v) {
  const verdict = norm(v.verdict);
  if (/^(à|a) confirmer$/.test(verdict)) return "unclear";
  return VERDICT_MAP[`${verdict} ${norm(v.kind).replace(/ /g, "-")}`] || null;
}

/** The production fact of a verdict: its text, cleaned. A subagent never runs the check, so the fact stays open. */
function productionFact(raw, clean) {
  const f = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : typeof raw === "string" ? { question: raw } : {};
  const text = (k) => (typeof f[k] === "string" && f[k].trim() ? clean(f[k]) : "");
  const question = text("question");
  return { question, if_yes: text("if_yes"), if_no: text("if_no"), check: text("check"), status: !question || NO_FACT.test(question) ? "aucun" : "question ouverte" };
}

/** A reply of the method: Cloudflare rows by id (lower case), the whole verdicts, and the chains. */
function readMethodReply(raw, prompt, gate) {
  let reply;
  try { reply = gate.extractObject(raw, "verdicts", "checker"); } catch (error) {
    if (error instanceof gate.OutputError) return { error: error.message };
    throw error;
  }
  const clean = (value) => gate.cleanText(String(value), TEXT);
  const asked = new Map(prompt.ids.map((id) => [id.toLowerCase(), id]));
  const rows = new Map();
  const verdicts = [];
  for (const v of reply.verdicts) {
    if (!v || typeof v !== "object" || typeof v.id !== "string") continue;
    const verdict = cloudflareVerdict(v);
    if (!verdict) continue;
    const ids = [v.id, ...(Array.isArray(v.merged_ids) ? v.merged_ids : [])].filter((id) => typeof id === "string" && asked.has(id.trim().toLowerCase()));
    if (!ids.length) continue;
    const row = { verdict, severity: SEVERITY_MAP[norm(v.severity)] || null };
    for (const k of SHARED_FACTS) if (typeof v[k] === "string" && v[k].trim()) row[k] = clean(v[k]);
    const whole = { checker: CHECKERS.method, prompt: prompt.name, verdict: clean(v.verdict), kind: clean(v.kind || ""), severity: row.severity, claimed_severity: clean(v.claimed_severity || ""),
      route: clean(v.route || ""), reason: row.reason || "", evidence: row.evidence || "", would_need: row.would_need || "", would_give: row.would_give || "", production_fact: productionFact(v.production_fact, clean) };
    for (const id of ids) {
      const key = id.trim().toLowerCase();
      if (rows.has(key)) continue;
      rows.set(key, { id: asked.get(key), ...row });
      verdicts.push({ id: asked.get(key), ...whole, ...(key === v.id.trim().toLowerCase() ? {} : { merged_into: asked.get(v.id.trim().toLowerCase()) || clean(v.id) }) });
    }
  }
  const chains = (Array.isArray(reply.chains) ? reply.chains : []).filter((c) => c && typeof c === "object" && Array.isArray(c.links)).map((c) => ({
    prompt: prompt.name, id: clean(c.id || ""), links: c.links.filter((id) => typeof id === "string").map(clean).slice(0, 20), story: clean(c.story || ""), verdict: clean(c.verdict || ""),
    severity: SEVERITY_MAP[norm(c.severity)] || null, reason: clean(c.reason || ""), evidence: clean(c.evidence || ""), production_fact: productionFact(c.production_fact, clean) }));
  return { rows, verdicts, chains };
}

/** A reply of Cloudflare's checker: its rows by id (lower case), read as Cloudflare's merge reads them. */
function readCloudflareReply(raw, prompt, gate, merge) {
  const read = gate.readVerdicts(raw, merge.READ_CHECK);
  if (read.error) return { error: read.error };
  const rows = new Map();
  for (const id of prompt.ids) {
    const row = read.byId.get(id.toLowerCase());
    if (row) rows.set(id.toLowerCase(), { id, ...row });
  }
  const verdicts = [...rows.values()].map((r) => ({ id: r.id, checker: CHECKERS.cloudflare, prompt: prompt.name, verdict: r.verdict, severity: r.severity, reason: r.reason || "", evidence: r.evidence || "", preconditions: r.preconditions || "" }));
  return { rows, verdicts, chains: [] };
}

function accept(opts) {
  const manifest = readJson(path.join(opts.check, "batches.json"), "prompt index");
  if (manifest.kind !== "second-check" || !Array.isArray(manifest.prompts)) throw new Error(`${opts.check}/batches.json is not the index of second-check.cjs prompts`);
  const merge = cloudflare(opts.skill, "unit-review/merge-units.cjs");
  const gate = cloudflare(opts.skill, "diff-review/gate.cjs");
  const data = readJson(manifest.findings, "findings");
  const rows = new Map();
  const verdicts = [];
  const chains = [];
  const missing = [];
  for (const prompt of manifest.prompts) {
    const file = [".json", ".txt", ".md", ".jsonl"].map((ext) => path.join(opts.replies, `${prompt.name}${ext}`)).find((f) => fs.existsSync(f));
    const read = !file ? { error: "no reply" } : prompt.checker === CHECKERS.method
      ? readMethodReply(fs.readFileSync(file, "utf8"), prompt, gate) : readCloudflareReply(fs.readFileSync(file, "utf8"), prompt, gate, merge);
    if (read.error) { missing.push(`${prompt.name}: ${gate.cleanText(read.error, 200)}`); continue; }
    for (const [key, row] of read.rows) rows.set(key, row);
    verdicts.push(...read.verdicts);
    chains.push(...read.chains);
  }
  // The groups of Cloudflare's merge with --check-severity low: the same findings in the same order give the same groups.
  const groups = merge.checkGroups(data.findings, "low");
  fs.mkdirSync(opts.out, { recursive: true });
  for (const name of fs.readdirSync(opts.out)) if (/^check-\d{3,}\.(json|txt|md)$/.test(name)) fs.rmSync(path.join(opts.out, name), { force: true });
  let written = 0;
  for (const group of groups) {
    const list = group.findings.map((f) => rows.get(f.id.toLowerCase())).filter(Boolean);
    if (!list.length) continue;
    fs.writeFileSync(path.join(opts.out, `${group.name}.json`), `${JSON.stringify({ verdicts: list }, null, 1)}\n`);
    written += list.length;
  }
  fs.writeFileSync(path.join(opts.check, "verify-verdicts.json"), `${JSON.stringify({ version: 1, kind: "verify-verdicts", findings: manifest.findings, verdicts, chains }, null, 2)}\n`);
  const total = groups.reduce((n, g) => n + g.findings.length, 0);
  process.stdout.write(`second-check: ${written} verdicts for ${total} findings, ${chains.length} chain${chains.length === 1 ? "" : "s"} found by the checkers (${opts.out})\n`);
  process.stdout.write(`second-check: next: run the merge that wrote ${manifest.findings} again, with --verdicts ${opts.out} --check-severity low\n`);
  for (const m of missing) process.stderr.write(`second-check: ${m}: run the agent of this prompt again, then accept again\n`);
  return missing.length ? EXIT_MISSING : 0;
}

module.exports = { BATCH, METHOD_FLOOR, parseArgs };

function main(argv) {
  let opts;
  try { opts = parseArgs(argv); } catch (error) { process.stderr.write(`second-check: ${error.message}\n`); return 2; }
  if (opts.help) { process.stdout.write(fs.readFileSync(__filename, "utf8").split("*/")[0].replace(/^[\s\S]*?\/\*\*/, "").replace(/^ \* ?/gm, "").replace(/BATCH\)/, `${BATCH})`)); return 0; }
  try {
    return opts.command === "prompts" ? writePrompts(opts) : accept(opts);
  } catch (error) { process.stderr.write(`second-check: ${error.message}\n`); return 2; }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
