// The small parts of `unit`: which files it works on, how tests are put in a file, and how a run is read.
import { describe, expect, it } from 'vitest';
import { assemble, assertionLines, mergeHeaders, sameAssertions, verdictOf } from '../../src/unit/assemble.js';
import { sourceFiles } from '../../src/unit/sources.js';
import type { TestRunReport } from '../../src/plugins/types.js';
import { folder } from '../runner/helpers.js';

const project = (language: 'typescript' | 'javascript' | 'python') => ({ path: '.', language, test_runner: 'vitest' as const });

describe('source files', () => {
  const files = {
    'src/a.ts': '', 'src/b.test.ts': '', 'src/b.ts': '', 'src/types.d.ts': '', 'test/c.ts': '', 'node_modules/x/y.ts': '',
    'src/deep/d.ts': '', 'src/e.js': '', 'evidry/f.ts': '', 'src/g.evidry.test.ts': '',
  };
  it('are the sources under the paths given, without tests or installed packages', () => {
    const repository = folder(files);
    expect(sourceFiles(repository, project('typescript'), ['.'])).toEqual(['src/a.ts', 'src/b.ts', 'src/deep/d.ts']);
    expect(sourceFiles(repository, project('typescript'), ['src/deep', 'src/a.ts', 'src/a.ts'])).toEqual(['src/a.ts', 'src/deep/d.ts']);
    expect(sourceFiles(repository, project('javascript'), ['src'])).toEqual(['src/e.js']);
  });
  it('leave out what is excluded, and what is not there', () => {
    const repository = folder(files);
    expect(sourceFiles(repository, project('typescript'), ['src', 'nowhere'], (path) => path === 'src/b.ts')).toEqual(['src/a.ts', 'src/deep/d.ts']);
  });
  it('are found for the project inside a folder that is given', () => {
    const repository = folder({ 'api/src/a.py': '', 'api/tests/test_a.py': '', 'api/src/test_b.py': '', 'api/src/__init__.py': '' });
    expect(sourceFiles(repository, { path: 'api', language: 'python', test_runner: 'pytest' }, ['.'])).toEqual(['src/a.py']);
    expect(sourceFiles(repository, { path: 'other', language: 'python', test_runner: 'pytest' }, ['api'])).toEqual([]);
  });
});

describe('test files', () => {
  const candidate = (name: string, rules: string[], unapproved: string[] = []) => ({
    name, rules, unapproved, target: 'x', code: `it('${name}', () => {\n  expect(1).toBe(1);\n});`,
  });
  it('keep a setup statement whole, also when another has lines like its own', () => {
    const one = '@pytest.fixture\ndef room():\n    return 1';
    const two = '@pytest.fixture\ndef guest():\n    return 1';
    expect(mergeHeaders(`import pytest\n\n${one}`, `import pytest\n${two}`)).toBe(`import pytest\n${one}\n${two}`);
    const js = 'const a = () => {\n  return 1;\n};';
    expect(mergeHeaders(js, js.replace('a =', 'b ='))).toBe(`${js}\n${js.replace('a =', 'b =')}`);
  });

  it('count an expected exception as part of what a test expects', () => {
    expect(sameAssertions('with pytest.raises(ValueError):\n    renew(d, 1)', 'with pytest.raises(TypeError):\n    renew(d, 1)')).toBe(false);
  });

  it('keep each import once and put a marker above each test', () => {
    expect(mergeHeaders("const a = require('a');\nconst b = 1;", "const a = require('a');\n\nconst c = 2;")).toBe("const a = require('a');\nconst b = 1;\nconst c = 2;");
    const text = assemble("const a = 1;", [candidate('one', ['X-1']), candidate('two', [], []), candidate('three', ['X-2', 'X-3'], ['X-3'])], '//');
    expect(text).toBe(
      [
        'const a = 1;', '',
        "// evidry: X-1", "it('one', () => {", '  expect(1).toBe(1);', '});', '',
        "// evidry: records current behaviour", "it('two', () => {", '  expect(1).toBe(1);', '});', '',
        '// Depends on unapproved rules: X-3', "// evidry: X-2, X-3", "it('three', () => {", '  expect(1).toBe(1);', '});', '',
      ].join('\n'),
    );
  });
  it('use the comment of the language', () => {
    expect(assemble('', [{ ...candidate('t', ['X-1']), code: 'def test_t():\n    assert 1 == 1' }], '#')).toBe('# evidry: X-1\ndef test_t():\n    assert 1 == 1\n');
  });
});

describe('repairs may not change what a test expects', () => {
  it('compares the lines that assert', () => {
    const before = "it('t', () => {\n  const x = make();\n  expect(x).toBe(3);\n});";
    expect(assertionLines(before)).toEqual(['expect(x).toBe(3);']);
    expect(sameAssertions(before, before.replace('make()', 'make(1)'))).toBe(true);
    expect(sameAssertions(before, before.replace('toBe(3)', 'toBe(4)'))).toBe(false);
    expect(sameAssertions(before, before.replace('  expect(x).toBe(3);\n', ''))).toBe(false);
    expect(sameAssertions('def test_t():\n    assert f() == 2', 'def test_t():\n    assert f() == 3')).toBe(false);
  });
});

describe('how a run is read', () => {
  const report = (tests: Partial<TestRunReport['tests'][number]>[], extra: Partial<TestRunReport> = {}): TestRunReport => ({
    status: 'completed', loadErrors: [], output: '',
    tests: tests.map((t, i) => ({ id: `f::${i}`, file: 'f', name: `n${i}`, outcome: 'passed' as const, ...t })),
    ...extra,
  });
  it('tells a pass, a wrong expectation, a broken setup and the rest apart', () => {
    const r = report([
      {}, { outcome: 'failed', failure: { message: 'no', assertion: true } }, { outcome: 'error', failure: { message: 'setup', assertion: false } },
      { outcome: 'failed', failure: { message: 'boom', assertion: false } }, { outcome: 'timeout' }, { outcome: 'skipped' },
    ]);
    expect(verdictOf(r, 'f', 'n0')).toEqual({ kind: 'passed', id: 'f::0' });
    expect(verdictOf(r, 'f', 'n1')).toEqual({ kind: 'wrong', id: 'f::1', message: 'no' });
    expect(verdictOf(r, 'f', 'n2')).toMatchObject({ kind: 'broken', fileWide: false });
    expect(verdictOf(r, 'f', 'n3')).toMatchObject({ kind: 'unfit', message: 'boom' });
    expect(verdictOf(r, 'f', 'n4').kind).toBe('unfit');
    expect(verdictOf(r, 'f', 'n5').kind).toBe('unfit');
    expect(verdictOf(r, 'f', 'missing')).toMatchObject({ kind: 'broken', message: 'the test did not run' });
  });
  it('treats a file that did not load as broken, and a run that gave nothing as unfit', () => {
    expect(verdictOf(report([], { loadErrors: [{ file: 'f', message: 'cannot find x' }] }), 'f', 'n0')).toEqual({ kind: 'broken', message: 'cannot find x', fileWide: true });
    expect(verdictOf(report([], { status: 'timeout' }), 'f', 'n0').kind).toBe('unfit');
  });
  it('finds a test inside a group by its own name', () => {
    expect(verdictOf(report([{ name: 'group > inner' }]), 'f', 'inner').kind).toBe('passed');
  });
});
