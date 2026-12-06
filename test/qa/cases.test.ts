// `qa`, cases half: the three samples with recorded replies, and the checks Evidry makes itself.
import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadAll, loadCases, loadRules } from '../../src/files/index.js';
import { ModelService } from '../../src/model/index.js';
import { proposeCases, proposeRules } from '../../src/qa/index.js';
import { loadState } from '../../src/state/index.js';
import { scripted, settingsWith } from '../model/helpers.js';
import { folder } from '../runner/helpers.js';
import { recordingOf } from './recorder.js';
import { SAMPLES, type Sample, samples } from './standin.js';

const settings = settingsWith();

describe.each(SAMPLES)('qa cases on the $name sample', (sample: Sample) => {
  function start() {
    const repository = folder();
    cpSync(join(samples, 'repo', sample.name, 'docs'), join(repository, 'docs'), { recursive: true });
    const run = async () => {
      const service = new ModelService({
        repository, settings, env: {}, recordings: { file: recordingOf(sample), mode: 'replay' },
      });
      const rules = await proposeRules({ repository, settings, service, files: [sample.document], env: {} });
      const cases = await proposeCases({ repository, service, features: rules.files.map((f) => f.feature) });
      return { rules, cases };
    };
    return { repository, run };
  }

  // The stand-in writes one case for each of the first three rules and two for the others,
  // plus one case for each of the first three rules that the checks must catch.
  const provable = Object.keys(sample.expected.rules).length;
  const expectedCases = provable + Math.max(0, provable - 3);

  it('proposes cases for the rules, and drops what fails the checks, with the reason', async () => {
    const { repository, run } = start();
    const { cases } = await run();
    const file = loadCases(repository, sample.feature);
    const rules = loadRules(repository, sample.feature);

    expect(cases.added).toHaveLength(expectedCases);
    expect(file.cases.map((c) => c.id)).toEqual(Array.from({ length: expectedCases }, (_, i) => `CASE-${i + 1}`));
    expect(file.problems).toEqual([]);
    for (const made of file.cases) {
      expect(made).toMatchObject({ status: 'proposed' });
      expect(made.steps.length).toBeGreaterThan(0);
      expect(made.expected).not.toBe('');
      expect(made.rules).toHaveLength(1);
      // Every rule is proposed, so every case says it depends on it.
      expect(made.dependsOn).toEqual(made.rules);
    }

    // No case for the two rules that contradict each other.
    const conflicting = rules.rules.filter((r) => r.conflicts.length > 0).map((r) => r.id);
    expect(conflicting).toHaveLength(2);
    expect(file.cases.flatMap((c) => c.rules).filter((id) => conflicting.includes(id))).toEqual([]);
    expect(cases.skipped.map((s) => s.rule).sort()).toEqual([...conflicting].sort());

    expect(cases.dropped.map((d) => d.reason).sort()).toEqual([
      expect.stringContaining('does not test its rule: The expected result says the opposite'),
      expect.stringContaining('it repeats the case "Typical values for'),
      expect.stringContaining('placeholder'),
    ]);
    expect(cases.calls).toBe(3);
    expect(cases.costUsd).toBeGreaterThan(0);

    const state = loadState(repository, sample.feature);
    expect(Object.keys(state.cases)).toEqual(file.cases.map((c) => c.id));
    expect(state.highest.CASE).toBe(expectedCases);
  });

  it('writes no case again when run a second time', async () => {
    const { repository, run } = start();
    await run();
    const path = join(repository, 'evidry', 'cases', `${sample.feature}.md`);
    const before = readFileSync(path, 'utf8');
    const { cases } = await run();
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(cases).toMatchObject({ added: [], dropped: [], stale: [], calls: 0 });
  });
});

// Replies written by hand, to show what Evidry does with what a model gets wrong.
const rulesFile = (extra = '') => `# totals rules

## TOT-1: Totals
Status: approved

A total is never negative.

## TOT-2: Shipping
Status: proposed

Orders of 5000 cents or more ship free.
${extra}`;

