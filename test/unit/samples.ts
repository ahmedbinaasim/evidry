// `unit` and `diff` on all three samples as one mixed repository, with their real test runners and
// real bug planting. The model's replies are recorded (recordings/samples.json) and played back, so
// a change in what Evidry asks fails the check. The replies come from the script below, not from a
// real model; real models are tried in T31. Make the recording again after such a change with
//   EVIDRY_RECORD_UNIT=1 EVIDRY_SAMPLE_TESTS=1 npx vitest run test/unit/samples.test.ts
// Run without a container by `npm run check:samples`, and in one on Linux by container.test.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ModelService, recordTransport, type Transport } from '../../src/model/index.js';
import { createRunner } from '../../src/runner/index.js';
import { parseSettings, type Settings } from '../../src/settings.js';
import { changedSince, proposeTests, type UnitResult } from '../../src/unit/index.js';
import { BREAK_SYSTEM, FAILURE_SYSTEM, MATCH_SYSTEM, TESTS_SYSTEM } from '../../src/unit/prompts.js';

const samples = join(fileURLToPath(new URL('../../samples/', import.meta.url)), 'repo');

const rules = (feature: string, list: [string, string][]) =>
  `# ${feature} rules\n\n${list.map(([id, wording]) => `## ${id}: ${id}\nStatus: approved\n\n${wording}\n`).join('\n')}`;

const FILES = {
  'evidry/rules/checkout.md': rules('checkout', [
    ['CHK-1', 'The subtotal is the sum of price times quantity over every line in the cart.'],
    ['CHK-4', 'Shipping is free when the amount left after the discount is 5000 cents or more.'],
  ]),
  'evidry/rules/booking.md': rules('booking', [
    ['BKG-1', 'A stay of 7 nights or more gets 10 percent off.'],
    ['BKG-2', 'Cancelling is free 7 or more days ahead and costs one night later.'],
  ]),
  'evidry/rules/loans.md': rules('loans', [
    ['LOAN-1', 'A loan lasts 21 days.'],
    ['LOAN-2', 'A member may have at most 5 books on loan.'],
  ]),
};

type Reply = { header: string; tests: { name: string; rules: string[]; code: string }[] };
const js = (name: string, ids: string[], line: string) => ({ name, rules: ids, code: `it('${name}', () => {\n  ${line}\n});` });
const py = (name: string, ids: string[], line: string) => ({ name, rules: ids, code: `def ${name}():\n    ${line}` });
const ROOM = "const { cancellationFee, price } = require('../src/booking');\nconst room = { name: 'Blue', capacity: 2, rate: 10000 };";

// For each sample, a test of a rule its code obeys and one of a rule its code breaks.
const TESTS: Record<string, Reply> = {
  'src/cart.ts::subtotal': {
    header: "import { expect, it } from 'vitest';\nimport { subtotal } from '../src/cart';",
    tests: [js('adds up the lines', ['CHK-1'], 'expect(subtotal([{ price: 250, quantity: 2 }, { price: 100, quantity: 3 }])).toBe(800);')],
  },
  'src/checkout.ts::shipping': {
    header: "import { expect, it } from 'vitest';\nimport { total } from '../src/checkout';",
    tests: [js('charges shipping when the discounted amount is under 5000', ['CHK-4'], 'expect(total([{ price: 6000, quantity: 1 }], 50)).toBe(3500);')],
  },
  'src/booking.js::price': {
    header: ROOM,
    tests: [js('seven nights get ten percent off', ['BKG-1'], "expect(price(room, '2027-03-01', '2027-03-08')).toBe(63000);")],
  },
  'src/booking.js::cancellationFee': {
    header: ROOM,
    tests: [
      js('cancelling seven days ahead is free', ['BKG-2'], "expect(cancellationFee(room, { checkIn: '2027-03-08' }, '2027-03-01')).toBe(0);"),
      js('cancelling six days ahead costs one night', ['BKG-2'], "expect(cancellationFee(room, { checkIn: '2027-03-07' }, '2027-03-01')).toBe(10000);"),
    ],
  },
  'library/loans.py::due_date': {
    header: 'from datetime import date\n\nfrom library.loans import due_date',
    tests: [py('test_a_loan_lasts_21_days', ['LOAN-1'], 'assert due_date(date(2027, 3, 1)) == date(2027, 3, 22)')],
  },
  'library/loans.py::can_borrow': {
    header: 'from library.loans import can_borrow',
    tests: [py('test_no_sixth_book', ['LOAN-2'], 'assert can_borrow(5, 0) is False')],
  },
};

