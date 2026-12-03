import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileProblem } from '../../src/files/index.js';
import {
  compare,
  emptyState,
  fingerprint,
  highestUsed,
  holdTest,
  listStates,
  loadAllState,
  loadState,
  parseState,
  printState,
  recordCase,
  recordCheck,
  recordConfirmation,
  recordIds,
  recordTest,
  releaseHeld,
  scanJson,
  staleCase,
  standing,
  statePath,
  UNLINKED,
  updateState,
} from '../../src/state/index.js';

const problems = (text: string) => parseState(text).problems;
const WORDING = 'A discount never makes the total negative.';
const CODE = { 'cart.total': 'function total() { return 1 }' };
const confirm = (state = emptyState(), wording = WORDING, code = CODE) =>
  recordConfirmation(state, { rule: 'CHK-1', wording, test: 'cart.test.ts::total', change: 'removed the cap', date: '2026-12-03', code });

describe('fingerprints', () => {
  it('ignore spacing and line endings', () => {
    const a = 'A discount\r\n  never makes\tthe total negative.\n';
    expect(fingerprint(a)).toBe(fingerprint(WORDING));
    expect(fingerprint(`\uFEFF${WORDING}`)).toBe(fingerprint(WORDING));
  });

  it('count a typo fix as a change', () => {
    expect(fingerprint('A discount never makes the total negitive.')).not.toBe(fingerprint(WORDING));
  });

  it('tell added, changed, removed and unchanged apart', () => {
    const remembered = { a: fingerprint('one'), b: fingerprint('two'), c: fingerprint('three') };
    expect(compare(remembered, { a: ' one ', b: 'TWO', d: 'four' })).toEqual({
      added: ['d'],
      changed: ['b'],
      removed: ['c'],
      unchanged: ['a'],
    });
  });

  it('handle names that are inherited object keys', () => {
    expect(compare({}, { constructor: 'x' }).added).toEqual(['constructor']);
  });
});

describe('the state file', () => {
  it('round trips and prints the same way every time', () => {
    let state = confirm();
    state = recordCase(state, 'CASE-3', 'steps', { 'CHK-1': WORDING });
    state = recordTest(state, 'a::b', 'code', ['CHK-1', 'CHK-1']);
    const text = printState(state);
    expect(parseState(text)).toEqual({ state, problems: [] });
    expect(printState(parseState(text).state)).toBe(text);
    expect(text.endsWith('\n')).toBe(true);
  });

  it('reads a BOM and CRLF line endings', () => {
    const text = printState(confirm()).replaceAll('\n', '\r\n');
    expect(problems(`\uFEFF${text}`)).toEqual([]);
  });

  it.each([
    ['text that is not JSON', 'nope', /not valid JSON/],
    ['an empty file', '', /not valid JSON/],
    ['text after the JSON', `${printState(emptyState())}x`, /after the end/],
    ['a newer format', '{"version": 2}', /newer Evidry \(format 2\)/],
    ['no version', '{}', /version/],
    ['an unknown setting', printState(emptyState()).replace('"held"', '"extra": 1,\n  "held"'), /unknown extra/],
    ['a bad fingerprint', printState(recordTest(emptyState(), 't', 'x', [])).replace(/[0-9a-f]{20}/, 'zz'), /fingerprint/],
    ['a negative highest ID', '{"version":1,"highest":{"CHK":-1},"rules":{},"cases":{},"tests":{},"held":{}}', /highest/],
  ])('stops on %s', (_name, text, message) => {
    expect(problems(text).join('\n')).toMatch(message);
  });

  it('stops on merge conflict markers and names the lines', () => {
    const text = `{\n<<<<<<< HEAD\n  "a": 1\n=======\n  "a": 2\n>>>>>>> other\n}\n`;
    const found = problems(text);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/merge conflict markers at lines 2, 4, 6/);
  });

  it('stops on a key written twice, which JSON.parse would take without a word', () => {
    const base = printState(confirm());
    const doubled = base.replace('"rules": {', '"rules": {\n    "CHK-1": {"confirmations": [], "checks": []},');
    expect(JSON.parse(doubled)).toBeTruthy();
    expect(problems(doubled)).toEqual(['rules.CHK-1 is written twice']);
  });

  it('finds duplicate keys at any depth, and none in arrays of objects', () => {
    expect(scanJson('{"a":{"b":1,"b":2},"c":[{"d":1},{"d":2}]}').duplicates).toEqual(['a.b']);
  });

  it('keeps a key called __proto__ as an ordinary key', () => {
    const { value } = scanJson('{"__proto__": {"x": 1}}');
    expect(Object.keys(value as object)).toEqual(['__proto__']);
    expect(({} as { x?: number }).x).toBeUndefined();
  });
});

