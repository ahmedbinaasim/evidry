// What `report` says, from the facts it is given: every state and flag of a rule.
import { describe, expect, it } from 'vitest';
import { parseCases } from '../../src/files/cases.js';
import { parseRules } from '../../src/files/rules.js';
import { buildReport, type HeldFact, markdown, type ReportInput, statusOf, summary, type TestFact } from '../../src/report/index.js';
import { emptyState, recordCase, recordCheck, recordConfirmation, type State } from '../../src/state/index.js';

const RULES = `# checkout rules

## CHK-1: Subtotal
Status: approved

The subtotal is the sum of price times quantity.

## CHK-2: Quantity
Status: approved

A quantity below one is rejected.

## CHK-3: Discount floor
Status: approved

A discount never goes below zero.

## CHK-4: Shipping
Status: approved

Shipping is free from 5000 cents.

## CHK-5: Empty cart
Status: approved

An empty cart costs nothing.

## CHK-6: Gift wrap
Status: proposed

Wrapping costs 200 cents.

## CHK-7: Old rule
Status: retired

Something that no longer applies.

## CHK-8: Wrapping per item
Status: approved
Conflicts: CHK-9

Wrapping costs 200 cents for each item.

## CHK-9: Wrapping per order
Status: approved
Conflicts: CHK-8

Wrapping costs 200 cents for each order.

## CHK-10: Checked by hand
Status: approved
Checked: Ana, 2026-12-01

Totals are in whole cents.

## CHK-11: Reworded
Status: approved

The wording now in force.

## CHK-12: Fails now
Status: approved

Rounding is to the nearest cent.
`;

const CASES = `# checkout cases

## CASE-1: Free shipping at the limit
Rules: CHK-4
Status: approved

Steps:
1. Order 5000 cents.

Expected: Shipping is 0.

## CASE-2: An old way
Rules: CHK-7, CHK-2
Status: approved

Steps:
1. Do something.

Expected: Something.

## CASE-3: Rewording
Rules: CHK-11
Status: approved

Steps:
1. Do it.

Expected: Done.
`;

const test = (id: string, over: Partial<TestFact> = {}): TestFact => ({
  project: '.', id, file: 'test/a.test.ts', name: id, runs: 3, passes: 3, assertion: true, rules: [], records: false, evidry: true, ...over,
});

const rules = parseRules(RULES);
const cases = parseCases(CASES);

function states(): Record<string, State> {
  let s = emptyState();
  const wording = (id: string) => rules.rules.find((r) => r.id === id)!.wording;
  s = recordConfirmation(s, { rule: 'CHK-1', wording: wording('CHK-1'), test: 'subtotal-test', change: 'src/cart.ts line 8: "*" became "+"', date: '2026-12-02', code: { 'src/cart.ts::subtotal': 'old text' } });
  s = recordConfirmation(s, { rule: 'CHK-5', wording: wording('CHK-5'), test: 'empty-test', change: 'changed', date: '2026-12-02', code: { 'src/checkout.ts::total': 'same' } });
  s = recordConfirmation(s, { rule: 'CHK-3', wording: wording('CHK-3'), test: 'floor-test', change: 'changed', date: '2026-12-02', code: {} });
  s = recordConfirmation(s, { rule: 'CHK-11', wording: 'the older wording', test: 'old-test', change: 'changed', date: '2026-12-02', code: {} });
  s = recordCheck(s, { rule: 'CHK-10', wording: wording('CHK-10'), name: 'Ana', date: '2026-12-01', code: {} });
  s = recordCase(s, 'CASE-3', 'x', { 'CHK-11': 'the older wording' });
  return { checkout: s };
}

const held = (over: Partial<HeldFact> = {}): HeldFact => ({ id: 'HELD-1', kind: 'suspected bug', reason: 'it fails every time', rules: ['CHK-3'], date: '2026-12-03', ...over });

