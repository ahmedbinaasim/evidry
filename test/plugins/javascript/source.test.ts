// What the TypeScript and JavaScript plugin reads from source, without running any tests.
import { describe, expect, it } from 'vitest';
import { javascriptLanguage as plugin } from '../../../src/plugins/javascript/index.js';
import { folder } from '../../runner/helpers.js';

const functionsOf = async (source: string, path = 'src/a.ts') => {
  const dir = folder({ [path]: source });
  return (await plugin.functions(dir, [path])).map(({ name, startLine, endLine }) => ({ name, startLine, endLine }));
};

describe('finding functions', () => {
  it('finds declarations, arrows, methods and exports, with their lines', async () => {
    const found = await functionsOf(`export function a(x: number): number {
  return x;
}
const b = (x) => x + 1;
export default function () {}
export const c = async function () {
  return 1;
};
class Cart {
  constructor() {}
  add(price: number) {
    return price;
  }
  get size() {
    return 1;
  }
  static of() {}
}
exports.d = function () {};
module.exports.e = () => 1;
`);
    expect(found).toEqual([
      { name: 'a', startLine: 1, endLine: 3 },
      { name: 'b', startLine: 4, endLine: 4 },
      { name: 'c', startLine: 6, endLine: 8 },
      { name: 'Cart.constructor', startLine: 10, endLine: 10 },
      { name: 'Cart.add', startLine: 11, endLine: 13 },
      { name: 'Cart.of', startLine: 17, endLine: 17 },
      { name: 'd', startLine: 19, endLine: 19 },
      { name: 'e', startLine: 20, endLine: 20 },
    ]);
  });

  it('leaves out nested functions, overloads, components and types', async () => {
    const found = await functionsOf(
      `export function outer() {
  function inner() {}
  return () => inner();
}
export function twice(x: string): string;
export function twice(x: number): number;
export function twice(x: any) { return x; }
export function Widget() {
  return <div />;
}
export interface I { f(): void }
export type T = () => void;
`,
      'src/a.tsx',
    );
    expect(found.map((f) => f.name)).toEqual(['outer', 'twice']);
  });

  it('numbers a second function of the same name', async () => {
    const found = await functionsOf('function f() {}\nexports.g = () => 1;\nexports.f = function () {};\n', 'src/a.js');
    expect(found.map((f) => f.name)).toEqual(['f', 'g', 'f#2']);
  });

  it('reads JSX in plain JavaScript and refuses broken files by name', async () => {
    expect(await functionsOf('export const view = () => <b />;\nexport function plain() {}\n', 'src/a.js')).toEqual([
      { name: 'plain', startLine: 2, endLine: 2 },
    ]);
    await expect(functionsOf('function (', 'src/broken.ts')).rejects.toThrow(/src\/broken\.ts cannot be read/);
  });
});

describe('detecting projects', () => {
  const manifest = (extra: object) => JSON.stringify({ name: 'x', ...extra });

  it('finds each folder with a supported test runner, and the language', async () => {
    const root = folder({
      'package.json': manifest({ devDependencies: { vitest: '5.1.2' } }),
      'src/a.ts': '',
      'packages/web/package.json': manifest({ devDependencies: { jest: '30.0.0' } }),
      'packages/web/src/a.js': '',
      'packages/lib/package.json': manifest({ devDependencies: { vitest: '4.1.12', typescript: '6.0.3' } }),
      'packages/none/package.json': manifest({}),
      'node_modules/dep/package.json': manifest({ devDependencies: { jest: '1.0.0' } }),
    });
    expect(await plugin.detect(root)).toEqual([
      { path: '.', language: 'typescript', test_runner: 'vitest' },
      { path: 'packages/lib', language: 'typescript', test_runner: 'vitest' },
      { path: 'packages/web', language: 'javascript', test_runner: 'jest' },
    ]);
  });
});

describe('gathering context and naming test files', () => {
  const files = {
    'src/cart.ts': 'export function subtotal() {}\n',
    'src/index.ts': "import { subtotal } from './cart.js';\nexport { x } from './util';\nexport function total() {}\n",
    'src/util.ts': '',
    'test/index.test.ts': "import { total } from '../src';\n",
    'test/cart.test.ts': "import { subtotal } from '../src/cart';\n",
    'src/other.ts': 'export function other() {}\n',
  };

  it('lists what a function imports and the tests that use its file', async () => {
    const dir = folder(files);
    const [total] = await plugin.functions(dir, ['src/index.ts']);
    expect(await plugin.context(dir, total!)).toEqual(['src/cart.ts', 'src/util.ts', 'test/index.test.ts']);
    const [subtotal] = await plugin.functions(dir, ['src/cart.ts']);
    expect(await plugin.context(dir, subtotal!)).toEqual(['test/cart.test.ts']);
  });

  it('puts a new test beside the existing tests, or where the project keeps tests, and never over a file', async () => {
    const dir = folder(files);
    expect(await plugin.testFile(dir, 'src/cart.ts')).toBe('test/cart.evidry.test.ts');
    expect(await plugin.testFile(dir, 'src/other.ts')).toBe('test/other.evidry.test.ts');
    const taken = folder({ ...files, 'test/cart.evidry.test.ts': '', 'test/cart.evidry-2.test.ts': '' });
    expect(await plugin.testFile(taken, 'src/cart.ts')).toBe('test/cart.evidry-3.test.ts');
  });

  it('puts the test beside the source when tests live beside sources, and gives .tsx a .ts test', async () => {
    const dir = folder({ 'src/a.ts': '', 'src/a.test.ts': '', 'src/b.tsx': '', 'src/c.js': '' });
    expect(await plugin.testFile(dir, 'src/b.tsx')).toBe('src/b.evidry.test.ts');
    expect(await plugin.testFile(dir, 'src/c.js')).toBe('src/c.evidry.test.js');
  });
});
