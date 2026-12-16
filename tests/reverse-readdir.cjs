// Preloaded with `node --require` by the tests: a file system that lists the entries of a directory in reverse order,
// as some file systems list them in an order of their own, to check that a script does not depend on that order.
const fs = require("node:fs");

const readdirSync = fs.readdirSync;
fs.readdirSync = (...args) => readdirSync(...args).reverse();
