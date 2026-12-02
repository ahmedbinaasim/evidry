// Asking before code leaves the machine (spec section 12, C10). The first time Evidry would send
// anything from a repository to a provider, it names the provider and the address and asks. The
// answer is kept for this person in evidry/local/, which is not committed. With nobody to ask,
// Evidry stops, unless `--yes-send` was given, which allows that one run and is not remembered.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FOLDER } from '../files/layout.js';
import { ConsentError } from './types.js';

export interface Target {
  provider: string;
  /** The host the requests go to, such as api.anthropic.com. */
  host: string;
}

interface Stored {
  version: 1;
  confirmed: { provider: string; host: string; date: string }[];
}

const file = (repository: string) => join(repository, FOLDER, 'local', 'consent.json');

function read(repository: string): Stored {
  try {
    const data = JSON.parse(readFileSync(file(repository), 'utf8')) as Stored;
    return data.version === 1 && Array.isArray(data.confirmed) ? data : { version: 1, confirmed: [] };
  } catch {
    return { version: 1, confirmed: [] };
  }
}

export function hasConsent(repository: string, { provider, host }: Target): boolean {
  return read(repository).confirmed.some((entry) => entry.provider === provider && entry.host === host);
}

/** Keeps local files out of Git, if nothing else has said so yet. */
function keepLocalOutOfGit(repository: string): void {
  const ignore = join(repository, FOLDER, '.gitignore');
  if (!existsSync(ignore)) writeFileSync(ignore, 'local/\nreport.md\n');
}

export function rememberConsent(repository: string, { provider, host }: Target, now = new Date()): void {
  const stored = read(repository);
  if (hasConsent(repository, { provider, host })) return;
  stored.confirmed.push({ provider, host, date: now.toISOString().slice(0, 10) });
  mkdirSync(join(repository, FOLDER, 'local'), { recursive: true });
  keepLocalOutOfGit(repository);
  const temporary = `${file(repository)}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(stored, null, 2)}\n`);
  renameSync(temporary, file(repository));
}

export interface ConsentOptions {
  repository: string;
  target: Target;
  /** Asks the person. Absent when there is nobody to ask. */
  ask?: (question: string) => Promise<boolean>;
  /** `--yes-send`: allowed for this run only. */
  yesSend?: boolean;
}

export type ConsentBasis = 'confirmed before' | 'confirmed now' | 'given by --yes-send';

export async function ensureConsent({ repository, target, ask, yesSend }: ConsentOptions): Promise<ConsentBasis> {
  if (hasConsent(repository, target)) return 'confirmed before';
  if (yesSend) return 'given by --yes-send';
  const what =
    `Evidry will send code from this repository to ${target.provider} (${target.host}): the files it ` +
    `works on, their tests, your requirements, rules and test output. Files in .gitignore and your ` +
    `exclude list are never sent, and secrets it recognises are replaced.`;
  if (!ask) {
    throw new ConsentError(
      `${what}\nNobody can be asked here. Run Evidry in a terminal to confirm, or pass --yes-send to allow this run.`,
    );
  }
  if (!(await ask(`${what}\nSend?`))) {
    throw new ConsentError(`Nothing was sent: you did not agree to send code to ${target.provider} (${target.host}).`);
  }
  rememberConsent(repository, target);
  return 'confirmed now';
}
