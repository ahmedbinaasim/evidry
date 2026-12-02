// Which files may be sent (spec section 12): not those the settings exclude, not those Git
// ignores, none of the usual secret files (these are in the default `exclude`), nothing outside
// the repository, and nothing that is not plain text. The dry run and the real calls both use this.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { excluder } from '../runner/exclude.js';
import { isInside } from '../runner/workspace.js';
import type { Settings } from '../settings.js';
import { ModelConfigError } from './types.js';
import { redact, secretValues } from './redact.js';
import { estimateTokens } from './spend.js';

/** Larger files are not sent whole. */
export const MAX_FILE_BYTES = 256 * 1024;

export interface SendableFile {
  /** Path from the top of the repository, with forward slashes. */
  path: string;
  text: string;
  /** Estimated tokens, with secrets already replaced. */
  tokens: number;
  /** Secrets that will be replaced, by kind. */
  redactions: Record<string, number>;
}

export interface LeftOut {
  path: string;
  reason: string;
}

export interface Selection {
  send: SendableFile[];
  leftOut: LeftOut[];
}

const slashes = (path: string) => path.replaceAll('\\', '/');

/** Whether a folder is inside a Git working tree, and so whether Git can say what is ignored. */
function insideGit(repository: string): boolean {
  try {
    execFileSync('git', ['-C', repository, 'rev-parse', '--is-inside-work-tree'], { stdio: 'pipe' });
    return true;
  } catch (error) {
    const stderr = String((error as { stderr?: Buffer }).stderr ?? '');
    if (/not a git repository/i.test(stderr)) return false;
    // Git is missing or broke. If this looks like a Git repository, files that Git ignores cannot be told.
    for (let dir = resolve(repository); ; dir = dirname(dir)) {
      if (existsSync(join(dir, '.git'))) {
        throw new ModelConfigError('Git is needed to tell which files it ignores, so that none of them is sent.', { cause: error });
      }
      if (dirname(dir) === dir) return false;
    }
  }
}

/** The paths, among those given, that Git ignores. */
export function ignoredByGit(repository: string, paths: string[]): Set<string> {
  if (paths.length === 0 || !insideGit(repository)) return new Set();
  const out = execFileSync('git', ['-C', repository, 'check-ignore', '--stdin', '-z', '--no-index'], {
    input: paths.join('\0'),
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    // Exit status 1 only says that none of them is ignored.
  }).toString();
  return new Set(out.split('\0').filter(Boolean));
}

function gitIgnored(repository: string, paths: string[]): Set<string> {
  try {
    return ignoredByGit(repository, paths);
  } catch (error) {
    if ((error as { status?: number }).status === 1) return new Set();
    throw error;
  }
}

/**
 * Sorts the files a command would like to send into those that may go and those that may not,
 * with the reason. Paths are relative to the repository.
 */
export function selectFiles(
  repository: string,
  wanted: string[],
  settings: Pick<Settings, 'exclude'>,
  env: Record<string, string | undefined> = process.env,
  extraSecrets: string[] = [],
): Selection {
  const root = realpathSync.native(repository);
  const excluded = excluder(settings.exclude);
  const secrets = secretValues(env, extraSecrets);
  const candidates: string[] = [];
  const leftOut: LeftOut[] = [];
  const out = (path: string, reason: string) => void leftOut.push({ path, reason });

  for (const given of [...new Set(wanted.map(slashes))]) {
    const full = resolve(root, given);
    const path = slashes(relative(root, full));
    if (!isInside(root, full) || path === '') {
      out(given, 'is outside the repository');
    } else if (excluded(path)) {
      out(path, 'is excluded by the exclude setting or as a secret file');
    } else if (!existsSync(full)) {
      out(path, 'does not exist');
    } else if (!isInside(root, realpathSync.native(full))) {
      // Any folder on the way may be a link, not only the file itself.
      out(path, 'leads through a link to somewhere outside the repository');
    } else if (!statSync(full).isFile()) {
      out(path, 'is not a file');
    } else if (statSync(full).size > MAX_FILE_BYTES) {
      out(path, `is larger than ${MAX_FILE_BYTES / 1024} KB`);
    } else if (excluded(slashes(relative(root, realpathSync.native(full))))) {
      out(path, 'is a link to an excluded file');
    } else {
      candidates.push(path);
    }
  }

  const ignored = gitIgnored(root, candidates);
  const send: SendableFile[] = [];
  for (const path of candidates) {
    if (ignored.has(path)) {
      out(path, 'is ignored by Git');
      continue;
    }
    const bytes = readFileSync(join(root, path));
    if (bytes.includes(0)) {
      out(path, 'is not plain text');
      continue;
    }
    const clean = redact(bytes.toString('utf8'), secrets);
    send.push({ path, text: clean.text, tokens: estimateTokens(clean.text), redactions: clean.found });
  }
  return { send, leftOut };
}
