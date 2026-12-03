// `qa`, rules half: the three samples with recorded replies, and the checks Evidry makes itself.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadAll, loadRules, printRules } from '../../src/files/index.js';
import { ModelService, recordTransport } from '../../src/model/index.js';
import { proposeRules } from '../../src/qa/index.js';
import { loadAllState } from '../../src/state/index.js';
import { folder } from '../runner/helpers.js';
import { scripted, settingsWith } from '../model/helpers.js';
import { SAMPLES, type Sample, samples, standIn, wordingOf } from './standin.js';

const recordings = (sample: Sample) => join(import.meta.dirname, 'recordings', `${sample.name}.json`);
const identity = { provider: 'anthropic', model: 'claude-haiku-5-5' };
const settings = settingsWith();

/** A new repository holding only the sample's requirement documents. */
function repositoryOf(sample: Sample): string {
  const root = folder();
  cpSync(join(samples, 'repo', sample.name, 'docs'), join(root, 'docs'), { recursive: true });
  return root;
}

const replaying = (repository: string, sample: Sample) =>
  new ModelService({ repository, settings, env: {}, recordings: { file: recordings(sample), mode: 'replay' } });

// Run with EVIDRY_RECORD_QA=1 to make the recordings again, after changing what Evidry asks.
beforeAll(async () => {
  if (!process.env.EVIDRY_RECORD_QA) return;
  for (const sample of SAMPLES) {
    const recorder = recordTransport(recordings(sample), identity, standIn(sample));
    const repository = repositoryOf(sample);
    for (let run = 0; run < 2; run++) {
      const service = new ModelService({ repository, settings, env: {}, transport: () => recorder, yesSend: true });
      await proposeRules({ repository, settings, service, files: [sample.document], env: {} });
    }
  }
}, 60_000);

describe.each(SAMPLES)('qa on the $name sample', (sample) => {
  const wanted = Object.values(sample.expected.rules).map((rule) => wordingOf(rule.says));
  const [one, other] = sample.expected.conflicts[0]!;

  it('proposes the expected rules, the open question and the conflict', async () => {
    const repository = repositoryOf(sample);
    const result = await proposeRules({
      repository, settings, service: replaying(repository, sample), files: [sample.document], env: {},
    });
    const file = loadRules(repository, sample.feature);
    const byWording = new Map(file.rules.map((rule) => [rule.wording, rule]));

    for (const [i, wording] of wanted.entries()) {
      const rule = byWording.get(wording);
      expect(rule, wording).toBeDefined();
      expect(rule).toMatchObject({ id: `${sample.prefix}-${i + 1}`, status: 'proposed' });
      expect(rule!.source).toMatch(new RegExp(`^${sample.document}, "[A-Za-z ]+"$`));
    }
    expect(file.rules).toHaveLength(wanted.length + 2);
    expect(file.rules.map((r) => r.id)).toEqual(file.rules.map((_, i) => `${sample.prefix}-${i + 1}`));

    expect(file.openQuestions).toHaveLength(1);
    expect(file.openQuestions[0]).toContain(sample.expected.open_questions[0]!.replace(/\.$/, ''));

    const a = byWording.get(one!)!;
    const b = byWording.get(other!)!;
    expect(a.conflicts).toEqual([b.id]);
    expect(b.conflicts).toEqual([a.id]);
    expect(result.conflicts).toEqual([{ a: a.id, b: b.id, reason: expect.any(String) }]);

    expect(result.dropped).toEqual([]);
    expect(result.calls).toBe(2);
    expect(result.costUsd).toBeGreaterThan(0);
    expect(file.problems).toEqual([]);
    expect(loadAllState(repository).highest[sample.prefix]).toBe(wanted.length + 2);
    expect(existsSync(join(repository, 'evidry', 'cases'))).toBe(false);
  });

  it('changes nothing when run again on the same document', async () => {
    const repository = repositoryOf(sample);
    const run = () => proposeRules({ repository, settings, service: replaying(repository, sample), files: [sample.document], env: {} });
    await run();
    const before = readFileSync(join(repository, 'evidry', 'rules', `${sample.feature}.md`), 'utf8');
    const again = await run();
    expect(readFileSync(join(repository, 'evidry', 'rules', `${sample.feature}.md`), 'utf8')).toBe(before);
    expect(again.files[0]).toMatchObject({ added: [], proposedChanges: [], questions: [], unchanged: wanted.length + 2 });
    expect(again.calls).toBe(1);
    expect(again.conflicts).toEqual([]);
  });
});

