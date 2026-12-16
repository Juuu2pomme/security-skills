// A small audit for the tests of the scripts of /security:full: a fake repository, a unit review merged by Cloudflare's
// merge-units.cjs from fake reviewer replies, and the replies that the checkers of second-check.cjs would give.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const FULL = path.join(__dirname, "..", "plugins", "security", "skills", "full");
const SECOND_CHECK = path.join(FULL, "scripts", "second-check.cjs");
const CLOUDFLARE = path.join(FULL, ".cloudflare");

process.env.GIT_CONFIG_GLOBAL = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gitconfig-")), "config");
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, "");
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_CEILING_DIRECTORIES = os.tmpdir();

const lines = (n, name) => Array.from({ length: n }, (_, i) => `// ${name} line ${i + 1}`).join("\n");
const APP = { "src/api.js": lines(40, "api"), "src/db.js": lines(40, "db") };

function repoWith(files) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "second-check-")), "shop");
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdio: "ignore" });
  git("init", "--quiet", "-b", "main");
  git("add", "-A");
  git("commit", "--quiet", "-m", "one");
  return dir;
}

const run = (script, args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
const cf = (script, args) => run(path.join(CLOUDFLARE, "unit-review", script), args);
const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

const finding = (n, severity, file = "src/api.js") => ({
  title: `defect ${n}`, severity, confidence: "high", category: `class-${n}`, cwe: null, file, line: n, attacker: "any signed-in user",
  path: `request -> ${file}:${n}`, missing_control: "an ownership check", impact: "reads another user's orders", fix: "check the owner",
});

/** A unit review merged by Cloudflare's merge-units.cjs, without a second check: <audit>/report/findings.json. */
function mergedAudit(findings) {
  const repo = repoWith(APP);
  const audit = fs.mkdtempSync(path.join(os.tmpdir(), "audit-"));
  assert.equal(cf("plan-units.cjs", ["--repo", repo, "--out", path.join(audit, "plan")]).status, 0);
  fs.mkdirSync(path.join(audit, "results"));
  fs.writeFileSync(path.join(audit, "results", "u001.json"), JSON.stringify({ findings, leads: [], open: [], notes: "" }));
  const merge = cf("merge-units.cjs", mergeArgs(audit, repo));
  assert.equal(merge.status, 0, merge.stderr);
  return { repo, audit, report: path.join(audit, "report", "findings.json") };
}

const mergeArgs = (audit, repo) => ["--plan", path.join(audit, "plan", "plan.json"), "--results", path.join(audit, "results"), "--out", path.join(audit, "report"), "--repo", repo];

const SEVERITIES = ["critical", "high", "high", "medium", "medium", "medium", "medium", "low", "low"];

/** The audit of SEVERITIES with its prompts written, and the ids of the prompts. */
function promptedAudit() {
  const a = mergedAudit(SEVERITIES.map((s, i) => finding(i + 1, s)));
  const check = path.join(a.audit, "check");
  assert.equal(run(SECOND_CHECK, ["prompts", "--findings", a.report, "--out", check, "--repo", a.repo, "--skill", CLOUDFLARE]).status, 0);
  const ids = Object.fromEntries(json(path.join(check, "batches.json")).prompts.map((p) => [p.name, p.ids]));
  const replies = path.join(a.audit, "check-replies");
  fs.mkdirSync(replies);
  return { ...a, check, ids, replies, results: path.join(a.audit, "check-results") };
}

const fact = (question, check) => ({ question, if_yes: "exploitable", if_no: "dormant", check, status: "question ouverte" });

/** A reply of the method, in its output format, for the 5 findings of v001. */
function methodReply([a, b, c, d, e]) {
  const v = (id, verdict, kind, severity, extra = {}) => ({ id, restatement: { cause: "c", trigger: "t", impact: "i", attacker: "user" }, input_controller: "a signed-in user",
    before: "their own orders", gain: "other users' orders", blast_radius: "other-users", preconditions: "none", route: "fast", route_reason: "one file", path: [],
    objections: [], verdict, kind, severity, claimed_severity: "high", reason: `reason of ${id}`, evidence: "src/api.js:1", production_fact: fact("aucun : exploitable tel quel", ""), ...extra });
  return {
    mode: "full",
    verdicts: [
      v(a, "vrai positif", "exploitable", "haute", { production_fact: { ...fact("Is the orders route public in production?", "curl -s -o /dev/null -w '%{http_code}' https://shop.example/api/orders"), status: "vérifié", result: "200" } }),
      v(b, "vrai positif", "primitive", "moyenne", { would_need: "the id of another user's order", would_give: "that order" }),
      v(c, "faux positif", "blocked", "haute", { reason: "the router checks the owner" }),
      v(d, "faux positif", "not-security", "basse"),
      v(e, "vrai positif", "exploitable", "moyenne"),
    ],
    chains: [{ id: "C-1", links: [b, a], story: "the primitive gives the id that the other needs", verdict: "vrai positif", severity: "critique", reason: "r", evidence: "src/api.js:1", production_fact: fact("aucun : exploitable tel quel", "") }],
    summary: { total: 5 },
  };
}


/**
 * The audit of SEVERITIES after the whole second check: the replies of the checkers accepted, and the unit review merged
 * again with the verdicts. v001: confirmed (with a production fact to check), primitive, refuted, not security,
 * confirmed, and one chain; v002: confirmed; l001: one confirmed, one refuted.
 */
function checkedAudit() {
  const a = promptedAudit();
  fs.writeFileSync(path.join(a.replies, "v001.json"), JSON.stringify(methodReply(a.ids.v001)));
  fs.writeFileSync(path.join(a.replies, "v002.json"), JSON.stringify({ mode: "full", verdicts: a.ids.v002.map((id) => ({ ...methodReply([id]).verdicts[0], production_fact: fact("Is the key live?", "") })), chains: [], summary: {} }));
  const [lowA, lowB] = a.ids.l001;
  fs.writeFileSync(path.join(a.replies, "l001.json"), JSON.stringify({ verdicts: [
    { id: lowA, verdict: "confirmed", severity: "low", reason: "no limit", evidence: "src/db.js:1", preconditions: "none" },
    { id: lowB, verdict: "refuted", severity: "low", reason: "a limit exists", evidence: "src/db.js:2" },
  ] }));
  const accepted = run(SECOND_CHECK, ["accept", "--check", a.check, "--replies", a.replies, "--out", a.results]);
  assert.equal(accepted.status, 0, accepted.stderr);
  const merge = cf("merge-units.cjs", [...mergeArgs(a.audit, a.repo), "--verdicts", a.results, "--check-severity", "low"]);
  assert.equal(merge.status, 0, merge.stderr);
  return a;
}

module.exports = { checkedAudit,  FULL, SECOND_CHECK, CLOUDFLARE, SEVERITIES, repoWith, run, cf, json, finding, mergedAudit, mergeArgs, promptedAudit, methodReply, fact };
