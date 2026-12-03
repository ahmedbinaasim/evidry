// Every run logs the exact requests it made (spec section 12), in evidry/local/requests/, which
// is not committed. What is logged is what was sent, after secrets were replaced; the key is never
// in it. Only the last `keep_logs` runs are kept.
import { appendFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { FOLDER } from '../files/layout.js';
import type { Purpose, Usage } from './types.js';

export interface LogEntry {
  time: string;
  purpose: Purpose;
  model: string;
  provider: string;
  /** Exactly what was sent. */
  system: string;
  prompt: string;
  schema?: unknown;
  maxOutputTokens: number;
  attempt: number;
  redactions: Record<string, number>;
  outcome: 'reply' | 'error';
  reply?: string;
  error?: string;
  usage?: Usage;
  costUsd?: number;
}

export function newRunId(now = new Date()): string {
  return `${now.toISOString().replace(/[:.]/g, '-')}-${randomBytes(2).toString('hex')}`;
}

export class RunLog {
  private readonly folder: string;

  constructor(
    repository: string,
    readonly runId: string,
    private readonly keep: number,
  ) {
    this.folder = join(repository, FOLDER, 'local', 'requests');
  }

  get path(): string {
    return join(this.folder, `${this.runId}.jsonl`);
  }

  /** Writes a line. With `keep_logs` at 0 nothing is kept at all. */
  append(entry: LogEntry): void {
    if (this.keep === 0) return;
    mkdirSync(this.folder, { recursive: true });
    const first = !existsSync(this.path);
    appendFileSync(this.path, `${JSON.stringify(entry)}\n`);
    if (first) this.prune();
  }

  /** Removes the oldest runs' logs, keeping the latest `keep` including this one. */
  private prune(): void {
    const logs = readdirSync(this.folder)
      .filter((name) => name.endsWith('.jsonl'))
      .sort();
    for (const name of logs.slice(0, Math.max(0, logs.length - this.keep))) {
      if (name !== `${this.runId}.jsonl`) rmSync(join(this.folder, name), { force: true });
    }
  }
}
