import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadSettings, parseSettings, SettingsError } from '../src/settings.js';

const MINIMAL = `
projects:
  - path: .
    language: typescript
    test_runner: vitest
`;

/** The problems reported for a file, or [] when it loads. */
function problems(text: string): string[] {
  try {
    parseSettings(text);
    return [];
  } catch (error) {
    if (error instanceof SettingsError) return error.problems;
    throw error;
  }
}

describe('defaults', () => {
  it('fills in everything the spec gives a default for', () => {
    expect(parseSettings(MINIMAL)).toEqual({
      projects: [{ path: '.', language: 'typescript', test_runner: 'vitest' }],
      model: undefined,
      check_model: undefined,
      spend_limit_usd: 2,
      token_limit: undefined,
      prices: {},
      exclude: expect.arrayContaining(['.env', '*.pem', '*.key']),
      isolation: 'container',
      network: 'off',
      env: [],
      image: undefined,
      test_timeout_seconds: 60,
      memory_limit_mb: 2048,
      repeat_runs: 5,
      planted_bugs_per_function: 20,
      keep_logs: 20,
    });
  });

  it('uses model for check_model unless one is given', () => {
    const one = parseSettings(`${MINIMAL}model: { provider: anthropic, name: a }\n`);
    expect(one.check_model).toEqual({ provider: 'anthropic', name: 'a' });
    const two = parseSettings(
      `${MINIMAL}model: { provider: anthropic, name: a }\ncheck_model: { provider: openai, name: b }\n`,
    );
    expect(two.check_model).toEqual({ provider: 'openai', name: 'b' });
  });
});

describe('a full file', () => {
  it('keeps every value', () => {
    const settings = parseSettings(`
projects:
  - { path: web, language: javascript, test_runner: jest }
  - { path: api, language: python, test_runner: pytest }
model:
  provider: openai-compatible
  name: local-model
  base_url: http://127.0.0.1:11434/v1
spend_limit_usd: 0.5
token_limit: 100000
prices:
  local-model: { input_usd_per_million: 0, output_usd_per_million: 0 }
isolation: none
network: on
env: [DATABASE_URL]
image: my-image:1
test_timeout_seconds: 5
memory_limit_mb: 512
repeat_runs: 3
planted_bugs_per_function: 7
keep_logs: 0
`);
    expect(settings.projects).toHaveLength(2);
    expect(settings.model?.base_url).toBe('http://127.0.0.1:11434/v1');
    expect(settings).toMatchObject({
      spend_limit_usd: 0.5,
      token_limit: 100000,
      isolation: 'none',
      network: 'on',
      env: ['DATABASE_URL'],
      image: 'my-image:1',
      keep_logs: 0,
    });
  });

  it('names the variable that holds a model key, never the key', () => {
    const { model } = parseSettings(`${MINIMAL}model: { provider: anthropic, name: a, api_key_env: PROXY_KEY }\n`);
    expect(model?.api_key_env).toBe('PROXY_KEY');
  });

  it('adds to the excluded files instead of replacing the secret ones', () => {
    const { exclude } = parseSettings(`${MINIMAL}exclude: [private/**, .env]\n`);
    expect(exclude).toContain('private/**');
    expect(exclude).toContain('*.pem');
    expect(exclude.filter((pattern) => pattern === '.env')).toHaveLength(1);
  });

  it.each([
    ['true', 'on'],
    ['false', 'off'],
  ])('reads network: %s as %s', (written, read) => {
    expect(parseSettings(`${MINIMAL}network: ${written}\n`).network).toBe(read);
  });
});

describe('refusal', () => {
  it.each([
    ['at the top', 'spend_limit: 3', 'spend_limit'],
    ['in a model', 'model: { provider: openai, name: a, temperature: 1 }', 'model.temperature'],
    [
      'in a price',
      'prices: { a: { input_usd_per_million: 1, output_usd_per_million: 1, x: 1 } }',
      'prices.a.x',
    ],
  ])('names an unknown setting %s', (_where, line, name) => {
    expect(problems(`${MINIMAL}${line}\n`)).toEqual([`unknown setting: ${name}`]);
  });

  it('names an unknown setting in a project', () => {
    expect(problems(`${MINIMAL}    runner: vitest\n`)).toEqual([
      'unknown setting: projects.0.runner',
    ]);
  });

  it('reports every problem at once', () => {
    expect(problems(`${MINIMAL}isolation: docker\nrepeat_runs: 0\nfoo: 1\n`)).toHaveLength(3);
  });

  it.each([
    'spend_limit_usd: 0',
    'spend_limit_usd: "2"',
    'token_limit: 1.5',
    'test_timeout_seconds: -1',
    'memory_limit_mb: 0',
    'planted_bugs_per_function: 0',
    'keep_logs: -1',
    'isolation: off',
    'network: sometimes',
    'env: DATABASE_URL',
    'env: ["A=1"]',
    'exclude: [""]',
    'image: ""',
    'model: claude',
    'model: { provider: mistral, name: a }',
    'model: { provider: openai }',
    'model: { provider: openai-compatible, name: a }',
    'model: { provider: openai, name: a, base_url: not-a-url }',
    'model: { provider: openai, name: a, api_key_env: "MY KEY" }',
    'model: { provider: openai, name: a, api_key_env: "1KEY" }',
  ])('refuses %s', (line) => {
    const found = problems(`${MINIMAL}${line}\n`);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(line.split(':')[0]);
  });

  it.each([
    ['no projects', 'isolation: none'],
    ['an empty list of projects', 'projects: []'],
    ['an empty file', ''],
    ['a list', '- a'],
  ])('refuses %s', (_name, text) => {
    expect(problems(text)).not.toEqual([]);
  });

  it.each([
    ['{ path: ., language: python, test_runner: vitest }', 'test_runner'],
    ['{ path: ., language: typescript, test_runner: pytest }', 'test_runner'],
    ['{ path: ../other, language: python, test_runner: pytest }', 'path'],
    ['{ path: /etc, language: python, test_runner: pytest }', 'path'],
    ['{ path: "C:\\\\code", language: python, test_runner: pytest }', 'path'],
    ['{ path: ., language: ruby, test_runner: pytest }', 'language'],
  ])('refuses the project %s', (project, key) => {
    expect(problems(`projects:\n  - ${project}\n`).join()).toContain(`projects.0.${key}`);
  });

  it('refuses the same project twice', () => {
    const entry = '  - { path: web, language: javascript, test_runner: jest }\n';
    expect(problems(`projects:\n${entry}${entry}`).join()).toContain('projects.1');
  });

  it.each([
    ['broken YAML', 'projects: [', 'line 1'],
    ['a setting given twice', `${MINIMAL}keep_logs: 1\nkeep_logs: 2\n`, 'line'],
  ])('refuses %s and says where', (_name, text, where) => {
    expect(problems(text).join()).toContain(where);
  });
});

describe('loading from a repository', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'evidry-settings-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('reads evidry.yaml, with a BOM and CRLF line endings', () => {
    writeFileSync(join(root, 'evidry.yaml'), `\uFEFF${MINIMAL.replaceAll('\n', '\r\n')}`);
    expect(loadSettings(root).projects).toHaveLength(1);
  });

  it('points to init when there is no file', () => {
    expect(() => loadSettings(root)).toThrow(/evidry init/);
  });

  it('names the file in the message', () => {
    writeFileSync(join(root, 'evidry.yaml'), 'foo: 1\n');
    expect(() => loadSettings(root)).toThrow(/evidry\.yaml[\s\S]*unknown setting: foo/);
  });
});
