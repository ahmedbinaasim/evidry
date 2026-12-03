// The shape of a state file, one per feature (spec section 9): what Evidry must remember because it
// cannot be worked out again from the files. Everything else is read from the files each time.
import { z } from 'zod';
import { conflictMarkers, parseDoc } from '../files/markdown.js';
import { FINGERPRINT } from './fingerprint.js';
import { JsonProblem, scanJson } from './json.js';

/** The format of state files; a file of a newer format is not guessed at (C7). */
export const STATE_VERSION = 1;

const fingerprint = z.string().regex(FINGERPRINT, 'not a fingerprint');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date like 2026-12-03');
/** Fingerprints of the functions a mark relied on, by name. */
const code = z.record(z.string().min(1), fingerprint);
const text = z.string().min(1);

/** A linked test passed, and failed when the rule was deliberately broken. */
const confirmation = z.strictObject({
  test: text,
  /** The change that was planted and made the test fail. */
  change: text,
  date,
  wording: fingerprint,
  code,
});

/** A person checked by hand. */
const check = z.strictObject({ name: text, date, wording: fingerprint, code });

const rule = z.strictObject({
  confirmations: z.array(confirmation),
  checks: z.array(check),
});

const caseEntry = z.strictObject({
  fingerprint,
  /** How each rule it names was worded when the case was written. */
  rules: z.record(z.string().min(1), fingerprint),
});

const test = z.strictObject({ fingerprint, rules: z.array(z.string().min(1)) });

const held = z.strictObject({ fingerprint, reason: text, date });

const schema = z.strictObject({
  version: z.literal(STATE_VERSION),
  /** The highest number used of each ID prefix, so that a deleted ID is never given out again. */
  highest: z.record(z.string().min(1), z.number().int().nonnegative()),
  rules: z.record(z.string().min(1), rule),
  cases: z.record(z.string().min(1), caseEntry),
  tests: z.record(z.string().min(1), test),
  held: z.record(z.string().min(1), held),
});

export type Confirmation = z.infer<typeof confirmation>;
export type Check = z.infer<typeof check>;
export type RuleMemory = z.infer<typeof rule>;
export type CaseMemory = z.infer<typeof caseEntry>;
export type TestMemory = z.infer<typeof test>;
export type HeldTest = z.infer<typeof held>;
export type State = z.infer<typeof schema>;

export const emptyState = (): State => ({ version: STATE_VERSION, highest: {}, rules: {}, cases: {}, tests: {}, held: {} });

export interface ParsedState {
  state: State;
  /** Why Evidry must stop and ask the user. It never repairs a state file itself. */
  problems: string[];
}

export function parseState(source: string): ParsedState {
  const stop = (...problems: string[]): ParsedState => ({ state: emptyState(), problems });

  const markers = conflictMarkers(parseDoc(source));
  if (markers.length > 0) {
    return stop(
      `merge conflict markers at line${markers.length > 1 ? 's' : ''} ${markers.map((n) => n + 1).join(', ')}: ` +
        'choose what to keep, remove the markers, and run Evidry again',
    );
  }

  let scanned;
  try {
    scanned = scanJson(source);
  } catch (error) {
    if (error instanceof JsonProblem) return stop(`not valid JSON: ${error.message}`);
    throw error;
  }
  if (scanned.duplicates.length > 0) {
    return stop(...scanned.duplicates.map((path) => `${path} is written twice`));
  }

  const found = scanned.value as { version?: unknown } | null;
  const version = found && typeof found === 'object' ? found.version : undefined;
  if (typeof version === 'number' && version > STATE_VERSION) {
    return stop(`written by a newer Evidry (format ${version}); this one reads format ${STATE_VERSION}`);
  }

  const result = schema.safeParse(scanned.value);
  if (!result.success) {
    return stop(
      ...result.error.issues.map((issue) => {
        const where = issue.path.join('.');
        const unknown = issue.code === 'unrecognized_keys' ? `unknown ${issue.keys.join(', ')}` : issue.message;
        return where ? `${where}: ${unknown}` : unknown;
      }),
    );
  }
  return { state: result.data, problems: [] };
}

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, sorted(item)]),
    );
  }
  return value;
};

/** Keys in order and one value to a line, so that two branches rarely touch the same lines. */
export const printState = (state: State) => `${JSON.stringify(sorted(state), null, 2)}\n`;