const made = (extra: Record<string, unknown> = {}) => ({
  rules: ['TOT-1'],
  title: 'Discount larger than the order',
  type: 'boundary',
  preconditions: ['A cart with one item priced 1000 cents.'],
  steps: ['Apply a discount of 150 percent.', 'Open the payment page.'],
  expected: 'The total shown is 0 cents.',
  ...extra,
});
const casesReply = (...items: unknown[]) => ({ text: '{}', object: { cases: items } });
const verdicts = (...rows: [string, Record<string, unknown>?][]) => ({
  text: '{}',
  object: {
    checks: rows.map(([id, extra]) => ({ id, matchesRule: true, concrete: true, observable: true, reason: 'Fine.', ...extra })),
  },
});
const repeats = (...pairs: [string, string][]) => ({ text: '{}', object: { duplicates: pairs.map(([id, of]) => ({ id, of })) } });

function setUp(files: Record<string, string>, ...replies: Parameters<typeof scripted>) {
  const repository = folder(files);
  const model = scripted(...replies);
  const used: string[] = [];
  const service = new ModelService({
    repository, settings, env: {}, yesSend: true,
    transport: (which) => ({ send: (request) => (used.push(`${request.purpose}:${which}`), model.transport.send(request)) }),
  });
  const run = (features = ['totals']) => proposeCases({ repository, service, features });
  return { repository, model, run, used };
}

