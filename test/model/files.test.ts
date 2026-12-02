import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_FILE_BYTES, selectFiles } from '../../src/model/files.js';
import { parseSettings } from '../../src/settings.js';
import { folder } from '../runner/helpers.js';
import { fakeKey } from './helpers.js';

const settings = (extra = '') =>
  parseSettings(`projects:\n  - { path: ., language: typescript, test_runner: vitest }\n${extra}`);

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
const repo = (files: Record<string, string>) => {
  const root = folder(files);
  git(root, 'init', '-q');
  return root;
};

const reasons = (leftOut: { path: string; reason: string }[]) => Object.fromEntries(leftOut.map((l) => [l.path, l.reason]));

describe('choosing which files may be sent', () => {
  it('sends ordinary files, with their size in tokens', () => {
    const root = repo({ 'src/a.ts': 'export const a = 1;\n'.repeat(30) });
    const { send, leftOut } = selectFiles(root, ['src/a.ts'], settings(), {});
    expect(leftOut).toEqual([]);
    expect(send).toHaveLength(1);
    expect(send[0]).toMatchObject({ path: 'src/a.ts', redactions: {} });
    expect(send[0]!.tokens).toBe(Math.ceil(600 / 3));
  });

  it.each(['.env', 'config/.env.local', 'certs/server.pem', 'deploy/id_rsa', '.npmrc', 'a/b/secret.KEY'])(
    'never sends %s, a secret file, even though Git does not ignore it',
    (path) => {
      const root = repo({ [path]: 'SECRET=1\n' });
      const { send, leftOut } = selectFiles(root, [path], settings(), {});
      expect(send).toEqual([]);
      expect(leftOut[0]!.reason).toMatch(/excluded/);
    },
  );

  it('leaves out what the exclude setting names', () => {
    const root = repo({ 'private/notes.md': 'x', 'src/a.ts': 'y' });
    const { send, leftOut } = selectFiles(root, ['private/notes.md', 'src/a.ts'], settings('exclude: [private/**]\n'), {});
    expect(send.map((f) => f.path)).toEqual(['src/a.ts']);
    expect(reasons(leftOut)).toEqual({ 'private/notes.md': expect.stringMatching(/excluded/) });
  });

  it('leaves out files Git ignores, and still sends those it does not', () => {
    const root = repo({ '.gitignore': 'build/\n*.log\n', 'build/out.js': 'x', 'debug.log': 'x', 'src/a.ts': 'y' });
    const { send, leftOut } = selectFiles(root, ['build/out.js', 'debug.log', 'src/a.ts', '.gitignore'], settings(), {});
    expect(send.map((f) => f.path).sort()).toEqual(['.gitignore', 'src/a.ts']);
    expect(reasons(leftOut)).toEqual({ 'build/out.js': 'is ignored by Git', 'debug.log': 'is ignored by Git' });
  });

  it('works in a folder that is not a Git repository, and still keeps secrets out', () => {
    const root = folder({ 'src/a.ts': 'x', '.env': 'S=1' });
    const { send, leftOut } = selectFiles(root, ['src/a.ts', '.env'], settings(), {});
    expect(send.map((f) => f.path)).toEqual(['src/a.ts']);
    expect(leftOut).toHaveLength(1);
  });

  it('asks Git about paths that need care', () => {
    const root = repo({ '.gitignore': '*.log\n', 'with space/a b.ts': 'x', 'ünï/c.ts': 'y', 'ünï/d.log': 'z' });
    const { send, leftOut } = selectFiles(root, ['with space/a b.ts', 'ünï/c.ts', 'ünï/d.log'], settings(), {});
    expect(send.map((f) => f.path).sort()).toEqual(['with space/a b.ts', 'ünï/c.ts']);
    expect(reasons(leftOut)).toEqual({ 'ünï/d.log': 'is ignored by Git' });
  });

  it('refuses paths outside the repository, links out of it, and files that are not there', () => {
    const outside = folder({ 'secret.txt': 'x' });
    const root = repo({ 'src/a.ts': 'y' });
    symlinkSync(outside, join(root, 'alias'), process.platform === 'win32' ? 'junction' : undefined);
    const { send, leftOut } = selectFiles(
      root,
      ['../x.ts', join(outside, 'secret.txt'), 'alias/secret.txt', 'nothing.ts', 'src', 'src/a.ts'],
      settings(),
      {},
    );
    expect(send.map((f) => f.path)).toEqual(['src/a.ts']);
    const found = reasons(leftOut);
    expect(found['../x.ts']).toMatch(/outside the repository/);
    expect(found[join(outside, 'secret.txt').replaceAll('\\', '/')] ?? found[join(outside, 'secret.txt')]).toMatch(/outside the repository/);
    expect(found['alias/secret.txt']).toMatch(/outside the repository/);
    expect(found['nothing.ts']).toMatch(/does not exist/);
    expect(found.src).toMatch(/not a file/);
  });

  it('leaves out files that are very large or not text', () => {
    const root = repo({});
    writeFileSync(join(root, 'big.txt'), 'x'.repeat(MAX_FILE_BYTES + 1));
    writeFileSync(join(root, 'image.bin'), Buffer.from([1, 2, 0, 3]));
    const { send, leftOut } = selectFiles(root, ['big.txt', 'image.bin'], settings(), {});
    expect(send).toEqual([]);
    expect(reasons(leftOut)).toEqual({ 'big.txt': expect.stringMatching(/larger than/), 'image.bin': 'is not plain text' });
  });

  it('replaces secrets inside files that are sent, and says how many', () => {
    const key = fakeKey('sk-ant-api03-', 50);
    const mine = 'a-token-value-with-no-pattern-1234';
    const root = repo({ 'src/a.ts': `const key = "${key}";\nconst mine = "${mine}";\n` });
    const { send } = selectFiles(root, ['src/a.ts'], settings(), { MY_API_TOKEN: mine });
    expect(send[0]!.text).not.toContain(key);
    expect(send[0]!.text).not.toContain(mine);
    expect(send[0]!.redactions).toEqual({ 'anthropic-key': 1, 'known-secret': 1 });
  });

  it('lists each file once, in the order given', () => {
    const root = repo({ 'a.ts': 'a', 'b.ts': 'b' });
    mkdirSync(join(root, 'x'));
    expect(selectFiles(root, ['b.ts', 'a.ts', 'b.ts'], settings(), {}).send.map((f) => f.path)).toEqual(['b.ts', 'a.ts']);
  });
});
