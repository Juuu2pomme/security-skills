"use strict";

/**
 * The rubrics that security-skills adds to Cloudflare's unit packets (UPSTREAM.md, hooks). Cloudflare's files call this
 * module at a few points; everything else stays theirs.
 *
 * - The common checklist (COMMON-CHECKLIST.md beside this file): a companion rubric of its own, chosen by the words of
 *   the code of a unit, with its own byte cap. It condenses the element-security:checklist brick.
 * - No rubric leaves a packet in silence: a companion file or a framework section that the caps cut or leave out is
 *   named in the packet, in plan.json (units[].rubrics_left_out), and in the final report, unit by unit.
 */

const fs = require("fs");
const path = require("path");

const CHECKLIST_FILE = "security-skills/COMMON-CHECKLIST.md";
// A unit gets the checklist when the words of its code reach `threshold` (each word counts at most `perWord` times),
// with at most `sections` sections whose words the code uses, and at most `bytes` of text: the section with the
// lowest score leaves first, never the best one.
const CHECKLIST_LIMITS = Object.freeze({ threshold: 2, perWord: 8, sections: 3, bytes: 3072 });
const SIGNAL_LINE = /^(Signals|Source): ?(.*)$/;
const terms = (line) => line.split(",").map((t) => t.trim()).filter(Boolean);

const cache = new Map();

