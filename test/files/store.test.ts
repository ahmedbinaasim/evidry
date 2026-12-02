import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CASE_PREFIX, formatId, highestByPrefix, isId, nextId, nextIds, parseId } from '../../src/files/ids.js';
import { checkFeature, featurePath, listFeatures } from '../../src/files/layout.js';
import { addRule, findRule, setStatus } from '../../src/files/rules.js';
import { addCase } from '../../src/files/cases.js';
import { FileProblem, loadAll, loadRules, updateCases, updateRules } from '../../src/files/store.js';
import { folder } from '../runner/helpers.js';

const rule = (id: string) => ({ id, title: `Rule ${id}`, wording: `Wording of ${id}.` });

describe('IDs', () => {
  it('reads and writes IDs', () => {
    expect(parseId('CHK-12')).toEqual({ prefix: 'CHK', number: 12 });
    expect(formatId('CHK', 13)).toBe('CHK-13');
    for (const bad of ['chk-1', 'CHK1', 'CHK-', '-1', 'CHK-1a', '1-1', '']) expect(isId(bad), bad).toBe(false);
  });

  it('gives the next number above every ID that was used', () => {
    expect(nextId('CHK', ['CHK-1', 'CHK-7', 'OTHER-20'])).toBe('CHK-8');
    expect(nextId('CHK', [])).toBe('CHK-1');
    expect(nextId('NEW', ['CHK-3'])).toBe('NEW-1');
  });

  it('never gives out a number again that was used, even if its rule was deleted', () => {
    expect(nextId('CHK', ['CHK-1'], 5)).toBe('CHK-6');
    expect(nextIds('CHK', 3, ['CHK-1'], 5)).toEqual(['CHK-6', 'CHK-7', 'CHK-8']);
    expect(nextId(CASE_PREFIX, ['CASE-9'])).toBe('CASE-10');
  });

  it('finds the highest number of each prefix', () => {
    expect(highestByPrefix(['CHK-1', 'CHK-9', 'ORD-3', 'nonsense'])).toEqual({ CHK: 9, ORD: 3 });
  });
});

describe('feature names', () => {
  it.each(['checkout', 'order-flow', 'a1'])('accepts %s', (name) => expect(checkFeature(name)).toBe(name));

  it.each(['', '../x', 'a/b', 'a\\b', 'a.b', 'Checkout', '-a', 'a b', 'x'.repeat(65), 'con.md', '..'])(
    'refuses %j, which could name another file',
    (name) => expect(() => checkFeature(name)).toThrow(/not a feature name/),
  );

  it('lists the features that have a file, in order, and ignores other files', () => {
    const root = folder({
      'evidry/rules/zeta.md': '', 'evidry/rules/alpha.md': '', 'evidry/rules/notes.txt': '',
      'evidry/rules/Bad Name.md': '', 'evidry/rules/.hidden.md': '',
    });
    expect(listFeatures(root, 'rules')).toEqual(['alpha', 'zeta']);
    expect(listFeatures(root, 'cases')).toEqual([]);
    expect(featurePath(root, 'rules', 'alpha')).toBe(join(root, 'evidry', 'rules', 'alpha.md'));
  });
});