describe('what Evidry checks in a case', () => {
  it('writes a case in the file of its rule, with what it depends on, and remembers it', async () => {
    const { run, repository, used } = setUp(
      { 'evidry/rules/totals.md': rulesFile() },
      casesReply(made(), made({ rules: ['TOT-2'], title: 'Free shipping', type: 'normal', expected: 'Shipping is 0 cents.' })),
      verdicts(['C1'], ['C2']),
    );
    const result = await run();
    expect(result.added.map((c) => [c.id, c.rules, c.feature])).toEqual([
      ['CASE-1', ['TOT-1'], 'totals'],
      ['CASE-2', ['TOT-2'], 'totals'],
    ]);
    const [one, two] = loadCases(repository, 'totals').cases;
    expect(one).toMatchObject({ title: 'Discount larger than the order', type: 'boundary', dependsOn: [], status: 'proposed' });
    expect(one!.steps).toEqual(['Apply a discount of 150 percent.', 'Open the payment page.']);
    expect(two!.dependsOn).toEqual(['TOT-2']);
    expect(Object.keys(loadState(repository, 'totals').cases)).toEqual(['CASE-1', 'CASE-2']);
    // The second look is by the check model, and nothing is compared when nothing could repeat.
    expect(used).toEqual(['cases:main', 'case-check:check']);
    expect(result.calls).toBe(2);
  });

  it('leaves out a case, and says why, when it fails any point of the check', async () => {
    const { run, repository } = setUp(
      { 'evidry/rules/totals.md': rulesFile() },
      casesReply(
        made({ title: 'Wrong' }),
        made({ title: 'Vague', steps: ['Apply a big discount.'] }),
        made({ title: 'Unseen', steps: ['Apply 150 percent.'] }),
        made({ title: 'Hidden result', steps: ['Apply 120 percent.'] }),
        made({ rules: ['TOT-2'], title: 'Never judged', steps: ['Order 5000 cents.'], expected: 'Shipping is 0.' }),
        made({ rules: ['TOT-2'], title: 'Good', steps: ['Order 6000 cents.'], expected: 'Shipping is 0.' }),
      ),
      verdicts(
        ['C1', { matchesRule: false, reason: 'It expects a negative total.' }],
        ['C2', { concrete: false, reason: 'The amount is not given.' }],
        ['C3', { observable: false, reason: 'Nothing can be seen.' }],
        ['C4'],
        ['C6'],
      ),
      repeats(),
    );
    const result = await run();
    expect(loadCases(repository, 'totals').cases.map((c) => c.title)).toEqual(['Hidden result', 'Good']);
    expect(result.dropped.map((d) => [d.what, d.reason])).toEqual([
      ['Wrong', 'it does not test its rule: It expects a negative total.'],
      ['Vague', 'it has no concrete data: The amount is not given.'],
      ['Unseen', 'its expected result cannot be observed: Nothing can be seen.'],
      ['Never judged', 'the second check did not judge it'],
    ]);
  });

  it.each([
    ['names no rule', { rules: [] }, /names no rule/],
    ['names a rule that is not on the list', { rules: ['TOT-9'] }, /not on the list: TOT-9/],
    ['names a rule that is retired', { rules: ['TOT-3'] }, /not on the list: TOT-3/],
    ['has no steps', { steps: [] }, /no steps/],
    ['has an empty step', { steps: ['Do it.', '  '] }, /no steps, or an empty one/],
    ['has too many steps', { steps: Array.from({ length: 16 }, (_, i) => `Step ${i + 1} with 5 items.`) }, /more than 15 steps/],
    ['has no expected result', { expected: ' ' }, /no expected result/],
    ['is too long', { expected: 'x'.repeat(401) }, /over 400 characters/],
    ['has a line that would break the file', { steps: ['## A heading'] }, /break the cases file/],
    ['has a placeholder in angle brackets', { steps: ['Apply <amount> percent.'] }, /placeholder/],
    ['has a placeholder in words', { expected: 'Some value is shown, and so on etc.' }, /placeholder/],
  ])('leaves out a case that %s, without asking the model about it', async (_name, change, reason) => {
    const { run, repository, model } = setUp(
      { 'evidry/rules/totals.md': `${rulesFile()}\n## TOT-3: Old\nStatus: retired\n\nSomething that no longer applies.\n` },
      casesReply(made(change)),
    );
    const result = await run();
    expect(result.dropped).toHaveLength(1);
    expect(result.dropped[0]!.reason).toMatch(reason);
    expect(result.added).toEqual([]);
    expect(loadCases(repository, 'totals').cases).toEqual([]);
    expect(model.requests).toHaveLength(1);
  });

  it('leaves out a case that repeats another exactly, and keeps to four new cases for a rule', async () => {
    const same = made();
    const many = [1, 2, 3, 4, 5].map((n) => made({ title: `Case ${n}`, steps: [`Apply ${100 + n} percent.`] }));
    const { run, repository } = setUp(
      { 'evidry/rules/totals.md': rulesFile() },
      casesReply(same, made({ title: 'The same again' }), ...many),
      verdicts(['C1'], ['C2'], ['C3'], ['C4'], ['C5']),
      repeats(),
    );
    const result = await run();
    expect(loadCases(repository, 'totals').cases).toHaveLength(4);
    expect(result.dropped.map((d) => d.reason)).toEqual([
      'it repeats another case exactly',
      'TOT-1 already has 4 new cases',
      'TOT-1 already has 4 new cases',
    ]);
  });

  it('leaves out a case that repeats one already written, or an earlier new one, and names it', async () => {
    const existing = `
## CASE-4: Big discount
Rules: TOT-1
Status: approved
Type: boundary

Steps:
1. Apply a discount of 150 percent.

Expected: The total is 0 cents.
`;
    const { run, repository, model } = setUp(
      { 'evidry/rules/totals.md': rulesFile(), 'evidry/cases/totals.md': `# totals cases\n${existing}` },
      casesReply(made({ rules: ['TOT-2'], title: 'Free over 5000', steps: ['Order 5000 cents.'], expected: 'Shipping is 0.' }), made({ rules: ['TOT-2'], title: 'Free over 6000', steps: ['Order 6000 cents.'], expected: 'Shipping is 0.' }), made({ rules: ['TOT-2'], title: 'Larger discount', steps: ['Apply 200 percent.'] })),
      verdicts(['C1'], ['C2'], ['C3']),
      repeats(['C2', 'C1'], ['C3', 'CASE-4'], ['C1', 'C2'], ['C9', 'CASE-4']),
    );
    const result = await run();
    expect(result.dropped.map((d) => [d.what, d.reason])).toEqual([
      ['Free over 6000', 'it repeats the case "Free over 5000"'],
      ['Larger discount', 'it repeats CASE-4'],
    ]);
    // C1 repeating the later C2, and a label that does not exist, are not taken as repeats.
    expect(loadCases(repository, 'totals').cases.map((c) => c.id)).toEqual(['CASE-4', 'CASE-5']);
    expect(model.requests[2]!.prompt).toMatch(/Existing cases:\nCASE-4/);
  });

  it('does not take an unusable reply for an answer, and writes nothing', async () => {
    const { run, repository } = setUp({ 'evidry/rules/totals.md': rulesFile() }, { text: '{}', object: { cases: 'many' } });
    await expect(run()).rejects.toThrow(/not in the shape asked for/);
    expect(loadCases(repository, 'totals').cases).toEqual([]);
  });
});

