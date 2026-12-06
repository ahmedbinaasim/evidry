// `report` on the TypeScript sample with real Vitest: every state and flag, from real runs. Needs the
// sample's dependencies: `npm run check:samples`.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runReport, summary } from '../../src/report/index.js';
import { createRunner } from '../../src/runner/index.js';
import { parseSettings } from '../../src/settings.js';
import { emptyState, holdTest, recordConfirmation, updateState } from '../../src/state/index.js';
import { folder } from '../runner/helpers.js';

const sample = join(fileURLToPath(new URL('../../samples/', import.meta.url)), 'repo', 'shop-ts');

const rule = (id: string, title: string, status: string, text: string, extra = '') =>
  `## ${id}: ${title}\nStatus: ${status}\n${extra}\n${text}\n`;
const RULES = `# checkout rules\n\n${[
  rule('CHK-1', 'Subtotal', 'approved', 'The subtotal is the sum of price times quantity.'),
  rule('CHK-2', 'Quantity', 'approved', 'A quantity below one is rejected.'),
  rule('CHK-3', 'Discount floor', 'approved', 'A discount never goes below zero.'),
  rule('CHK-4', 'Shipping', 'approved', 'Shipping is free from 5000 cents.'),
  rule('CHK-5', 'Empty cart', 'approved', 'An empty cart costs nothing.'),
  rule('CHK-6', 'Gift wrap', 'proposed', 'Wrapping costs 200 cents.'),
  rule('CHK-7', 'Old rule', 'retired', 'Something that no longer applies.'),
  rule('CHK-8', 'Wrapping per item', 'approved', 'Wrapping costs 200 cents for each item.', 'Conflicts: CHK-9'),
  rule('CHK-9', 'Wrapping per order', 'approved', 'Wrapping costs 200 cents for each order.', 'Conflicts: CHK-8'),
  rule('CHK-10', 'Whole cents', 'approved', 'Totals are in whole cents.', 'Checked: Ana, 2026-12-01'),
  rule('CHK-12', 'Rounding', 'approved', 'A single item of 1 cent costs 2 cents in all.'),
].join('\n')}`;

const CASES = `# checkout cases\n\n## CASE-1: Free shipping at the limit\nRules: CHK-4\nStatus: approved\n\nSteps:\n1. Order 5000 cents.\n\nExpected: Shipping is 0.\n`;

const TESTS = `import { expect, it } from 'vitest';
import { subtotal } from '../src/cart';
import { total } from '../src/checkout';

// evidry: CHK-1
it('adds up the lines', () => {
  expect(subtotal([{ price: 250, quantity: 2 }])).toBe(500);
});

// evidry: CHK-2
it('rejects a quantity of zero', () => {
  expect(() => subtotal([{ price: 1, quantity: 0 }])).toThrow();
});

// evidry: CHK-7
it('keeps the old behaviour', () => {
  expect(total([])).toBe(0);
});

// evidry: CHK-12
it('charges two cents for one cent', () => {
  expect(total([{ price: 1, quantity: 1 }])).toBe(2);
});

// evidry: records current behaviour
it('records an empty cart', () => {
  expect(total([])).toBe(0);
});

it('comes and goes', () => {
  const fs = require('node:fs');
  let n = 0;
  try { n = Number(fs.readFileSync('.flip', 'utf8')); } catch { n = 0; }
  fs.writeFileSync('.flip', String(n + 1));
  expect(n % 2).toBe(0);
});
`;

