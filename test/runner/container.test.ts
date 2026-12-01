// Needs Docker with Linux containers and the network for the first build. Runs when
// EVIDRY_DOCKER_TESTS is set, which CI does on Linux.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRunner, type Runner, type TestRun, type Workspace } from '../../src/runner/index.js';
import { folder, settings } from './helpers.js';

const projects = `  - { path: web, language: javascript, test_runner: vitest }
  - { path: api, language: python, test_runner: pytest }`;

const files = {
  'web/package.json': '{ "name": "web", "version": "1.0.0" }',
  'web/package-lock.json': JSON.stringify({
    name: 'web',
    version: '1.0.0',
    lockfileVersion: 3,
    packages: { '': { name: 'web', version: '1.0.0' } },
  }),
  'api/requirements.txt': 'iniconfig==2.1.0\npackaging==25.0\npluggy==1.6.0\npygments==2.19.2\npytest==9.0.1\n',
  'api/app.py': 'def double(x):\n    return x * 2\n',
  'api/test_app.py': 'from app import double\n\n\ndef test_double():\n    assert double(2) == 4\n',
  '.env': 'SECRET=1\n',
};

const PROBE = `
const fs = require('node:fs');
fetch('https://example.com', { signal: AbortSignal.timeout(5000) })
  .then(() => 'reached', () => 'blocked')
  .then((network) => {
    fs.writeFileSync('report.json', JSON.stringify({
      network,
      uid: process.getuid(),
      secret: fs.existsSync('.env'),
      listed: process.env.EVIDRY_TEST_LISTED ?? null,
      other: process.env.EVIDRY_TEST_OTHER ?? null,
      key: process.env.ANTHROPIC_API_KEY ?? null,
    }));
    fs.symlinkSync('/etc/hostname', 'link.txt');
  });
`;

describe.runIf(process.env.EVIDRY_DOCKER_TESTS)('a run in a container', () => {
  let runner: Runner;
  let copy: Workspace;
  let repository: string;
  const node = (code: string): TestRun => ({ command: 'node', args: ['-e', code] });

  beforeAll(async () => {
    process.env.EVIDRY_TEST_LISTED = 'yes';
    process.env.EVIDRY_TEST_OTHER = 'no';
    process.env.ANTHROPIC_API_KEY ??= 'fake-key';
    repository = folder(files, { keep: true });
    runner = await createRunner(
      repository,
      settings('env: [EVIDRY_TEST_LISTED]\nmemory_limit_mb: 256\n', projects),
    );
    copy = runner.copy();
  }, 600_000);
  afterAll(() => {
    copy?.dispose();
    if (repository) rmSync(repository, { recursive: true, force: true });
  });

  it('has no warnings', () => expect(runner.warnings).toEqual([]));

  it('runs the project tests with the dependencies from the lock files', async () => {
    const result = await runner.run(copy, {
      command: runner.python.api!,
      args: ['-m', 'pytest', '-q'],
      cwd: 'api',
    });
    expect(result.stdout).toMatch(/1 passed/);
    expect(result.code).toBe(0);
  }, 120_000);

  it('runs the copy, not what was there when the image was built', async () => {
    writeFileSync(join(copy.dir, 'api/app.py'), 'def double(x):\n    return x * 3\n');
    const result = await runner.run(copy, {
      command: runner.python.api!,
      args: ['-m', 'pytest', '-q'],
      cwd: 'api',
    });
    expect(result.code).toBe(1);
  }, 120_000);

  it('has no network, secrets or unlisted variables, and is not root', async () => {
    const result = await runner.run(copy, { ...node(PROBE), outputs: ['report.json', 'link.txt'] });
    expect(result.stderr).toBe('');
    expect(JSON.parse(readFileSync(join(copy.dir, 'report.json'), 'utf8'))).toEqual({
      network: 'blocked',
      uid: 1000,
      secret: false,
      listed: 'yes',
      other: null,
      key: null,
    });
    expect(existsSync(join(copy.dir, 'link.txt'))).toBe(false);
    expect(existsSync(join(repository, 'report.json'))).toBe(false);
  }, 120_000);

  it('kills a run that takes too long', async () => {
    const result = await runner.run(copy, { ...node('setInterval(() => {}, 1000)'), timeoutSeconds: 3 });
    expect(result).toMatchObject({ timedOut: true, code: null });
  }, 120_000);

  it('limits memory', async () => {
    const hog = 'const a = []; for (;;) a.push(Buffer.alloc(16 * 1024 * 1024, 1));';
    const result = await runner.run(copy, node(hog));
    expect(result.code).not.toBe(0);
    expect(result.outOfMemory).toBe(true);
  }, 120_000);
});
