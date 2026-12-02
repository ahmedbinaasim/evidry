// Rule and case IDs: a prefix and a number, never renumbered and never used twice (spec section 5).

const ID = /^([A-Z][A-Z0-9]*)-(\d+)$/;

export interface ParsedId {
  prefix: string;
  number: number;
}

export function parseId(id: string): ParsedId | undefined {
  const match = ID.exec(id);
  return match ? { prefix: match[1]!, number: Number(match[2]) } : undefined;
}

export const isId = (text: string) => ID.test(text);

export const formatId = (prefix: string, number: number) => `${prefix}-${number}`;

/** The prefix of case IDs. They are numbered across the whole repository (C5). */
export const CASE_PREFIX = 'CASE';

/**
 * The next free ID of a prefix. It is above every ID in the files that were read and above
 * `highestUsed`, the number Evidry remembered, so that an ID whose rule or case a person deleted
 * is not given out again.
 */
export function nextId(prefix: string, used: Iterable<string>, highestUsed = 0): string {
  let highest = highestUsed;
  for (const id of used) {
    const parsed = parseId(id);
    if (parsed?.prefix === prefix) highest = Math.max(highest, parsed.number);
  }
  return formatId(prefix, highest + 1);
}

/** Several new IDs at once, in order. */
export function nextIds(prefix: string, count: number, used: Iterable<string>, highestUsed = 0): string[] {
  const taken = [...used];
  const found: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = nextId(prefix, taken, highestUsed);
    found.push(id);
    taken.push(id);
  }
  return found;
}

/** The highest number used of each prefix. */
export function highestByPrefix(ids: Iterable<string>): Record<string, number> {
  const highest: Record<string, number> = {};
  for (const id of ids) {
    const parsed = parseId(id);
    if (parsed) highest[parsed.prefix] = Math.max(highest[parsed.prefix] ?? 0, parsed.number);
  }
  return highest;
}
