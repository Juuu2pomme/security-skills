// Tests of plugins/security/skills/full/scripts/chain-search.cjs, the chain search of /security:full after the second
// checks: run through its command line on a small audit, then through Cloudflare's cross-unit merge and final report,
// which take its prompt index and its replies.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { FULL, SECOND_CHECK, CLOUDFLARE, run, cf, json, finding, mergedAudit, checkedAudit } = require("./fake-audit.cjs");

const SCRIPT = path.join(FULL, "scripts", "chain-search.cjs");
const REPO_MAP = path.join(FULL, "scripts", "repo-map.cjs");

/** The repository map of the audit, accepted by repo-map.cjs from the reply of a map agent, with one chain. */
function withMap(audit) {
  const reply = path.join(audit, "map-reply.json");
  fs.writeFileSync(reply, JSON.stringify({ entries: [
    { kind: "tool", name: "refund", where: "src/api.js:30", does: "refunds an order", acts_as: "the shop key", arguments_from: "the support model" },
    { kind: "chain", steps: ["src/db.js:5: a customer writes a note", "src/api.js:30: the support model reads it and can refund"], question: "Can a note make the model refund another order?" },
  ], notes: "" }));
  assert.equal(run(REPO_MAP, ["accept", "--reply", reply, "--out", path.join(audit, "map"), "--skill", CLOUDFLARE]).status, 0);
}

const dataOf = (file) => fs.readFileSync(file, "utf8").split("\n=== CROSS-UNIT DATA ===\n")[1];
const block = (data, heading) => (data.split(`\n## ${heading}\n`)[1] || "").split("\n## ")[0];

