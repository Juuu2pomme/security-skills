#!/usr/bin/env node
"use strict";

/**
 * The verification part of the report of /security:full, in French: for each finding of Cloudflare's final report
 * (findings, primitives, refuted and not security), its verdict of verification and its deployment fact, then the
 * production facts to check, one for each open question, with the read-only check that a checker proposed. A finding
 * that no checker gave a production fact (a low one) gets an open question built from the finding. It reads
 * final.json (unit-review/final-report.cjs) and the verify-verdicts.json files of second-check.cjs below the audit
 * directory. It runs no command: a proposed check runs only when the user agrees, and only read-only.
 *
 * Usage:
 *   node verification-report.cjs --out <audit dir>
 *
 * Writes <out>/verification.json and <out>/VERIFICATION.md.
 * Exit status: 0 done. 2 usage error, or no final.json: run unit-review/final-report.cjs first.
 */

const fs = require("fs");
const path = require("path");

const CHECKER = { method: "méthode de vérification", cloudflare: "seconde vérification de Cloudflare", none: "aucune" };
const SEVERITY = { critical: "critique", high: "haute", medium: "moyenne", low: "basse" };
const CLOUDFLARE_VERDICT = { confirmed: "confirmée", primitive: "primitive", refuted: "réfutée", "not-security": "hors sécurité", unclear: "incertaine" };
const KIND = { exploitable: "exploitable", primitive: "primitive", blocked: "bloquée", "not-security": "hors sécurité" };
// The steps of Cloudflare's final report, in French.
const STEP = { "unit review": "revue des blocs", "cross-unit pass": "passe transverse", "cross-unit pass, round 2": "passe transverse, second tour", "lifecycle pass": "passe du cycle de vie",
  "entry-point pass": "passe des points d'entrée", "variant search": "recherche de variantes", "history lens": "historique git", "dependency reachability": "atteignabilité des dépendances",
  "dependency parsers": "parseurs des dépendances", "chain step": "recherche de chaînes" };
const DISMISSED = "aucun : faille écartée par la seconde vérification";

function parseArgs(argv) {
  const opts = { out: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--help" || argv[i] === "-h") return { ...opts, help: true };
    if (argv[i] !== "--out" || i + 1 >= argv.length) throw new Error(`unknown argument ${argv[i]}`);
    opts.out = path.resolve(argv[i + 1]);
    i += 1;
  }
  if (!opts.out) throw new Error("--out is required");
  return opts;
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };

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

