// `unit`, steps 1 to 6, on a copy of the booking sample with the stub plugins and a model that
// answers from a script: what is kept, what is dropped and why, and what is written.
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ModelService, type Transport } from '../../src/model/index.js';
import { createRunner } from '../../src/runner/index.js';
import { parseSettings } from '../../src/settings.js';
import { loadAllState } from '../../src/state/index.js';
import { proposeTests } from '../../src/unit/index.js';
import { BREAK_SYSTEM, FAILURE_SYSTEM, MATCH_SYSTEM, REPAIR_SYSTEM, TESTS_SYSTEM } from '../../src/unit/prompts.js';
import { folder } from '../runner/helpers.js';
import { stubLanguage, stubRunner } from '../plugins/stub/plugins.js';

const sample = join(fileURLToPath(new URL('../../samples/', import.meta.url)), 'repo', 'booking-js');

const RULES = `# booking rules

## BKG-1: Long stays get a discount
Status: approved

A stay of more than 7 nights costs 90 percent of the nightly rate times the nights.

## BKG-2: A short stay has no discount
Status: proposed

A stay of 7 nights or fewer costs the nightly rate times the nights.

## BKG-3: A price is a whole number of cents
Status: approved

A price is always a whole number.

## BKG-4: Nights are counted between dates
Status: approved

One night is charged for each day from check-in to check-out.
`;

const HEADER = "const { price } = require('../src/booking');\nconst room = { name: 'Blue', capacity: 2, rate: 10000 };";
const test = (name: string, rules: string[], code: string) => ({ name, rules, code });
const wrapped = (name: string, expected: string) =>
  `describe('setup', () => {\n  beforeEach(() => { require('./no-such-helper'); });\n  it('${name}', () => {\n    expect(price(room, '2027-03-01', '2027-03-04')).toBe(${expected});\n  });\n});`;

const PRICE_TESTS = [
  test('eight nights get ten percent off', ['BKG-1'], "it('eight nights get ten percent off', () => {\n  expect(price(room, '2027-03-01', '2027-03-09')).toBe(72000);\n});"),
  test('seven nights are charged in full', ['BKG-2'], "it('seven nights are charged in full', () => {\n  expect(price(room, '2027-03-01', '2027-03-08')).toBe(70000);\n});"),
  test('price is a number', [], "it('price is a number', () => {\n  expect(typeof price(room, '2027-03-01', '2027-03-04')).toBe('number');\n});"),
  test('price is wrong', ['BKG-1'], "it('price is wrong', () => {\n  expect(price(room, '2027-03-01', '2027-03-04')).toBe(1);\n});"),
  test('flips', [], "it('flips', () => {\n  const fs = require('fs');\n  let n = 0;\n  try { n = Number(fs.readFileSync('.flip', 'utf8')); } catch (e) { n = 0; }\n  fs.writeFileSync('.flip', String(n + 1));\n  expect(n % 2).toBe(0);\n});"),
  test('counts three nights', ['BKG-4'], "it('counts three nights', () => {\n  expect(price(room, '2027-03-01', '2027-03-04')).toBe(30000);\n});"),
  test('needs setup', ['BKG-3'], wrapped('needs setup', '30000')),
  test('needs other setup', [], wrapped('needs other setup', '30000')),
];

/** Answers each kind of request as a model would, from what is asked. */
function model(): { transport: Transport; asked: string[] } {
  const asked: string[] = [];
  const reply = (object: unknown) => ({ text: JSON.stringify(object), object, usage: { inputTokens: 500, outputTokens: 200 }, finishReason: 'stop' as const });
  return {
    asked,
    transport: {
      async send(request) {
        if (request.system === MATCH_SYSTEM) {
          asked.push('match');
          return reply({ functions: [{ name: 'src/booking.js::price', rules: ['BKG-1', 'BKG-2', 'BKG-3', 'BKG-4', 'BKG-9'] }] });
        }
        if (request.system === TESTS_SYSTEM) {
          const label = /Function (\S+):/.exec(request.prompt)![1]!;
          asked.push(`tests ${label}`);
          return reply(label === 'src/booking.js::price' ? { header: HEADER, tests: PRICE_TESTS } : { header: '', tests: [] });
        }
        if (request.system === FAILURE_SYSTEM) {
          asked.push('failure');
          const agrees = request.prompt.includes('72001');
          return reply({ agrees, reason: agrees ? 'It expects what the rule says.' : 'The rule says three nights cost 30000.' });
        }
        if (request.system === BREAK_SYSTEM) {
          const rule = /Rule (BKG-\d+):/.exec(request.prompt)![1]!;
          asked.push(`break ${rule}`);
          const change = (find: string, replace: string) => reply({ possible: true, reason: '', file: 'src/booking.js', find, replace, description: `Changed ${find}.` });
          if (rule === 'BKG-1') return change('Math.round(full * 0.9)', 'full');
          if (rule === 'BKG-3') return change('room.rate * count', 'room.rate * count + 0.5');
          return reply({ possible: false, reason: 'No small change breaks only this rule.', file: '', find: '', replace: '', description: '' });
        }
        if (request.system === REPAIR_SYSTEM) {
          const name = /it\('([^']+)'/.exec(request.prompt)![1]!;
          asked.push(`repair ${name}`);
          // A fix that only sets up differently, and one that changes what is expected.
          return reply({ header: HEADER, code: name === 'needs setup' ? wrapped(name, '30000').replace("require('./no-such-helper')", 'void 0') : wrapped(name, '1').replace("require('./no-such-helper')", 'void 0') });
        }
        throw new Error(`unexpected request: ${request.system.slice(0, 40)}`);
      },
    },
  };
}

