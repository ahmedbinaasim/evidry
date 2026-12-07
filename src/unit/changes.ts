// What the current branch changed, for `diff <branch>` (spec section 3, C1): compared with the point
// where the branch left `<branch>`, with uncommitted and new files included.
import { execFileSync } from 'node:child_process';

export interface Change {
  /** A new file: everything in it is changed. */
  all: boolean;
  /** Lines of the file as it is now, from 1, that were added or rewritten. */
  lines: Set<number>;
  /** Places where lines were only removed: after this line. */
  removedAfter: number[];
}

/** Changed files, by path from the repository folder with forward slashes. */
export type Changes = Map<string, Change>;

export class DiffProblem extends Error {
  override name = 'DiffProblem';
}

function git(repository: string, args: string[]): string {
  return execFileSync('git', ['-C', repository, '-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
}

const reasonOf = (error: unknown) =>
  String((error as { stderr?: unknown }).stderr ?? (error as Error).message).trim().split('\n')[0];

const empty = (all = false): Change => ({ all, lines: new Set(), removedAfter: [] });

export function parseDiff(text: string): Changes {
  const changes: Changes = new Map();
  let current: Change | undefined;
  let header = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      header = true;
      current = undefined;
    } else if (header && line.startsWith('+++ ')) {
      const path = line.slice(4).replace(/\t.*$/, '').replace(/\r$/, '');
      if (path !== '/dev/null') changes.set(path.replace(/^b\//, ''), (current = empty()));
    } else if (line.startsWith('@@ ')) {
      header = false;
      const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!hunk || !current) continue;
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      if (count === 0) current.removedAfter.push(start);
      for (let n = start; n < start + count; n++) current.lines.add(n);
    }
  }
  return changes;
}

export function changedSince(repository: string, branch: string): Changes {
  let base: string;
  try {
    const target = git(repository, ['rev-parse', '--verify', '--end-of-options', `${branch}^{commit}`]).trim();
    base = git(repository, ['merge-base', target, 'HEAD']).trim();
  } catch (error) {
    throw new DiffProblem(`Evidry could not compare with "${branch}": ${reasonOf(error)}`);
  }
  const changes = parseDiff(
    git(repository, ['diff', '-U0', '--no-color', '--no-ext-diff', '--relative', '--src-prefix=a/', '--dst-prefix=b/', base, '--']),
  );
  for (const path of git(repository, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0')) {
    if (path) changes.set(path, empty(true));
  }
  return changes;
}

/** Whether a function, by its first and last line, was changed. */
export function touches(change: Change | undefined, startLine: number, endLine: number): boolean {
  if (!change) return false;
  if (change.all) return true;
  for (const line of change.lines) if (line >= startLine && line <= endLine) return true;
  // Lines removed from inside it, not between it and what comes next.
  return change.removedAfter.some((line) => line >= startLine && line < endLine);
}
