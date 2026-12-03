// The shared checks and a few of Jest's own, for one way of running: container or not.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { jestRunner } from '../../../src/plugins/jest/index.js';
import { createSession, type Session } from '../../../src/plugins/session.js';
import { createRunner, type Runner, type Workspace } from '../../../src/runner/index.js';
import { loadSettings, type Settings } from '../../../src/settings.js';
import { type Harness, runnerChecks } from '../checks.js';
import { fixture } from './fixture.js';

export function jestPluginChecks(isolation: Settings['isolation']): void {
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

  it.each(runnerChecks)('$name', (check) => check.run(jestRunner, harness), 240_000);

  /** Runs one new test file and returns each test's outcome by name. */
  async function outcomes(content: string) {
    const on = session();
    writeFileSync(join(on.dir, 'test/own.test.js'), content);
    const report = await jestRunner.run(on, { files: ['test/own.test.js'] });
    return { report, byName: Object.fromEntries(report.tests.map((t) => [t.name, t.outcome])) };
  }

  it('tells setup and teardown failures from failures in the test itself', async () => {
    const { byName, report } = await outcomes(`
it('throws', () => { throw new TypeError('boom'); });
it.skip('skipped', () => {});
it.todo('to do');
describe('a', () => {
  beforeAll(() => { throw new Error('no suite'); });
  it('never runs', () => {});
});
describe('b', () => {
  afterEach(() => { throw new Error('no teardown'); });
  it('passes before teardown', () => {});
  it('fails before teardown', () => expect(1).toBe(2));
});
describe('c', () => {
  beforeEach(() => { throw new Error('no setup'); });
  it('fails after setup failed', () => expect(1).toBe(2));
});
`);
    expect(byName).toEqual({
      throws: 'failed',
      skipped: 'skipped',
      'to do': 'skipped',
      'never runs': 'error',
      'passes before teardown': 'error',
      'fails before teardown': 'failed',
      'fails after setup failed': 'error',
    });
    expect(report.tests.find((t) => t.name === 'throws')?.failure?.assertion).toBe(false);
    expect(report.tests.find((t) => t.name === 'fails before teardown')?.failure?.assertion).toBe(true);
  }, 120_000);

  it('does not trust a test that something threw outside of, and a file whose afterAll failed', async () => {
    const { byName } = await outcomes(`
it('looks fine', () => {
  setTimeout(() => { throw new Error('late'); }, 0);
  return new Promise((done) => setTimeout(done, 100));
});
describe('d', () => {
  afterAll(() => { throw new Error('no cleanup'); });
  it('passes before cleanup', () => {});
});
`);
    expect(byName).toEqual({ 'looks fine': 'error', 'passes before cleanup': 'error' });
  }, 120_000);

  it('keeps the same name apart, and reports a timeout in a hook as an error', async () => {
    const { report, byName } = await outcomes(`
it('twice', () => {});
it('twice', () => {});
describe('e', () => {
  beforeEach(() => new Promise(() => {}), 200);
  it('waits for setup', () => {});
});
`);
    expect(new Set(report.tests.map((t) => t.id)).size).toBe(report.tests.length);
    expect(byName['waits for setup']).toBe('error');
  }, 120_000);

  it("keeps the project's own setup files and test environment", async () => {
    const on = session();
    writeFileSync(join(on.dir, 'own-setup.js'), 'globalThis.fromOwnSetup = 42;\n');
    writeFileSync(
      join(on.dir, 'jest.config.js'),
      "module.exports = { testEnvironment: 'node', testMatch: ['<rootDir>/test/**/*.test.js'], setupFilesAfterEnv: ['<rootDir>/own-setup.js'] };\n",
    );
    writeFileSync(join(on.dir, 'test/own.test.js'), "it('sees it', () => expect(globalThis.fromOwnSetup).toBe(42));\n");
    const report = await jestRunner.run(on, { files: ['test/own.test.js'] });
    expect(report.tests.map((t) => t.outcome)).toEqual(['passed']);
  }, 120_000);

  it('reports a file the settings leave out as not loaded', async () => {
    const on = session();
    const report = await jestRunner.run(on, { files: ['src/booking.js'] });
    expect(report.tests).toEqual([]);
    expect(report.loadErrors.map((e) => e.file)).toEqual(['src/booking.js']);
  }, 120_000);
}
