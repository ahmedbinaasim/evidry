import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type Context, run } from '../src/cli.js';
import { folder } from './runner/helpers.js';
import { samples } from './qa/standin.js';

async function call(args: string[], context: Partial<Context> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(args, { out: (t) => out.push(t), err: (t) => err.push(t) }, { cwd: process.cwd(), env: {}, ...context });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** A repository with the shop sample's requirements and a model in its settings. */
function shop(extra = '') {
  const root = folder({
    'evidry.yaml': `projects:\n  - { path: ., language: typescript, test_runner: vitest }\nmodel: { provider: anthropic, name: claude-haiku-5-5 }\n${extra}`,
  });
  cpSync(join(samples, 'repo', 'shop-ts', 'docs'), join(root, 'docs'), { recursive: true });
  return root;
}

describe('evidry', () => {
  it('shows help when given nothing', async () => {
    const result = await call([]);
    expect(result.code).toBe(0);
    expect(result.out).toContain('Usage: evidry');
  });

  it('shows the version', async () => {
    expect(await call(['--version'])).toEqual({ code: 0, out: '0.0.0', err: '' });
  });

  it.each(['nonsense', '--nonsense'])('exits 2 on %s', async (arg) => {
    const result = await call([arg]);
    expect(result.code).toBe(2);
    expect(result.err).toContain(arg);
  });
});

describe('evidry qa', () => {
  it('asks for a file, and for settings', async () => {
    const withoutFile = await call(['qa'], { cwd: shop() });
    expect(withoutFile).toMatchObject({ code: 2, err: expect.stringContaining('Name at least one requirements file') });
    const bare = await call(['qa', 'docs/checkout.md'], { cwd: folder() });
    expect(bare.code).toBe(2);
    expect(bare.err).toMatch(/evidry init/);
  });

  it('lists what would be sent and the cost on a dry run, and calls no model', async () => {
    const cwd = shop();
    const result = await call(['qa', 'docs/checkout.md', '--dry-run'], { cwd });
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/Would send to anthropic[\s\S]*docs\/checkout\.md[\s\S]*roughly \$/);
    expect(existsSync(join(cwd, 'evidry'))).toBe(false);
  });

  it('writes the rules from recorded replies, and exits 1 because of the conflict', async () => {
    const cwd = shop();
    const recording = join(import.meta.dirname, 'qa', 'recordings', 'shop-ts.json');
    const result = await call(['qa', 'docs/checkout.md'], { cwd, env: { EVIDRY_REPLAY: recording } });
    expect(result.err).toBe('');
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/docs\/checkout\.md: 7 rules proposed \(CHK-1 to CHK-7\), 1 open question\. In evidry\/rules\/checkout\.md/);
    expect(result.out).toMatch(/1 conflict found[\s\S]*CHK-6 and CHK-7/);
    expect(result.out).toContain('set "Status: approved"');
    expect(readFileSync(join(cwd, 'evidry', 'rules', 'checkout.md'), 'utf8')).toContain('## CHK-1: Subtotal');
  });

  it('works from a folder inside the repository', async () => {
    const cwd = shop();
    const recording = join(import.meta.dirname, 'qa', 'recordings', 'shop-ts.json');
    const result = await call(['qa', 'checkout.md', '--dry-run'], { cwd: join(cwd, 'docs'), env: { EVIDRY_REPLAY: recording } });
    expect(result.code).toBe(0);
    expect(result.out).toContain('docs/checkout.md');
  });

  it('stops, saying so, when nobody can be asked before sending', async () => {
    const result = await call(['qa', 'docs/checkout.md'], { cwd: shop(), env: { ANTHROPIC_API_KEY: 'x' } });
    expect(result.code).toBe(2);
    expect(result.err).toMatch(/--yes-send/);
  });

  it('says what is wrong with a settings file', async () => {
    const result = await call(['qa', 'docs/checkout.md'], { cwd: shop('bogus: 1\n') });
    expect(result.code).toBe(2);
    expect(result.err).toMatch(/evidry\.yaml needs attention[\s\S]*unknown setting: bogus/);
  });
});

describe('evidry unit', () => {
  it('asks for a path', async () => {
    const result = await call(['unit'], { cwd: shop() });
    expect(result.code).toBe(2);
    expect(result.err).toContain('Say which files or folders');
  });

  it('lists the source files and the cost on a dry run, and calls no model', async () => {
    const cwd = folder({
      'evidry.yaml': 'projects:\n  - { path: ., language: typescript, test_runner: vitest }\nmodel: { provider: anthropic, name: claude-haiku-5-5 }\n',
      'src/cart.ts': 'export const one = () => 1;\n',
      'src/cart.test.ts': 'test("x", () => {});\n',
    });
    const result = await call(['unit', '.', '--dry-run'], { cwd });
    expect(result.code).toBe(0);
    expect(result.out).toContain('src/cart.ts');
    expect(result.out).not.toContain('cart.test.ts');
    expect(result.out).toContain('Nothing was sent');
  });
});

describe('evidry diff', () => {
  const committed = () => {
    const cwd = folder({
      'evidry.yaml': 'projects:\n  - { path: ., language: typescript, test_runner: vitest }\nmodel: { provider: anthropic, name: claude-haiku-5-5 }\n',
      'src/cart.ts': 'export const one = () => 1;\n',
    });
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'start');
    return cwd;
  };

  it('asks for a branch it can compare with', async () => {
    const cwd = committed();
    expect(await call(['diff'], { cwd })).toMatchObject({ code: 2, err: expect.stringContaining('evidry diff <branch>') });
    expect(await call(['diff', 'no-such'], { cwd })).toMatchObject({ code: 2, err: expect.stringContaining('could not compare with "no-such"') });
  });

  it('says when nothing changed, and takes only changed files otherwise', async () => {
    const cwd = committed();
    expect(await call(['diff', 'main'], { cwd })).toMatchObject({ code: 0, out: expect.stringContaining('No source files changed') });
    writeFileSync(join(cwd, 'src', 'new.ts'), 'export const two = () => 2;\n');
    const result = await call(['diff', 'main', '--dry-run'], { cwd });
    expect(result.code).toBe(0);
    expect(result.out).toContain('src/new.ts');
    expect(result.out).not.toContain('src/cart.ts');
  });
});
