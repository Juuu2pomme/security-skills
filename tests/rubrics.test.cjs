// Tests of the rubrics of /security:full: the common checklist as a companion rubric, the size cap that names what it
// leaves out, the Next.js, Supabase and Vercel framework sections. Run through the command line of Cloudflare's planner
// and final report on small fake repositories, in the style of their own tests (unit-review/plan-units.test.cjs).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const test = require("node:test");

// The path that /security:full runs: the Cloudflare skill through the symlink of the plugin.
const SKILL = path.join(__dirname, "..", "plugins", "security", "skills", "full", ".cloudflare");
const CHECKLIST = path.join(__dirname, "..", "plugins", "element-security", "skills", "checklist");
const DATA_MARKER = "=== REVIEW DATA ===";

// The tests must not read the git configuration of the machine that runs them.
process.env.GIT_CONFIG_GLOBAL = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gitconfig-")), "config");
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, "");
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_CEILING_DIRECTORIES = os.tmpdir();

function repoWith(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rubrics-repo-"));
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

const node = (script, args) => spawnSync(process.execPath, [path.join(SKILL, script), ...args], { encoding: "utf8" });

/** Runs the planner on the files; returns the repository, the output, the plan, the first unit and its packet. */
function plan(files) {
  const repo = repoWith(files);
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rubrics-out-")), "plan");
  const r = node("unit-review/plan-units.cjs", ["--repo", repo, "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const json = JSON.parse(fs.readFileSync(path.join(out, "plan.json"), "utf8"));
  const unit = json.units[0];
  return { repo, out, plan: json, unit, packet: fs.readFileSync(path.join(out, unit.packet), "utf8") };
}

/** The instructions of a packet: what comes before the data. */
const instructions = (packet) => packet.slice(0, packet.indexOf(`\n${DATA_MARKER}\n`));

const SUPABASE_VITE = {
  "src/lib/supabase.ts": [
    "import { createClient } from '@supabase/supabase-js';",
    "export const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY);",
    "export async function listNotes() {",
    "  const { data } = await supabase.from('notes').select('*');",
    "  return data;",
    "}",
  ].join("\n"),
};

test("a repository with Supabase and a VITE_ key gets the common checklist in its packet, and plan.json lists it", () => {
  const { unit, packet } = plan(SUPABASE_VITE);
  const text = instructions(packet);
  assert.match(text, /^## Common checklist$/m);
  assert.match(text, /^### Public environment variables and secrets$/m);
  assert.match(text, /^### Supabase, Firebase and Convex access rules$/m);
  assert.ok(text.indexOf("## Common checklist") > text.indexOf("## Attack classes"), "after Cloudflare's classes");
  const checklist = unit.companions.find((c) => c.file === "security-skills/COMMON-CHECKLIST.md");
  assert.ok(checklist, JSON.stringify(unit.companions));
  assert.ok(checklist.sections.includes("Supabase, Firebase and Convex access rules"));
});

test("plain code gets no common checklist", () => {
  const { unit, packet } = plan({ "lib/math.py": "def add(a, b):\n    return a + b\n" });
  assert.doesNotMatch(packet, /^## Common checklist$/m);
  assert.deepEqual(unit.companions, []);
});

test("each section of the checklist rubric names its sheets of the checklist brick, and they exist", () => {
  const { checklistParts } = require(path.join(SKILL, "security-skills", "rubrics.cjs"));
  const parts = checklistParts(SKILL);
  assert.ok(parts.sections.length >= 5);
  for (const s of parts.sections) {
    assert.ok(s.sources.length, `${s.name} has no Source: line`);
    for (const source of s.sources) assert.ok(fs.existsSync(path.join(CHECKLIST, source)), `${s.name}: ${source}`);
  }
});

// OAuth code and many model calls: AI-AND-LLM.md and WEB-PROTOCOL-AND-AUTH.md both pass the threshold, and their
// sections together are far above the 6144-byte cap of the companion text.
const OAUTH = [
  "export async function oauthCallback(request, env) {",
  "  const { code, state } = parseQuery(request.url);",
  "  const session = await loadSession(request.headers.get('cookie'));",
  "  if (state !== session.oauthState) throw new Error('csrf');",
  "  const token = await exchange(code, env.OIDC_CLIENT_SECRET, session.redirect_uri);",
  "  const claims = verifyJwt(token.id_token, jwks, { issuer, audience });",
  "  return login(session, claims.sub);",
  "}",
].join("\n");
const LLM = "const reply = await openai.chat.completions.create({ prompt, tool_call, embedding, mcp, agent, system_prompt, markdown });\n".repeat(20);
const OVER_CAP = { "src/auth/llm_login.ts": `${OAUTH}\n${LLM}`, "src/llm/prompt_tools.ts": `${OAUTH}\n${LLM}` };

test("over the cap, the best rubric keeps its core and its best section, and the packet and plan.json name what left", () => {
  const { unit, packet } = plan(OVER_CAP);
  const text = instructions(packet);
  const [best] = unit.companions;
  assert.equal(best.file, "AI-AND-LLM.md");
  assert.ok(best.sections.length >= 1);
  assert.match(text, /^### From AI-AND-LLM\.md$/m);
  assert.match(text, /^#### Core discipline$/m);
  assert.match(text, new RegExp(`^#### ${best.sections[0]}$`, "m"));
  const left = unit.rubrics_left_out;
  assert.ok(Array.isArray(left) && left.length, "plan.json lists the rubrics left out");
  const web = left.find((l) => l.rubric === "WEB-PROTOCOL-AND-AUTH.md");
  assert.deepEqual([web.status, web.reason], ["dropped", "size"]);
  assert.match(text, /^## Rubrics left out of this packet$/m);
  const named = text.slice(text.indexOf("## Rubrics left out of this packet"));
  for (const l of left) assert.ok(named.includes(l.rubric), l.rubric);
});

test("the final report lists the rubrics left out or cut, unit by unit", () => {
  // Two units: one over the cap, one plain.
  const files = { ...OVER_CAP, ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`lib/m${i}.py`, `def f${i}(a):\n    return a + ${i}\n`])) };
  const { repo, out, plan: p } = plan(files);
  const run = path.dirname(out);
  assert.ok(p.units.length >= 2, `${p.units.length} units`);
  fs.mkdirSync(path.join(run, "results"));
  for (const u of p.units) fs.writeFileSync(path.join(run, "results", `${u.id}.json`), JSON.stringify({ findings: [], leads: [], open: [], notes: "read" }));
  const merge = node("unit-review/merge-units.cjs", ["--plan", path.join(out, "plan.json"), "--results", path.join(run, "results"), "--out", path.join(run, "report"), "--repo", repo]);
  assert.equal(merge.status, 0, merge.stderr);
  node("unit-review/final-report.cjs", ["--out", run, "--repo", repo]);
  const report = fs.readFileSync(path.join(run, "FINAL-REPORT.md"), "utf8");
  const over = p.units.find((u) => u.rubrics_left_out);
  const plain = p.units.find((u) => !u.rubrics_left_out);
  assert.match(report, /^- Rubrics left out or cut, unit by unit \(their checks did not reach those units\):$/m);
  assert.match(report, new RegExp(`^  - ${over.id}: \`WEB-PROTOCOL-AND-AUTH\.md\` left out \\(over the byte cap\\)`, "m"));
  assert.doesNotMatch(report, new RegExp(`^  - ${plain.id}:`, "m"));
  const final = JSON.parse(fs.readFileSync(path.join(run, "final.json"), "utf8"));
  assert.deepEqual(final.lenses.rubrics_left_out.map((u) => u.unit), [over.id]);
});

test("Next.js, Supabase and Vercel get their framework sections when their configuration files are in the unit", () => {
  const frameworks = (files) => plan(files).unit.frameworks.map((f) => f.framework);
  const page = { "app/page.tsx": "export default function Page() { return null; }\n" };
  assert.deepEqual(frameworks({ ...page, "next.config.mjs": "export default { reactStrictMode: true };\n" }), ["Next.js"]);
  assert.deepEqual(frameworks({ ...page, "next.config.ts": "const config = {};\nexport default config;\n" }), ["Next.js"]);
  assert.deepEqual(frameworks({ "supabase/config.toml": "project_id = \"demo\"\n[auth]\nenable_signup = true\n" }), ["Supabase"]);
  assert.deepEqual(frameworks({ "supabase/migrations/20260101000000_init.sql": "create table public.notes (id uuid primary key, body text);\n" }), ["Supabase"]);
  assert.deepEqual(frameworks({ ...page, "vercel.json": "{ \"cleanUrls\": true }\n" }), ["Vercel"], "Vercel takes the place of the generic platform section");
  assert.deepEqual(frameworks({ "netlify.toml": "[build]\ncommand = \"npm run build\"\n" }), ["Other serverless and static-hosting platforms"], "the generic section still covers the other platforms");
  assert.deepEqual(frameworks(page), []);
  const { packet } = plan({ ...page, "next.config.mjs": "export default {};\n" });
  assert.match(instructions(packet), /^### Next\.js$/m);
});

test("a framework section beyond the limit of a unit is named in the packet and in plan.json", () => {
  const { unit, packet } = plan({
    "next.config.mjs": "export default {};\n", "vercel.json": "{ \"cleanUrls\": true }\n",
    "supabase/migrations/20260101000000_init.sql": "create table public.notes (id uuid primary key);\n",
    "supabase/migrations/20260102000000_rls.sql": "alter table public.notes enable row level security;\n",
  });
  assert.equal(unit.frameworks.length, 2);
  assert.equal(unit.frameworks[0].framework, "Supabase", "the most configuration files first");
  const left = (unit.rubrics_left_out || []).filter((l) => l.kind === "framework");
  const names = ["Next.js", "Vercel"];
  assert.deepEqual(left.map((l) => l.rubric), names.filter((n) => !unit.frameworks.some((f) => f.framework === n)));
  assert.equal(left[0].reason, "limit");
  assert.match(instructions(packet), new RegExp(`^- framework defaults of ${left[0].rubric.replace(".", "\\.")} left out`, "m"));
});

test("a Replaces: line of one skill directory does not reach the framework sections of another", () => {
  const { frameworkSection } = require(path.join(SKILL, "framework-defaults.cjs"));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "rubrics-skill-"));
  fs.copyFileSync(path.join(SKILL, "FRAMEWORK-DEFAULTS.md"), path.join(other, "FRAMEWORK-DEFAULTS.md"));
  fs.mkdirSync(path.join(other, "security-skills"));
  fs.writeFileSync(path.join(other, "security-skills", "FRAMEWORK-DEFAULTS.md"),
    "# Ours\n\n## Vercel\nFiles: vercel.json\n\n- Preview deployments are public unless protection is on.\n");
  const files = [{ path: "vercel.json", text: "{ \"cleanUrls\": true }\n" }];
  assert.deepEqual(frameworkSection(files, SKILL).chosen.map((c) => c.framework), ["Vercel"]);
  assert.deepEqual(frameworkSection(files, other).chosen.map((c) => c.framework), ["Other serverless and static-hosting platforms", "Vercel"]);
});
