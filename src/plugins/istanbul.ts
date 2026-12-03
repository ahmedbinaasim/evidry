// Coverage read from the JSON that Istanbul-style reporters write (Vitest's v8 provider and Jest).
import { existsSync, readFileSync } from 'node:fs';
import type { FileCoverage } from './types.js';

interface IstanbulFile {
  statementMap: Record<string, { start: { line: number } }>;
  s: Record<string, number>;
}

const slashes = (path: string) => path.replaceAll('\\', '/');

/** Lines with a statement that ran, and lines whose statements all did not. */
export function readIstanbulCoverage(file: string, cwd: string): Record<string, FileCoverage> {
  const found: Record<string, FileCoverage> = {};
  if (!existsSync(file)) return found;
  const data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, IstanbulFile>;
  const base = `${slashes(cwd).replace(/\/$/, '')}/`;
  for (const [path, { statementMap, s }] of Object.entries(data)) {
    const full = slashes(path);
    if (!full.toLowerCase().startsWith(base.toLowerCase())) continue;
    const covered = new Set<number>();
    const all = new Set<number>();
    for (const [id, { start }] of Object.entries(statementMap)) {
      all.add(start.line);
      if (s[id]) covered.add(start.line);
    }
    const ordered = (lines: Iterable<number>) => [...lines].sort((a, b) => a - b);
    found[full.slice(base.length)] = {
      covered: ordered(covered),
      missed: ordered([...all].filter((line) => !covered.has(line))),
    };
  }
  return found;
}
