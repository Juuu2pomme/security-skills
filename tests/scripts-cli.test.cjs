// Tests of the command line shared by the scripts of /security:full: the usage under --help, and the errors of an
// unknown option or an option without its value.
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const SCRIPTS = path.join(__dirname, "..", "plugins", "security", "skills", "full", "scripts");
// Each script with the arguments before its options (its command), and one option that takes a value.
const CASES = {
  "chain-search.cjs": [["prompt"], "--out"],
  "codex-reviewers.cjs": [["run"], "--out"],
  "plan-full.cjs": [[], "--repo"],
  "repo-map.cjs": [["prompt"], "--repo"],
  "second-check.cjs": [["prompts"], "--findings"],
  "verification-report.cjs": [[], "--out"],
};
const run = (script, args) => spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], { encoding: "utf8" });

for (const [script, [command, option]] of Object.entries(CASES)) {
  test(`${script}: --help prints its usage, an unknown option and an option without its value stop with exit 2`, () => {
    const help = run(script, [...command, "--help"]);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /^Usage:$/m);
    assert.match(help.stdout, new RegExp(`node ${script.replace(".", "\\.")}`));
    assert.doesNotMatch(help.stdout, /^ \*|\/\*\*|"use strict"/m, "the comment marks are gone");
    const unknown = run(script, [...command, "--nope", "x"]);
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /unknown argument --nope/);
    const missing = run(script, [...command, option]);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, new RegExp(`${option} needs a value`));
  });
}
