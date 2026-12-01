// T07 throwaway: run every kind of runaway under every method and see what survives.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { BEST, METHODS } from './kill.mjs';

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const windows = process.platform === 'win32';
const python = windows ? 'python' : 'python3';
const LIMIT = 1500;

const node = (role) => (folder) => [process.execPath, [here('./runaway.mjs'), role, folder]];
const py = (role) => (folder) => [python, [here('./runaway.py'), role, folder]];

const CASES = {
  child: node('child'),
  grandchild: node('grandchild'),
  orphan: node('orphan'),
  detached: node('detached'),
  'detached orphan': node('detached-orphan'),
  'detached orphan, environment cleared of the tag': node('scrubbed-detached-orphan'),
  'ignores signals': node('ignores-signals'),
  'keeps spawning': node('keeps-spawning'),
  'busy loop': node('busy-loop'),
  'passes but leaves a server': node('passes-leaving-server'),
  'python multiprocessing': py('multiprocessing'),
  'python new session': py('new-session'),
  'python orphan': py('orphan'),
  'python detached orphan': py('detached-orphan'),
  ...(windows ? {} : { 'detached orphan, a system shell': node('system-shell') }),
};

const sizes = (folder) =>
  new Map(readdirSync(folder).map((file) => [file, statSync(join(folder, file)).size]));

/** Which processes are still beating, a moment after everything should be dead. */
async function survivors(folder) {
  await sleep(500);
  const before = sizes(folder);
  await sleep(700);
  const after = sizes(folder);
  const alive = [...after].filter(([file, size]) => size !== before.get(file)).map(([file]) => parseInt(file, 10));
  return { started: after.size, alive };
}

/** Never leave anything running on the machine, whatever the method managed. */
function sweepUp(pids) {
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch { /* already gone */ }
  }
}

const root = mkdtempSync(join(tmpdir(), 'evidry-t07-'));
let number = 0;
const newFolder = () => {
  const folder = join(root, String(number++));
  mkdirSync(folder);
  return folder;
};

const table = {};
for (const [method, runner] of Object.entries(METHODS)) {
  for (const [name, command] of Object.entries(CASES)) {
    const folder = newFolder();
    const began = Date.now();
    const result = await runner(...command(folder), { limit: LIMIT, env: process.env });
    const took = Date.now() - began;
    const { started, alive } = await survivors(folder);
    sweepUp(alive);
    (table[name] ??= {})[method] = { started, survived: alive.length, timedOut: result.timedOut, ms: took };
    console.log(`${method.padEnd(20)} ${name.padEnd(48)} started ${String(started).padStart(3)}  survived ${alive.length}`);
  }
}

// If Evidry itself is killed in the middle of a run.
const killed = {};
for (const [name, [script, role]] of Object.entries({
  grandchild: ['./runaway.mjs', 'grandchild'],
  'detached orphan': ['./runaway.mjs', 'detached-orphan'],
  'python detached orphan': ['./runaway.py', 'detached-orphan'],
})) {
  const folder = newFolder();
  const command = script.endsWith('.py') ? python : process.execPath;
  const supervisor = spawn(process.execPath, [here('./supervisor.mjs'), command, here(script), role, folder], { stdio: 'ignore' });
  await sleep(2500);
  supervisor.kill('SIGKILL');
  const { started, alive } = await survivors(folder);
  sweepUp(alive);
  killed[name] = { started, survived: alive.length };
  console.log(`Evidry killed, ${name}: started ${started}, survived ${alive.length}`);
}

// Cost: a command that does nothing, run plainly and under the best method.
const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const cost = {};
for (const method of ['child only', BEST]) {
  const times = [];
  for (let i = 0; i < 15; i++) {
    const began = performance.now();
    await METHODS[method](process.execPath, ['-e', ''], { limit: 10_000, env: process.env });
    times.push(performance.now() - began);
  }
  cost[method] = Math.round(median(times));
}

// Exit codes must still come through.
const normal = await METHODS[BEST](process.execPath, ['-e', 'process.exit(3)'], { limit: 10_000, env: process.env });
const code = normal.code;

const report = {
  system: process.platform,
  node: process.versions.node,
  best: BEST,
  cases: table,
  'Evidry killed mid-run': killed,
  'median ms for an empty command': cost,
  'exit code 3 came through': code === 3,
  'a normal exit was not counted as a timeout': !normal.timedOut,
};
mkdirSync(here('./results/'), { recursive: true });
writeFileSync(here(`./results/${process.platform}-node${process.versions.node.split('.')[0]}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ cost, exitCode: code }, null, 2));
if (normal.timedOut || code !== 3) throw new Error('a normal exit did not come through');
rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
