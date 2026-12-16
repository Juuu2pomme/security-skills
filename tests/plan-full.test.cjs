// Tests of plugins/security/skills/full/scripts/plan-full.cjs, run through its command line on small fake repositories,
// in the style of Cloudflare's own tests (upstream/cloudflare/skills/security-audit/unit-review/plan-units.test.cjs).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const test = require("node:test");

const SCRIPT = path.join(__dirname, "..", "plugins", "security", "skills", "full", "scripts", "plan-full.cjs");

// The tests must not read the git configuration of the machine that runs them.
process.env.GIT_CONFIG_GLOBAL = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gitconfig-")), "config");
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, "");
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_CEILING_DIRECTORIES = os.tmpdir();

// A small web app with a lockfile, so that the dependency check has something to read.
const APP = {
  "src/server.js": [
    "const express = require('express');",
    "const app = express();",
    "app.get('/api/items', (req, res) => res.json([]));",
    "app.post('/api/items', (req, res) => res.json(req.body));",
    "app.listen(3000);",
  ].join("\n"),
  "package.json": JSON.stringify({ name: "demo", version: "1.0.0", dependencies: { express: "4.18.2", "js-yaml": "4.1.0" } }),
  "package-lock.json": JSON.stringify({
    name: "demo", version: "1.0.0", lockfileVersion: 3, requires: true,
    packages: {
      "": { name: "demo", version: "1.0.0", dependencies: { express: "4.18.2", "js-yaml": "4.1.0" } },
      "node_modules/express": { version: "4.18.2", resolved: "https://registry.npmjs.org/express/-/express-4.18.2.tgz" },
      "node_modules/js-yaml": { version: "4.1.0", resolved: "https://registry.npmjs.org/js-yaml/-/js-yaml-4.1.0.tgz" },
    },
  }),
};

function repoWith(files, { name = "demo-app" } = {}) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "plan-full-")), name);
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  const run = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdio: "ignore" });
  run("init", "--quiet", "-b", "main");
  run("add", "-A");
  run("commit", "--quiet", "-m", "one");
  return dir;
}

function planFull(repo, args = [], { home } = {}) {
  home = home || fs.mkdtempSync(path.join(os.tmpdir(), "home-"));
  const result = spawnSync(process.execPath, [SCRIPT, "--repo", repo, "--json", ...args], {
    encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home, SECURITY_AUDIT_CONTAINER: "1" },
  });
  const json = result.status === 0 ? JSON.parse(result.stdout) : null;
  return { ...result, json, home };
}

const stepNames = (json) => json.steps.map((s) => s.step);
const ADVANCED = ["lifecycle pass", "entry-point pass", "dependency parsers", "history lens", "variant search", "chain step"];

test("by default, the full audit is Cloudflare's base audit: unit review, cross-unit pass, dependency check", () => {
  const r = planFull(repoWith(APP));
  assert.equal(r.status, 0, r.stderr);
  const steps = stepNames(r.json);
  assert.deepEqual(steps.slice(1, 4), ["unit review + second check", "cross-unit pass, round 1", "dependency check"]);
  for (const step of ADVANCED) assert.ok(!steps.includes(step), `${step} is an advanced pass`);
});

test("--deep adds Cloudflare's advanced passes after the base steps", () => {
  const r = planFull(repoWith(APP), ["--deep"]);
  assert.equal(r.status, 0, r.stderr);
  const steps = stepNames(r.json);
  assert.equal(steps[1], "unit review + second check");
  assert.ok(steps.includes("variant search"));
  assert.equal(steps.at(-2), "chain step", "Cloudflare's chain step, before our chain search");
  assert.ok(!steps.some((s) => /six-phase/.test(s)), "our --deep is not Cloudflare's six-phase request");
});

test("the estimate and Cloudflare's questions come before the start, for the steps that will run", () => {
  const repo = repoWith(APP);
  const base = planFull(repo).json;
  const deep = planFull(repo, ["--deep"]).json;
  assert.match(base.questions[0], new RegExp(`^May I start about ${base.agents} agent processes, 4 at a time, for about ${base.hours} hours`));
  assert.match(deep.questions[0], new RegExp(`^May I start about ${deep.agents} agent processes`));
  assert.ok(deep.agents > base.agents, "the advanced passes cost more agents");
  assert.equal(base.questions.filter((q) => /^May I start/.test(q)).length, 1);
  for (const json of [base, deep]) assert.ok(json.questions.some((q) => /send the names and versions of the public dependencies to OSV/.test(q)), "the OSV question");
  assert.ok(base.questions.some((q) => /read the source of the dependencies/.test(q)), "the dependency sources question of round 2");
  assert.ok(!base.questions.some((q) => /dependency-parser step/.test(q)), "no question for a pass that will not run");
  assert.ok(deep.questions.some((q) => /dependency-parser step/.test(q)));
});