// Replies written by hand, to show what Evidry does with what a model gets wrong.
const DOC = '# Totals\n\n## Negative totals\n\nA total is never negative.\n\nShipping is quick.\n\nNo heading above this: stock is counted daily.\n';
const rule = (extra: Record<string, unknown> = {}) => ({
  title: 'Totals', wording: 'A total is never negative.', quote: 'A total is never negative.', existing: null, changed: false, ...extra,
});
const reply = (rules: unknown[], questions: unknown[] = [], extra: Record<string, unknown> = {}) => {
  const object = { feature: 'totals', prefix: 'TOT', rules, questions, ...extra };
  return { text: JSON.stringify(object), object };
};
const conflicts = (...pairs: [string, string][]) => {
  const object = { conflicts: pairs.map(([a, b]) => ({ a, b, reason: 'They differ.' })) };
  return { text: JSON.stringify(object), object };
};

function setUp(...replies: Parameters<typeof scripted>) {
  const repository = folder({ 'docs/a.md': DOC });
  const model = scripted(...replies);
  const service = new ModelService({ repository, settings, env: {}, transport: () => model.transport, yesSend: true });
  const run = (files = ['docs/a.md']) => proposeRules({ repository, settings, service, files, env: {} });
  const rulesPath = join(repository, 'evidry', 'rules', 'totals.md');
  const write = (path: string, text: string) => {
    mkdirSync(join(repository, path, '..'), { recursive: true });
    writeFileSync(join(repository, path), text);
  };
  return { repository, model, run, rulesPath, write };
}

describe('what Evidry checks in a model reply', () => {
  it('drops a rule or question whose quote is not in the document, and says why', async () => {
    const { run, repository } = setUp(
      reply(
        [rule(), rule({ wording: 'Orders over 100 ship free.', title: 'Free', quote: 'Orders over 100 ship free.' })],
        [{ text: 'How quick?', quote: 'Shipping is quick.' }, { text: 'Made up?', quote: 'Nothing like this' }],
      ),
    );
    const result = await run();
    expect(loadRules(repository, 'totals').rules.map((r) => r.wording)).toEqual(['A total is never negative.']);
    expect(loadRules(repository, 'totals').openQuestions).toEqual(['How quick?']);
    expect(result.dropped.map((d) => [d.what, d.reason])).toEqual([
      ['Orders over 100 ship free.', expect.stringContaining('quote is not in the document')],
      ['Made up?', expect.stringContaining('quote is not in the document')],
    ]);
  });

  it('finds a quote across line breaks and capitals, and writes where it stands', async () => {
    const { run, repository } = setUp(
      reply([
        rule({ quote: 'a TOTAL is never\nnegative.' }),
        rule({ title: 'Stock', wording: 'Stock is counted daily.', quote: 'stock is counted daily.' }),
      ]),
      conflicts(),
    );
    await run();
    expect(loadRules(repository, 'totals').rules.map((r) => r.source)).toEqual([
      'docs/a.md, "Negative totals"',
      'docs/a.md, "Negative totals"',
    ]);
  });

  it('says the line when there is no heading above', async () => {
    const repository = folder({ 'docs/b.md': 'The total is never negative.\n' });
    const model = scripted(reply([rule({ quote: 'The total is never negative.' })]));
    const service = new ModelService({ repository, settings, env: {}, transport: () => model.transport, yesSend: true });
    await proposeRules({ repository, settings, service, files: ['docs/b.md'], env: {} });
    expect(loadRules(repository, 'totals').rules[0]!.source).toBe('docs/b.md, line 1');
  });

  it('drops wording that would break the rules file', async () => {
    const { run, repository } = setUp(reply([rule({ wording: '## A heading', quote: 'A total is never negative.' })]));
    const result = await run();
    expect(existsSync(join(repository, 'evidry', 'rules', 'totals.md'))).toBe(true);
    expect(loadRules(repository, 'totals').rules).toEqual([]);
    expect(result.dropped[0]!.reason).toMatch(/break the rules file/);
  });

  it('writes the same statement twice only once', async () => {
    const { run, repository } = setUp(reply([rule(), rule({ wording: ' A total  is never negative. ' })]));
    const result = await run();
    expect(loadRules(repository, 'totals').rules).toHaveLength(1);
    expect(result.files[0]!.unchanged).toBe(1);
  });

  it('writes nothing when the reply is not in the shape asked for', async () => {
    const { run, repository } = setUp({ text: '{}', object: { rules: 'none' } });
    await expect(run()).rejects.toThrow(/not in the shape asked for/);
    expect(existsSync(join(repository, 'evidry', 'rules'))).toBe(false);
    expect(existsSync(join(repository, 'evidry', 'state'))).toBe(false);
  });

  it('makes a feature and prefix of its own when the suggestions are unusable', async () => {
    const { run, repository } = setUp(reply([rule()], [], { feature: '../etc/passwd', prefix: 'no way' }));
    const result = await run();
    expect(result.files[0]).toMatchObject({ feature: 'a', prefix: 'AXX' });
    expect(loadRules(repository, 'a').rules[0]!.id).toBe('AXX-1');
  });
});

