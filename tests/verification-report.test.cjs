// Tests of plugins/security/skills/full/scripts/verification-report.cjs: for each finding of the final report, its
// verdict of verification and its deployment fact, and the production facts to check, in French. Run through its
// command line after Cloudflare's final report of a small audit.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { FULL, run, cf, json, checkedAudit } = require("./fake-audit.cjs");

const SCRIPT = path.join(FULL, "scripts", "verification-report.cjs");

function reported() {
  const a = checkedAudit();
  const final = cf("final-report.cjs", ["--out", a.audit, "--repo", a.repo]);
  assert.ok([0, 3].includes(final.status), final.stderr);
  const r = run(SCRIPT, ["--out", a.audit]);
  assert.equal(r.status, 0, r.stderr);
  return { ...a, r, data: json(path.join(a.audit, "verification.json")), md: fs.readFileSync(path.join(a.audit, "VERIFICATION.md"), "utf8") };
}

test("each finding of the final report has its verdict of verification and its deployment fact", () => {
  const { audit, data } = reported();
  const final = json(path.join(audit, "final.json"));
  const ids = [...final.findings, ...final.primitives, ...final.refuted].map((f) => f.id).sort();
  assert.deepEqual(data.findings.map((f) => f.id).sort(), ids);
  for (const f of data.findings) {
    assert.ok(f.verification && f.verification.verdict, `${f.id} has a verdict`);
    assert.ok(f.deployment && f.deployment.status, `${f.id} has a deployment fact`);
    assert.ok(["critique", "haute", "moyenne", "basse"].includes(f.severity), `${f.id} has its severity, refuted ones too`);
  }
});

test("the verdict says which checker gave it: the method for medium and above, Cloudflare's checker for low", () => {
  const { data, ids } = reported();
  const byId = Object.fromEntries(data.findings.map((f) => [f.id, f]));
  const [v1, v2] = ids.v001;
  const [lowA] = ids.l001;
  assert.equal(byId[v1].verification.checker, "méthode de vérification");
  assert.equal(byId[v1].verification.verdict, "vrai positif, exploitable");
  assert.equal(byId[v2].verification.verdict, "vrai positif, primitive");
  assert.equal(byId[lowA].verification.checker, "seconde vérification de Cloudflare");
  assert.equal(byId[lowA].verification.verdict, "confirmée");
  assert.equal(byId[ids.v001[4]].deployment.status, "aucun", "the code alone settles it");
});

test("a low finding, checked by Cloudflare's checker, gets an open deployment question built from the finding", () => {
  const { data, md, ids } = reported();
  const byId = Object.fromEntries(data.findings.map((f) => [f.id, f]));
  const [lowA, lowB] = ids.l001;
  const low = byId[lowA].deployment;
  assert.equal(low.status, "question ouverte");
  assert.equal(low.origin, "finding", "the driver writes the fact itself with the deployment-question method");
  assert.match(low.question, /src\/api\.js:8/);
  assert.ok(data.facts.find((x) => x.id === low.fact).findings.includes(lowA), "listed with the production facts");
  assert.equal(byId[lowB].deployment.status, "aucun", "a refuted finding has nothing to check in production");
  assert.doesNotMatch(md, /non examiné/);
});

test("the production facts to check: one for each open question, with its findings and the read-only check that is only proposed", () => {
  const { data, md, ids } = reported();
  const [v1] = ids.v001;
  const route = data.facts.find((x) => /orders route public/.test(x.question));
  assert.deepEqual(route.findings, [v1]);
  assert.match(route.check, /^curl -s/);
  assert.equal(route.status, "question ouverte");
  const key = data.facts.filter((x) => x.question === "Is the key live?");
  assert.equal(key.length, 1, "one fact for one question");
  assert.deepEqual(key[0].findings.sort(), [...ids.v002].sort());
  assert.match(md, /^## Verdict et fait de déploiement de chaque faille$/m);
  assert.match(md, /^## Faits de production à vérifier$/m);
  assert.match(md, /Vérification proposée, en lecture seule, à lancer seulement avec votre accord : `curl -s/);
  assert.doesNotMatch(md, /[\u2013\u2014]/, "no em dash or en dash in French text");
});

test("without the final report, it stops and says which script to run first", () => {
  const a = checkedAudit();
  const r = run(SCRIPT, ["--out", a.audit]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /final-report\.cjs/);
});