test("the base plan names the advanced passes it leaves out, so that the report can say they were not asked", () => {
  const r = planFull(repoWith(APP));
  assert.ok(r.json.left_out.includes("variant search"));
  assert.ok(r.json.left_out.includes("chain step"));
  assert.deepEqual(planFull(repoWith(APP), ["--deep"]).json.left_out, []);
});

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

test("the report goes to ~/security-audits/<repo>/<date>-full, and a second run of the day gets its own directory", () => {
  const repo = repoWith(APP, { name: "shop" });
  const first = planFull(repo);
  assert.equal(first.json.out, path.join(first.home, "security-audits", "shop", `${today()}-full`));
  fs.mkdirSync(first.json.out, { recursive: true });
  const second = planFull(repo, [], { home: first.home });
  assert.equal(second.json.out, path.join(first.home, "security-audits", "shop", `${today()}-full-2`));
});

test("--out chooses another output directory", () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "reports-")), "audit");
  assert.equal(planFull(repoWith(APP), ["--out", out]).json.out, out);
});

test("an output directory inside the audited repository is refused", () => {
  const repo = repoWith(APP);
  const r = planFull(repo, ["--out", path.join(repo, "audit")]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /inside the audited repository/);
});

test("a repository with tracked symbolic links stops with Cloudflare's question, and the user's answer goes through", () => {
  const repo = repoWith(APP);
  fs.symlinkSync("server.js", path.join(repo, "src", "alias.js"));
  execFileSync("git", ["-C", repo, "add", "-A"]);
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "link"]);
  const stopped = planFull(repo);
  assert.equal(stopped.status, 11);
  assert.match(stopped.stderr, /src\/alias\.js/);
  assert.equal(planFull(repo, ["--skip-symlinks"]).status, 0);
});

test("without --json, the plan is text for the agent: output directory, steps, passes left out, questions", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "home-"));
  const r = spawnSync(process.execPath, [SCRIPT, "--repo", repoWith(APP, { name: "shop" })], {
    encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home, SECURITY_AUDIT_CONTAINER: "1" },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(path.join(home, "security-audits", "shop", `${today()}-full`)));
  assert.match(r.stdout, /1\. repository map \(scripts\/repo-map\.cjs\): 1 agent/);
  assert.match(r.stdout, /2\. unit review \+ second check/);
  assert.match(r.stdout, /Left out \(add --deep\):.*variant search/);
  assert.match(r.stdout, /Ask the user:\n {2}- May I start about \d+ agent processes/);
});

test("the plan maps the whole repository with one agent before the unit review, and the estimate counts that agent", () => {
  const repo = repoWith(APP);
  for (const args of [[], ["--deep"]]) {
    const json = planFull(repo, args).json;
    const steps = stepNames(json);
    assert.equal(steps[0], "repository map");
    assert.equal(steps[1], "unit review + second check");
    const map = json.steps[0];
    assert.equal(map.agents, 1);
    assert.match(map.why, /identities/);
    const counted = json.steps.reduce((n, s) => n + (typeof s.agents === "number" ? s.agents : 0) + (s.check ? 1 : 0), 0);
    assert.equal(json.agents, counted, "the total is the sum of the steps, map included");
    assert.match(json.questions[0], new RegExp(`^May I start about ${json.agents} agent processes`));
  }
});

test("the estimate states the second check: medium and above by the verification method in batches, low by Cloudflare's checker", () => {
  const repo = repoWith(APP);
  for (const args of [[], ["--deep"]]) {
    const json = planFull(repo, args).json;
    assert.deepEqual(json.second_check, { method: "element-security:verify-finding", from: "medium", batch: 5, low: "Cloudflare's checker", low_batch: 10 });
    const unit = json.steps.find((s) => s.step === "unit review + second check");
    assert.equal(unit.agents, json.units + Math.max(1, Math.ceil((json.units * 0.8) / 5)), "one check agent for each 5 findings the units are expected to give");
    for (const s of json.steps.filter((x) => x.check)) assert.match(s.check, /verification method, 1 agent for each 5; low .*1 agent for each 10/);
    assert.match(json.questions[0], /5 findings of medium severity and above in each agent of the second check/);
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "home-"));
  const text = spawnSync(process.execPath, [SCRIPT, "--repo", repo], { encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home, SECURITY_AUDIT_CONTAINER: "1" } }).stdout;
  assert.match(text, /Second check: medium and above by element-security:verify-finding, 5 findings per agent; low by Cloudflare's checker, 10 per agent\./);
});

test("the base audit ends with a chain search after the second checks, with one agent counted", () => {
  const repo = repoWith(APP);
  for (const args of [[], ["--deep"]]) {
    const json = planFull(repo, args).json;
    const last = json.steps.at(-1);
    assert.equal(last.step, "chain search");
    assert.equal(last.pass, "base");
    assert.equal(last.agents, 1);
    assert.match(last.why, /refuted/);
    assert.match(last.why, /repository map/);
    assert.ok(last.check, "its new findings get the second check");
  }
});