describe('rules that already exist', () => {
  const EXISTING = `# totals rules

## TOT-1: Totals
Status: approved
Source: docs/a.md, "Negative totals"
Checked: Sam, 2026-12-01

A total is never negative, even with a discount.
`;

  it('keeps an approved rule as it is and adds a proposed change when the document says something else', async () => {
    const { run, repository, rulesPath, write } = setUp(reply([rule({ existing: 'TOT-1', changed: true })]));
    write('evidry/rules/totals.md', EXISTING);
    const result = await run();
    const after = readFileSync(rulesPath, 'utf8');
    expect(after.startsWith(EXISTING.trimEnd())).toBe(true);
    expect(after).toContain('> **Proposed change**\n> A total is never negative.');
    const found = loadRules(repository, 'totals').rules[0]!;
    expect(found).toMatchObject({ status: 'approved', wording: 'A total is never negative, even with a discount.' });
    expect(found.proposedChange).toBe('A total is never negative.');
    expect(result.files[0]!.proposedChanges).toEqual(['TOT-1']);
  });

  it('does not add the same proposed change again, nor a second one', async () => {
    const first = setUp(reply([rule({ existing: 'TOT-1', changed: true })]));
    first.write('evidry/rules/totals.md', EXISTING);
    await first.run();
    const once = readFileSync(first.rulesPath, 'utf8');
    const again = await first.run();
    expect(readFileSync(first.rulesPath, 'utf8')).toBe(once);
    expect(again.files[0]!.unchanged).toBe(1);

    const other = setUp(reply([rule({ existing: 'TOT-1', changed: true })]), reply([rule({ wording: 'A total may be zero.', existing: 'TOT-1', changed: true })]));
    other.write('evidry/rules/totals.md', EXISTING);
    await other.run();
    const second = await other.run();
    expect(second.dropped[0]!.reason).toMatch(/already has a proposed change/);
  });

  it('leaves a retired rule alone', async () => {
    const { run, rulesPath, write } = setUp(reply([rule({ existing: 'TOT-1', changed: true })]));
    write('evidry/rules/totals.md', EXISTING.replace('approved', 'retired'));
    const before = readFileSync(rulesPath, 'utf8');
    const result = await run();
    expect(readFileSync(rulesPath, 'utf8')).toBe(before);
    expect(result.dropped[0]!.reason).toMatch(/TOT-1 is retired/);
  });

  it('treats a statement as already known when its wording matches a rule, whatever the model says', async () => {
    const { run, repository, write } = setUp(reply([rule({ wording: 'A total is never negative, even with a discount.' })]));
    write('evidry/rules/totals.md', EXISTING);
    const result = await run();
    expect(loadRules(repository, 'totals').rules).toHaveLength(1);
    expect(result.files[0]!.unchanged).toBe(1);
  });

  it('puts new rules in the file the document already belongs to, with its prefix', async () => {
    const { run, repository, write } = setUp(reply([rule({ title: 'Stock', wording: 'Stock is counted daily.', quote: 'stock is counted daily.' })], [], { feature: 'stock', prefix: 'STK' }), conflicts());
    write('evidry/rules/totals.md', EXISTING);
    const result = await run();
    expect(result.files[0]).toMatchObject({ feature: 'totals', prefix: 'TOT' });
    expect(loadRules(repository, 'totals').rules.map((r) => r.id)).toEqual(['TOT-1', 'TOT-2']);
    expect(existsSync(join(repository, 'evidry', 'rules', 'stock.md'))).toBe(false);
  });

  it('never gives out an ID again, even when its rule was deleted', async () => {
    const { run, repository, write } = setUp(reply([rule()]));
    write('evidry/state/totals.json', JSON.stringify({ version: 1, highest: { TOT: 7 }, rules: {}, cases: {}, tests: {}, held: {} }));
    await run();
    expect(loadRules(repository, 'totals').rules[0]!.id).toBe('TOT-8');
    expect(loadAllState(repository).highest.TOT).toBe(8);
  });

  it('numbers across files, so that an ID is never used twice', async () => {
    const { run, repository, write } = setUp(reply([rule()]), conflicts());
    write('evidry/rules/other.md', '# other\n\n## TOT-4: Elsewhere\nStatus: proposed\n\nSomething else.\n');
    await run();
    expect(loadAll(repository).rules.totals!.rules[0]!.id).toBe('TOT-5');
  });
});

