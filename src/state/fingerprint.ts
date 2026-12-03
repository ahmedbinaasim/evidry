// Fingerprints: how Evidry tells that a rule, a case, a test or a function changed (spec section 9).
import { createHash } from 'node:crypto';

/**
 * Spacing and line endings do not count, so a file saved by another editor or checked out on
 * another system has the same fingerprint. A changed letter does: a typo fix counts as a change.
 */
export const normalized = (text: string) =>
  text.normalize('NFC').replace(/^\uFEFF/, '').replace(/\s+/g, ' ').trim();

export const FINGERPRINT = /^[0-9a-f]{20}$/;

export function fingerprint(text: string): string {
  return createHash('sha256').update(normalized(text)).digest('hex').slice(0, 20);
}

export interface Comparison {
  added: string[];
  changed: string[];
  removed: string[];
  unchanged: string[];
}

/** Sets what was remembered (name to fingerprint) against what the files say now (name to text). */
export function compare(remembered: Record<string, string>, current: Record<string, string>): Comparison {
  const result: Comparison = { added: [], changed: [], removed: [], unchanged: [] };
  for (const name of Object.keys(current).sort()) {
    const before = Object.hasOwn(remembered, name) ? remembered[name] : undefined;
    if (before === undefined) result.added.push(name);
    else if (before === fingerprint(current[name]!)) result.unchanged.push(name);
    else result.changed.push(name);
  }
  result.removed = Object.keys(remembered)
    .filter((name) => !Object.hasOwn(current, name))
    .sort();
  return result;
}
