// Tests of plugins/security/skills/full/scripts/second-check.cjs, the second check of /security:full: the findings of
// medium severity and above go to the verification method (element-security:verify-finding), in batches, and the low
// ones keep Cloudflare's checker. Run through its command line and through Cloudflare's merge, which takes the verdicts.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { SECOND_CHECK: SCRIPT, CLOUDFLARE, run, cf, json, finding, mergedAudit, mergeArgs, promptedAudit, methodReply, fact } = require("./fake-audit.cjs");

test("prompts: medium and above go to the verification method in batches, low keeps Cloudflare's checker", () => {
  const severities = ["critical", "high", "high", "medium", "medium", "medium", "medium", "low", "low"];
  const { audit, report, repo } = mergedAudit(severities.map((s, i) => finding(i + 1, s)));
  const ids = json(report).findings.map((f) => [f.id, f.severity]);
  const out = path.join(audit, "check");
  const r = run(SCRIPT, ["prompts", "--findings", report, "--out", out, "--repo", repo, "--skill", CLOUDFLARE]);
  assert.equal(r.status, 0, r.stderr);
  const prompts = fs.readdirSync(out).filter((f) => f.endsWith(".md")).sort();
  assert.deepEqual(prompts, ["l001.md", "v001.md", "v002.md"]);
  const rows = (name) => JSON.parse(fs.readFileSync(path.join(out, name), "utf8").split("\n=== FINDINGS TO CHECK ===\n")[1].match(/\n(\[[\s\S]*?\n\])\n/)[1]);
  const v1 = rows("v001.md");
  const v2 = rows("v002.md");
  assert.equal(v1.length, 5, "5 findings in one batch of the method");
  assert.equal(v2.length, 2);
  assert.deepEqual([...v1, ...v2].map((x) => x.id).sort(), ids.filter(([, s]) => s !== "low").map(([id]) => id).sort());
  assert.deepEqual(rows("l001.md").map((x) => x.id).sort(), ids.filter(([, s]) => s === "low").map(([id]) => id).sort());
  const method = fs.readFileSync(path.join(out, "v001.md"), "utf8").split("\n=== FINDINGS TO CHECK ===\n")[0];
  assert.match(method, /## Step 3: argue against yourself/, "the method of the brick");
  assert.match(method, /forbidden excuses/i, "its devil's advocate sheet");
  assert.match(method, /"production_fact"/, "its output format");
  assert.match(method, /never run a command against a deployed system/i);
  assert.match(method, /Read files only/, "Cloudflare's read-only rule");
  assert.doesNotMatch(method, /\{\{[A-Z_]+/, "every prompt part is filled");
  const low = fs.readFileSync(path.join(out, "l001.md"), "utf8");
  assert.match(low, /^# Second check of security findings from an audit/, "Cloudflare's verify.md");
  assert.match(r.stdout, /7 findings of medium and above in 2 prompts of the verification method \(5 a prompt\), 2 low findings in 1 prompt of Cloudflare's checker/);
});

test("accept: the verdicts of the method and of Cloudflare's checker reach the findings through Cloudflare's merge", () => {
  const a = promptedAudit();
  const [f, g] = a.ids.v002;
  fs.writeFileSync(path.join(a.replies, "v001.json"), JSON.stringify(methodReply(a.ids.v001)));
  // A reply in a harness's text: the JSON object inside other words, with a duplicate merged into another verdict.
  fs.writeFileSync(path.join(a.replies, "v002.txt"), `Done.\n${JSON.stringify({ mode: "full", verdicts: [{ ...methodReply([f]).verdicts[0], merged_ids: [g], production_fact: fact("Is the key live?", "") }], chains: [], summary: {} })}\n`);
  const [lowA, lowB] = a.ids.l001;
  fs.writeFileSync(path.join(a.replies, "l001.json"), JSON.stringify({ verdicts: [
    { id: lowA, verdict: "confirmed", severity: "low", reason: "no limit", evidence: "src/db.js:1", input_controller: "anyone", before: "b", gain: "g", blast_radius: "own", preconditions: "none" },
    { id: lowB, verdict: "refuted", severity: "low", reason: "a limit exists", evidence: "src/db.js:2" },
  ] }));
  const r = run(SCRIPT, ["accept", "--check", a.check, "--replies", a.replies, "--out", a.results]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /9 verdicts for 9 findings/);
  assert.match(r.stdout, /--verdicts .*check-results --check-severity low/);
  const merge = cf("merge-units.cjs", [...mergeArgs(a.audit, a.repo), "--verdicts", a.results, "--check-severity", "low"]);
  assert.equal(merge.status, 0, merge.stderr);
  const checked = Object.fromEntries(json(a.report).findings.map((x) => [x.id, x.check]));
  const [v1, v2, v3, v4, v5] = a.ids.v001;
  assert.deepEqual([v1, v2, v3, v4, v5, f, g, lowA, lowB].map((id) => checked[id] && checked[id].verdict),
    ["confirmed", "primitive", "refuted", "not-security", "confirmed", "confirmed", "confirmed", "confirmed", "refuted"]);
  assert.equal(checked[v1].severity, "high", "the severity of the method, on Cloudflare's scale");
  assert.equal(checked[v4].severity, "low");
  assert.equal(checked[v2].would_need, "the id of another user's order");
  assert.equal(checked[v3].reason, "the router checks the owner");
  assert.equal(json(a.report).summary.second_check.missing, 0);
});

test("accept: the whole verdict of the method stays for the report, and no production fact counts as checked by a subagent", () => {
  const a = promptedAudit();
  fs.writeFileSync(path.join(a.replies, "v001.json"), JSON.stringify(methodReply(a.ids.v001)));
  run(SCRIPT, ["accept", "--check", a.check, "--replies", a.replies, "--out", a.results]);
  const kept = json(path.join(a.check, "verify-verdicts.json"));
  const first = kept.verdicts.find((v) => v.id === a.ids.v001[0]);
  assert.equal(first.verdict, "vrai positif");
  assert.equal(first.checker, "verify-finding");
  assert.equal(first.production_fact.question, "Is the orders route public in production?");
  assert.match(first.production_fact.check, /^curl -s/);
  assert.equal(first.production_fact.status, "question ouverte", "a subagent never runs the check: the driver asks the user");
  assert.equal(first.production_fact.result, undefined);
  assert.equal(kept.verdicts.find((v) => v.id === a.ids.v001[4]).production_fact.status, "aucun");
  assert.deepEqual(kept.chains.map((c) => c.links), [[a.ids.v001[1], a.ids.v001[0]]]);
});

test("accept: a prompt without a reply leaves its findings without a verdict, exit 3, and the other verdicts still apply", () => {
  const a = promptedAudit();
  fs.writeFileSync(path.join(a.replies, "v001.json"), JSON.stringify(methodReply(a.ids.v001)));
  fs.writeFileSync(path.join(a.replies, "l001.json"), "I could not finish.");
  const r = run(SCRIPT, ["accept", "--check", a.check, "--replies", a.replies, "--out", a.results]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /v002: no reply/);
  assert.match(r.stderr, /l001: /);
  const merge = cf("merge-units.cjs", [...mergeArgs(a.audit, a.repo), "--verdicts", a.results, "--check-severity", "low"]);
  assert.equal(merge.status, 0, merge.stderr);
  const s = json(a.report).summary.second_check;
  assert.equal(s.checked, 9);
  assert.equal(s.missing, 4);
});

test("prompts: without the verification method, it stops and says to give its directory", () => {
  const { audit, report } = mergedAudit([finding(1, "high")]);
  const r = run(SCRIPT, ["prompts", "--findings", report, "--out", path.join(audit, "check"), "--skill", CLOUDFLARE, "--method", audit]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /give --method the directory of the element-security:verify-finding skill/);
});