describe('which rules get cases', () => {
  it('skips rules in conflict and retired rules, and says so', async () => {
    const { run, model } = setUp(
      {
        'evidry/rules/totals.md': `# totals rules

## TOT-1: A
Status: proposed
Conflicts: TOT-2

One thing is true.

## TOT-2: B
Status: proposed
Conflicts: TOT-1

Another thing is true.

## TOT-3: C
Status: retired

Gone.
`,
      },
      casesReply(),
    );
    const result = await run();
    expect(result.skipped).toEqual([
      { rule: 'TOT-1', reason: 'it is in conflict with another rule' },
      { rule: 'TOT-2', reason: 'it is in conflict with another rule' },
    ]);
    expect(model.requests).toEqual([]);
    expect(result.calls).toBe(0);
  });

  it('asks only about rules without a current case, a few at a time', async () => {
    const rules = Array.from({ length: 13 }, (_, i) => `## TOT-${i + 1}: Rule ${i + 1}\nStatus: proposed\n\nRule number ${i + 1} holds.\n`).join('\n');
    const covered = `# totals cases\n\n## CASE-1: Covered\nRules: TOT-13\nStatus: proposed\n\nSteps:\n1. Do 1.\n\nExpected: 1.\n`;
    const { run, model } = setUp({ 'evidry/rules/totals.md': `# totals rules\n\n${rules}`, 'evidry/cases/totals.md': covered }, casesReply(), casesReply());
    await run();
    expect(model.requests).toHaveLength(1);
    expect(model.requests[0]!.prompt).toContain('TOT-12 (proposed)');
    expect(model.requests[0]!.prompt).not.toContain('TOT-13 (proposed)');
  });

  it('works on the features it is given, and no others', async () => {
    const { run, model } = setUp(
      {
        'evidry/rules/totals.md': '# totals rules\n\n## TOT-1: A\nStatus: proposed\n\nOne thing.\n',
        'evidry/rules/stock.md': '# stock rules\n\n## STK-1: B\nStatus: proposed\n\nOther thing.\n',
      },
      casesReply(),
    );
    await run(['stock']);
    expect(model.requests[0]!.prompt).toContain('STK-1');
    expect(model.requests[0]!.prompt).not.toContain('TOT-1');
  });
});

