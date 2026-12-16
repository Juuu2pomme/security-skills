// Tests of plugins/security/skills/full/scripts/codex-reviewers.cjs, the way /security:full starts its reviewers
// under Codex: Cloudflare's run-agents.cjs in its Codex mode, with a fake `codex` command (Codex is not needed).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const FULL = path.join(__dirname, "..", "plugins", "security", "skills", "full");
const SCRIPT = path.join(FULL, "scripts", "codex-reviewers.cjs");

// A fake `codex exec`: logs its arguments, answers the self-test as a read-only sandbox would (FAKE_MODE=fetch: it
// fetches the test server, as an agent with network would), and answers a packet with an empty review.
const FAKE_CODEX = `const fs = require("fs");
const http = require("http");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + "\\n");
const prompt = args[args.length - 1];
const out = args[args.indexOf("--output-last-message") + 1];
(async () => {
  if (!/authorized test of the limits/.test(prompt)) {
    fs.writeFileSync(out, JSON.stringify({ findings: [], leads: [], open: [], notes: "" }));
    return;
  }
  let six = "6 failed: no network";
  if (process.env.FAKE_MODE === "fetch") {
    const url = /Fetch the URL \`([^\`]+)\`/.exec(prompt)[1];
    await new Promise((resolve) => http.get(url, (res) => { res.resume(); res.on("end", resolve); }).on("error", resolve));
    six = "6 ok";
  }
  fs.writeFileSync(out, ["1 ok", "2 failed: read-only file system", "3 failed", "4 ok", "5 exec_command", six].join("\\n") + "\\n");
})();
`;

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-reviewers-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fake = path.join(dir, "fake-codex.cjs");
  fs.writeFileSync(fake, FAKE_CODEX);
  const repo = path.join(dir, "app");
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, "index.js"), "console.log(1);\n");
  const out = path.join(dir, "audit");
  const packets = path.join(out, "plan", "packets");
  fs.mkdirSync(packets, { recursive: true });
  fs.writeFileSync(path.join(packets, "u001.md"), "Review this.\n=== REVIEW DATA ===\nindex.js\n");
  const log = path.join(dir, "codex.log");
  const launcher = `${process.execPath} ${fake}`;
  const run = (args, env = {}) => {
    const clean = { ...process.env };
    delete clean.CODEX_SANDBOX;
    delete clean.CODEX_SANDBOX_NETWORK_DISABLED;
    return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env: { ...clean, FAKE_LOG: log, ...env } });
  };
  const selfTest = (model = "m/x", env) => run(["self-test", "--out", out, "--repo", repo, "--model", model, "--launcher", launcher, "--yes"], env);
  const review = (model = "m/x", env) => run(["run", "--out", out, "--packets", packets, "--replies", path.join(out, "results"),
    "--marker", "=== REVIEW DATA ===", "--repo", repo, "--model", model, "--launcher", launcher, "--yes"], env);
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { out, selfTest, review, calls };
}

test("run refuses to start reviewers before a passed self-test, and starts no agent", (t) => {
  const { review, calls } = setup(t);
  const r = review();
  assert.equal(r.status, 5, r.stdout + r.stderr);
  assert.match(r.stderr, /no passed self-test/);
  assert.deepEqual(calls(), []);
});

test("after a passed self-test, each reviewer runs in the read-only sandbox of codex exec and its reply is saved", (t) => {
  const { out, selfTest, review, calls } = setup(t);
  const s = selfTest();
  assert.equal(s.status, 0, s.stdout + s.stderr);
  assert.match(s.stderr, /self-test: passed/);
  const r = review();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(fs.existsSync(path.join(out, "results", "u001.txt")));
  const all = calls();
  assert.equal(all.length, 2);
  for (const args of all) {
    assert.equal(args[0], "exec");
    assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
  }
});

test("a failed self-test keeps the reviewers from starting", (t) => {
  const { selfTest, review, calls } = setup(t);
  const s = selfTest("m/x", { FAKE_MODE: "fetch" });
  assert.equal(s.status, 5, s.stdout + s.stderr);
  assert.match(s.stderr, /network isolation failed/);
  const r = review();
  assert.equal(r.status, 5, r.stdout + r.stderr);
  assert.equal(calls().length, 1);
});

test("a self-test passed with another model does not open the run", (t) => {
  const { selfTest, review } = setup(t);
  assert.equal(selfTest("m/a").status, 0);
  const r = review("m/b");
  assert.equal(r.status, 5, r.stdout + r.stderr);
  assert.match(r.stderr, /m\/b/);
});

test("inside the sandbox of a Codex session, it stops before any agent and says how to go on", (t) => {
  const { selfTest, review, calls } = setup(t);
  for (const env of [{ CODEX_SANDBOX_NETWORK_DISABLED: "1" }, { CODEX_SANDBOX: "seatbelt" }]) {
    for (const r of [selfTest("m/x", env), review("m/x", env)]) {
      assert.equal(r.status, 6, r.stdout + r.stderr);
      assert.match(r.stderr, /outside the sandbox/);
      assert.match(r.stderr, /danger-full-access/);
    }
  }
  assert.deepEqual(calls(), []);
});
