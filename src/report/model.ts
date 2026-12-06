// What `report` says (spec sections 5, 8 and 9), worked out from the files, the state and what the
// tests did just now. Nothing here runs a test or reads a file: it is given the facts.
import type { CasesFile } from '../files/cases.js';
import type { RulesFile } from '../files/rules.js';
import { type Code, type State, staleCase, standing } from '../state/index.js';
import type { Results } from './results.js';

export type RuleState = 'Confirmed' | 'Linked' | 'Contradicted' | 'Not approved' | 'Retired' | 'Untested';
export type RuleFlag = 'stale' | 'code changed since' | 'in conflict' | 'manual cases only';

/** One test as it ran now, and what claims it is for. */
export interface TestFact {
  project: string;
  id: string;
  file: string;
  name: string;
  runs: number;
  passes: number;
  /** It failed on what it expects, with this message, every time it failed. */
  assertion: boolean;
  message?: string;
  rules: string[];
  records: boolean;
  /** Written by Evidry: it is remembered in the state. */
  evidry: boolean;
}

export type TestStatus = 'passing' | 'failing' | 'flaky';
export const statusOf = (t: Pick<TestFact, 'runs' | 'passes'>): TestStatus =>
  t.passes === t.runs ? 'passing' : t.passes === 0 ? 'failing' : 'flaky';

/** A failing test Evidry set aside in evidry/held/ and which is still there. */
export interface HeldFact {
  id: string;
  kind: 'suspected bug' | 'unexplained failure';
  reason: string;
  rules: string[];
  date: string;
}

export interface ReportInput {
  rules: Record<string, RulesFile>;
  cases: Record<string, CasesFile>;
  states: Record<string, State>;
  tests: TestFact[];
  held: HeldFact[];
  /** Functions by `file::name` to their text as they are now. */
  code: Code;
  results: Results;
  /** Projects whose tests could not be run, with why. */
  notRun: { project: string; reason: string }[];
  date: string;
}

export interface RuleReport {
  id: string;
  feature: string;
  title: string;
  state: RuleState;
  flags: RuleFlag[];
  /** What the state rests on, one line each. */
  evidence: string[];
  tests: { id: string; name: string; status: TestStatus; records: boolean }[];
  cases: string[];
}

export interface Report {
  date: string;
  rules: RuleReport[];
  /** Held failing tests that are still waiting for a person. */
  held: HeldFact[];
  /** Linked tests that fail every time and have not been judged. */
  unjudged: TestFact[];
  conflicts: { a: string; b: string }[];
  staleRules: string[];
  staleCases: string[];
  /** Retired rules that tests or cases still name. */
  retiredReferenced: { rule: string; by: string[] }[];
  failingTests: TestFact[];
  flakyTests: TestFact[];
  /** Tests that only record what the code does now. */
  recording: TestFact[];
  dropped: { source: string; what: string; reason: string }[];
  notRun: ReportInput['notRun'];
  /** Whether something needs a person (spec section 3): exit code 1. */
  needsPerson: boolean;
}

const named = (state: State | undefined) => state ?? { version: 1 as const, highest: {}, rules: {}, cases: {}, tests: {}, held: {} };