const MATCHES: Record<string, string[]> = {
  'src/cart.ts::subtotal': ['CHK-1'],
  'src/checkout.ts::shipping': ['CHK-4'],
  'src/booking.js::price': ['BKG-1'],
  'src/booking.js::cancellationFee': ['BKG-2'],
  'library/loans.py::due_date': ['LOAN-1'],
  'library/loans.py::can_borrow': ['LOAN-2'],
};

const BREAKS: Record<string, [string, string, string]> = {
  'CHK-1': ['src/cart.ts', 'sum += line.price * line.quantity;', 'sum += line.price + line.quantity;'],
  'BKG-2': ['src/booking.js', '>= 7 ? 0 : room.rate', '> 7 ? 0 : room.rate'],
  'LOAN-1': ['library/loans.py', 'borrowed + timedelta(days=LOAN_DAYS)', 'borrowed + timedelta(days=LOAN_DAYS + 1)'],
};

function model(): { transport: Transport; asked: string[] } {
  const asked: string[] = [];
  const reply = (object: unknown) => ({ text: JSON.stringify(object), object, usage: { inputTokens: 500, outputTokens: 200 }, finishReason: 'stop' as const });
  return {
    asked,
    transport: {
      async send(request) {
        if (request.system === MATCH_SYSTEM) {
          const labels = [...request.prompt.matchAll(/^Function (\S+):$/gm)].map((m) => m[1]!);
          return reply({ functions: labels.map((name) => ({ name, rules: MATCHES[name] ?? [] })) });
        }
        if (request.system === TESTS_SYSTEM) {
          const label = /Function (\S+):/.exec(request.prompt)![1]!;
          asked.push(label);
          return reply(TESTS[label] ?? { header: '', tests: [] });
        }
        if (request.system === FAILURE_SYSTEM) return reply({ agrees: true, reason: 'The test expects what the rule says.' });
        if (request.system === BREAK_SYSTEM) {
          const [file, find, replace] = BREAKS[/Rule (\S+):/.exec(request.prompt)![1]!]!;
          return reply({ possible: true, reason: '', file, find, replace, description: 'Changed the code the rule is about.' });
        }
        throw new Error('unexpected request');
      },
    },
  };
}

const identity = { provider: 'anthropic', model: 'claude-haiku-5-5' };
const recording = join(import.meta.dirname, 'recordings', 'samples.json');

