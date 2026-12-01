import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach } from 'vitest';
import { parseSettings } from '../../src/settings.js';

const made: string[] = [];
afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

/** A temporary folder holding the given files, removed after the test unless kept. */
export function folder(files: Record<string, string> = {}, { keep = false } = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'evidry-test-'));
  if (!keep) made.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

export function settings(extra = '', projects = '  - { path: ., language: javascript, test_runner: vitest }') {
  return parseSettings(`projects:\n${projects}\n${extra}`);
}
