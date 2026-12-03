// Runs real processes without a container: time limits, clean-up and the environment.
import { fileURLToPath } from 'node:url';
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, describe, expect, it } from 'vitest';
import { testEnvironment } from '../../src/runner/environment.js';
import { createRunner, type TestRun } from '../../src/runner/index.js';
import { createWorkspace } from '../../src/runner/workspace.js';
import { folder, settings } from './helpers.js';

const node = (script: string, ...args: string[]): TestRun => ({
  command: process.execPath,
  args: [script, ...args],
});

// Starts processes that would outlive the run; each beats into a file and ends by itself.
const RUNAWAY = `
const { spawn } = require('node:child_process');
const { appendFileSync } = require('node:fs');
const [role, beats] = process.argv.slice(2);
const start = (next, detached) =>
  spawn(process.execPath, [__filename, next, beats], { stdio: 'ignore', detached }).unref();
if (role === 'passes') { start('sleeper', true); setTimeout(() => process.exit(0), 700); }
else if (role === 'leave') { start('sleeper', true); }
else {
  setInterval(() => appendFileSync(beats + '/' + process.pid, '.'), 50);
  setTimeout(() => process.exit(0), 40000);
  if (role === 'child') start('sleeper', false);
  if (role === 'detached') start('sleeper', true);
  if (role === 'orphan') start('leave', false);
}
`;

async function stillBeating(beats: string): Promise<number> {
  await sleep(400);
  const sizes = () => readdirSync(beats).map((file) => statSync(join(beats, file)).size);
  const before = sizes();
  await sleep(600);
  return sizes().filter((size, i) => size !== before[i]).length;
}

const root = () => folder({ 'runaway.cjs': RUNAWAY });

