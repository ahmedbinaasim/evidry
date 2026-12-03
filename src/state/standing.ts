// What the state says about a rule now, and the changes that record new facts (spec section 9).
// Nothing here reads or writes a file; every change gives back a new state.
import { highestByPrefix } from '../files/ids.js';
import { type Checked } from '../files/rules.js';
import { fingerprint } from './fingerprint.js';
import { type Check, type Confirmation, emptyState, type State } from './file.js';

/** Functions by name to their text, as they are now. */
export type Code = Record<string, string>;

const same = (a: string, b: string) => a === b;

/** The names among `remembered` whose function changed or no longer exists. */
function codeMoved(remembered: Record<string, string>, code: Code): string[] {
  return Object.keys(remembered)
    .filter((name) => !Object.hasOwn(code, name) || !same(remembered[name]!, fingerprint(code[name]!)))
    .sort();
}

export interface Standing {
  /** A linked test passed and failed on a planted change, for the rule as it is worded now. */
  confirmed: boolean;
  /** A person checked the rule as it is worded now. */
  checked: boolean;
  /** It was confirmed or checked, but only for older wording, so none of that counts now. */
  stale: boolean;
  /** Functions behind the confirmation or check that changed since. The rule stays confirmed. */
  codeChanged: string[];
  /** `Checked:` lines a person wrote that the state has not seen yet; nothing to compare them with. */
  unrecordedChecks: Checked[];
}

/** Whether a rule's confirmation holds, from what was remembered and what the files say now. */
export function standing(state: State, id: string, wording: string, code: Code, fileChecks: Checked[] = []): Standing {
  const memory = Object.hasOwn(state.rules, id) ? state.rules[id] : undefined;
  const now = fingerprint(wording);
  const all = [...(memory?.confirmations ?? []), ...(memory?.checks ?? [])];
  const current = all.filter((entry) => same(entry.wording, now));

  const known = new Set((memory?.checks ?? []).map((entry) => `${entry.name}\n${entry.date}`));
  const unrecordedChecks = fileChecks.filter((entry) => !known.has(`${entry.name}\n${entry.date}`));

  const codeChanged = [...new Set(current.flatMap((entry) => codeMoved(entry.code, code)))].sort();
  return {
    confirmed: (memory?.confirmations ?? []).some((entry) => same(entry.wording, now)),
    checked: (memory?.checks ?? []).some((entry) => same(entry.wording, now)) || unrecordedChecks.length > 0,
    stale: all.length > 0 && current.length === 0,
    codeChanged,
    unrecordedChecks,
  };
}

/** A case written against rules whose wording has since changed, or that are gone, is stale. */
export function staleCase(state: State, id: string, wordings: Record<string, string>): boolean {
  const entry = Object.hasOwn(state.cases, id) ? state.cases[id] : undefined;
  if (!entry) return false;
  return Object.entries(entry.rules).some(
    ([rule, before]) => !Object.hasOwn(wordings, rule) || !same(before, fingerprint(wordings[rule]!)),
  );
}

const copy = (state: State): State => structuredClone(state);

const fingerprints = (code: Code) => Object.fromEntries(Object.entries(code).map(([name, text]) => [name, fingerprint(text)]));

/** Marks on older wording stop holding once the rule is worded differently, so they are dropped. */
const keepCurrent = <T extends { wording: string }>(entries: T[], wording: string) =>
  entries.filter((entry) => same(entry.wording, wording));

export interface NewConfirmation {
  rule: string;
  wording: string;
  test: string;
  change: string;
  date: string;
  code: Code;
}

/** A test passed and failed on a planted change. A newer confirmation by the same test replaces it. */
export function recordConfirmation(state: State, found: NewConfirmation): State {
  const next = copy(state);
  const wording = fingerprint(found.wording);
  const memory = (next.rules[found.rule] ??= { confirmations: [], checks: [] });
  const entry: Confirmation = {
    test: found.test,
    change: found.change,
    date: found.date,
    wording,
    code: fingerprints(found.code),
  };
  memory.confirmations = [...keepCurrent(memory.confirmations, wording).filter((c) => c.test !== found.test), entry];
  memory.checks = keepCurrent(memory.checks, wording);
  return next;
}

export interface NewCheck {
  rule: string;
  wording: string;
  name: string;
  date: string;
  code: Code;
}

/** A person checked a rule by hand. A newer check by the same person replaces theirs. */
export function recordCheck(state: State, found: NewCheck): State {
  const next = copy(state);
  const wording = fingerprint(found.wording);
  const memory = (next.rules[found.rule] ??= { confirmations: [], checks: [] });
  const entry: Check = { name: found.name, date: found.date, wording, code: fingerprints(found.code) };
  memory.checks = [...keepCurrent(memory.checks, wording).filter((c) => c.name !== found.name), entry];
  memory.confirmations = keepCurrent(memory.confirmations, wording);
  return next;
}

/** Remembers a case, and how the rules it names were worded. */
export function recordCase(state: State, id: string, text: string, wordings: Record<string, string>): State {
  const next = copy(state);
  next.cases[id] = {
    fingerprint: fingerprint(text),
    rules: Object.fromEntries(Object.entries(wordings).map(([rule, wording]) => [rule, fingerprint(wording)])),
  };
  return recordIds(next, [id]);
}

export function recordTest(state: State, id: string, text: string, rules: string[]): State {
  const next = copy(state);
  next.tests[id] = { fingerprint: fingerprint(text), rules: [...new Set(rules)].sort() };
  return next;
}

/** A generated test that failed and was set aside: remembered so it is not proposed again. */
export function holdTest(state: State, id: string, text: string, reason: string, date: string): State {
  const next = copy(state);
  next.held[id] = { fingerprint: fingerprint(text), reason, date };
  return next;
}

export function releaseHeld(state: State, id: string): State {
  const next = copy(state);
  delete next.held[id];
  return next;
}

/** Remembers the IDs given out, so that they are never given out again, even if their rule is deleted. */
export function recordIds(state: State, ids: Iterable<string>): State {
  const next = copy(state);
  for (const [prefix, number] of Object.entries(highestByPrefix(ids))) {
    next.highest[prefix] = Math.max(next.highest[prefix] ?? 0, number);
  }
  return next;
}

/** The highest number used of each prefix, over all the state files. */
export function highestUsed(states: Iterable<State>): Record<string, number> {
  const highest: Record<string, number> = {};
  for (const state of states) {
    for (const [prefix, number] of Object.entries(state.highest)) highest[prefix] = Math.max(highest[prefix] ?? 0, number);
  }
  return highest;
}

export { emptyState };
