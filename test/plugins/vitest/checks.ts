// The shared checks and a few of Vitest's own, for one way of running: container or not.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { createSession, type Session } from '../../../src/plugins/session.js';
import { vitestRunner } from '../../../src/plugins/vitest/index.js';
import { createRunner, type Runner, type Workspace } from '../../../src/runner/index.js';
import { loadSettings, type Settings } from '../../../src/settings.js';
import { type Harness, runnerChecks } from '../checks.js';
import { fixture } from './fixture.js';

export function vitestPluginChecks(isolation: Settings['isolation']): void {
  let runner: Runner;
  const copies: Workspace[] = [];

  beforeAll(async () => {
    if (isolation === 'none' && !existsSync(join(fixture.repository, 'node_modules'))) {
      throw new Error(`Run "npm ci" in ${fixture.repository} first.`);
    }
    runner = await createRunner(fixture.repository, { ...loadSettings(fixture.repository), isolation });
  }, 600_000);
  const clear = () => copies.splice(0).forEach((copy) => copy.dispose());
  afterEach(clear);
  afterAll(clear);

  const session = (): Session => {
    const copy = runner.copy();
    copies.push(copy);
    return createSession(fixture.repository, runner, copy, fixture.project);
  };
  const harness: Harness = { fixture, session };

  it.each(runnerChecks)('$name', (check) => check.run(vitestRunner, harness), 240_000);

  /** Runs one new test file and returns each test's outcome by name. */
  async function outcomes(content: string) {
    const on = session();
    writeFileSync(join(on.dir, 'test/own.test.ts'), content);
    const report = await vitestRunner.run(on, { files: ['test/own.test.ts'] });
    return { report, byName: Object.fromEntries(report.tests.map((t) => [t.name, t.outcome])) };
  }

  it('tells setup and teardown failures from failures in the test itself', async () => {
    const { byName, report } = await outcomes(`
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
it('throws', () => { throw new TypeError('boom'); });
it.skip('skipped', () => {});
describe('a', () => {
  beforeAll(() => { throw new Error('no suite'); });
  it('never runs', () => {});
});
describe('b', () => {
  afterEach(() => { throw new Error('no teardown'); });
  it('passes before teardown', () => {});
  it('fails before teardown', () => expect(1).toBe(2));
});
`);
    expect(byName).toEqual({
      throws: 'failed',
      skipped: 'skipped',
      'never runs': 'error',
      'passes before teardown': 'error',
      'fails before teardown': 'failed',
    });
    expect(report.tests.find((t) => t.name === 'throws')?.failure?.assertion).toBe(false);
  }, 120_000);

  it('does not trust tests of a file that threw outside them', async () => {
    const { byName } = await outcomes(`
import { it } from 'vitest';
it('looks fine', () => {
  setTimeout(() => { throw new Error('late'); }, 0);
  return new Promise((done) => setTimeout(done, 100));
});
`);
    expect(byName).toEqual({ 'looks fine': 'error' });
  }, 120_000);

  it('reports a file the settings leave out as not loaded', async () => {
    const on = session();
    const report = await vitestRunner.run(on, { files: ['src/cart.ts'] });
    expect(report.tests).toEqual([]);
    expect(report.loadErrors.map((e) => e.file)).toEqual(['src/cart.ts']);
  }, 120_000);
}
