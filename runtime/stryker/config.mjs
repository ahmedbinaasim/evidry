// StrykerJS configuration. Evidry writes the choices to plan.json beside this file; this only
// adds where the test runner plugin of StrykerJS is installed.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';

const plan = JSON.parse(readFileSync(new URL('./plan.json', import.meta.url), 'utf8'));

let plugin;
for (let dir = process.cwd(); !plugin; dir = dirname(dir)) {
  const candidate = join(dir, 'node_modules', '.evidry', 'stryker', 'node_modules', '@stryker-mutator', `${plan.testRunner}-runner`, 'dist', 'src', 'index.js');
  if (existsSync(candidate)) plugin = candidate.split('\\').join('/');
  else if (dir === parse(dir).root) throw new Error(`The StrykerJS ${plan.testRunner} runner is not attached.`);
}

export default { ...plan, plugins: [plugin] };