describe('cases that are already there', () => {
  const approved = `# totals cases

## CASE-1: Never below zero
Rules: TOT-1
Status: approved
Type: normal

Preconditions:
- A cart worth 1000 cents.

Steps:
1. Apply a discount of 150 percent.

Expected: The total is 0 cents.

A note that a person wrote.
`;

  it('are never changed, and a hand-written one counts as covering its rule', async () => {
    const { run, repository, model } = setUp(
      { 'evidry/rules/totals.md': rulesFile(), 'evidry/cases/totals.md': approved },
      casesReply(made({ rules: ['TOT-2'], title: 'Free shipping', steps: ['Order 5000 cents.'], expected: 'Shipping is 0.' })),
      verdicts(['C1']),
      repeats(),
    );
    const result = await run();
    expect(model.requests[0]!.prompt).not.toContain('TOT-1 (approved)');
    expect(readFileSync(join(repository, 'evidry', 'cases', 'totals.md'), 'utf8').startsWith(approved.trimEnd())).toBe(true);
    expect(result.added.map((c) => c.id)).toEqual(['CASE-2']);
    // The hand-written case is remembered as it is now, with the wording it was written against.
    expect(Object.keys(loadState(repository, 'totals').cases)).toEqual(['CASE-1', 'CASE-2']);
    expect(result.stale).toEqual([]);
  });

  it('are called out of date when their rule is reworded, kept as they are, and replaced beside', async () => {
    const first = setUp({ 'evidry/rules/totals.md': rulesFile(), 'evidry/cases/totals.md': approved }, casesReply());
    await first.run(); // remembers the case against the old wording
    const { repository, model, run } = setUp(
      { 'evidry/rules/totals.md': rulesFile().replace('A total is never negative.', 'A total is never negative, and never above 100000 cents.') },
      casesReply(
        made({ steps: ['Apply 150 percent to a cart of 1000 cents.'] }),
        made({ rules: ['TOT-2'], title: 'Free shipping', steps: ['Order 5000 cents.'], expected: 'Shipping is 0.' }),
      ),
      verdicts(['C1'], ['C2']),
    );
    cpAll(first.repository, repository);
    const result = await run();
    expect(result.stale).toEqual(['CASE-1']);
    expect(result.added.map((c) => c.id)).toEqual(['CASE-2', 'CASE-3']);
    const file = readFileSync(join(repository, 'evidry', 'cases', 'totals.md'), 'utf8');
    expect(file.startsWith(approved.trimEnd())).toBe(true);
    // The out of date case is not offered as something the new ones might repeat.
    expect(model.requests[0]!.prompt).toMatch(/Existing cases:\n\(none yet\)/);
    expect(loadAll(repository).cases.totals!.cases.map((c) => c.id)).toEqual(['CASE-1', 'CASE-2', 'CASE-3']);

    // Run again: the replacement covers the rule, and the old case is still reported.
    const again = await run();
    expect(again).toMatchObject({ added: [], stale: ['CASE-1'], calls: 0 });
  });

  it('do not count when retired', async () => {
    const { run, model } = setUp(
      { 'evidry/rules/totals.md': rulesFile(), 'evidry/cases/totals.md': approved.replace('approved', 'retired') },
      casesReply(),
    );
    await run();
    expect(model.requests[0]!.prompt).toContain('TOT-1 (approved)');
  });

  it('are numbered past, and an ID that was used is not used again', async () => {
    const { run, repository } = setUp(
      { 'evidry/rules/totals.md': rulesFile(), 'evidry/state/totals.json': JSON.stringify({ version: 1, highest: { CASE: 9 }, rules: {}, cases: {}, tests: {}, held: {} }) },
      casesReply(made()),
      verdicts(['C1']),
    );
    const result = await run();
    expect(result.added[0]!.id).toBe('CASE-10');
    expect(loadState(repository, 'totals').highest.CASE).toBe(10);
  });
});

/** Copies a repository's evidry files over another, as when a person pulls changes. */
function cpAll(from: string, to: string) {
  cpSync(join(from, 'evidry', 'state'), join(to, 'evidry', 'state'), { recursive: true });
  cpSync(join(from, 'evidry', 'cases'), join(to, 'evidry', 'cases'), { recursive: true });
}
