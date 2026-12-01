import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type ImagePlan, planImage } from '../../src/runner/image.js';
import { folder, settings } from './helpers.js';

const lock = (packages: Record<string, object> = {}) =>
  JSON.stringify({ lockfileVersion: 3, packages: { '': {}, ...packages } });

const mixed = () => ({
  'package.json': '{}',
  'package-lock.json': lock({ 'packages/web': {}, 'node_modules/dep': {} }),
  'packages/web/package.json': '{}',
  'api/uv.lock': 'lock',
  'api/pyproject.toml': '[project]',
  'api/.python-version': '3.13\n',
  'api/src/app.py': 'x = 1',
  'api/.env': 'SECRET',
});

const projects = `  - { path: packages/web, language: typescript, test_runner: vitest }
  - { path: ./api, language: python, test_runner: pytest }`;

const plans: ImagePlan[] = [];
afterEach(() => plans.splice(0).forEach((p) => rmSync(p.context, { recursive: true, force: true })));

function plan(files: Record<string, string>, list = projects) {
  const result = planImage(folder(files), settings('', list));
  plans.push(result);
  return result;
}

describe('the image plan', () => {
  it('installs from the lock files that cover the projects', () => {
    const result = plan(mixed());
    expect(result.dockerfile).toContain('RUN cd /work && npm ci');
    expect(result.dockerfile).toContain('uv sync --locked --all-groups --all-extras --python 3.13');
    expect(result.python).toEqual({ './api': '/opt/evidry/venv/api/bin/python' });
  });

  it('never takes a secret file into the build', () => {
    const { context } = plan(mixed());
    expect(existsSync(join(context, 'py_api/src/app.py'))).toBe(true);
    expect(existsSync(join(context, 'py_api/.env'))).toBe(false);
    expect(existsSync(join(context, 'npm0/packages/web/package.json'))).toBe(true);
  });

  it('keeps its name when source changes and gets a new one when a lock file does', () => {
    const first = plan(mixed()).tag;
    expect(plan({ ...mixed(), 'api/src/app.py': 'x = 2' }).tag).toBe(first);
    expect(plan({ ...mixed(), 'api/uv.lock': 'lock 2' }).tag).not.toBe(first);
  });

  it.each([
    ['a package with no lock file', { 'package.json': '{}' }, '.', 'javascript', /package-lock\.json/],
    ['a Python project with no lock file', { 'pyproject.toml': '' }, '.', 'python', /uv\.lock/],
    ['unpinned requirements', { 'requirements.txt': 'pytest>=8\n' }, '.', 'python', /not a lock file/],
    ['an odd Python version', { 'uv.lock': '', '.python-version': '3.12; rm -rf /' }, '.', 'python', /version number/],
    ['an odd folder name', { 'a b/uv.lock': '' }, 'a b', 'python', /folder name/],
  ])('refuses %s', (_name, files, path, language, message) => {
    const runner = language === 'python' ? 'pytest' : 'jest';
    const list = `  - { path: "${path}", language: ${language}, test_runner: ${runner} }`;
    expect(() => plan(files as Record<string, string>, list)).toThrow(message);
  });
});