test("prompt: one agent gets the confirmed findings, the primitives, the dismissed ones, the checkers' chains, and the chains of the map", () => {
  const a = checkedAudit();
  withMap(a.audit);
  const dir = path.join(a.audit, "chain-search", "prompts");
  const r = run(SCRIPT, ["prompt", "--out", a.audit, "--repo", a.repo, "--skill", CLOUDFLARE]);
  assert.equal(r.status, 0, r.stderr);
  const prompt = fs.readFileSync(path.join(dir, "c001.md"), "utf8");
  const [instructions] = prompt.split("\n=== CROSS-UNIT DATA ===\n");
  assert.match(instructions, /^# Chain search of a security audit/);
  assert.match(instructions, /Read files only/, "Cloudflare's read-only rule");
  assert.match(instructions, /"sources"/, "Cloudflare's finding fields, for its merge");
  assert.doesNotMatch(prompt, /\{\{[A-Z_]+/, "every prompt part is filled");
  const data = dataOf(path.join(dir, "c001.md"));
  const [v1, v2, v3, v4] = a.ids.v001;
  const [, lowB] = a.ids.l001;
  assert.match(block(data, "Confirmed findings"), new RegExp(`--- ${v1}`));
  assert.match(block(data, "Primitives"), new RegExp(`--- ${v2}[\\s\\S]*would_need: the id of another user's order`));
  const dismissed = block(data, "Dismissed by a second check");
  assert.doesNotMatch(block(data, "Index of all findings"), /undefined/);
  for (const id of [v3, v4, lowB]) assert.match(dismissed, new RegExp(`--- ${id}`), "a refuted or not-security finding can still be a link");
  assert.match(dismissed, /the router checks the owner/, "with the reason of the check");
  assert.match(block(data, "Chains that the checkers proposed"), new RegExp(`${v2}, ${v1}`));
  assert.match(block(data, "Chains of the repository map"), /src\/db\.js:5: a customer writes a note[\s\S]*Can a note make the model refund another order\?/);
  const items = json(path.join(dir, "items.json"));
  assert.equal(items.kind, "chains");
  assert.deepEqual(items.packets.map((p) => p.name), ["c001"]);
  assert.ok(items.packets[0].sources.includes(v3));
  assert.match(r.stdout, /1 chain prompt/);
});

test("its reply goes through Cloudflare's merge, gets the second check, and reaches the final report as a chain finding", () => {
  const a = checkedAudit();
  const base = path.join(a.audit, "chain-search");
  assert.equal(run(SCRIPT, ["prompt", "--out", a.audit, "--repo", a.repo, "--skill", CLOUDFLARE]).status, 0);
  const [v1, , v3] = a.ids.v001;
  fs.mkdirSync(path.join(base, "replies"));
  fs.writeFileSync(path.join(base, "replies", "c001.json"), JSON.stringify({ resolutions: [], groups: [], findings: [{
    title: "a refuted check joins a confirmed one", severity: "high", confidence: "high", category: "broken-access-control", cwe: null, file: "src/api.js", line: 20,
    attacker: "any signed-in user", path: `${v3} (src/api.js:3) -> ${v1} (src/api.js:1)`, missing_control: "an ownership check", impact: "refunds another user's order", fix: "check the owner", tracked: null, sources: [v3, v1] }], notes: "" }));
  const mergeArgs = ["--report", a.report, "--packets", path.join(base, "prompts"), "--replies", path.join(base, "replies"), "--out", path.join(base, "merge"), "--repo", a.repo];
  const merged = cf("cross-unit.cjs", mergeArgs);
  assert.equal(merged.status, 0, merged.stderr);
  const pass = path.join(base, "merge", "cross-unit.json");
  const [chain] = json(pass).findings;
  assert.deepEqual(chain.sources, [v3, v1]);
  // The second check of its new finding: a high finding goes to the verification method.
  const check = path.join(base, "check");
  assert.equal(run(SECOND_CHECK, ["prompts", "--findings", pass, "--report", a.report, "--out", check, "--repo", a.repo, "--skill", CLOUDFLARE]).status, 0);
  assert.deepEqual(json(path.join(check, "batches.json")).prompts.map((p) => [p.name, p.ids]), [["v001", [chain.id]]]);
  fs.mkdirSync(path.join(base, "check-replies"));
  fs.writeFileSync(path.join(base, "check-replies", "v001.json"), JSON.stringify({ mode: "full", verdicts: [{ id: chain.id, verdict: "vrai positif", kind: "exploitable", severity: "haute", reason: "both links hold", evidence: "src/api.js:20", production_fact: { question: "Is the refund route public?", check: "GET /api/refunds" } }], chains: [], summary: {} }));
  assert.equal(run(SECOND_CHECK, ["accept", "--check", check, "--replies", path.join(base, "check-replies"), "--out", path.join(base, "check-results")]).status, 0);
  assert.equal(cf("cross-unit.cjs", [...mergeArgs, "--verdicts", path.join(base, "check-results"), "--check-severity", "low"]).status, 0);
  assert.equal(json(pass).findings[0].check.verdict, "confirmed");
  const report = cf("final-report.cjs", ["--out", a.audit, "--repo", a.repo]);
  assert.ok([0, 3].includes(report.status), report.stderr);
  const final = json(path.join(a.audit, "final.json"));
  const found = final.findings.find((f) => f.id === chain.id);
  assert.equal(found.step, "chain step");
  assert.ok(final.steps.passes.includes("chains"));
  assert.ok(!final.gaps.some((g) => /no second check/.test(g)), final.gaps.join("\n"));
});

test("with nothing to join, no prompt, and the final report says why the chain step had nothing to do", () => {
  const a = mergedAudit([finding(1, "low")]);
  const r = run(SCRIPT, ["prompt", "--out", a.audit, "--repo", a.repo, "--skill", CLOUDFLARE]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(a.audit, "chain-search", "prompts", "c001.md")));
  assert.match(r.stdout, /no chain prompt: 1 weakness and no chain of the map or of the checkers/);
  cf("final-report.cjs", ["--out", a.audit, "--repo", a.repo]);
  assert.ok(json(path.join(a.audit, "final.json")).steps.nothing_to_do.some((s) => /^chain step \(1 weakness/.test(s)));
});

test("prompt: the chains that the checkers proposed do not depend on the order in which the file system lists files", () => {
  const prompts = [[], ["--require", path.join(__dirname, "reverse-readdir.cjs")]].map((preload) => {
    const a = checkedAudit();
    for (let n = 1; n <= 25; n += 1) {
      const dir = path.join(a.audit, "checks", `batch-${String(n).padStart(2, "0")}`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "verify-verdicts.json"), JSON.stringify({ verdicts: [], chains: [{ id: `chain-${n}`, links: ["a", "b"], verdict: "vrai positif" }] }));
    }
    const r = require("node:child_process").spawnSync(process.execPath, [...preload, SCRIPT, "prompt", "--out", a.audit, "--repo", a.repo, "--skill", CLOUDFLARE], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return block(dataOf(path.join(a.audit, "chain-search", "prompts", "c001.md")), "Chains that the checkers proposed");
  });
  assert.match(prompts[0], /chain-1 \(/);
  assert.equal(prompts[1], prompts[0]);
});
