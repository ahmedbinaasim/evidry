// Copied into the project's temporary copy. Starts the StrykerJS that Evidry attached to the
// copy (or put in the container image), wherever the project's packages are installed.
import { existsSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';
import { pathToFileURL } from 'node:url';

for (let dir = process.cwd(); ; dir = dirname(dir)) {
  const tools = join(dir, 'node_modules', '.evidry', 'stryker', 'node_modules');
  if (existsSync(tools)) {
    await import(pathToFileURL(join(tools, '@stryker-mutator', 'core', 'bin', 'stryker.js')).href);
    break;
  }
  if (dir === parse(dir).root) throw new Error('StrykerJS is not attached to this project.');
}
