import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { INSTALLED, publish } from '../../src/plugins/tools.js';
import { folder } from '../runner/helpers.js';

/** A folder that looks like an install, with a file that says whose it is. */
function install(root: string, name: string, owner: string, finished: boolean): string {
  const path = join(root, name);
  mkdirSync(join(path, 'node_modules'), { recursive: true });
  writeFileSync(join(path, 'node_modules', 'owner'), owner);
  if (finished) writeFileSync(join(path, 'node_modules', INSTALLED), '');
  return path;
}

describe('publishing a finished install', () => {
  const owner = (path: string) => readFileSync(join(path, 'node_modules', 'owner'), 'utf8');

  it('moves it into place', () => {
    const root = folder();
    const partial = install(root, 'a.partial', 'mine', true);
    publish(partial, join(root, 'a'), 'node_modules');
    expect(owner(join(root, 'a'))).toBe('mine');
    expect(existsSync(partial)).toBe(false);
  });

  it('keeps an install that someone else finished first, as it may be in use', () => {
    const root = folder();
    const theirs = install(root, 'a', 'theirs', true);
    const partial = install(root, 'a.partial', 'mine', true);
    publish(partial, theirs, 'node_modules');
    expect(owner(theirs)).toBe('theirs');
    expect(readdirSync(root)).toEqual(['a']);
  });

  it('replaces what an install that did not finish left behind', () => {
    const root = folder();
    const broken = install(root, 'a', 'broken', false);
    const partial = install(root, 'a.partial', 'mine', true);
    publish(partial, broken, 'node_modules');
    expect(owner(broken)).toBe('mine');
  });
});
