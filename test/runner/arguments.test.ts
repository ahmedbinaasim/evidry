import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createRunner } from '../../src/runner/index.js';
import { findExecutable, isBatchFile, quoteArgument, quoteArguments } from '../../src/runner/windows.js';
import { folder, settings } from './helpers.js';

// What a program should receive, however awkward the text: spaces, quotes, backslashes, nothing.
const AWKWARD = [
  'plain',
  'a b',
  '',
  'say "hi"',
  'back\\',
  'back\\ slash',
  'two\\\\',
  'q"uote\\"x',
  'ends with space ',
  '\ttab',
  'ünï cödé ✓',
  '--flag=x y',
  '%PATH% $HOME `ls` ; | & > <',
  '*',
  "it's",
];

describe('quoting arguments for Windows', () => {
  it.each([
    ['plain', 'plain'],
    ['', '""'],
    ['a b', '"a b"'],
    ['say "hi"', '"say \\"hi\\""'],
    ['back\\', 'back\\'],
    ['back\\ slash', '"back\\ slash"'],
    ['two\\\\ ', '"two\\\\ "'],
    ['end\\ ', '"end\\ "'],
    ['a"b\\', '"a\\"b\\\\"'],
  ])('writes %j as %j', (argument, quoted) => {
    expect(quoteArgument(argument)).toBe(quoted);
  });

  it('joins arguments with spaces', () => {
    expect(quoteArguments(['a', 'b c', ''])).toBe('a "b c" ""');
  });
});

describe('arguments reach a program unchanged', () => {
  const open: { dispose(): void }[] = [];
  afterAll(() => open.forEach((copy) => copy.dispose()));

  it('whatever they hold, on every system', async () => {
    const runner = await createRunner(folder(), settings('isolation: none\n'));
    const copy = runner.copy();
    open.push(copy);
    writeFileSync(join(copy.dir, 'echo.cjs'), 'console.log(JSON.stringify(process.argv.slice(2)))');
    const result = await runner.run(copy, { command: process.execPath, args: ['echo.cjs', ...AWKWARD] });
    expect(JSON.parse(result.stdout)).toEqual(AWKWARD);
    expect(result.code).toBe(0);
  });
});

describe('finding the program to start on Windows', () => {
  const windows = process.platform === 'win32';

  it.runIf(windows)('looks in the folders of PATH, with the usual endings', () => {
    const bin = folder({ 'tool.exe': '', 'other.cmd': '', 'README.txt': '' });
    const env = { PATH: bin, PATHEXT: '.COM;.EXE;.CMD' };
    // Windows ignores the case of file names, and PATHEXT writes the endings in capitals.
    const found = (name: string) => findExecutable(name, env)?.toLowerCase();
    expect(found('tool')).toBe(join(bin, 'tool.exe').toLowerCase());
    expect(found('tool.exe')).toBe(join(bin, 'tool.exe').toLowerCase());
    expect(found('other')).toBe(join(bin, 'other.cmd').toLowerCase());
    expect(findExecutable('README', env)).toBeUndefined();
    expect(findExecutable('missing', env)).toBeUndefined();
    expect(isBatchFile(join(bin, 'other.cmd'))).toBe(true);
    expect(isBatchFile(join(bin, 'tool.exe'))).toBe(false);
  });

  it.runIf(windows)('never takes a program from the folder the tests run in', async () => {
    // A project that holds a program called like a common tool must not get it run.
    const runner = await createRunner(folder({ 'evidrytool.exe': 'not a program' }), settings('isolation: none\n'));
    const copy = runner.copy();
    open.push(copy);
    const result = await runner.run(copy, { command: 'evidrytool', args: [] });
    expect(result.code).toBe(127);
    expect(result.stderr).toMatch(/was not found/);
  });

  it.runIf(windows)('refuses a batch file and says what to do instead', async () => {
    const runner = await createRunner(folder({ 'run.cmd': '@echo off' }), settings('isolation: none\n'));
    const copy = runner.copy();
    open.push(copy);
    const result = await runner.run(copy, { command: join(copy.dir, 'run.cmd'), args: [] });
    expect(result.code).toBe(127);
    expect(result.stderr).toMatch(/run node with its script/);
  });

  const open: { dispose(): void }[] = [];
  afterAll(() => open.forEach((copy) => copy.dispose()));
});
