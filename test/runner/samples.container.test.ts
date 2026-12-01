// The sample projects as one mixed repository in a real container. Needs Docker; see
// container.test.ts.
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRunner, type Runner, type Workspace } from '../../src/runner/index.js';
import { loadSettings } from '../../src/settings.js';

const repo = fileURLToPath(new URL('../../samples/repo/', import.meta.url));

describe.runIf(process.env.EVIDRY_DOCKER_TESTS)('the samples in a container', () => {
  let runner: Runner;
  let copy: Workspace;

  beforeAll(async () => {
    runner = await createRunner(repo, loadSettings(repo));
    copy = runner.copy();
  }, 600_000);
  afterAll(() => copy?.dispose());

  // Each project has one test that always fails, and one that fails about half the time.
  it.each([
    ['shop-ts', () => ['node', 'node_modules/vitest/vitest.mjs', 'run'], 'formats an amount'],
    ['booking-js', () => ['node', 'node_modules/jest/bin/jest.js'], 'labels a room'],
    ['library-py', () => [runner.python['library-py']!, '-m', 'pytest'], 'test_labels_a_copy'],
  ])('runs the tests of %s', async (cwd, command, failing) => {
    const [program, ...args] = command();
    const result = await runner.run(copy, { command: program!, args, cwd, timeoutSeconds: 120 });
    const output = result.stdout + result.stderr;
    expect(output).toContain(failing);
    expect(output).toMatch(/[23] passed/);
    expect(result).toMatchObject({ code: 1, timedOut: false });
  }, 180_000);
});