async function setUp(extra = '') {
  const repository = folder({ 'evidry/rules/booking.md': RULES });
  cpSync(sample, repository, { recursive: true, filter: (path) => !path.includes('node_modules') });
  // The sample's flaky test would be taken for sound now and then with so few repeats; leave it out.
  const own = join(repository, 'test', 'booking.test.js');
  writeFileSync(own, readFileSync(own, 'utf8').replace(/\n {2}it\('gives an even queue position'[\s\S]*?\n {2}\}\);\n/, ''));
  const settings = parseSettings(`projects:\n  - { path: ., language: javascript, test_runner: jest }\nmodel: { provider: anthropic, name: claude-haiku-5-5 }\nisolation: none\nrepeat_runs: 2\n${extra}`);
  const runner = await createRunner(repository, settings);
  const fake = model();
  const service = new ModelService({ repository, settings, env: {}, transport: () => fake.transport, yesSend: true });
  const run = () => proposeTests({
    repository, settings, service, runner, paths: ['src/booking.js'], env: {},
    plugins: () => ({ language: stubLanguage, runner: stubRunner }),
    now: () => new Date('2026-12-06T10:00:00Z'),
  });
  return { repository, run, asked: fake.asked };
}

describe('unit on the booking sample', () => {
  it('keeps tests that catch bugs or confirm a rule, drops the others with reasons, and writes only what is kept', async () => {
    const { repository, run, asked } = await setUp();
    const announced: string[] = [];
    const result = await run();
    const outcome = result.projects[0]!;

    // 1. Baseline: the failing test is left out of every comparison.
    expect(outcome.baseline.failing.join()).toContain('labels a room');
    expect(outcome.baseline.passing).toBeGreaterThanOrEqual(2);

    // 2. One match call; unknown rules named by the model are ignored. One generation per function.
    expect(asked.filter((a) => a === 'match')).toHaveLength(1);
    expect(asked.filter((a) => a.startsWith('tests '))).toHaveLength(9);
    // Code matched to approved rules goes first.
    expect(asked.indexOf('tests src/booking.js::price')).toBe(1);

    // 4. Only a repair that leaves the expectations alone is used.
    expect(asked.filter((a) => a.startsWith('repair '))).toEqual(['repair needs setup', 'repair needs other setup']);

    // 5 and 6.
    expect(outcome.kept.map((t) => [t.name, t.rules, t.unapproved])).toEqual([
      ['eight nights get ten percent off', ['BKG-1'], []],
      ['seven nights are charged in full', ['BKG-2'], ['BKG-2']],
      ['needs setup', ['BKG-3'], []],
    ]);
    expect(outcome.kept[0]!.reason).toMatch(/catches a planted bug the other tests miss/);
    expect(outcome.kept[2]!.reason).toBe('is the first test for approved rule BKG-3');
    expect(Object.fromEntries(outcome.dropped.map((d) => [d.name, d.reason]))).toMatchObject({
      'price is a number': expect.stringContaining('added coverage alone is not enough'),
      flips: expect.stringContaining('flaky'),
      'needs other setup': expect.stringContaining('the repair changed what the test expects'),
      'counts three nights': expect.stringContaining('kept only for BKG-4, which could not be confirmed: No small change breaks only this rule.'),
    });
    // 7. Obeyed rules are confirmed by the change that makes their test fail; the break of the
    // rule that cannot be broken is not guessed at.
    expect(outcome.confirmed.map((c) => [c.rule, c.test])).toEqual([['BKG-1', 'eight nights get ten percent off'], ['BKG-3', 'needs setup']]);
    expect(outcome.confirmed[0]!.change).toContain('"Math.round(full * 0.9)" became "full"');
    expect(outcome.unconfirmed).toEqual([{ rule: 'BKG-4', reason: 'No small change breaks only this rule.' }]);
    expect(asked.filter((a) => a.startsWith('break '))).toEqual(['break BKG-1', 'break BKG-4', 'break BKG-3']);
    // A failing test is held, with the reason, and not called a bug when the second check disagrees.
    expect(outcome.held).toHaveLength(1);
    expect(outcome.held[0]).toMatchObject({ id: 'HELD-1', kind: 'unexplained failure', name: 'price is wrong', rules: ['BKG-1'] });
    expect(outcome.held[0]!.reason).toContain('the second check did not agree');
    expect(asked.filter((a) => a === 'failure')).toHaveLength(1);
    const held = readFileSync(join(repository, 'evidry', 'held', 'HELD-1', 'booking.evidry.test.js.held'), 'utf8');
    expect(held).toMatch(/^\/\/ Held by Evidry: unexplained failure\./);
    expect(held).toContain("it('price is wrong'");
    expect(loadAllState(repository).byFeature.booking!.held['HELD-1']).toMatchObject({ date: '2026-12-06' });
    expect(outcome.coverage[0]).toMatchObject({ file: 'src/booking.js' });
    expect(outcome.coverage[0]!.after!).toBeGreaterThanOrEqual(outcome.coverage[0]!.before!);
    expect(announced).toEqual([]);

    // Only the kept tests were written, in a new file, with markers.
    expect(outcome.files).toEqual(['test/booking.evidry.test.js']);
    const written = readFileSync(join(repository, 'test', 'booking.evidry.test.js'), 'utf8');
    expect(written).toContain('// evidry: BKG-1');
    expect(written).toContain('// Depends on unapproved rules: BKG-2');
    expect(written).toContain("it('needs setup'");
    expect(written).not.toContain('price is a number');
    expect(written).not.toContain('flips');
    expect(written.match(/^const \{ price \}/gm)).toHaveLength(1);
    // The person's own files are untouched, and no copy of anything was left in them.
    expect(readFileSync(join(repository, 'test', 'booking.test.js'), 'utf8')).not.toContain('evidry');
    expect(existsSync(join(repository, '.flip'))).toBe(false);

    // The kept tests are remembered, under the feature of their first rule.
    const state = loadAllState(repository);
    expect(Object.keys(state.byFeature.booking!.tests)).toHaveLength(3);
    expect(Object.values(state.byFeature.booking!.tests).map((t) => t.rules)).toContainEqual(['BKG-2']);
    const confirmations = state.byFeature.booking!.rules;
    expect(Object.keys(confirmations).sort()).toEqual(['BKG-1', 'BKG-3']);
    expect(confirmations['BKG-1']!.confirmations[0]).toMatchObject({ test: expect.stringContaining('eight nights'), date: '2026-12-06' });
    expect(Object.keys(confirmations['BKG-1']!.confirmations[0]!.code)).toEqual(['src/booking.js::price']);
    // The break was made in the copy only.
    expect(readFileSync(join(repository, 'src', 'booking.js'), 'utf8')).toBe(readFileSync(join(sample, 'src', 'booking.js'), 'utf8'));
    expect(result.calls).toBe(1 + 9 + 2 + 3 + 1);
  }, 240_000);

  it('does not write a held scenario again, and judges a kept test that fails later by the same conditions', async () => {
    const { repository, run } = await setUp();
    await run();
    // The person rejects the held test by deleting it, and a kept test starts to fail.
    rmSync(join(repository, 'evidry', 'held'), { recursive: true });
    const kept = join(repository, 'test', 'booking.evidry.test.js');
    writeFileSync(kept, readFileSync(kept, 'utf8').replace('toBe(72000)', 'toBe(72001)'));

    const again = (await run()).projects[0]!;
    expect(again.heldBefore).toEqual(['price is wrong']);
    expect(again.held).toEqual([]);
    expect(existsSync(join(repository, 'evidry', 'held'))).toBe(false);
    // The kept test is left where it is, and says what it is by the conditions: the rule is approved,
    // it fails the same way each time on what it expects, and the second check agrees.
    expect(again.later).toEqual([
      expect.objectContaining({ name: 'eight nights get ten percent off', rules: ['BKG-1'], kind: 'suspected bug' }),
    ]);
    expect(readFileSync(kept, 'utf8')).toContain('toBe(72001)');
    expect(again.baseline.failing.join()).toContain('eight nights get ten percent off');
  }, 300_000);

  it('stops at the spending limit and says what it did not reach', async () => {
    const { run, repository } = await setUp('spend_limit_usd: 0.0001\n');
    const result = await run();
    expect(result.projects[0]!.kept).toEqual([]);
    expect(result.notReached.length).toBeGreaterThan(0);
    expect(result.notReached).toContain('src/booking.js::price');
    expect(existsSync(join(repository, 'test', 'booking.evidry.test.js'))).toBe(false);
  }, 120_000);
});