export function buildReport(input: ReportInput): Report {
  const { tests, held } = input;
  const ruleIds = new Set(Object.values(input.rules).flatMap((f) => f.rules.map((r) => r.id)));
  const wordings = Object.fromEntries(Object.values(input.rules).flatMap((f) => f.rules.map((r) => [r.id, r.wording])));
  const rules: RuleReport[] = [];
  const conflicts = new Map<string, { a: string; b: string }>();
  const staleRules: string[] = [];

  const allCases = Object.entries(input.cases).flatMap(([feature, file]) => file.cases.map((c) => ({ ...c, feature })));
  const caseStale = new Set(
    allCases.filter((c) => c.status !== 'retired' && staleCase(named(input.states[c.feature]), c.id, wordings)).map((c) => c.id),
  );

  for (const [feature, file] of Object.entries(input.rules)) {
    for (const rule of file.rules) {
      const state = named(input.states[feature]);
      const claimed = tests.filter((t) => t.rules.includes(rule.id));
      const cases = allCases.filter((c) => c.status !== 'retired' && c.rules.includes(rule.id));
      const flags: RuleFlag[] = [];
      const evidence: string[] = [];
      let result: RuleState;

      if (rule.status === 'retired') result = 'Retired';
      else if (rule.status === 'proposed') result = 'Not approved';
      else {
        const now = standing(state, rule.id, rule.wording, input.code, rule.checked);
        const passing = new Set(claimed.filter((t) => statusOf(t) === 'passing').map((t) => t.id));
        const memory = Object.hasOwn(state.rules, rule.id) ? state.rules[rule.id] : undefined;
        const confirming = (memory?.confirmations ?? []).filter((c) => now.confirmed && passing.has(c.test));
        const checked = now.checked;
        const against = held.find((h) => h.kind === 'suspected bug' && h.rules.includes(rule.id));

        if (against && rule.conflicts.length === 0) {
          result = 'Contradicted';
          evidence.push(`Suspected bug ${against.id}: ${against.reason}`);
        } else if (confirming.length > 0 || checked) result = 'Confirmed';
        else if (claimed.length > 0 || cases.length > 0) result = 'Linked';
        else result = 'Untested';

        for (const c of confirming) evidence.push(`Confirmed by test "${c.test}" on ${c.date}; it failed when the code was changed: ${c.change}`);
        for (const c of memory?.checks ?? []) if (now.checked) evidence.push(`Checked by ${c.name} on ${c.date}`);
        for (const c of rule.checked) evidence.push(`Checked by ${c.name} on ${c.date}`);
        if (now.confirmed && confirming.length === 0 && !checked) evidence.push('Its confirming test no longer passes, so it does not count now.');
        if (now.stale) {
          flags.push('stale');
          staleRules.push(rule.id);
          evidence.push('Its confirmation or check was for older wording and does not count.');
        }
        if (now.codeChanged.length > 0 && result === 'Confirmed') {
          flags.push('code changed since');
          evidence.push(`Code changed since: ${now.codeChanged.join(', ')}. It stays confirmed until the next unit or diff run.`);
        }
      }
      if (rule.conflicts.length > 0) {
        flags.push('in conflict');
        for (const other of rule.conflicts) {
          const [a, b] = [rule.id, other].sort();
          conflicts.set(`${a} ${b}`, { a: a!, b: b! });
        }
      }
      if (rule.status === 'approved' && claimed.length === 0 && cases.length > 0) flags.push('manual cases only');

      rules.push({
        id: rule.id, feature, title: rule.title, state: result, flags, evidence,
        tests: claimed.map((t) => ({ id: t.id, name: t.name, status: statusOf(t), records: t.records })),
        cases: cases.map((c) => c.id),
      });
    }
  }

  const retiredReferenced = rules
    .filter((r) => r.state === 'Retired')
    .map((r) => ({
      rule: r.id,
      by: [...tests.filter((t) => t.rules.includes(r.id)).map((t) => `test "${t.name}"`), ...allCases.filter((c) => c.status !== 'retired' && c.rules.includes(r.id)).map((c) => c.id)],
    }))
    .filter((r) => r.by.length > 0);

  // A linked test that fails every time and was not set aside is "failing, not yet judged".
  const unjudged = tests.filter((t) => statusOf(t) === 'failing' && t.rules.some((id) => ruleIds.has(id)) && !t.records);
  const dropped = [
    ...(input.results.qa?.dropped ?? []).map((d) => ({ source: 'qa', ...d })),
    ...(input.results.unit?.projects ?? []).flatMap((p) => [
      ...p.dropped.map((d) => ({ source: `unit ${p.project}`, what: d.name, reason: d.reason })),
      ...p.unconfirmed.map((u) => ({ source: `unit ${p.project}`, what: u.rule, reason: `not confirmed: ${u.reason}` })),
    ]),
  ];
  const conflictList = [...conflicts.values()];

  return {
    date: input.date,
    rules,
    held,
    unjudged,
    conflicts: conflictList,
    staleRules,
    staleCases: [...caseStale].sort(),
    retiredReferenced,
    failingTests: tests.filter((t) => statusOf(t) === 'failing'),
    flakyTests: tests.filter((t) => statusOf(t) === 'flaky'),
    recording: tests.filter((t) => t.records),
    dropped,
    notRun: input.notRun,
    needsPerson: held.length > 0 || unjudged.length > 0 || conflictList.length > 0,
  };
}
