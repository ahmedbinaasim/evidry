// Fails when a bundled dependency has a licence that is not allowed (spec section 14).
// Anything not listed here needs an explicit decision; GPL and AGPL are never allowed.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ALLOWED = new Set(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC']);

/** True for an allowed licence, or an "A OR B" choice that includes one. */
export function isAllowed(license) {
  if (typeof license !== 'string') return false;
  return license
    .replace(/^\((.*)\)$/, '$1')
    .split(' OR ')
    .some((id) => ALLOWED.has(id));
}

/** Lists the shipped packages in a lock file whose licence is not allowed. */
export function disallowed(lockfile) {
  return Object.entries(lockfile.packages)
    .filter(([path, info]) => path !== '' && !info.dev && !isAllowed(info.license))
    .map(([path, info]) => `${path}: ${info.license ?? 'no licence recorded'}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = new URL('../package-lock.json', import.meta.url);
  const problems = disallowed(JSON.parse(readFileSync(url, 'utf8')));
  if (problems.length > 0) {
    console.error(`Licences that need a decision:\n${problems.join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log('All bundled dependencies have allowed licences.');
  }
}