/** The parts of the checklist in `dir` (the skill directory): its words, its core, its sections; null without the file. */
function checklistParts(dir) {
  if (cache.has(dir)) return cache.get(dir);
  const file = path.join(dir, CHECKLIST_FILE);
  let parts = null;
  if (fs.existsSync(file)) {
    const [head, ...blocks] = fs.readFileSync(file, "utf8").split(/\n(?=## )/);
    const line = (lines, name) => {
      const found = lines.find((l) => SIGNAL_LINE.test(l) && SIGNAL_LINE.exec(l)[1] === name);
      return found ? terms(SIGNAL_LINE.exec(found)[2]) : [];
    };
    const words = line(head.split("\n"), "Signals");
    if (!words.length) throw new Error(`${CHECKLIST_FILE}: no Signals: line under the title`);
    const body = (lines) => lines.slice(1).filter((l) => !SIGNAL_LINE.test(l)).join("\n").trim();
    let core = null;
    const sections = [];
    for (const block of blocks) {
      const lines = block.trim().split("\n");
      const name = lines[0].replace(/^## /, "").trim();
      if (name === "Core") { core = body(lines); continue; }
      const list = line(lines, "Signals");
      if (!list.length) throw new Error(`${CHECKLIST_FILE}: the section ${name} has no Signals: line`);
      sections.push({ name, words: list, sources: line(lines, "Source"), text: body(lines) });
    }
    if (!core) throw new Error(`${CHECKLIST_FILE}: no Core section`);
    parts = { words, core, sections };
  }
  cache.set(dir, parts);
  return parts;
}

/**
 * A counter of the words of the code of a unit: each word of `words` that starts a word of the code, at most perWord.
 * The same count as the local `count` of companionSection (attack-classes.cjs), which stays in Cloudflare's code: sharing
 * it would change their file beyond a hook.
 */
function wordCounter(files) {
  const words = require("../attack-classes.cjs").codeWords(files);
  const known = [...words.keys()];
  const counts = new Map();
  return (w) => {
    if (!counts.has(w)) counts.set(w, Math.min(known.reduce((n, k) => n + (k.startsWith(w) ? words.get(k) : 0), 0), CHECKLIST_LIMITS.perWord));
    return counts.get(w);
  };
}

/**
 * Renders with `draw`, then, while the text is over `bytes`, cuts with the first of `cuts` that still finds something
 * to cut (it returns false when it finds nothing) and renders again. Returns the last text.
 */
function fit(draw, bytes, ...cuts) {
  let text = draw();
  for (const cut of cuts) while (Buffer.byteLength(text) > bytes && cut()) text = draw();
  return text;
}

function renderChecklist(why, core, sections) {
  const out = ["## Common checklist", "",
    `Chosen for this unit from the words of its files (${why}). Apply these checks too, to the code that they fit; the rules and the output format above still decide what you report.`, "",
    core, ""];
  for (const s of sections) out.push(`### ${s.name}`, "", s.text, "");
  return out.join("\n").trim();
}

/**
 * The common checklist for the files of one unit ([{ path, text }]), in the skill directory `dir`.
 * Returns { text, chosen, left }: text is "" and chosen null when the unit does not use its words.
 */
function checklistSection(files, dir) {
  const parts = checklistParts(dir);
  const none = { text: "", chosen: null, left: [] };
  if (!parts) return none;
  const count = wordCounter(files);
  const hits = parts.words.map((w) => [w, count(w)]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const score = hits.reduce((n, [, c]) => n + c, 0);
  if (score < CHECKLIST_LIMITS.threshold) return none;
  let sections = parts.sections.map((s, order) => ({ ...s, order, score: s.words.reduce((n, w) => n + count(w), 0) }))
    .filter((s) => s.score > 0).sort((a, b) => b.score - a.score || a.order - b.order).slice(0, CHECKLIST_LIMITS.sections);
  const why = `score ${score}: ${hits.slice(0, 3).map(([w, c]) => `${w} ${c}`).join(", ")}`;
  const cut = [];
  const text = fit(() => renderChecklist(why, parts.core, sections), CHECKLIST_LIMITS.bytes, () => {
    if (sections.length < 2) return false;
    cut.unshift(sections.pop().name);
    return true;
  });
  const left = cut.length ? [{ rubric: CHECKLIST_FILE, kind: "checklist", status: "truncated", reason: "size", parts: cut }] : [];
  return { text, chosen: { file: CHECKLIST_FILE, score, words: hits.slice(0, 3).map(([w, c]) => `${w} ${c}`), sections: sections.map((s) => s.name) }, left };
}

// Why a rubric is not whole in a packet, as the packet and the final report say it.
const REASONS = Object.freeze({
  size: "over the byte cap",
  limit: "over the number of rubrics of one unit",
  unmatched: "no section of it matched the code",
});

/**
 * The hook of companionSection (attack-classes.cjs): fits the chosen companion files and More blocks within
 * limits.bytes. Over the cap, these leave in order, the lowest score first: the sections other than the best one of
 * each file, then the More blocks, then the whole files from the last; the core, the best section and the validation
 * rules of the first file stay. When a file left, the parts that left before it come back, the highest score first,
 * while they fit. `all` is companionScores of the unit: a file above the threshold that is not chosen is named too.
 * `draw(picks, checks)` renders the text. Returns { text, chosen } as companionSection did, and `left` when a rubric
 * was cut or left out: [{ rubric, kind, status: "dropped" | "truncated", reason, parts? }].
 */
function fitCompanions({ picks, checks, all, limits, moreFile, draw }) {
  picks = picks.map((p) => ({ ...p, sections: [...p.sections], more: [...p.more] }));
  const state = { checks: [...checks] };
  // Each part keeps its place: the order of the list it came from.
  const place = new Map([...picks.flatMap((p) => [...p.sections, ...p.more]), ...state.checks].map((x, i) => [x, i]));
  const removed = [];
  const take = (owner, key, item, file) => { owner[key] = owner[key].filter((x) => x !== item); removed.push({ owner, key, item, file }); };
  const give = ({ owner, key, item }) => { owner[key] = [...owner[key], item].sort((a, b) => place.get(a) - place.get(b)); };
  const render = () => draw(picks, state.checks);
  const dropped = [];
  // The sections other than the best one of each file, the lowest weight first.
  const cutSection = () => {
    let low = null;
    for (const p of picks) for (const sec of p.sections.slice(1)) if (!low || sec.weight < low.sec.weight) low = { p, sec };
    if (low) take(low.p, "sections", low.sec, low.p.file);
    return Boolean(low);
  };
  // Then the More blocks, the lowest score first.
  const cutMore = () => {
    const pool = [...state.checks.map((b) => [state, "checks", b, moreFile]), ...picks.flatMap((p) => p.more.map((b) => [p, "more", b, p.file]))];
    if (pool.length) take(...pool.reduce((a, x) => (x[2].score <= a[2].score ? x : a)));
    return pool.length > 0;
  };
  // Then the whole files from the last, never the first.
  const dropFile = () => {
    if (picks.length < 2) return false;
    dropped.unshift(picks.pop().file);
    return true;
  };
  let text = fit(render, limits.bytes, cutSection, cutMore, dropFile);
  const redraw = () => { text = render(); };
  const over = () => Buffer.byteLength(text) > limits.bytes;
  if (dropped.length) {
    for (const r of [...removed].reverse()) {
      if (dropped.includes(r.file)) continue;
      give(r);
      redraw();
      if (over()) { take(r.owner, r.key, r.item, r.file); removed.pop(); redraw(); } else removed.splice(removed.indexOf(r), 1);
    }
  }
  const cut = new Map();
  for (const r of removed) if (!dropped.includes(r.file)) cut.set(r.file, [...(cut.get(r.file) || []), r.item.name]);
  const chosen = picks.map((p) => ({ file: p.file, score: p.score, words: p.words, sections: p.sections.map((sec) => sec.name), more: p.more.map((b) => b.name) }));
  if (state.checks.length) chosen.push({ file: moreFile, more: state.checks.map((b) => b.name) });
  const picked = new Set([...picks.map((p) => p.file), ...dropped]);
  const above = all.filter((s) => s.score >= limits.threshold);
  const left = [
    ...dropped.map((file) => ({ rubric: file, kind: "companion", status: "dropped", reason: "size" })),
    ...[...cut].map(([file, parts]) => ({ rubric: file, kind: "companion", status: "truncated", reason: "size", parts })),
    // A file above the threshold that was not chosen: one of the first ones without a matching section, or one more than the limit.
    ...above.map((s, i) => [s, i]).filter(([s]) => !picked.has(s.file))
      .map(([s, i]) => ({ rubric: s.file, kind: "companion", status: "dropped", reason: i < limits.files ? "unmatched" : "limit" })),
  ];
  return left.length ? { text, chosen, left } : { text, chosen };
}

/** The section of a packet that names the rubrics that a cap cut or left out ([] gives ""). */
function leftOutSection(left) {
  if (!left.length) return "";
  return ["## Rubrics left out of this packet", "",
    "The limits of a packet (its byte caps, the number of rubrics of one unit) cut these rubrics or left them out. Their checks still apply: where the code needs one of them, apply what you know of it.", "",
    ...left.map((l) => `- ${leftOutText(l)}`)].join("\n");
}

/** One rubric left out or cut, in one line: `X.md` left out (reason), or `X.md` cut (reason): parts. */
function leftOutText(l) {
  const name = l.kind === "framework" ? `framework defaults of ${l.rubric}` : `\`${l.rubric}\``;
  const what = l.status === "dropped" ? "left out" : "cut";
  return `${name} ${what} (${REASONS[l.reason] || l.reason})${l.parts && l.parts.length ? `: ${l.parts.map((x) => `"${x}"`).join(", ")}` : ""}`;
}

/**
 * What our rubrics add to one unit, after its companion and framework sections (`companions` and `defaults`, the
 * results of companionSection and frameworkSection): `chosen`, the common checklist for record.companions (null when
 * the unit does not use its words); `left`, each rubric that a cap cut or left out; `text`, the companion text with
 * the checklist and the section that names what was left out.
 */
function unitRubrics(files, dir, companions, defaults) {
  const checklist = checklistSection(files, dir);
  const left = [...(companions.left || []), ...checklist.left, ...(defaults.left || [])];
  return { chosen: checklist.chosen, left, text: [companions.text, checklist.text, leftOutSection(left)].filter(Boolean).join("\n\n") };
}

/**
 * The hook of the planner (unit-review/plan-units.cjs): puts unitRubrics into the unit. The hook's call keeps no return
 * value, so this sets what the planner writes next: `record.companions`, `record.rubrics_left_out` and `companions.text`.
 */
function addToUnit(files, dir, record, companions, defaults) {
  const added = unitRubrics(files, dir, companions, defaults);
  if (added.chosen) record.companions = [...record.companions, added.chosen];
  if (added.left.length) record.rubrics_left_out = added.left;
  companions.text = added.text;
}

/** The hook of lenses (unit-review/final-report.cjs): the rubrics left out of each unit packet of plan.json, if any. */
function leftOutLens(plan) {
  const units = ((plan && plan.units) || []).filter((u) => Array.isArray(u.rubrics_left_out) && u.rubrics_left_out.length)
    .map((u) => ({ unit: u.id, left: u.rubrics_left_out }));
  return units.length ? { rubrics_left_out: units } : {};
}

/** The hook of the report header (unit-review/final-report.cjs): the rubrics left out or cut, one line for each unit. */
function leftOutLines(lenses) {
  const units = lenses.rubrics_left_out || [];
  if (!units.length) return [];
  return ["- Rubrics left out or cut, unit by unit (their checks did not reach those units):",
    ...units.map((u) => `  - ${u.unit}: ${u.left.map(leftOutText).join("; ")}.`)];
}

const FRAMEWORKS_FILE = "security-skills/FRAMEWORK-DEFAULTS.md";

// For each skill directory, the sections of its FRAMEWORKS_FILE that take the place of another section when both are
// found: dir -> (name -> other name). Per directory, as frameworkParts caches its sections.
const REPLACES = new Map();

/**
 * The hook of frameworkParts (framework-defaults.cjs): the blocks of FRAMEWORK-DEFAULTS.md (its text split before each
 * `## `), followed by the sections of our file in the skill directory `dir`, when it is there. A `Replaces: <name>` line
 * of our section makes it take the place of the section <name> in a unit where both are found; a name that is not in
 * the blocks is an error.
 */
function withFrameworks(blocks, dir) {
  const file = path.join(dir, FRAMEWORKS_FILE);
  if (!fs.existsSync(file)) return blocks;
  const ours = fs.readFileSync(file, "utf8").split(/\n(?=## )/).slice(1);
  const nameOf = (block) => block.split("\n")[0].replace(/^## /, "").trim();
  const replaces = new Map();
  for (const block of ours) {
    const line = block.split("\n").find((l) => l.startsWith("Replaces:"));
    if (!line) continue;
    const other = line.slice(9).trim();
    if (!blocks.slice(1).some((b) => nameOf(b) === other)) throw new Error(`${FRAMEWORKS_FILE}: ${nameOf(block)} replaces ${other}, which FRAMEWORK-DEFAULTS.md does not have`);
    replaces.set(nameOf(block), other);
  }
  REPLACES.set(dir, replaces);
  return [...blocks, ...ours];
}

/**
 * The hook of frameworkSection (framework-defaults.cjs). `found` holds every section whose configuration is in the
 * unit, in the order of Cloudflare's choice; a section that one of ours in the skill directory `dir` replaces leaves it. Then Cloudflare's choice
 * and cuts: at most limits.frameworks frameworks and limits.supplements supplements; over limits.bytes the
 * supplements shrink and leave first, then the last framework leaves, then the last defaults of a framework that is
 * alone. Returns { text, chosen } as frameworkSection did, and `left` for each section that the limits or the cap cut
 * or left out: [{ rubric, kind: "framework", status, reason, parts? }].
 */
function fitFrameworks({ found, dir, limits, build }) {
  const replaces = REPLACES.get(dir) || new Map();
  const replaced = new Set(found.filter((f) => replaces.has(f.name)).map((f) => replaces.get(f.name)));
  found = found.filter((f) => !replaced.has(f.name));
  let picks = found.filter((p) => !p.supplement).slice(0, limits.frameworks);
  let extras = found.filter((p) => p.supplement).slice(0, limits.supplements);
  const within = new Set([...picks, ...extras].map((x) => x.name));
  const shrink = (list) => (list[list.length - 1].defaults.length > 1 && list.length === 1
    ? [{ ...list[0], defaults: list[0].defaults.slice(0, -1) }] : list.slice(0, -1));
  const draw = () => (picks.length || extras.length ? build([...picks, ...extras]) : "");
  const text = fit(draw, limits.bytes, () => {
    if (extras.length) extras = shrink(extras);
    else if (picks.length) picks = shrink(picks);
    else return false;
    return true;
  });
  const kept = [...picks, ...extras];
  const chosen = kept.map((p) => ({ framework: p.name, files: p.files, defaults: p.defaults.length, ...(p.supplement ? { supplement: true } : {}) }));
  const left = found.flatMap((f) => {
    const k = kept.find((x) => x.name === f.name);
    if (k && k.defaults.length === f.defaults.length) return [];
    const base = { rubric: f.name, kind: "framework" };
    if (k) return [{ ...base, status: "truncated", reason: "size", parts: [`last ${f.defaults.length - k.defaults.length} of ${f.defaults.length} defaults`] }];
    return [{ ...base, status: "dropped", reason: within.has(f.name) ? "size" : "limit" }];
  });
  return left.length ? { text, chosen, left } : { text, chosen };
}

/** The hook of skillVersion (attack-classes.cjs): our rubric files and limits, so that a change of them changes the version. */
function hashRubrics(h, dir) {
  for (const file of [CHECKLIST_FILE, FRAMEWORKS_FILE]) if (fs.existsSync(path.join(dir, file))) h.update(file).update(fs.readFileSync(path.join(dir, file)));
  h.update(JSON.stringify(CHECKLIST_LIMITS)).update(fs.readFileSync(__filename));
}

module.exports = { CHECKLIST_FILE, CHECKLIST_LIMITS, FRAMEWORKS_FILE, REASONS, addToUnit, fitFrameworks, hashRubrics, withFrameworks, checklistParts, checklistSection, fitCompanions, leftOutLens, leftOutLines, leftOutText };
