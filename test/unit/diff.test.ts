// `diff <branch>`: what the current branch changed, and that only the changed functions are worked on.
import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ModelService, type Transport } from '../../src/model/index.js';
import { createRunner } from '../../src/runner/index.js';
import { parseSettings } from '../../src/settings.js';
import { fingerprint, loadAllState, recordConfirmation, updateState } from '../../src/state/index.js';
import { changedSince, DiffProblem, parseDiff, touches } from '../../src/unit/changes.js';
import { proposeTests } from '../../src/unit/index.js';
import { BREAK_SYSTEM, MATCH_SYSTEM, TESTS_SYSTEM } from '../../src/unit/prompts.js';
import { folder } from '../runner/helpers.js';
import { stubLanguage, stubRunner } from '../plugins/stub/plugins.js';

const sample = join(fileURLToPath(new URL('../../samples/', import.meta.url)), 'repo', 'booking-js');

const git = (repository: string, ...args: string[]) =>
  execFileSync('git', ['-C', repository, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { stdio: 'pipe' });

function committed(files: Record<string, string>) {
  const repository = folder(files);
  git(repository, 'init', '-q', '-b', 'main');
  git(repository, 'add', '-A');
  git(repository, 'commit', '-q', '-m', 'start');
  return repository;
}

const lines = (...list: string[]) => `${list.join('\n')}\n`;

describe('what a branch changed', () => {
  it('compares with where the branch left, with committed, uncommitted and new files', () => {
    const repository = committed({
      'a.js': lines('one', 'two', 'three', 'four', 'five'),
      'gone.js': lines('x'),
      'other.js': lines('same'),
    });
    git(repository, 'checkout', '-q', '-b', 'work');
    writeFileSync(join(repository, 'a.js'), lines('one', 'TWO', 'three', 'four', 'five'));
    git(repository, 'commit', '-q', '-am', 'two');
    // What main does afterwards is not this branch's change.
    git(repository, 'checkout', '-q', 'main');
    writeFileSync(join(repository, 'other.js'), lines('moved on'));
    git(repository, 'commit', '-q', '-am', 'main moves');
    git(repository, 'checkout', '-q', 'work');
    writeFileSync(join(repository, 'a.js'), lines('one', 'TWO', 'three', 'five'));
    writeFileSync(join(repository, 'new file.js'), lines('n'));
    git(repository, 'rm', '-q', 'gone.js');

    const changes = changedSince(repository, 'main');
    expect([...changes.keys()].sort()).toEqual(['a.js', 'new file.js']);
    expect([...changes.get('a.js')!.lines]).toEqual([2]);
    expect(changes.get('a.js')!.removedAfter).toEqual([3]);
    expect(changes.get('new file.js')!.all).toBe(true);
  });

  it('counts a function as changed only if a line inside it was', () => {
    const change = parseDiff(lines('diff --git a/a.js b/a.js', '--- a/a.js', '+++ b/a.js', '@@ -5 +5,2 @@', '+++ not a header', '@@ -20,2 +20,0 @@')).get('a.js')!;
    expect(touches(change, 1, 4)).toBe(false);
    expect(touches(change, 1, 5)).toBe(true);
    expect(touches(change, 6, 9)).toBe(true);
    expect(touches(change, 7, 19)).toBe(false);
    // Removed from inside, against removed just after its end.
    expect(touches(change, 18, 25)).toBe(true);
    expect(touches(change, 18, 20)).toBe(false);
  });

  it('says plainly when it cannot compare', () => {
    expect(() => changedSince(committed({ 'a.js': 'x\n' }), 'no-such-branch')).toThrow(DiffProblem);
    expect(() => changedSince(committed({ 'a.js': 'x\n' }), '--output=x')).toThrow(/could not compare/);
    expect(() => changedSince(folder({ 'a.js': 'x\n' }), 'main')).toThrow(DiffProblem);
  });
});

const RULES = `# booking rules

## BKG-1: Long stays get a discount
Status: approved

A stay of more than 7 nights costs 90 percent of the nightly rate times the nights.
`;

describe('diff on the booking sample', () => {
  it('works on the changed function alone, and confirms again a rule whose code changed', async () => {
    const repository = folder({ 'evidry/rules/booking.md': RULES });
    cpSync(sample, repository, { recursive: true, filter: (path) => !path.includes('node_modules') });
    const own = join(repository, 'test', 'booking.test.js');
    writeFileSync(own, readFileSync(own, 'utf8').replace(/\n {2}it\('gives an even queue position'[\s\S]*?\n {2}\}\);\n/, ''));
    // A test Evidry kept earlier, and the confirmation it gave.
    writeFileSync(join(repository, 'test', 'booking.evidry.test.js'), lines(
      "const { price } = require('../src/booking');",
      "it('eight nights get ten percent off', () => {",
      "  expect(price({ rate: 10000, capacity: 2 }, '2027-03-01', '2027-03-09')).toBe(72000);",
      '});',
    ));
    const settings = parseSettings('projects:\n  - { path: ., language: javascript, test_runner: jest }\nmodel: { provider: anthropic, name: claude-haiku-5-5 }\nisolation: none\nrepeat_runs: 2\n');
    const runner = await createRunner(repository, settings);
    const copy = runner.copy();
    const { createSession } = await import('../../src/plugins/session.js');
    const first = await stubRunner.run(createSession(repository, runner, copy, settings.projects[0]!), {});
    copy.dispose();
    const test = first.tests.find((t) => t.name === 'eight nights get ten percent off')!.id;
    updateState(repository, 'booking', (state) => recordConfirmation(state, {
      rule: 'BKG-1', wording: 'A stay of more than 7 nights costs 90 percent of the nightly rate times the nights.',
      test, change: 'earlier', date: '2026-12-01', code: { 'src/booking.js::price': 'as it was' },
    }));

    git(repository, 'init', '-q', '-b', 'main');
    git(repository, 'add', '-A');
    git(repository, 'commit', '-q', '-m', 'start');
    const source = join(repository, 'src', 'booking.js');
    writeFileSync(source, readFileSync(source, 'utf8').replace('Math.round(full * 0.9)', 'Math.round((full * 9) / 10)'));

    const asked: string[] = [];
    const reply = (object: unknown) => ({ text: JSON.stringify(object), object, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' as const });
    const transport: Transport = {
      async send(request) {
        if (request.system === MATCH_SYSTEM) {
          asked.push('match');
          expect(request.prompt).toContain('src/booking.js::price');
          expect(request.prompt).not.toMatch(/src\/booking\.js::(?!price\b)/);
          return reply({ functions: [{ name: 'src/booking.js::price', rules: ['BKG-1'] }] });
        }
        if (request.system === BREAK_SYSTEM) {
          asked.push('break');
          return reply({ possible: true, reason: '', file: 'src/booking.js', find: 'Math.round((full * 9) / 10)', replace: 'full', description: 'No discount.' });
        }
        if (request.system === TESTS_SYSTEM) {
          asked.push(`tests ${/Function (\S+):/.exec(request.prompt)![1]}`);
          return reply({ header: '', tests: [] });
        }
        throw new Error(`unexpected request: ${request.system.slice(0, 40)}`);
      },
    };
    const service = new ModelService({ repository, settings, env: {}, transport: () => transport, yesSend: true });
    const changed = changedSince(repository, 'main');
    const result = await proposeTests({
      repository, settings, service, runner, paths: [...changed.keys()], changed, env: {},
      plugins: () => ({ language: stubLanguage, runner: stubRunner }),
      now: () => new Date('2026-12-07T10:00:00Z'),
    });

    expect(asked).toEqual(['match', 'break', 'tests src/booking.js::price']);
    expect(result.projects[0]!.confirmed.map((c) => c.rule)).toEqual(['BKG-1']);
    const confirmations = loadAllState(repository).byFeature.booking!.rules['BKG-1']!.confirmations;
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0]).toMatchObject({ test, date: '2026-12-07' });
    expect(confirmations[0]!.code['src/booking.js::price']).not.toBe(fingerprint('as it was'));
  }, 240_000);
});
