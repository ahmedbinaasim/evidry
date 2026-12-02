// The shared checks and a few of pytest's own, for one way of running: container or not.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { pytestRunner } from '../../../src/plugins/pytest/index.js';
import { createSession, type Session } from '../../../src/plugins/session.js';
import { createRunner, type Runner, type Workspace } from '../../../src/runner/index.js';
import { loadSettings, type Settings } from '../../../src/settings.js';
import { type Harness, runnerChecks } from '../checks.js';
import { fixture } from './fixture.js';

const lines = (...text: string[]) => `${text.join('\n')}\n`;

export function pytestPluginChecks(isolation: Settings['isolation']): void {
  let runner: Runner;
  const copies: Workspace[] = [];

  beforeAll(async () => {
    runner = await createRunner(fixture.repository, { ...loadSettings(fixture.repository), isolation });
  }, 600_000);
  const clear = () => copies.splice(0).forEach((copy) => copy.dispose());
  afterEach(clear);
  afterAll(clear);

  const session = (): Session => {
    const copy = runner.copy();
    copies.push(copy);
    return createSession(fixture.repository, runner, copy, fixture.project, process.env.EVIDRY_PYTHON);
  };
  const harness: Harness = { fixture, session };

  it.each(runnerChecks)('$name', (check) => check.run(pytestRunner, harness), 240_000);

  /** Runs one new test file and returns each test's outcome by name. */
  async function outcomes(content: string) {
    const on = session();
    writeFileSync(join(on.dir, 'tests/test_own.py'), content);
    const report = await pytestRunner.run(on, { files: ['tests/test_own.py'] });
    return { report, byName: Object.fromEntries(report.tests.map((t) => [t.name, t.outcome])) };
  }

  it('tells setup and teardown failures from failures in the test itself', async () => {
    const { byName, report } = await outcomes(
      lines(
        'import pytest',
        '',
        '',
        'def test_raises():',
        '    raise TypeError("boom")',
        '',
        '',
        '@pytest.mark.skip',
        'def test_skipped():',
        '    pass',
        '',
        '',
        '@pytest.mark.xfail',
        'def test_expected_to_fail():',
        '    assert False',
        '',
        '',
        '@pytest.fixture',
        'def tidy():',
        '    yield',
        '    raise RuntimeError("no teardown")',
        '',
        '',
        'def test_passes_before_teardown(tidy):',
        '    pass',
        '',
        '',
        'def test_fails_before_teardown(tidy):',
        '    assert 1 == 2',
        '',
        '',
        'def test_fail_call():',
        '    pytest.fail("said so")',
      ),
    );
    expect(byName).toEqual({
      test_raises: 'failed',
      test_skipped: 'skipped',
      test_expected_to_fail: 'skipped',
      test_passes_before_teardown: 'error',
      test_fails_before_teardown: 'failed',
      test_fail_call: 'failed',
    });
    const failure = (name: string) => report.tests.find((t) => t.name === name)?.failure;
    expect(failure('test_raises')?.assertion).toBe(false);
    expect(failure('test_fail_call')?.assertion).toBe(true);
  }, 120_000);

  it('names tests of classes and parametrized tests, once each', async () => {
    const { report } = await outcomes(
      lines(
        'import pytest',
        '',
        '',
        'class TestCart:',
        '    def test_adds(self):',
        '        pass',
        '',
        '',
        '@pytest.mark.parametrize("n", [1, 2])',
        'def test_many(n):',
        '    assert n > 0',
      ),
    );
    expect(report.tests.map((t) => [t.id, t.name])).toEqual([
      ['tests/test_own.py::TestCart::test_adds', 'test_adds'],
      ['tests/test_own.py::test_many[1]', 'test_many[1]'],
      ['tests/test_own.py::test_many[2]', 'test_many[2]'],
    ]);
  }, 120_000);

  it('reports a file it cannot find, and one with no tests', async () => {
    const on = session();
    const report = await pytestRunner.run(on, { files: ['tests/nothing.py', 'library/loans.py'] });
    expect(report.tests).toEqual([]);
    expect(report.loadErrors.map((e) => e.file).sort()).toEqual(['library/loans.py', 'tests/nothing.py']);
  }, 120_000);

  it('leaves test files and its own reporter out of coverage', async () => {
    const on = session();
    writeFileSync(
      join(on.dir, 'tests/test_own.py'),
      lines('from library.loans import due_date', '', '', 'def test_a():', '    due_date(None.__class__)'),
    );
    const report = await pytestRunner.run(on, { files: ['tests/test_own.py'], coverage: true });
    expect(Object.keys(report.coverage ?? {}).sort()).toEqual(['library/__init__.py', 'library/loans.py']);
  }, 240_000);
}