/** The checks, to be put inside a `describe`. */
export function sampleFlow(isolation: 'none' | 'container'): void {
  let repository: string;
  let service: ModelService;
  let settings: Settings;
  let first: UnitResult;
  const fake = model();

  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repository, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { stdio: 'pipe' });

  const run = async (paths: string[], changed?: ReturnType<typeof changedSince>) => {
    const runner = await createRunner(repository, settings);
    return proposeTests({ repository, settings, service, runner, paths, changed, env: {}, now: () => new Date('2026-12-07T10:00:00Z') });
  };

  beforeAll(async () => {
    for (const name of isolation === 'none' ? ['shop-ts', 'booking-js'] : []) {
      if (!existsSync(join(samples, name, 'node_modules'))) throw new Error(`Run "npm ci" in ${join(samples, name)} first.`);
    }
    // Kept for the whole file, so not made with the helper that clears up after each test.
    repository = mkdtempSync(join(tmpdir(), 'evidry-samples-'));
    cpSync(samples, repository, { recursive: true });
    for (const [file, text] of Object.entries({ ...FILES, '.gitignore': 'node_modules/\n__pycache__/\n' })) {
      mkdirSync(dirname(join(repository, file)), { recursive: true });
      writeFileSync(join(repository, file), text);
    }
    settings = parseSettings(
      `${readFileSync(join(samples, 'evidry.yaml'), 'utf8')}model: { provider: anthropic, name: claude-haiku-5-5 }\nisolation: ${isolation}\nrepeat_runs: 2\nplanted_bugs_per_function: 4\n`,
    );
    // Each sample has one deliberately flaky test. With so few repeats it passes for sound now and
    // then, and can then take the credit for a planted bug; leave them out of these copies.
    for (const [file, test] of [
      ['shop-ts/test/checkout.test.ts', /\n {2}it\('gives an even order reference'[\s\S]*?\n {2}\}\);\n/],
      ['booking-js/test/booking.test.js', /\n {2}it\('gives an even queue position'[\s\S]*?\n {2}\}\);\n/],
      ['library-py/tests/test_loans.py', /def test_queue_number_is_even\(\):\r?\n.*\r?\n/],
    ] as const) {
      const path = join(repository, file);
      const text = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
      expect(text).toMatch(test);
      writeFileSync(path, text.replace(test, '\n'));
    }
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'start');
    const recorder = process.env.EVIDRY_RECORD_UNIT ? recordTransport(recording, identity, fake.transport) : undefined;
    service = new ModelService({
      repository, settings, env: {}, yesSend: true,
      ...(recorder ? { transport: () => recorder } : { recordings: { file: recording, mode: 'replay' as const } }),
    });
    first = await run(['.']);
  }, 900_000);

  afterAll(() => {
    if (repository) rmSync(repository, { recursive: true, force: true, maxRetries: 5 });
  });

  const of = (project: string) => first.projects.find((p) => p.project === project)!;

  it.each([
    // The shop's own tests already catch every bug planted in what is tested, so its new test is
    // kept for the rule; the others also catch bugs that nothing else does.
    ['shop-ts', 'CHK-1', 'CHK-4', 'test/cart.evidry.test.ts', /^is the first test for approved rule CHK-1$/],
    ['booking-js', 'BKG-2', 'BKG-1', 'test/booking.evidry.test.js', /catches a planted bug/],
    ['library-py', 'LOAN-1', 'LOAN-2', 'tests/test_loans_evidry.py', /catches a planted bug/],
  ])('%s: keeps tests, confirms the rule the code obeys and holds the one it breaks', (project, obeyed, broken, file, reason) => {
    const outcome = of(project);
    expect(outcome.notes).toEqual([]);
    expect(outcome.confirmed.map((c) => c.rule)).toEqual([obeyed]);
    expect(outcome.held.map((h) => [h.rules[0], h.kind])).toEqual([[broken, 'suspected bug']]);
    expect(outcome.files).toEqual([`${project}/${file}`]);
    expect(existsSync(join(repository, project, file))).toBe(true);
    expect(outcome.kept[0]!.reason).toMatch(reason);
    // The baseline's already failing test is left out, not accused.
    expect(outcome.baseline.failing.join()).toMatch(/label|formats an amount/);
  });

  it('diff works on the changed function of each project alone', async () => {
    git('add', '-A');
    git('commit', '-q', '-m', 'evidry');
    git('checkout', '-q', '-b', 'work');
    const edit = (file: string, from: string, to: string) => {
      const path = join(repository, file);
      const text = readFileSync(path, 'utf8');
      expect(text).toContain(from);
      writeFileSync(path, text.replace(from, to));
    };
    edit('shop-ts/src/cart.ts', 'sum += line.price * line.quantity;', 'sum += line.quantity * line.price;');
    edit('booking-js/src/booking.js', 'room.rate;\n', 'room.rate * 1;\n');
    edit('library-py/library/loans.py', 'return borrowed + timedelta(days=LOAN_DAYS)', 'return borrowed + timedelta(LOAN_DAYS)');
    BREAKS['LOAN-1'] = ['library/loans.py', 'borrowed + timedelta(LOAN_DAYS)', 'borrowed + timedelta(LOAN_DAYS + 1)'];
    BREAKS['CHK-1'] = ['src/cart.ts', 'sum += line.quantity * line.price;', 'sum += line.quantity + line.price;'];
    BREAKS['BKG-2'] = ['src/booking.js', '>= 7 ? 0', '> 7 ? 0'];

    const changed = changedSince(repository, 'main');
    const result = await run([...changed.keys()], changed);
    // Only the three changed functions: for each one a set of tests and one rule break. Their rules
    // are known from the tests that carry them, so nothing is asked of the model to match them.
    expect(result.calls).toBe(6);
    // Each rule whose code changed is confirmed again.
    expect(result.projects.flatMap((p) => p.confirmed.map((c) => c.rule)).sort()).toEqual(['BKG-2', 'CHK-1', 'LOAN-1']);
    expect(result.projects.flatMap((p) => p.unconfirmed)).toEqual([]);
  }, 900_000);
}