describe('what a rule stands on', () => {
  it('is confirmed while the wording holds, and remembers the breaking change', () => {
    const state = confirm();
    expect(standing(state, 'CHK-1', WORDING, CODE)).toMatchObject({ confirmed: true, stale: false, codeChanged: [] });
    expect(state.rules['CHK-1']!.confirmations[0]).toMatchObject({ change: 'removed the cap' });
  });

  it('is not changed by spacing in the wording', () => {
    expect(standing(confirm(), 'CHK-1', `  ${WORDING.replace(/ /g, '   ')}\r\n`, CODE).confirmed).toBe(true);
  });

  it('is stale, and no longer confirmed, when the wording changes', () => {
    expect(standing(confirm(), 'CHK-1', `${WORDING} Unless refunded.`, CODE)).toMatchObject({
      confirmed: false,
      checked: false,
      stale: true,
    });
  });

  it('stays confirmed but is flagged when the code behind it changes', () => {
    const changed = { 'cart.total': 'function total() { return 2 }' };
    expect(standing(confirm(), 'CHK-1', WORDING, changed)).toMatchObject({ confirmed: true, codeChanged: ['cart.total'] });
  });

  it('flags code that was removed', () => {
    expect(standing(confirm(), 'CHK-1', WORDING, {}).codeChanged).toEqual(['cart.total']);
  });

  it('is cleared again when a later confirmation sees the new code', () => {
    const changed = { 'cart.total': 'function total() { return 2 }' };
    const again = confirm(confirm(), WORDING, changed);
    expect(again.rules['CHK-1']!.confirmations).toHaveLength(1);
    expect(standing(again, 'CHK-1', WORDING, changed).codeChanged).toEqual([]);
  });

  it('keeps a person-checked rule checked, with the same flag for changed code', () => {
    const state = recordCheck(emptyState(), { rule: 'CHK-2', wording: 'w', name: 'Sam', date: '2026-12-01', code: CODE });
    expect(standing(state, 'CHK-2', 'w', CODE)).toMatchObject({ checked: true, confirmed: false, codeChanged: [] });
    expect(standing(state, 'CHK-2', 'w', { 'cart.total': 'x' }).codeChanged).toEqual(['cart.total']);
  });

  it('drops marks made on older wording when new ones are recorded', () => {
    const second = confirm(confirm(), 'New wording.');
    expect(second.rules['CHK-1']!.confirmations.map((c) => c.wording)).toEqual([fingerprint('New wording.')]);
  });

  it('treats a Checked line the state has not seen as checked, and says it is new', () => {
    const line = { name: 'Ana', date: '2026-12-02' };
    const result = standing(emptyState(), 'CHK-9', 'w', {}, [line]);
    expect(result).toMatchObject({ checked: true, unrecordedChecks: [line] });
    const state = recordCheck(emptyState(), { rule: 'CHK-9', wording: 'w', ...line, code: {} });
    expect(standing(state, 'CHK-9', 'w', {}, [line]).unrecordedChecks).toEqual([]);
  });

  it('knows nothing about a rule it never saw', () => {
    expect(standing(emptyState(), 'constructor', 'w', {})).toMatchObject({ confirmed: false, checked: false, stale: false });
  });

  it('marks a case stale when a rule it was written against is reworded or gone', () => {
    const state = recordCase(emptyState(), 'CASE-1', 'steps', { 'CHK-1': WORDING });
    expect(staleCase(state, 'CASE-1', { 'CHK-1': `  ${WORDING}\n` })).toBe(false);
    expect(staleCase(state, 'CASE-1', { 'CHK-1': 'Different.' })).toBe(true);
    expect(staleCase(state, 'CASE-1', {})).toBe(true);
    expect(staleCase(state, 'CASE-2', {})).toBe(false);
  });

  it('never changes the state it was given', () => {
    const state = confirm();
    const before = printState(state);
    recordCheck(state, { rule: 'CHK-1', wording: 'x', name: 'a', date: '2026-01-01', code: {} });
    recordCase(state, 'CASE-9', 'x', {});
    holdTest(state, 't', 'x', 'why', '2026-01-01');
    recordIds(state, ['CHK-50']);
    expect(printState(state)).toBe(before);
  });
});

describe('held tests and IDs', () => {
  it('remembers a rejected held test and lets it go', () => {
    const held = holdTest(emptyState(), 'a::b', 'code', 'asserts the bug', '2026-12-03');
    expect(held.held['a::b']).toMatchObject({ reason: 'asserts the bug', fingerprint: fingerprint('code') });
    expect(releaseHeld(held, 'a::b').held).toEqual({});
  });

  it('remembers the highest ID of each prefix and never lowers it', () => {
    let state = recordIds(emptyState(), ['CHK-4', 'CHK-12', 'API-3', 'not an id']);
    state = recordIds(state, ['CHK-2']);
    expect(state.highest).toEqual({ CHK: 12, API: 3 });
  });

  it('remembers case IDs when a case is recorded', () => {
    expect(recordCase(emptyState(), 'CASE-7', 'x', {}).highest).toEqual({ CASE: 7 });
  });

  it('takes the highest over every state file', () => {
    expect(highestUsed([recordIds(emptyState(), ['CHK-3']), recordIds(emptyState(), ['CHK-8', 'CASE-1'])])).toEqual({
      CHK: 8,
      CASE: 1,
    });
  });
});