function input(over: Partial<ReportInput> = {}): ReportInput {
  return {
    rules: { checkout: rules }, cases: { checkout: cases }, states: states(),
    tests: [
      test('subtotal-test', { rules: ['CHK-1'] }),
      test('empty-test', { rules: ['CHK-5'] }),
      test('quantity-test', { rules: ['CHK-2'] }),
      test('floor-test', { rules: ['CHK-3'] }),
      test('retired-test', { rules: ['CHK-7'] }),
      test('rounding-test', { rules: ['CHK-12'], passes: 0, message: 'expected 1 to be 2' }),
      test('flaky-test', { passes: 1, evidry: false }),
      test('old-failing', { passes: 0, evidry: false }),
      test('records-test', { records: true }),
    ],
    held: [held()],
    code: { 'src/cart.ts::subtotal': 'new text', 'src/checkout.ts::total': 'same' },
    results: {
      version: 1,
      qa: { date: '2026-12-04', dropped: [{ what: 'a case', reason: 'it has a placeholder' }], skipped: [] },
      unit: { date: '2026-12-05', notReached: [], projects: [{ project: '.', dropped: [{ name: 'weak', reason: 'adds coverage only' }], unconfirmed: [{ rule: 'CHK-4', reason: 'no break' }], notes: [] }] },
    },
    notRun: [], date: '2026-12-06', ...over,
  };
}

const byId = (r: ReturnType<typeof buildReport>, id: string) => r.rules.find((x) => x.id === id)!;

describe('the state of each rule', () => {
  const report = buildReport(input());

  it('shows every state', () => {
    expect(Object.fromEntries(report.rules.map((r) => [r.id, r.state]))).toEqual({
      'CHK-1': 'Confirmed', // a linked test passes, and failed when the code was broken
      'CHK-2': 'Linked', // a test and a case claim it, nothing proves it
      'CHK-3': 'Contradicted', // approved, with a suspected bug against it (its confirming test notwithstanding)
      'CHK-4': 'Linked', // a case only
      'CHK-5': 'Confirmed',
      'CHK-6': 'Not approved',
      'CHK-7': 'Retired',
      'CHK-8': 'Untested',
      'CHK-9': 'Untested',
      'CHK-10': 'Confirmed', // checked by a person
      'CHK-11': 'Linked', // only an old confirmation, so a case is all it has
      'CHK-12': 'Linked',
    });
  });

  it('shows every flag, and the evidence for a confirmation', () => {
    expect(byId(report, 'CHK-1').flags).toEqual(['code changed since']);
    expect(byId(report, 'CHK-1').evidence.join('\n')).toContain('Confirmed by test "subtotal-test" on 2026-12-02; it failed when the code was changed: src/cart.ts line 8');
    expect(byId(report, 'CHK-5').flags).toEqual([]);
    expect(byId(report, 'CHK-4').flags).toEqual(['manual cases only']);
    expect(byId(report, 'CHK-8').flags).toEqual(['in conflict']);
    expect(byId(report, 'CHK-11').flags).toEqual(['stale', 'manual cases only']);
    expect(byId(report, 'CHK-10').evidence).toContain('Checked by Ana on 2026-12-01');
    expect(byId(report, 'CHK-3').evidence[0]).toContain('Suspected bug HELD-1');
  });

  it('never calls a rule in conflict contradicted, and a confirmation needs its test to pass now', () => {
    const conflicted = buildReport(input({ held: [held({ rules: ['CHK-8'] })] }));
    expect(byId(conflicted, 'CHK-8').state).toBe('Untested');
    const failing = buildReport(input({ tests: [test('subtotal-test', { rules: ['CHK-1'], passes: 0 })], held: [] }));
    expect(byId(failing, 'CHK-1').state).toBe('Linked');
    expect(byId(failing, 'CHK-1').evidence.join('\n')).toContain('no longer passes');
  });

  it('keeps the unapproved and the retired out of the accusing', () => {
    const odd = buildReport(input({ held: [held({ rules: ['CHK-6'] })] }));
    expect(byId(odd, 'CHK-6').state).toBe('Not approved');
    expect(byId(odd, 'CHK-7').state).toBe('Retired');
  });
});