describe('conflicts', () => {
  const two = [rule(), rule({ title: 'Totals may be negative', wording: 'A total may be negative.', quote: 'Shipping is quick.' })];

  it('are written on both rules, keeping those already there', async () => {
    const { run, repository, write, model } = setUp(reply(two), conflicts(['TOT-11', 'TOT-10']));
    write('evidry/rules/totals.md', '# totals rules\n\n## TOT-9: Old\nStatus: approved\nConflicts: TOT-8\n\nSomething old.\n');
    await run();
    const rules = loadRules(repository, 'totals').rules;
    expect(rules.find((r) => r.id === 'TOT-10')!.conflicts).toEqual(['TOT-11']);
    expect(rules.find((r) => r.id === 'TOT-11')!.conflicts).toEqual(['TOT-10']);
    expect(rules.find((r) => r.id === 'TOT-9')!.conflicts).toEqual(['TOT-8']);
    expect(model.requests[1]!.prompt).toContain('New rules: TOT-10, TOT-11');
  });

  it('ignore unknown rules, a rule against itself and pairs of old rules', async () => {
    const { run, repository, write } = setUp(
      reply(two),
      conflicts(['TOT-1', 'TOT-1'], ['TOT-1', 'NOPE-9'], ['TOT-7', 'TOT-8']),
    );
    write('evidry/rules/totals.md', '# totals rules\n\n## TOT-7: A\nStatus: approved\n\nOne thing.\n\n## TOT-8: B\nStatus: approved\n\nAnother thing.\n');
    const result = await run();
    expect(result.conflicts).toEqual([]);
    expect(loadRules(repository, 'totals').rules.every((r) => r.conflicts.length === 0)).toBe(true);
  });

  it('are not asked about when there is only one rule, or nothing new', async () => {
    const one = setUp(reply([rule()]));
    expect((await one.run()).calls).toBe(1);
    const none = setUp(reply([rule()]), reply([rule({ existing: 'TOT-1' })]));
    await none.run();
    const again = await none.run();
    expect(again.calls).toBe(1);
  });

  it('leave a retired rule out of what the model sees', async () => {
    const { run, write, model } = setUp(reply(two), conflicts());
    write('evidry/rules/totals.md', '# totals rules\n\n## TOT-9: Old\nStatus: retired\n\nSomething old and retired.\n');
    await run();
    expect(model.requests[1]!.prompt).not.toContain('retired.');
  });
});

describe('what may be sent, and what is sent', () => {
  it('needs a file, and refuses ones that may not be sent', async () => {
    const { run, write } = setUp(reply([rule()]));
    write('.env', 'SECRET=1\n');
    await expect(run([])).rejects.toThrow(/Name at least one requirements file/);
    await expect(run(['.env', '../outside.md', 'missing.md'])).rejects.toThrow(
      /\.env is excluded[\s\S]*outside the repository[\s\S]*missing\.md does not exist/,
    );
  });

  it('sends the document and the existing rules, and no code', async () => {
    const { run, model, write } = setUp(reply([rule()]), conflicts());
    write('evidry/rules/totals.md', '# totals rules\n\n## TOT-1: Old\nStatus: approved\n\nOld wording\n   over two lines.\n');
    write('src/secret.ts', 'export const hidden = 1;');
    await run();
    const [asked] = model.requests;
    expect(asked!.purpose).toBe('rules');
    expect(asked!.prompt).toContain('TOT-1 (approved): Old wording over two lines.');
    expect(asked!.prompt).toContain('A total is never negative.');
    expect(asked!.prompt + asked!.system).not.toContain('hidden');
    expect(asked!.system).toMatch(/Never guess what the code does/);
  });

  it('stops without a model in the settings', async () => {
    const repository = folder({ 'docs/a.md': DOC });
    const bare = { ...settings, model: undefined };
    const service = new ModelService({ repository, settings: bare, env: {} });
    await expect(proposeRules({ repository, settings: bare, service, files: ['docs/a.md'] })).rejects.toThrow(/No model is set/);
  });

  it('stops on a rules file that needs the person first, and changes nothing', async () => {
    const { run, rulesPath, write } = setUp(reply([rule()]));
    write('evidry/rules/totals.md', '# totals\n\n<<<<<<< HEAD\n## TOT-1: A\nStatus: approved\n=======\n>>>>>>> x\n');
    const before = readFileSync(rulesPath, 'utf8');
    await expect(run()).rejects.toThrow(/conflict marker/i);
    expect(readFileSync(rulesPath, 'utf8')).toBe(before);
  });

  it('writes with the line endings the file has', async () => {
    const { run, rulesPath, write } = setUp(reply([rule()]));
    write('evidry/rules/totals.md', '# totals rules\r\n');
    await run();
    const text = readFileSync(rulesPath, 'utf8');
    expect(text).toContain('\r\n');
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
    expect(printRules(loadRules(join(rulesPath, '..', '..', '..'), 'totals'))).toBe(text);
  });
});
