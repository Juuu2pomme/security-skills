"use strict";

/**
 * What the scripts of /security:full share: the command line (options, usage), reading JSON, and the walk of an audit
 * directory. It lives beside them so that an install copies it with them.
 */

const fs = require("fs");
const path = require("path");

/**
 * Reads the options of `argv` from index `start`. `flags` take no value; `values` take the next argument. Calls
 * `set(option, value)` for each one, with `true` for a flag. Returns true when `--help` or `-h` is among them.
 * Throws on an unknown option, or an option without its value.
 */
function readOptions(argv, start, { flags = [], values }, set) {
  for (let i = start; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return true;
    if (flags.includes(arg)) { set(arg, true); continue; }
    if (!values.includes(arg)) throw new Error(`unknown argument ${arg}`);
    if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
    set(arg, argv[i + 1]);
    i += 1;
  }
  return false;
}

/** The usage of a script: its first comment block, without the comment marks. */
function usage(file) {
  return fs.readFileSync(file, "utf8").split("*/")[0].replace(/^[\s\S]*?\/\*\*/, "").replace(/^ \* ?/gm, "");
}

/** The JSON of `file`, or null when it is missing or not JSON. */
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

/** The JSON of `file`; throws `cannot read the <what> <file>` when it is missing or not JSON. */
function readJsonOrThrow(file, what) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (error) { throw new Error(`cannot read the ${what} ${file} (${error.code || error.message})`); }
}

/**
 * The files named `name` below `dir`, in name order whatever the file system lists first, as Cloudflare's final report
 * walks an audit: at most 5 levels down, no directory that starts with `_` or `.`, nor `src`, `node_modules`, `skill`.
 */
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

module.exports = { readJson, readJsonOrThrow, readOptions, usage, walk };
