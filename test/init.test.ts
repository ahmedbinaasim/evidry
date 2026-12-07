// `evidry init`: the settings it writes for each sample and for all of them together, and when it
// writes nothing.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type Context, run } from '../src/cli.js';
import { loadSettings } from '../src/settings.js';
import { samples } from './qa/standin.js';
import { folder } from './runner/helpers.js';

async function init(cwd: string, env: Context['env'] = {}, args: string[] = []) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(['init', ...args], { out: (t) => out.push(t), err: (t) => err.push(t) }, { cwd, env });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** A copy of a sample, or of all of them, without any settings file. */
function copy(name: string) {
  const root = folder({});
  cpSync(join(samples, 'repo', name), root, { recursive: true, filter: (path) => !/node_modules|evidry\.yaml$/.test(path) });
  return root;
}

describe('evidry init', () => {
  it.each(['shop-ts', 'booking-js', 'library-py', '.'])('writes the settings the sample "%s" has', async (name) => {
    const root = copy(name);
    const result = await init(root);
    expect(result.err).toBe('');
    expect(result.code).toBe(0);
    const expected = loadSettings(join(samples, 'repo', name));
    const sorted = (list: typeof expected.projects) => [...list].sort((a, b) => a.path.localeCompare(b.path));
    expect(loadSettings(root).projects).toEqual(sorted(expected.projects));
    // Only the one file is written.
    expect(existsSync(join(root, 'evidry'))).toBe(false);
  });

  it('names the model whose key is set, and never writes the key', async () => {
    const root = copy('shop-ts');
    const result = await init(root, { OPENAI_API_KEY: 'sk-secret-1', GEMINI_API_KEY: 'secret-2' });
    expect(loadSettings(root).model).toEqual({ provider: 'openai', name: expect.any(String) });
    const text = readFileSync(join(root, 'evidry.yaml'), 'utf8');
    expect(text).toContain('GEMINI_API_KEY is set too');
    expect(`${text}${result.out}`).not.toMatch(/sk-secret-1|secret-2/);
  });

  it('leaves the model out when no key is set, in a form that works once uncommented', async () => {
    const root = copy('library-py');
    await init(root);
    expect(loadSettings(root).model).toBeUndefined();
    const path = join(root, 'evidry.yaml');
    writeFileSync(path, readFileSync(path, 'utf8').replace(/^# (model:| {2}provider:| {2}name:)/gm, '$1'));
    expect(loadSettings(root).model).toEqual({ provider: 'anthropic', name: expect.any(String) });
  });

  it('writes at the top of the Git repository, and not over a file that is there', async () => {
    const root = copy('.');
    execFileSync('git', ['-C', root, 'init', '-q']);
    expect((await init(join(root, 'booking-js'))).code).toBe(0);
    expect(loadSettings(root).projects).toHaveLength(3);
    const before = readFileSync(join(root, 'evidry.yaml'), 'utf8');
    const again = await init(join(root, 'booking-js'));
    expect(again).toMatchObject({ code: 2, err: expect.stringContaining('already there') });
    expect(readFileSync(join(root, 'evidry.yaml'), 'utf8')).toBe(before);
  });

  it('writes nothing when it finds no project, passing over a manifest it cannot read', async () => {
    const root = folder({ 'package.json': '{ broken', 'notes.txt': 'x' });
    expect(await init(root)).toMatchObject({ code: 2, err: expect.stringContaining('No project was found') });
    expect(existsSync(join(root, 'evidry.yaml'))).toBe(false);
    rmSync(join(root, 'notes.txt'));
    expect((await init(root, {}, ['here'])).code).toBe(2);
  });
});
