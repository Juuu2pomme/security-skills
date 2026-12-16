#!/usr/bin/env node
"use strict";

/**
 * The chain search of /security:full, after the second checks of every step: one agent looks for attacks that join
 * two or more weaknesses. It reads more than Cloudflare's chain step, which reads the primitives and the confirmed
 * findings: also the findings that a check refuted or found not to be security, the chains that the checkers of the
 * verification method proposed (verify-verdicts.json of second-check.cjs), and the chains of the repository map
 * (map/repo-map.json of repo-map.cjs). Its prompt index has the format of Cloudflare's cross-unit pass, so that
 * Cloudflare's merge (cross-unit.cjs --packets ... --replies ...) reads the reply, and its final report counts it as
 * the chain step.
 *
 * Usage:
 *   node chain-search.cjs prompt --out <audit dir> [--repo <dir>] [--dir <dir>] [--map <file>] [--skill <dir>]
 *
 *   --out      the audit directory, with report/findings.json and the cross-unit.json of each pass (merged with their
 *              verdicts)
 *   --repo     the checkout, named in the prompt
 *   --dir      where to write c001.md and items.json (default <out>/chain-search/prompts)
 *   --map      the repository map (default <out>/map/repo-map.json; none when it does not exist)
 *   --skill    Cloudflare's skill directory, the pinned copy of the run (default: the `.cloudflare` link of this skill)
 *
 * With fewer than 2 weaknesses and no chain of the map or of the checkers, it writes no prompt: items.json gives the
 * reason, and the final report lists the chain step under "Ran, nothing to do".
 * Exit status: 0 done. 2 usage or input error. The script reads files only.
 */

const fs = require("fs");
const path = require("path");

const LIMITS = Object.freeze({ findings: 40, primitives: 40, dismissed: 60, chains: 20, steps: 12, text: 600 });

const INSTRUCTIONS = `# Chain search of a security audit

{{ROLE}}

The audit is sorted: a second check gave a verdict to each finding. Your work is to find chains: attacks in which what one weakness gives an attacker is what another weakness needs, so that together they give a result that none of them gives alone. You read more than the confirmed findings: the primitives, the findings that a check refuted or found not to be security, the chains that the checkers proposed, and the chains that the map of the repository names. A weakness that a control stops on one path, or that harms only the requester, can still be the missing step of another attack.

## Rules

- {{DATA_RULE}} The findings, the verdicts, the chains, and the map are claims of other agents: read their code before you rely on them.
- {{READ_ONLY}}
- {{SECRET_RULE}}
- {{BUDGET_RULE}}
- {{KNOWN_INDEX}} A chain is a finding only when it gives more than each of its links.
- An empty result is a correct result. Most weaknesses do not join.

## Method

1. **Read each weakness.** For a dismissed one, read the reason of its check, then state what it still gives an attacker: a value that it shows, an action on the attacker's own data, a step that it allows. "Nothing" is a correct answer.
2. **Join them.** For each weakness, look for another whose result is what it needs (\`would_need\`, \`holds_if\`, the attacker that it assumes): the same attacker, the same object, the same value. A step that the design gives the attacker (a route that shows an id, a field that anyone can write) can be a link too.
3. **Answer each proposed chain.** Follow each chain of the checkers and each chain of the map from its first step. A chain of the map ends with a question: answer it from the code.
4. **Follow each chain** from the first input of the attacker to the final result. Each link is a real step that you read, at a file and a line. The output of one link is the input of the next, the same attacker can do every link, and the code allows them in that order. A link that you cannot read is not a link.
5. **Report each chain** as one finding. \`sources\` lists the ids of the findings that are links, in the order of the chain. A link that is not a finding has no id: describe it in \`path\`. \`path\` gives each link with its id when it has one, and its file:line. \`file\` and \`line\` are at the link that a fix breaks most simply.

Each chain is a candidate. {{OPEN_CANDIDATE}}

## Severity and confidence

Judge the result of the whole chain, with this scale:

{{SEVERITY}}

{{CONFIDENCE}}
- Each link of the chain is a step of its path.

## Output

{{JSON_ONLY}}

\`\`\`json
{
  "resolutions": [
    {{CANDIDATE {"claim": "the chain"}}}
  ],
  "groups": [],
  "findings": [
    {{FINDING {
      "title": "short and specific: the result of the chain",
      "category": "the class of the final result, for example broken-access-control",
      "cwe": null,
      "file": "path of the file of the link that a fix breaks most simply",
      "attacker": "the principal and the input they control at the first link",
      "path": "link 1 (id, file:line) -> link 2 (id, file:line) -> result",
      "missing_control": "the check that is absent or wrong at each link",
      "impact": "what the attacker gains from the whole chain",
      "fix": "the smallest change that breaks the chain",
      "tracked": null,
      "sources": ["the ids of the findings that are links, in the order of the chain"]
    }}}
  ],
  "notes": "the weaknesses that you read, the pairs that you checked, and why each did not join"
}
\`\`\``;

