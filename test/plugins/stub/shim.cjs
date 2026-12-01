// A very small stand-in for a test runner, used only by the stub plugin. It understands just
// enough of describe, it, beforeEach and expect to run the booking sample's tests.
// Usage: node shim.cjs <result file> <test file>...
const { AssertionError, deepStrictEqual, strictEqual, notStrictEqual } = require('node:assert');
const { writeFileSync } = require('node:fs');
const { resolve } = require('node:path');

const [out, ...files] = process.argv.slice(2);
const report = { tests: [], loadErrors: [] };
let registered = [];
let prefix = [];
let hooks = [];

global.describe = (name, body) => {
  prefix.push(name);
  const before = hooks.length;
  body();
  hooks.length = before;
  prefix.pop();
};
global.it = global.test = (name, body) =>
  registered.push({ name, id: [...prefix, name].join(' > '), body, hooks: [...hooks] });
global.beforeEach = (hook) => hooks.push(hook);
global.expect = (actual) => {
  const throws = () => {
    try {
      actual();
      return false;
    } catch {
      return true;
    }
  };
  const check = (ok, message) => {
    if (!ok) throw new AssertionError({ message });
  };
  return {
    toBe: (expected) => strictEqual(actual, expected),
    toEqual: (expected) => deepStrictEqual(actual, expected),
    toBeDefined: () => notStrictEqual(actual, undefined),
    toThrow: () => check(throws(), 'expected it to throw'),
    not: { toThrow: () => check(!throws(), 'expected it not to throw') },
  };
};

for (const file of files) {
  registered = [];
  prefix = [];
  hooks = [];
  try {
    require(resolve(file));
  } catch (error) {
    report.loadErrors.push({ file, message: String(error.message) });
    continue;
  }
  for (const { name, id, body, hooks: setup } of registered) {
    const result = { id: `${file}::${id}`, file, name, outcome: 'passed' };
    let stage = 'error';
    try {
      for (const hook of setup) hook();
      stage = 'failed';
      body();
    } catch (error) {
      result.outcome = stage;
      result.failure = { message: String(error.message), assertion: error instanceof AssertionError };
    }
    report.tests.push(result);
  }
}
writeFileSync(out, JSON.stringify(report));
