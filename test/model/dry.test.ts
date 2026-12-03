import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { dryRun, formatDryRun } from '../../src/model/dry.js';
import { ModelConfigError } from '../../src/model/types.js';
import { parseSettings } from '../../src/settings.js';
import { folder } from '../runner/helpers.js';
import { fakeKey, settingsWith } from './helpers.js';

const repo = (files: Record<string, string>) => {
  const root = folder(files);
  execFileSync('git', ['init', '-q'], { cwd: root });
  return root;
};

describe('a dry run', () => {
  const files = {
    '.gitignore': 'build/\n',
    'src/cart.ts': 'export const total = 1;\n'.repeat(100),
    'src/.env': 'S=1',
    'build/out.js': 'x',
  };

  it('lists what would be sent and what would not, with a cost, and sends nothing', () => {
    const root = repo(files);
    const report = dryRun({ repository: root, settings: settingsWith(), files: ['src/cart.ts', 'src/.env', 'build/out.js'], env: {}, now: new Date('2026-12-03') });
    expect(report).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-5-5', host: 'api.anthropic.com' });
    expect(report.files.map((f) => f.path)).toEqual(['src/cart.ts']);
    expect(report.leftOut.map((l) => l.path).sort()).toEqual(['build/out.js', 'src/.env']);
    expect(report.inputTokens).toBe(800 + 1000);
    expect(report.costUsd).toBeCloseTo((1800 * 0.5 + 2000 * 2.5) / 1_000_000, 10);
    expect(report.notes[0]).toMatch(/Nothing was sent/);
  });

  it('needs no key and no permission', () => {
    const root = repo(files);
    expect(() => dryRun({ repository: root, settings: settingsWith(), files: ['src/cart.ts'], env: {} })).not.toThrow();
  });

  it('formats a report a person can read', () => {
    const root = repo(files);
    const text = formatDryRun(dryRun({ repository: root, settings: settingsWith(), files: ['src/cart.ts', 'src/.env'], env: {}, now: new Date('2026-12-03') }));
    expect(text).toContain('Would send to anthropic (api.anthropic.com), model claude-haiku-5-5:');
    expect(text).toContain('  src/cart.ts  ~800 tokens');
    expect(text).toContain('Left out:\n  src/.env is excluded');
    expect(text).toMatch(/roughly \$0\.\d+/);
    expect(text).toContain('cannot be shown exactly');
  });

  it('says how many secrets would be replaced', () => {
    const root = repo({ 'a.ts': `const k = "${fakeKey('sk-ant-api03-', 50)}";\n` });
    const report = dryRun({ repository: root, settings: settingsWith(), files: ['a.ts'], env: {} });
    expect(report.notes.join('\n')).toMatch(/1 secret\(s\) in these files would be replaced/);
  });

  it('says when a model has no known price, and when the built-in prices are old', () => {
    const root = repo(files);
    const local = parseSettings(
      'projects:\n  - { path: ., language: python, test_runner: pytest }\nmodel: { provider: openai-compatible, name: my-local, base_url: "http://127.0.0.1:1/v1" }\n',
    );
    const unpriced = dryRun({ repository: root, settings: local, files: ['src/cart.ts'], env: {} });
    expect(unpriced.costUsd).toBeUndefined();
    expect(unpriced.notes.join('\n')).toMatch(/No price is known for my-local/);
    expect(formatDryRun(unpriced)).toContain('price unknown');
    const old = dryRun({ repository: root, settings: settingsWith(), files: ['src/cart.ts'], env: {}, now: new Date('2028-06-01') });
    expect(old.notes.join('\n')).toMatch(/last checked on 2026-12-02/);
  });

  it('says so when there is no model in the settings', () => {
    const root = repo(files);
    const none = parseSettings('projects:\n  - { path: ., language: python, test_runner: pytest }\n');
    expect(() => dryRun({ repository: root, settings: none, files: [] })).toThrow(ModelConfigError);
  });
});