describe('changing files on disk', () => {
  it('creates the file and its folders the first time', () => {
    const root = folder();
    updateRules(root, 'checkout', (file) => addRule(file, rule('CHK-1')));
    const text = readFileSync(join(root, 'evidry', 'rules', 'checkout.md'), 'utf8');
    expect(text).toBe('# checkout rules\n\n## CHK-1: Rule CHK-1\nStatus: proposed\n\nWording of CHK-1.\n');
  });

  it('keeps an edit a person made after Evidry last looked, because it reads again before it writes', () => {
    const root = folder();
    updateRules(root, 'checkout', (file) => addRule(file, rule('CHK-1')));
    const path = join(root, 'evidry', 'rules', 'checkout.md');
    // Evidry's model call is slow; meanwhile a person approves the rule by hand.
    const slow = loadRules(root, 'checkout');
    writeFileSync(path, readFileSync(path, 'utf8').replace('Status: proposed', 'Status: approved'));
    expect(findRule(slow, 'CHK-1')!.status).toBe('proposed');
    updateRules(root, 'checkout', (file) => addRule(file, rule('CHK-2')));
    const after = loadRules(root, 'checkout');
    expect(after.rules.map((r) => [r.id, r.status])).toEqual([['CHK-1', 'approved'], ['CHK-2', 'proposed']]);
  });

  it('does not touch a file when nothing changes', () => {
    const root = folder({ 'evidry/rules/a.md': '## A-1: R\nStatus: approved\n\nw\n' });
    const path = join(root, 'evidry', 'rules', 'a.md');
    const before = readFileSync(path, 'utf8');
    updateRules(root, 'a', (file) => setStatus(file, 'A-1', 'approved'));
    expect(readFileSync(path, 'utf8')).toBe(before);
  });

  it('leaves no temporary file behind', () => {
    const root = folder();
    updateRules(root, 'checkout', (file) => addRule(file, rule('CHK-1')));
    updateRules(root, 'checkout', (file) => addRule(file, rule('CHK-2')));
    expect(readdirSync(join(root, 'evidry', 'rules'))).toEqual(['checkout.md']);
  });

  it('writes nothing if the change fails', () => {
    const root = folder({ 'evidry/rules/a.md': '## A-1: R\nStatus: approved\n\nw\n' });
    expect(() => updateRules(root, 'a', (file) => addRule(file, rule('A-1')))).toThrow(/already used/);
    expect(readFileSync(join(root, 'evidry', 'rules', 'a.md'), 'utf8')).toBe('## A-1: R\nStatus: approved\n\nw\n');
  });

  it('adds cases to a cases file', () => {
    const root = folder();
    const created = { title: 'T', rules: ['CHK-1'], type: 'normal' as const, preconditions: [], steps: ['Do.'], expected: 'Done.' };
    updateCases(root, 'checkout', (file) => addCase(file, { ...created, id: 'CASE-1' }));
    const file = updateCases(root, 'checkout', (f) => addCase(f, { ...created, id: 'CASE-2' }));
    expect(file.cases.map((c) => c.id)).toEqual(['CASE-1', 'CASE-2']);
    expect(existsSync(join(root, 'evidry', 'cases', 'checkout.md'))).toBe(true);
  });
});

describe('files that need the user', () => {
  it('stops, and changes nothing, when a file has merge conflict markers', () => {
    const text = '## A-1: R\nStatus: approved\n<<<<<<< HEAD\nw\n=======\nv\n>>>>>>> x\n';
    const root = folder({ 'evidry/rules/a.md': text });
    expect(() => updateRules(root, 'a', (file) => addRule(file, rule('A-2')))).toThrow(FileProblem);
    expect(() => loadRules(root, 'a')).toThrow(/conflict markers/);
    expect(readFileSync(join(root, 'evidry', 'rules', 'a.md'), 'utf8')).toBe(text);
  });

  it('stops for an ID used twice in a file, and does not renumber', () => {
    const text = '## A-1: R\nStatus: approved\n\nw\n\n## A-1: S\nStatus: approved\n\nv\n';
    const root = folder({ 'evidry/rules/a.md': text });
    expect(() => loadRules(root, 'a')).toThrow(/A-1 is used twice/);
  });

  it('stops for an ID used in two files, for rules and for cases', () => {
    const rules = folder({
      'evidry/rules/a.md': '## A-1: R\nStatus: approved\n\nw\n',
      'evidry/rules/b.md': '## A-1: S\nStatus: approved\n\nv\n',
    });
    expect(() => loadAll(rules)).toThrow(/A-1 is in both rules\/a\.md and rules\/b\.md/);
    const cases = folder({
      'evidry/cases/a.md': '## CASE-1: C\nStatus: proposed\n',
      'evidry/cases/b.md': '## CASE-1: D\nStatus: proposed\n',
    });
    expect(() => loadAll(cases)).toThrow(/CASE-1 is in both cases\/a\.md and cases\/b\.md/);
  });

  it('loads every file when all is well', () => {
    const root = folder({
      'evidry/rules/a.md': '## A-1: R\nStatus: approved\n\nw\n',
      'evidry/rules/b.md': '## B-1: S\nStatus: proposed\n\nv\n',
      'evidry/cases/a.md': '## CASE-1: C\nStatus: proposed\n',
    });
    mkdirSync(join(root, 'evidry', 'state'), { recursive: true });
    const all = loadAll(root);
    expect(Object.keys(all.rules)).toEqual(['a', 'b']);
    expect(Object.keys(all.cases)).toEqual(['a']);
  });
});