describe('what needs a person', () => {
  const report = buildReport(input());
  it('lists suspected bugs, failing tests not yet judged, conflicts, stale items and retired rules in use', () => {
    expect(report.held.map((h) => h.id)).toEqual(['HELD-1']);
    expect(report.unjudged.map((t) => t.id)).toEqual(['rounding-test']);
    expect(report.conflicts).toEqual([{ a: 'CHK-8', b: 'CHK-9' }]);
    expect(report.staleRules).toEqual(['CHK-11']);
    expect(report.staleCases).toEqual(['CASE-3']);
    expect(report.retiredReferenced).toEqual([{ rule: 'CHK-7', by: ['test "retired-test"', 'CASE-2'] }]);
    expect(report.flakyTests.map((t) => t.id)).toEqual(['flaky-test']);
    expect(report.failingTests.map((t) => t.id)).toEqual(['rounding-test', 'old-failing']);
    expect(report.recording.map((t) => t.id)).toEqual(['records-test']);
    expect(report.dropped.map((d) => [d.source, d.what])).toEqual([['qa', 'a case'], ['unit .', 'weak'], ['unit .', 'CHK-4']]);
    expect(report.needsPerson).toBe(true);
  });

  it('needs nobody when there is nothing to judge', () => {
    const calm = buildReport(input({ held: [], tests: [test('subtotal-test', { rules: ['CHK-1'] })], rules: { checkout: parseRules(RULES.replace('Conflicts: CHK-9\n', '').replace('Conflicts: CHK-8\n', '')) } }));
    expect(calm.conflicts).toEqual([]);
    expect(calm.needsPerson).toBe(false);
  });

  it('counts a failure that is held as judged, and an unexplained one as a finding but not a contradiction', () => {
    const unexplained = buildReport(input({ held: [held({ kind: 'unexplained failure' })] }));
    expect(byId(unexplained, 'CHK-3').state).toBe('Confirmed');
    expect(unexplained.needsPerson).toBe(true);
  });
});

describe('the words', () => {
  const report = buildReport(input());
  it('summarises on the terminal', () => {
    const text = summary(report);
    expect(text).toContain('12 rules: 1 contradicted, 3 confirmed, 4 linked, 2 untested, 1 not approved, 1 retired.');
    expect(text).toContain('CHK-1: code changed since');
    expect(text).toContain('Suspected bug HELD-1 (CHK-3)');
    expect(text).toContain('1 test failing, not yet judged: rounding-test');
    expect(text).toContain('1 rule conflict: CHK-8 and CHK-9');
    expect(text).toContain('1 test already failing, left out of comparisons.');
    expect(text).toContain('1 flaky test.');
  });
  it('writes every part into report.md', () => {
    const text = markdown(report);
    for (const heading of ['## Rules', '## Suspected bugs and unexplained failures', '## Failing, not yet judged', '## Conflicts', '## Stale', '## Retired rules still referenced', '## Flaky tests', '## Tests already failing', '## Tests that record current behaviour', '## Left out of the last runs, and why']) {
      expect(text).toContain(heading);
    }
    expect(text).toContain('| CHK-1 Subtotal | Confirmed | code changed since |');
    expect(text).toContain('records-test (test/a.test.ts) — records current behaviour (passing)');
    expect(text).toContain('unit .: weak — adds coverage only');
  });
  it('reads a test as passing, failing or flaky', () => {
    expect([statusOf(test('a')), statusOf(test('b', { passes: 0 })), statusOf(test('c', { passes: 2 }))]).toEqual(['passing', 'failing', 'flaky']);
  });
});
