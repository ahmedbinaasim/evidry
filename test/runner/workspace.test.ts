import { existsSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { excluder } from '../../src/runner/exclude.js';
import { addNewFile, createWorkspace } from '../../src/runner/workspace.js';
import { folder, settings } from './helpers.js';

const { exclude } = settings('exclude: [private/**]\n');
const read = (...path: string[]) => readFileSync(join(...path), 'utf8');
const linkFolder = (target: string, at: string) =>
  symlinkSync(target, at, process.platform === 'win32' ? 'junction' : undefined);

describe('excluded files', () => {
  const excluded = excluder(exclude);

  it.each(['.env', 'api/.env.local', 'certs/Server.PEM', 'private/notes.txt', 'a/b/id_rsa', '.npmrc'])(
    'excludes %s',
    (path) => expect(excluded(path)).toBe(true),
  );

  it.each(['environment.ts', 'src/keys.ts', 'src/private.ts'])('keeps %s', (path) => {
    expect(excluded(path)).toBe(false);
  });
});

describe('the temporary copy', () => {
  it('holds the source and leaves out secrets, history, caches and virtual environments', () => {
    const root = folder({
      'src/a.ts': 'a',
      '.env': 'SECRET',
      'private/key.txt': 'SECRET',
      '.git/config': 'x',
      'pkg/__pycache__/a.pyc': 'x',
      '.venv/pyvenv.cfg': 'x',
      'evidry/local/consent': 'x',
      'evidry/rules/a.md': 'rule',
    });
    const copy = createWorkspace(root, { exclude, linkModules: false });
    expect(read(copy.dir, 'src/a.ts')).toBe('a');
    expect(read(copy.dir, 'evidry/rules/a.md')).toBe('rule');
    for (const path of ['.env', 'private/key.txt', '.git', 'pkg/__pycache__', '.venv', 'evidry/local']) {
      expect(existsSync(join(copy.dir, path)), path).toBe(false);
    }
    copy.dispose();
    expect(existsSync(copy.dir)).toBe(false);
  });

  it('is separate from the repository', () => {
    const root = folder({ 'a.txt': 'original' });
    const copy = createWorkspace(root, { exclude, linkModules: false });
    writeFileSync(join(copy.dir, 'a.txt'), 'changed');
    writeFileSync(join(copy.dir, 'new.txt'), 'new');
    expect(read(root, 'a.txt')).toBe('original');
    expect(existsSync(join(root, 'new.txt'))).toBe(false);
    copy.dispose();
  });

  it('links installed packages, keeps their caches out, and leaves them intact afterwards', () => {
    const root = folder({
      'node_modules/dep/index.js': 'dep',
      'node_modules/@scope/other/index.js': 'other',
      'node_modules/.vite/cache': 'cache',
      'node_modules/.package-lock.json': '{}',
      'packages/money/index.js': 'money',
    });
    mkdirSync(join(root, 'node_modules', 'local'));
    linkFolder(join(root, 'packages', 'money'), join(root, 'node_modules', 'local', 'money'));
    linkFolder(join(root, 'packages', 'money'), join(root, 'node_modules', 'money'));

    const copy = createWorkspace(root, { exclude, linkModules: true });
    expect(read(copy.dir, 'node_modules/dep/index.js')).toBe('dep');
    expect(read(copy.dir, 'node_modules/@scope/other/index.js')).toBe('other');
    expect(existsSync(join(copy.dir, 'node_modules/.vite'))).toBe(false);

    // A package from this repository must be the copy's, or tests would use the original.
    writeFileSync(join(copy.dir, 'packages/money/index.js'), 'planted');
    expect(read(copy.dir, 'node_modules/money/index.js')).toBe('planted');
    expect(read(root, 'node_modules/money/index.js')).toBe('money');

    copy.dispose();
    expect(read(root, 'node_modules/dep/index.js')).toBe('dep');
    expect(read(root, 'node_modules/@scope/other/index.js')).toBe('other');
    expect(read(root, 'packages/money/index.js')).toBe('money');
  });

  it('points a repository package at the copy even when its link goes through an alias', () => {
    const root = folder({ 'packages/money/index.js': 'money' });
    const alias = join(folder(), 'alias');
    linkFolder(root, alias);
    mkdirSync(join(root, 'node_modules'));
    linkFolder(join(alias, 'packages', 'money'), join(root, 'node_modules', 'money'));

    const copy = createWorkspace(alias, { exclude, linkModules: true });
    writeFileSync(join(copy.dir, 'packages/money/index.js'), 'planted');
    expect(read(copy.dir, 'node_modules/money/index.js')).toBe('planted');
    copy.dispose();
    expect(read(root, 'packages/money/index.js')).toBe('money');
  });

  it('leaves installed packages out when a container has its own', () => {
    const root = folder({ 'node_modules/dep/index.js': 'dep' });
    const copy = createWorkspace(root, { exclude, linkModules: false });
    expect(existsSync(join(copy.dir, 'node_modules'))).toBe(false);
    copy.dispose();
  });

  it('does not follow links out of the repository or to excluded files', () => {
    const outside = folder({ 'secret.txt': 'SECRET' });
    const root = folder({ 'private/key.txt': 'SECRET', 'src/a.ts': 'a' });
    linkFolder(outside, join(root, 'outside'));
    linkFolder(join(root, 'private'), join(root, 'alias'));
    linkFolder(join(root, 'src'), join(root, 'inside'));

    const copy = createWorkspace(root, { exclude, linkModules: false });
    expect(existsSync(join(copy.dir, 'outside'))).toBe(false);
    expect(existsSync(join(copy.dir, 'alias'))).toBe(false);
    expect(copy.skipped.sort()).toEqual(['alias', 'outside']);
    // Relative, so that the link still works after the copy is put into a container.
    if (process.platform !== 'win32') expect(readlinkSync(join(copy.dir, 'inside'))).toBe('src');
    writeFileSync(join(copy.dir, 'inside/a.ts'), 'changed');
    expect(read(root, 'src/a.ts')).toBe('a');
    copy.dispose();
    expect(read(outside, 'secret.txt')).toBe('SECRET');
  });
});

describe('writing back', () => {
  it('creates a new file', () => {
    const root = folder();
    addNewFile(root, 'tests/a.evidry.test.ts', 'test');
    expect(read(root, 'tests/a.evidry.test.ts')).toBe('test');
  });

  it('never changes a file that exists', () => {
    const root = folder({ 'a.test.ts': 'by a person' });
    expect(() => addNewFile(root, 'a.test.ts', 'other')).toThrow(/EEXIST/);
    expect(read(root, 'a.test.ts')).toBe('by a person');
  });

  it('refuses to write outside the repository, directly or through a link', () => {
    const outside = folder();
    const root = folder();
    linkFolder(outside, join(root, 'out'));
    for (const path of ['../x.ts', join(outside, 'x.ts'), '.', 'out/x.ts', 'out/new/x.ts']) {
      expect(() => addNewFile(root, path, 'x'), path).toThrow(/repository/);
    }
    expect(existsSync(join(outside, 'x.ts'))).toBe(false);
  });
});