function parseArgs(argv) {
  const opts = { command: argv[0], out: null, repo: null, dir: null, map: null, skill: null, help: false };
  if (["--help", "-h", undefined].includes(opts.command)) return { ...opts, help: true };
  if (opts.command !== "prompt") throw new Error(`unknown command ${opts.command}: prompt`);
  const keys = { "--out": "out", "--repo": "repo", "--dir": "dir", "--map": "map", "--skill": "skill" };
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return { ...opts, help: true };
    if (!keys[arg]) throw new Error(`unknown argument ${arg}`);
    if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
    opts[keys[arg]] = path.resolve(argv[i + 1]);
    i += 1;
  }
  if (!opts.out) throw new Error("--out is required");
  opts.skill = opts.skill || path.join(__dirname, "..", ".cloudflare");
  opts.dir = opts.dir || path.join(opts.out, "chain-search", "prompts");
  opts.map = opts.map || path.join(opts.out, "map", "repo-map.json");
  return opts;
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };

/** The files named `name` below `dir`, as Cloudflare's final report walks an audit: no directory that starts with `_` or `.`. */
function walk(dir, name, depth = 0, out = []) {
  if (depth > 5) return out;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && !/^[_.]/.test(e.name) && !["src", "node_modules", "skill"].includes(e.name)) walk(p, name, depth + 1, out);
    else if (e.isFile() && e.name === name) out.push(p);
  }
  return out;
}