describe('state files in a repository', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'evidry-state-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const write = (feature: string, text: string) => {
    mkdirSync(join(root, 'evidry', 'state'), { recursive: true });
    writeFileSync(statePath(root, feature), text);
  };

  it('starts empty, and writes only when something changed', () => {
    expect(loadState(root, 'cart')).toEqual(emptyState());
    updateState(root, 'cart', (state) => recordIds(state, ['CHK-1']));
    expect(loadState(root, 'cart').highest).toEqual({ CHK: 1 });
    const path = statePath(root, 'cart');
    const before = readFileSync(path, 'utf8');
    writeFileSync(path, before.replace('\n', '\r\n'));
    updateState(root, 'cart', (state) => state);
    expect(readFileSync(path, 'utf8')).toContain('\r\n');
  });

  it('reads the file again for each change, so an edit made meanwhile is kept', () => {
    updateState(root, 'cart', (state) => recordIds(state, ['CHK-1']));
    write('cart', printState(recordIds(emptyState(), ['CHK-9'])));
    updateState(root, 'cart', (state) => recordIds(state, ['CHK-2']));
    expect(loadState(root, 'cart').highest.CHK).toBe(9);
  });

  it('keeps tests with no rule in _unlinked, and refuses odd feature names', () => {
    updateState(root, UNLINKED, (state) => recordTest(state, 'a::b', 'x', []));
    expect(listStates(root)).toEqual(['_unlinked']);
    expect(() => statePath(root, '../x')).toThrow(/feature name/);
    expect(() => statePath(root, '_other')).toThrow(/feature name/);
  });

  it('stops on a damaged file and names it', () => {
    write('cart', '{"version": 1,');
    expect(() => loadState(root, 'cart')).toThrow(FileProblem);
    expect(() => loadState(root, 'cart')).toThrow(/cart\.json[\s\S]*not valid JSON/);
    expect(() => updateState(root, 'cart', (state) => state)).toThrow(FileProblem);
  });

  it('stops when two features remember the same rule, case or test', () => {
    write('cart', printState(confirm()));
    write('pricing', printState(confirm()));
    expect(() => loadAllState(root)).toThrow(/CHK-1 is remembered in both state\/cart\.json and state\/pricing\.json/);
  });

  it('loads every feature with the highest IDs over all', () => {
    write('cart', printState(recordIds(emptyState(), ['CHK-4', 'CASE-2'])));
    write('pricing', printState(recordIds(emptyState(), ['CHK-6'])));
    const all = loadAllState(root);
    expect(Object.keys(all.byFeature)).toEqual(['cart', 'pricing']);
    expect(all.highest).toEqual({ CHK: 6, CASE: 2 });
  });
});

const git = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!git)('a merge between two branches', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'evidry-merge-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const run = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const save = (change: (state: ReturnType<typeof emptyState>) => ReturnType<typeof emptyState>) =>
    updateState(root, 'cart', change);
  const commit = (message: string) => {
    run('add', '-A');
    run('commit', '-q', '-m', message);
  };

  function branches() {
    run('init', '-q', '-b', 'main');
    save((state) => recordTest(confirm(state), 'a::one', 'one', ['CHK-1']));
    commit('base');
    return run('branch', '--show-current').trim();
  }

  it('merges cleanly when each side remembered something different', () => {
    branches();
    run('checkout', '-q', '-b', 'ana');
    save((state) => recordTest(state, 'a::two', 'two', ['CHK-1']));
    commit('ana');
    run('checkout', '-q', 'main');
    save((state) => recordCase(state, 'CASE-1', 'steps', { 'CHK-1': WORDING }));
    commit('main');
    run('merge', '-q', '--no-edit', 'ana');
    const merged = loadState(root, 'cart');
    expect(Object.keys(merged.tests).sort()).toEqual(['a::one', 'a::two']);
    expect(Object.keys(merged.cases)).toEqual(['CASE-1']);
  });

  it('stops, and changes nothing, when both sides changed the same entry', () => {
    branches();
    run('checkout', '-q', '-b', 'ana');
    save((state) => recordTest(state, 'a::one', 'one, written by ana', ['CHK-1']));
    commit('ana');
    run('checkout', '-q', 'main');
    save((state) => recordTest(state, 'a::one', 'one, written on main', ['CHK-1']));
    commit('main');
    expect(() => run('merge', '-q', '--no-edit', 'ana')).toThrow();

    const path = statePath(root, 'cart');
    const conflicted = readFileSync(path, 'utf8');
    expect(conflicted).toContain('<<<<<<<');
    expect(() => loadState(root, 'cart')).toThrow(/merge conflict markers/);
    expect(() => updateState(root, 'cart', (state) => recordIds(state, ['CHK-5']))).toThrow(FileProblem);
    expect(readFileSync(path, 'utf8')).toBe(conflicted);

    // The person resolves it by keeping one side; Evidry then goes on.
    run('checkout', '--theirs', '--', 'evidry/state/cart.json');
    expect(loadState(root, 'cart').tests['a::one']!.fingerprint).toBe(fingerprint('one, written by ana'));
  });
});
