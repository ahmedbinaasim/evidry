// The library sample as the pytest plugin's fixture, shared by the local and container checks.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import type { Fixture } from '../checks.js';

const samples = fileURLToPath(new URL('../../../samples/', import.meta.url));
const expected = parse(readFileSync(join(samples, 'expected', 'library-py.yaml'), 'utf8')) as {
  existing_tests: Record<string, { result: 'pass' | 'fail' | 'flaky' }>;
};

const imports = 'from datetime import date\n\nfrom library.loans import late_fee\n';

export const fixture: Fixture = {
  // Set to check the plugin against a copy of the sample with another pytest or Python.
  repository: resolve(process.env.EVIDRY_PYTEST_SAMPLE || join(samples, 'repo', 'library-py')),
  project: { path: '.', language: 'python', test_runner: 'pytest' },
  existingTests: Object.fromEntries(
    Object.entries(expected.existing_tests).map(([name, { result }]) => [name, result]),
  ),
  existingTestFile: 'tests/test_loans.py',
  sourceFile: 'library/loans.py',
  functions: [
    { name: 'due_date', startLine: 11, endLine: 12 },
    { name: 'can_borrow', startLine: 15, endLine: 16 },
    { name: 'late_fee', startLine: 19, endLine: 23 },
    { name: 'renew', startLine: 26, endLine: 29 },
    { name: 'shelf_label', startLine: 32, endLine: 33 },
    { name: 'queue_number', startLine: 36, endLine: 37 },
  ],
  target: 'late_fee',
  context: ['tests/test_loans.py'],
  names: { holds: 'test_holds', broken: 'test_broken', neverStarts: 'test_never_starts', hangs: 'test_hangs' },
  tests: {
    assertion: 'def test_holds():\n    assert 1 == 1\n\n\ndef test_broken():\n    assert 1 == 2\n',
    syntaxError: 'def test_x(:\n',
    setupError: [
      'import pytest',
      '',
      '',
      '@pytest.fixture',
      'def no_setup():',
      '    raise RuntimeError("no setup")',
      '',
      '',
      'def test_never_starts(no_setup):',
      '    pass',
      '',
    ].join('\n'),
    loop: 'def test_loops():\n    while True:\n        pass\n',
    // pytest has no time limit of its own for one test, so there is no "hang" case.
    strong: [
      imports,
      '',
      'def test_charges_for_late_days():',
      '    assert late_fee(date(2027, 3, 1), date(2027, 3, 5), 2000) == 100',
      '',
      '',
      'def test_charges_nothing_on_time():',
      '    assert late_fee(date(2027, 3, 1), date(2027, 3, 1), 2000) == 0',
      '',
    ].join('\n'),
    weak: [
      imports,
      '',
      'def test_gives_something():',
      '    assert late_fee(date(2027, 3, 1), date(2027, 3, 5), 2000) is not None',
      '',
    ].join('\n'),
  },
  edit: { find: 'late * FEE_PER_DAY', replace: 'late + FEE_PER_DAY' },
};