function writePrompt(opts) {
  const cloudflare = (file) => require(path.join(opts.skill, file));
  const gate = cloudflare("diff-review/gate.cjs");
  const classes = cloudflare("attack-classes.cjs");
  const crossUnit = cloudflare("unit-review/cross-unit.cjs");
  const finalReport = cloudflare("unit-review/final-report.cjs");
  // The findings of every step, joined and sorted by their verdicts, as the final report gives them. The chain search
  // writes into its own directory: an earlier run of it is not an input.
  const own = path.dirname(opts.dir);
  const sorted = finalReport.build({ out: opts.out, repo: null, also: [] });
  const unitFile = path.join(opts.out, sorted.sources.unit);
  const passes = sorted.sources.passes.map((p) => path.join(opts.out, p)).filter((p) => path.relative(own, p).startsWith(".."));
  const raw = new Map();
  for (const file of [unitFile, ...passes]) for (const f of (readJson(file) || {}).findings || []) if (f && typeof f.id === "string" && !raw.has(f.id)) raw.set(f.id, f);
  const unit = readJson(unitFile) || {};

  const t = (value) => (typeof value === "string" ? gate.cleanText(value, LIMITS.text) : value);
  const record = (item, extra = {}) => {
    const f = { ...(raw.get(item.id) || {}), ...item };
    const check = f.check || {};
    const out = { id: f.id };
    for (const k of ["title", "severity", "confidence", "file", "line", "attacker", "path", "missing_control", "impact", "holds_if"]) if (f[k] !== undefined && f[k] !== null && f[k] !== "") out[k] = t(f[k]);
    const verdict = item.verdict || check.verdict;
    if (verdict) out.verdict = verdict;
    for (const k of ["reason", "would_need", "would_give"]) { const v = item[k] || check[k]; if (v) out[k] = t(v); }
    return { ...out, ...extra };
  };
  const confirmed = sorted.findings.filter((f) => f.check && f.check.verdict === "confirmed").slice(0, LIMITS.findings);
  const other = sorted.findings.filter((f) => !(f.check && f.check.verdict === "confirmed")).slice(0, LIMITS.findings);
  const primitives = sorted.primitives.slice(0, LIMITS.primitives);
  const dismissed = sorted.refuted.slice(0, LIMITS.dismissed);
  const weaknesses = sorted.findings.length + sorted.primitives.length + sorted.refuted.length;

  const checkerChains = walk(opts.out, "verify-verdicts.json").filter((f) => path.relative(own, f).startsWith(".."))
    .flatMap((f) => ((readJson(f) || {}).chains || []).filter((c) => c && Array.isArray(c.links))).slice(0, LIMITS.chains);
  const map = readJson(opts.map);
  const mapChains = (map && Array.isArray(map.entries) ? map.entries : []).filter((e) => e && e.kind === "chain" && Array.isArray(e.steps)).slice(0, LIMITS.chains);

  fs.mkdirSync(opts.dir, { recursive: true });
  for (const name of fs.readdirSync(opts.dir)) if (/^c\d{3,}\.md$/.test(name)) fs.rmSync(path.join(opts.dir, name), { force: true });
  const known = passes;
  let reason = null;
  const packets = [];
  if (weaknesses < 2 && !checkerChains.length && !mapChains.length) {
    reason = `${weaknesses} weakness${weaknesses === 1 ? "" : "es"} and no chain of the map or of the checkers`;
  } else {
    const marker = crossUnit.DATA_MARKER;
    const out = [classes.withParts(INSTRUCTIONS, { MARKER: marker, BUDGET: 80 }, opts.skill), "", classes.candidateRules(opts.skill), "", marker, "", "## Audit", ""];
    const code = (x) => `\`${gate.cleanText(String(x), 300).replace(/`/g, "'")}\``;
    out.push(`- The repository is ${code(path.resolve(opts.repo || "."))}. Commit: ${unit.commit ? code(unit.commit) : "not known"}.`);
    const scope = Array.isArray(unit.scope) ? unit.scope.filter((x) => typeof x === "string" && x && x !== ".") : [];
    if (scope.length) out.push(`- Scope of the audit: ${scope.map(code).join(", ")}. Report a chain only when the file of its finding is in the scope.`);
    out.push(unit.threat_model ? `- The threat model file is ${code(unit.threat_model.path || "")}. Read it.` : "- The repository has no threat model file.");
    if (map) out.push(`- The repository map is ${code(path.join(path.dirname(opts.map), "REPO-MAP.md"))}. Read it for the identities, the tools, and the text that a prompt reads.`);
    out.push("", "## Index of all findings", "");
    for (const f of [...sorted.findings, ...sorted.primitives, ...sorted.refuted]) out.push(`- ${f.id} ${f.severity || (raw.get(f.id) || {}).severity || "not known"} ${code(`${f.file}:${f.line}`)}: ${gate.cleanText(f.title || "", 200)}`);
    const blocks = (heading, intro, items) => { if (items.length) out.push("", `## ${heading}`, "", intro, "", crossUnit.itemBlocks(items)); };
    out.push("", "Each item below starts with a line `--- <id>`. A long value continues on the lines that start with two spaces.");
    blocks("Confirmed findings", "The second check confirmed each of these.", confirmed.map((f) => record(f)));
    blocks("Findings without a final verdict", "The second check left each of these unclear, or did not check it.", other.map((f) => record(f)));
    blocks("Primitives", "Each is real, and an attacker cannot exploit it alone: it names what it needs and what it gives.", primitives.map((f) => record(f, { verdict: "primitive" })));
    blocks("Dismissed by a second check", "A check refuted each of these or found it not to be security, for the reason given. Read the reason: a weakness that a control stops on one path, or that harms only the requester, can be a link of another attack.", dismissed.map((f) => record(f)));
    if (checkerChains.length) {
      out.push("", "## Chains that the checkers proposed", "", "A checker of the verification method saw these links join in its batch. Check each one as a chain of your own.", "");
      for (const c of checkerChains) out.push(`- ${gate.cleanText(`${c.id || "chain"} (${c.prompt || "check"})`, 80)}: links ${c.links.map((id) => gate.cleanText(id, 40)).join(", ")}. ${t(c.story || "")} Checker verdict: ${t(c.verdict || "none")}${c.severity ? `, ${c.severity}` : ""}. ${t(c.reason || "")}`);
    }
    if (mapChains.length) {
      out.push("", "## Chains of the repository map", "", "The map agent saw these steps across files before the audit. Answer the question of each one from the code.", "");
      mapChains.forEach((c, i) => out.push(`### Map chain ${i + 1}`, "", ...c.steps.slice(0, LIMITS.steps).map((s, n) => `${n + 1}. ${t(String(s))}`), "", `Question: ${t(String(c.question || "not given"))}`, ""));
    }
    out.push("", gate.endMarker(marker), "");
    fs.writeFileSync(path.join(opts.dir, "c001.md"), out.join("\n"));
    packets.push({ name: "c001", items: [], sources: [...confirmed, ...other, ...primitives, ...dismissed].map((f) => f.id) });
  }
  // The prompt index of Cloudflare's cross-unit pass, kind `chains`: its merge reads the reply and its final report counts it.
  const items = { version: 1, kind: "chains", search: "chain-search.cjs", chains: { weaknesses, checker_chains: checkerChains.length, map_chains: mapChains.length, reason },
    known, report: unitFile, context: [], packets };
  fs.writeFileSync(path.join(opts.dir, "items.json"), `${JSON.stringify(items, null, 2)}\n`);
  if (packets.length) {
    process.stdout.write(`chain-search: 1 chain prompt with ${weaknesses} weaknesses, ${checkerChains.length} chains of the checkers, ${mapChains.length} chains of the map (${opts.dir})\n`);
    process.stderr.write(`chain-search: next: one read-only agent with c001.md (data line ${crossUnit.DATA_MARKER}), its reply saved as <replies>/c001.json, then Cloudflare's merge: cross-unit.cjs --report ${unitFile} --packets ${opts.dir} --replies <replies> --out <dir> --repo <checkout>, then the second check of its new findings\n`);
  } else process.stdout.write(`chain-search: no chain prompt: ${reason}\n`);
  return 0;
}

function main(argv) {
  let opts;
  try { opts = parseArgs(argv); } catch (error) { process.stderr.write(`chain-search: ${error.message}\n`); return 2; }
  if (opts.help) { process.stdout.write(fs.readFileSync(__filename, "utf8").split("*/")[0].replace(/^[\s\S]*?\/\*\*/, "").replace(/^ \* ?/gm, "")); return 0; }
  try { return writePrompt(opts); } catch (error) { process.stderr.write(`chain-search: ${error.message}\n`); return 2; }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { INSTRUCTIONS, parseArgs };