describe('a run without a container', () => {
  const open: { dispose(): void }[] = [];
  afterAll(() => open.forEach((copy) => copy.dispose()));

  async function setUp(extra = '') {
    const runner = await createRunner(root(), settings(`isolation: none\n${extra}`));
    const copy = runner.copy();
    open.push(copy);
    return { runner, copy };
  }

  it('says the protection is limited', async () => {
    const { runner } = await setUp();
    expect(runner.warnings.join(' ')).toMatch(/limited protection/);
    expect(runner.warnings.join(' ')).toMatch(/network cannot be blocked/);
  });

  it('returns the exit code and output at once', async () => {
    const { runner, copy } = await setUp();
    writeFileSync(join(copy.dir, 'a.cjs'), "console.log('out'); console.error('err'); process.exitCode = 3");
    const result = await runner.run(copy, node('a.cjs'));
    expect(result).toMatchObject({ code: 3, timedOut: false });
    expect(result.stdout.trim()).toBe('out');
    expect(result.stderr.trim()).toBe('err');
    expect(result.durationMs).toBeLessThan(20_000);
  });

  it('keeps only the end of very long output', async () => {
    const { runner, copy } = await setUp();
    writeFileSync(join(copy.dir, 'a.cjs'), "process.stdout.write('x'.repeat(5e6) + 'END')");
    const { stdout } = await runner.run(copy, node('a.cjs'));
    expect(stdout.length).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(stdout.endsWith('END')).toBe(true);
  });

  it.each(['child', 'detached', 'orphan'])(
    'kills a run that takes too long, with its %s process',
    async (role) => {
      const { runner, copy } = await setUp();
      const beats = folder();
      const result = await runner.run(copy, { ...node('runaway.cjs', role, beats), timeoutSeconds: 2 });
      expect(result).toMatchObject({ timedOut: true, code: null });
      expect(readdirSync(beats).length).toBeGreaterThan(0);
      expect(await stillBeating(beats)).toBe(0);
    },
    30_000,
  );

  it('kills what a passing run leaves behind', async () => {
    const { runner, copy } = await setUp();
    const beats = folder();
    const result = await runner.run(copy, node('runaway.cjs', 'passes', beats));
    expect(result).toMatchObject({ timedOut: false, code: 0 });
    expect(await stillBeating(beats)).toBe(0);
  }, 30_000);

  it('shows the test only basic and listed variables, and never a model key', async () => {
    process.env.EVIDRY_TEST_LISTED = 'yes';
    process.env.EVIDRY_TEST_OTHER = 'no';
    process.env.ANTHROPIC_API_KEY ??= 'fake-key';
    const { runner, copy } = await setUp('env: [EVIDRY_TEST_LISTED]\n');
    writeFileSync(join(copy.dir, 'env.cjs'), 'console.log(JSON.stringify(process.env))');
    const seen = JSON.parse((await runner.run(copy, node('env.cjs'))).stdout) as Record<string, string>;
    expect(seen.EVIDRY_TEST_LISTED).toBe('yes');
    expect(seen.EVIDRY_TEST_OTHER).toBeUndefined();
    expect(seen.ANTHROPIC_API_KEY).toBeUndefined();
    expect(seen.HOME).toBe(copy.home);
  });

  it('reads results only if this run wrote them', async () => {
    const { runner, copy } = await setUp();
    writeFileSync(join(copy.dir, 'result.json'), 'old');
    writeFileSync(join(copy.dir, 'a.cjs'), '');
    await runner.run(copy, { ...node('a.cjs'), outputs: ['result.json'] });
    expect(existsSync(join(copy.dir, 'result.json'))).toBe(false);
  });

  it('never deletes a repository file through a link in the copy', async () => {
    const repository = folder({ 'node_modules/dep/index.js': 'dep' });
    const runner = await createRunner(repository, settings('isolation: none\n'));
    const copy = runner.copy();
    open.push(copy);
    const asResult = { ...node('-e'), outputs: ['node_modules/dep/index.js'] };
    await expect(runner.run(copy, asResult)).rejects.toThrow(/cannot be a result/);
    expect(existsSync(join(repository, 'node_modules/dep/index.js'))).toBe(true);
  });

  it.each([{ cwd: '..' }, { outputs: ['../x'] }, { outputs: ['.'] }, { env: { OPENAI_API_KEY: 'x' } }])(
    'refuses %o',
    async (extra) => {
      const { runner, copy } = await setUp();
      await expect(runner.run(copy, { ...node('a.cjs'), ...extra })).rejects.toThrow();
    },
  );

  it('runs this repository\'s own Vitest tests inside a copy', async () => {
    const here = fileURLToPath(new URL('../..', import.meta.url));
    const copy = createWorkspace(here, { exclude: settings().exclude, linkModules: true });
    open.push(copy);
    const runner = await createRunner(root(), settings('isolation: none\n'));
    const result = await runner.run(copy, {
      ...node('node_modules/vitest/vitest.mjs', 'run', 'test/cli.test.ts'),
      timeoutSeconds: 90,
    });
    expect(result.stdout + result.stderr).toMatch(/\d+ passed/);
    expect(result.stdout + result.stderr).not.toMatch(/\d+ failed/);
    expect(result.code).toBe(0);
  }, 120_000);
});

describe('what is asked for must be available', () => {
  it('stops without Docker and never falls back on its own', async () => {
    await expect(createRunner(root(), settings(), { docker: 'evidry-no-such-docker' })).rejects.toThrow(
      /isolation: none/,
    );
  });

  it('refuses the variable that api_key_env names, too, if it is listed in env', async () => {
    const yaml = [
      'isolation: none',
      'env: [MY_PROXY_KEY]',
      'model: { provider: anthropic, name: m, api_key_env: my_proxy_key }',
      '',
    ].join('\n');
    await expect(createRunner(root(), settings(yaml))).rejects.toThrow(/model key/);
  });

  it('refuses a model key listed in env', async () => {
    await expect(createRunner(root(), settings('isolation: none\nenv: [openai_api_key]\n'))).rejects.toThrow(
      /model key/,
    );
  });

  it('passes variable names as the host writes them', () => {
    const env = testEnvironment({ home: 'h', temp: 't' }, ['MY_VAR'], {}, { MY_VAR: '1', PATH: 'p', X: 'x' });
    expect(env).toMatchObject({ MY_VAR: '1', PATH: 'p', TMPDIR: 't' });
    expect(env.X).toBeUndefined();
  });
});