describe.runIf(process.env.EVIDRY_SAMPLE_TESTS)('report on the TypeScript sample', () => {
  it('shows every state and flag, from real runs', async () => {
    const repository = folder({
      'evidry/rules/checkout.md': RULES,
      'evidry/cases/checkout.md': CASES,
      'test/report.evidry.test.ts': TESTS,
      'evidry/held/HELD-1/discount.evidry.test.ts.held': '// Held by Evidry: suspected bug.\n\n// evidry: CHK-3\nit(\'x\', () => {});\n',
    });
    if (!existsSync(join(sample, 'node_modules'))) throw new Error(`Run "npm ci" in ${sample} first.`);
    cpSync(sample, repository, { recursive: true, filter: (path) => !/[\\/]test[\\/]report/.test(path) });
    mkdirSync(join(repository, 'test'), { recursive: true });
    writeFileSync(join(repository, 'test', 'report.evidry.test.ts'), TESTS);
    const settings = parseSettings('projects:\n  - { path: ., language: typescript, test_runner: vitest }\nisolation: none\nrepeat_runs: 4\n');
    const runner = await createRunner(repository, settings);
    const now = () => new Date('2026-12-06T10:00:00Z');

    // First, with nothing remembered: the ids Vitest gives the tests.
    const first = await runReport({ repository, settings, runner, now });
    const id = first.report.rules.find((r) => r.id === 'CHK-1')!.tests[0]!.id;

    // What an earlier `unit` run remembered: a confirmation made against code that has changed since,
    // and a held failing test.
    updateState(repository, 'checkout', () => {
      let state = emptyState();
      state = recordConfirmation(state, { rule: 'CHK-1', wording: 'The subtotal is the sum of price times quantity.', test: id, change: 'src/cart.ts line 8: "*" became "+"', date: '2026-12-02', code: { 'src/cart.ts::subtotal': 'an older version' } });
      return holdTest(state, 'HELD-1', 'scenario', 'suspected bug: it fails every time', '2026-12-03');
    });

    const { report, text } = await runReport({ repository, settings, runner, now });
    expect(Object.fromEntries(report.rules.map((r) => [r.id, r.state]))).toEqual({
      'CHK-1': 'Confirmed', 'CHK-2': 'Linked', 'CHK-3': 'Contradicted', 'CHK-4': 'Linked', 'CHK-5': 'Untested', 'CHK-6': 'Not approved',
      'CHK-7': 'Retired', 'CHK-8': 'Untested', 'CHK-9': 'Untested', 'CHK-10': 'Confirmed', 'CHK-12': 'Linked',
    });
    const flags = Object.fromEntries(report.rules.filter((r) => r.flags.length).map((r) => [r.id, r.flags]));
    expect(flags).toEqual({ 'CHK-1': ['code changed since'], 'CHK-4': ['manual cases only'], 'CHK-8': ['in conflict'], 'CHK-9': ['in conflict'] });

    expect(report.held.map((h) => [h.id, h.kind, h.rules])).toEqual([['HELD-1', 'suspected bug', ['CHK-3']]]);
    expect(report.unjudged.map((t) => t.name)).toEqual(['charges two cents for one cent']);
    expect(report.conflicts).toEqual([{ a: 'CHK-8', b: 'CHK-9' }]);
    expect(report.retiredReferenced).toEqual([{ rule: 'CHK-7', by: ['test "keeps the old behaviour"'] }]);
    expect(report.recording.map((t) => t.name)).toEqual(['records an empty cart']);
    expect(report.flakyTests.map((t) => t.name)).toContain('comes and goes');
    expect(report.failingTests.map((t) => t.name)).toContain('formats an amount');
    expect(report.needsPerson).toBe(true);

    // It is written down, and the results are saved for the next run.
    expect(readFileSync(join(repository, 'evidry', 'report.md'), 'utf8')).toBe(text);
    expect(text).toContain('Confirmed by test');
    const results = JSON.parse(readFileSync(join(repository, 'evidry', 'local', 'results.json'), 'utf8')) as { version: number; report: { needsPerson: boolean } };
    expect(results).toMatchObject({ version: 1, report: { needsPerson: true } });
    expect(summary(report)).toContain('Suspected bug HELD-1 (CHK-3)');
    // The tests it ran left nothing behind in the repository.
    expect(existsSync(join(repository, '.flip'))).toBe(false);
  }, 600_000);
});