// Text from an agent: one line, no control characters, no backtick that would end a code span, no long dash.
const clean = (value, max = 600) => (typeof value === "string" ? value : "").replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/[\u2013\u2014]/g, "-").replace(/`/g, "'").trim().slice(0, max);

/**
 * The deployment fact of a finding that no checker gave one (a low finding, checked by Cloudflare's checker): the open
 * question built from the finding, which the driver rewrites with the deployment-question method (`origin: finding`).
 */
function questionOf(f, check) {
  const pre = check && typeof check.preconditions === "string" && !/^\s*(none|aucune?)\s*\.?\s*$/i.test(check.preconditions) ? clean(check.preconditions, 300) : "";
  const attacker = clean(f.attacker, 200) || "l'attaquant de la faille";
  return { question: `En production, ${attacker} peut-il atteindre ${clean(f.file, 300)}:${f.line} comme la faille le décrit${pre ? ` (conditions : ${pre})` : ""} ?`,
    if_yes: "exploitable", if_no: "dormante", check: "", status: "question ouverte", origin: "finding" };
}

/** The verdict of verification of one finding of final.json, and its deployment fact. */
function entryOf(f, section, method, raw) {
  const m = method.get(f.id);
  const severity = f.severity || (raw.get(f.id) || {}).severity || (m && m.severity);
  const check = f.check || (section === "primitive" ? { verdict: "primitive", reason: f.reason } : section === "écartée" ? { verdict: f.verdict, reason: f.reason, evidence: f.evidence } : null);
  let verification;
  let deployment;
  if (m) {
    const kind = KIND[m.kind] || clean(m.kind);
    verification = { checker: CHECKER.method, verdict: `${clean(m.verdict)}${kind ? `, ${kind}` : ""}`, reason: clean(m.reason), evidence: clean(m.evidence), prompt: m.prompt };
    const p = m.production_fact || {};
    deployment = { question: clean(p.question), if_yes: clean(p.if_yes), if_no: clean(p.if_no), check: clean(p.check), status: p.status === "question ouverte" ? "question ouverte" : "aucun" };
  } else {
    verification = check ? { checker: CHECKER.cloudflare, verdict: CLOUDFLARE_VERDICT[check.verdict] || clean(check.verdict), reason: clean(check.reason), evidence: clean(check.evidence) }
      : { checker: CHECKER.none, verdict: "non vérifiée", reason: "", evidence: "" };
    deployment = f.holds_if ? { question: clean(f.holds_if), if_yes: "exploitable", if_no: "", check: "", status: "question ouverte" }
      : section === "écartée" ? { question: DISMISSED, if_yes: "", if_no: "", check: "", status: "aucun" }
        : questionOf(f, check);
  }
  return { id: f.id, section, severity: SEVERITY[severity] || clean(severity) || "non précisée", title: clean(f.title, 200), file: clean(f.file, 300), line: f.line, step: STEP[f.step] || clean(f.step || ""), verification, deployment };
}

function build(opts) {
  const final = readJson(path.join(opts.out, "final.json"));
  if (!final || !Array.isArray(final.findings)) throw new Error(`no final.json in ${opts.out}: run unit-review/final-report.cjs --out ${opts.out} first`);
  const method = new Map();
  for (const file of walk(opts.out, "verify-verdicts.json")) {
    const data = readJson(file);
    for (const v of (data && Array.isArray(data.verdicts) ? data.verdicts : [])) if (v && v.checker === "verify-finding" && typeof v.id === "string" && !method.has(v.id)) method.set(v.id, v);
  }
  // The findings as the merges wrote them, for the fields that final.json does not keep (the severity of a refuted one).
  const raw = new Map();
  const sources = final.sources || {};
  for (const rel of [sources.unit, ...(sources.passes || [])].filter((x) => typeof x === "string")) {
    for (const f of (readJson(path.join(opts.out, rel)) || {}).findings || []) if (f && typeof f.id === "string" && !raw.has(f.id)) raw.set(f.id, f);
  }
  const findings = [
    ...final.findings.map((f) => entryOf(f, "faille", method, raw)),
    ...(final.primitives || []).map((f) => entryOf(f, "primitive", method, raw)),
    ...(final.refuted || []).map((f) => entryOf(f, "écartée", method, raw)),
  ];
  // The production facts to check: the open questions of the findings and primitives, one for each question.
  const facts = [];
  for (const f of findings.filter((x) => x.section !== "écartée" && x.deployment.status === "question ouverte")) {
    const key = f.deployment.question.toLowerCase().replace(/\s+/g, " ");
    let fact = facts.find((x) => x.key === key);
    if (!fact) {
      fact = { key, id: `P-${facts.length + 1}`, question: f.deployment.question, if_yes: f.deployment.if_yes, if_no: f.deployment.if_no, check: f.deployment.check, status: "question ouverte", findings: [] };
      facts.push(fact);
    }
    if (!fact.check && f.deployment.check) fact.check = f.deployment.check;
    fact.findings.push(f.id);
    f.deployment.fact = fact.id;
  }
  return { version: 1, commit: final.commit || null, findings, facts: facts.map(({ key, ...rest }) => rest) };
}

function render(data) {
  const code = (x) => `\`${x}\``;
  const out = ["# Vérification et faits de production", "",
    "Chaque faille moyenne ou plus grave a été revérifiée par un agent qui ne l'avait pas trouvée, avec la méthode de vérification ; chaque faille basse, par la seconde vérification de Cloudflare. Le verdict porte sur le code, le fait de déploiement sur la production.", "",
    "## Verdict et fait de déploiement de chaque faille", ""];
  const labels = { faille: "Faille", primitive: "Primitive", "écartée": "Écartée" };
  for (const f of data.findings) {
    out.push(`### ${f.id} : ${f.title}`, "", `- ${labels[f.section]}, gravité ${f.severity}, ${code(`${f.file}:${f.line}`)}${f.step ? `, étape ${f.step}` : ""}.`);
    const v = f.verification;
    out.push(`- Verdict de vérification : ${v.verdict} (${v.checker}).${v.reason ? ` ${v.reason}` : ""}${v.evidence ? ` (${code(v.evidence)})` : ""}`);
    const d = f.deployment;
    if (d.status === "question ouverte") out.push(`- Fait de déploiement : ${d.question} (question ouverte${d.fact ? `, ${d.fact}` : ""}).`, "");
    else out.push(`- Fait de déploiement : ${d.question || "aucun : exploitable tel quel"}.`, "");
  }
  out.push("## Faits de production à vérifier", "");
  if (!data.facts.length) out.push("Aucun : le code suffit à trancher chaque faille.", "");
  for (const p of data.facts) {
    out.push(`### ${p.id} : ${p.question}`, "", `- Failles : ${p.findings.join(", ")}.`);
    if (p.if_yes || p.if_no) out.push(`- Si oui : ${p.if_yes || "non précisé"}. Si non : ${p.if_no || "non précisé"}.`);
    out.push(p.check ? `- Vérification proposée, en lecture seule, à lancer seulement avec votre accord : ${code(p.check)}` : "- Aucune vérification proposée : à vérifier par le responsable de la production.");
    out.push(`- Statut : ${p.status}.`, "");
  }
  return `${out.join("\n").replace(/\n+$/, "")}\n`;
}

function main(argv) {
  let opts;
  try { opts = parseArgs(argv); } catch (error) { process.stderr.write(`verification-report: ${error.message}\n`); return 2; }
  if (opts.help) { process.stdout.write(fs.readFileSync(__filename, "utf8").split("*/")[0].replace(/^[\s\S]*?\/\*\*/, "").replace(/^ \* ?/gm, "")); return 0; }
  let data;
  try { data = build(opts); } catch (error) { process.stderr.write(`verification-report: ${error.message}\n`); return 2; }
  fs.writeFileSync(path.join(opts.out, "verification.json"), `${JSON.stringify(data, null, 2)}\n`);
  fs.writeFileSync(path.join(opts.out, "VERIFICATION.md"), render(data));
  const open = data.facts.length;
  process.stdout.write(`verification-report: ${data.findings.length} findings, ${open} production fact${open === 1 ? "" : "s"} to check, ${data.facts.filter((p) => p.check).length} with a proposed read-only check (${path.join(opts.out, "VERIFICATION.md")})\n`);
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { build, parseArgs, render };
