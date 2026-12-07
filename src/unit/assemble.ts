// Putting generated tests into a file, and reading how they ran (spec sections 4 and 7).
import { type CommentPrefix, markerLine } from '../files/markers.js';
import type { TestResult, TestRunReport } from '../plugins/types.js';

export interface Candidate {
  name: string;
  /** Empty when the test only records what the code does now. */
  rules: string[];
  code: string;
  /** Unapproved rules among `rules`. */
  unapproved: string[];
  /** The function it was written for. */
  target: string;
}

/**
 * A header cut into its statements: a line at the margin with what is indented under it or closes
 * it, and any decorators above it.
 */
function statements(header: string): string[] {
  const found: string[][] = [];
  for (const line of header.split(/\r?\n/).map((l) => l.replace(/\s+$/, ''))) {
    if (line === '') continue;
    const last = found.at(-1);
    if (last && (/^[\s)\]}]/.test(line) || last.at(-1)!.startsWith('@'))) last.push(line);
    else found.push([line]);
  }
  return found.map((lines) => lines.join('\n'));
}

/** The statements of imports and setup, each once, in the order first seen. */
export function mergeHeaders(...headers: string[]): string {
  return [...new Set(headers.flatMap(statements))].join('\n');
}

export function assemble(header: string, candidates: Candidate[], prefix: CommentPrefix): string {
  const blocks = candidates.map((c) =>
    [
      ...(c.unapproved.length > 0 ? [`${prefix} Depends on unapproved rules: ${c.unapproved.join(', ')}`] : []),
      markerLine(c.rules.length > 0 ? { rules: c.rules } : { records: true }, prefix),
      ...c.code.replace(/\s+$/, '').split(/\r?\n/),
    ].join('\n'),
  );
  return `${[header, ...blocks].filter(Boolean).join('\n\n')}\n`;
}

/** The lines that say what a test expects. A repair may not change them. */
export function assertionLines(code: string): string[] {
  return code
    .split(/\r?\n/)
    .filter((line) => /\b(?:expect|assert\w*|should|raises)\b|\.to[A-Z]\w*\(|\bself\.assert/.test(line))
    .map((line) => line.replace(/\s+/g, ' ').trim());
}

export const sameAssertions = (before: string, after: string) => {
  const a = assertionLines(before);
  const b = assertionLines(after);
  return a.length === b.length && a.every((line, i) => line === b[i]);
};

/** How a candidate came out in one run. */
export type Verdict =
  | { kind: 'passed'; id: string }
  /** An expectation did not hold. */
  | { kind: 'wrong'; id: string; message: string }
  /** It did not get as far as an expectation: the file did not load, or setup failed. */
  | { kind: 'broken'; message: string; fileWide: boolean }
  /** It threw something that is not an expectation, or ran too long, or was skipped. */
  | { kind: 'unfit'; message: string };

export const named = (test: Pick<TestResult, 'name'>, name: string) =>
  test.name === name || test.name.endsWith(` ${name}`) || test.name.endsWith(`::${name}`) || test.name.endsWith(` > ${name}`);

export function verdictOf(report: TestRunReport, file: string, name: string): Verdict {
  if (report.status !== 'completed') return { kind: 'unfit', message: `the run ${report.status === 'timeout' ? 'ran out of time' : 'crashed'}` };
  const loadError = report.loadErrors.find((e) => e.file === file);
  if (loadError) return { kind: 'broken', message: loadError.message, fileWide: true };
  const test = report.tests.find((t) => t.file === file && named(t, name));
  if (!test) return { kind: 'broken', message: 'the test did not run', fileWide: false };
  switch (test.outcome) {
    case 'passed':
      return { kind: 'passed', id: test.id };
    case 'failed':
      return test.failure?.assertion
        ? { kind: 'wrong', id: test.id, message: test.failure.message }
        : { kind: 'unfit', message: test.failure?.message ?? 'it threw an error' };
    case 'error':
      return { kind: 'broken', message: test.failure?.message ?? 'setup failed', fileWide: false };
    case 'timeout':
      return { kind: 'unfit', message: 'it ran over the time limit' };
    default:
      return { kind: 'unfit', message: 'it was skipped' };
  }
}
