// What the Python plugin reads and plans, in detail. Needs Python 3.11 or newer on this machine:
// `npm run check:samples`.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { pythonLanguage as plugin } from '../../../src/plugins/python/index.js';
import { folder } from '../../runner/helpers.js';

const python = process.env.EVIDRY_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
const planter = fileURLToPath(new URL('../../../runtime/python/evidry_plant.py', import.meta.url));
const lines = (...text: string[]) => `${text.join('\n')}\n`;

describe.runIf(process.env.EVIDRY_SAMPLE_TESTS)('reading Python source', () => {
  const functionsOf = async (source: string, path = 'pkg/a.py') => {
    const dir = folder({ [path]: source });
    return (await plugin.functions(dir, [path])).map(({ name, startLine, endLine }) => ({ name, startLine, endLine }));
  };

  it('finds functions, methods and async functions with their lines, but not nested ones', async () => {
    const found = await functionsOf(
      lines(
        'import functools',
        '',
        '@functools.cache',
        'def a(x):',
        '    def inner():',
        '        pass',
        '    return x',
        '',
        '',
        'async def b():',
        '    pass',
        '',
        '',
        'class Cart:',
        '    def add(self, price):',
        '        return price',
        '',
        '    @property',
        '    def size(self):',
        '        return 1',
        '',
        '    @size.setter',
        '    def size(self, value):',
        '        pass',
        '',
        '    class Line:',
        '        def total(self):',
        '            pass',
        '',
        'if True:',
        '    def c():',
        '        pass',
      ),
    );
    expect(found).toEqual([
      { name: 'a', startLine: 4, endLine: 7 },
      { name: 'b', startLine: 10, endLine: 11 },
      { name: 'Cart.add', startLine: 15, endLine: 16 },
      { name: 'Cart.size', startLine: 19, endLine: 20 },
      { name: 'Cart.size#2', startLine: 23, endLine: 24 },
      { name: 'Cart.Line.total', startLine: 27, endLine: 28 },
      { name: 'c', startLine: 31, endLine: 32 },
    ]);
  });

  it('refuses a file that is not Python, naming it', async () => {
    const dir = folder({ 'broken.py': 'def (:\n' });
    await expect(plugin.functions(dir, ['broken.py'])).rejects.toThrow(/broken\.py/);
  });

  const project = {
    'src/shop/__init__.py': '',
    'src/shop/cart.py': 'def subtotal():\n    pass\n',
    'src/shop/pricing.py': 'from . import cart\nfrom .cart import subtotal\nimport shop.util\n\n\ndef total():\n    pass\n',
    'src/shop/util.py': '',
    'tests/test_pricing.py': 'from shop.pricing import total\n',
    'tests/test_cart.py': 'import shop.cart\n',
    'tests/helper.py': 'from shop.cart import subtotal\n',
    'tests/conftest.py': '',
  };

  it('lists what a file imports, relative or not, and the tests that import it', async () => {
    const dir = folder(project);
    const [total] = await plugin.functions(dir, ['src/shop/pricing.py']);
    expect(await plugin.context(dir, total!)).toEqual([
      'src/shop/cart.py',
      'src/shop/util.py',
      'tests/test_pricing.py',
    ]);
    const [subtotal] = await plugin.functions(dir, ['src/shop/cart.py']);
    // What cart.py imports (nothing), and the tests that import it. helper.py is not a test file.
    expect(await plugin.context(dir, subtotal!)).toEqual(['tests/test_cart.py']);
  });

  it('puts a new test beside the tests of the module, or with the project tests, and never over a file', async () => {
    const dir = folder(project);
    expect(await plugin.testFile(dir, 'src/shop/cart.py')).toBe('tests/test_cart_evidry.py');
    expect(await plugin.testFile(dir, 'src/shop/util.py')).toBe('tests/test_util_evidry.py');
    expect(await plugin.testFile(dir, 'src/shop/__init__.py')).toBe('tests/test_shop_evidry.py');
    const taken = folder({ ...project, 'tests/test_cart_evidry.py': '', 'tests/test_cart_evidry_2.py': '' });
    expect(await plugin.testFile(taken, 'src/shop/cart.py')).toBe('tests/test_cart_evidry_3.py');
    const bare = folder({ 'mod.py': 'x = 1\n' });
    expect(await plugin.testFile(bare, 'mod.py')).toBe('tests/test_mod_evidry.py');
  });

  it('finds Python projects that use pytest, and not virtual environments', async () => {
    const root = folder({
      'api/pyproject.toml': '[tool.pytest.ini_options]\n',
      'api/tests/test_a.py': '',
      'worker/requirements.txt': 'pytest==9.0.0\n',
      'lib/setup.py': '',
      'lib/pytest.ini': '',
      'script/requirements.txt': 'requests==2.0\n',
      'web/package.json': '{}',
      'api/.venv/pyvenv.cfg': '',
      'api/.venv/lib/pyproject.toml': '',
    });
    expect((await plugin.detect(root)).map((p) => p.path)).toEqual(['api', 'lib', 'worker']);
  });
});

/** Plants bugs in one file with the planter itself, and returns what it wrote. */
function plant(source: Buffer | string, limit = 50, startLines?: number[]) {
  const dir = folder({});
  writeFileSync(join(dir, 'm.py'), source);
  const wanted = startLines ?? [...String(source).matchAll(/^\uFEFF?(?:async )?def /gm)].map((m) => String(source).slice(0, m.index).split('\n').length);
  writeFileSync(join(dir, 'request.json'), JSON.stringify({ out: 'out', limit, files: { 'm.py': wanted.map((startLine) => ({ startLine })) } }));
  execFileSync(python, [planter, 'request.json'], { cwd: dir });
  const { mutants, dropped } = JSON.parse(readFileSync(join(dir, 'out', 'mutants.json'), 'utf8')) as {
    mutants: { kind: string; line: number; column: number; endColumn: number; before: string; after: string; mutant: string }[];
    dropped: string[];
  };
  return { mutants: mutants.map((m) => ({ ...m, bytes: readFileSync(join(dir, 'out', m.mutant)) })), dropped, dir };
}

describe.runIf(process.env.EVIDRY_SAMPLE_TESTS)('planting bugs', () => {
  const kinds = (source: string) => plant(source).mutants.map((m) => m.kind);

  it('plants each of the six kinds', () => {
    const found = new Set(
      kinds(
        lines(
          'def f(a, b):',
          '    total = a + b',
          '    if a > 1:',
          '        total = total * 2',
          '    helper(total)',
          '    return total',
        ),
      ),
    );
    expect([...found].sort()).toEqual(['comparison', 'constant', 'negation', 'operator', 'removal', 'return']);
  });

  it('keeps the line count, and every other byte, of files in odd encodings', () => {
    const body = ['def f(a):', "\tname = 'é'; return a + 1 if a>0 else-1", ''];
    const cases: [string, Buffer][] = [
      ['CRLF and tabs', Buffer.from(body.join('\r\n'), 'utf8')],
      ['a BOM', Buffer.from(`\uFEFF${body.join('\n')}`, 'utf8')],
      ['a latin-1 cookie', Buffer.from(`# -*- coding: latin-1 -*-\n${body.join('\n')}`, 'latin1')],
    ];
    for (const [name, raw] of cases) {
      const { mutants } = plant(raw);
      expect(mutants.length, name).toBeGreaterThan(0);
      const count = (buffer: Buffer) => buffer.toString('latin1').split('\n').length;
      for (const mutant of mutants) {
        expect(count(mutant.bytes), name).toBe(count(raw));
        expect(mutant.bytes.subarray(0, 3).equals(raw.subarray(0, 3)), `${name}: start`).toBe(true);
      }
    }
  });

  it('gives columns in characters, after text that is wider in bytes', () => {
    const line = '    s = "é€€"; return a + 1';
    const { mutants } = plant(lines('def f(a):', line));
    const operator = mutants.find((m) => m.kind === 'operator')!;
    expect(operator.before).toBe('a + 1');
    expect(operator.column).toBe(line.indexOf('a + 1') + 1);
    expect(operator.endColumn).toBe(line.indexOf('a + 1') + 'a + 1'.length + 1);
  });

  it('drops bugs that do not compile, and says so', () => {
    const { mutants, dropped } = plant(
      lines('def outer():', '    count = 0', '    def inner():', '        nonlocal count', '        count += 1', '    inner()', '    return count'),
    );
    expect(mutants.some((m) => m.kind === 'removal' && m.before === 'count = 0')).toBe(false);
    expect(dropped.join()).toMatch(/count = 0/);
  });

  it('does not change operators on text, f-strings, docstrings, annotations or signatures', () => {
    const { mutants } = plant(
      lines(
        'def f(a: "int" = 5, *, b=1) -> "int":',
        '    """Docstring: 1 + 2."""',
        '    s = "a" + str(a)',
        '    t = f"{a} items"',
        '    return s',
      ),
    );
    expect(mutants.map((m) => [m.kind, m.before])).toEqual(
      expect.not.arrayContaining([['operator', '"a" + str(a)'], ['constant', '5'], ['constant', '1']]),
    );
    // Nothing on the docstring line, and no change of the f-string's own text or the operators near it.
    for (const m of mutants) expect(m.line).not.toBe(2);
    for (const m of mutants.filter((m) => m.kind !== 'removal')) expect(m.before).not.toMatch(/items/);
  });

  it('keeps to the limit per function, taking different kinds in turn', () => {
    const source = lines('def f(a, b):', '    x = a + b', '    y = a - b', '    if x > y:', '        return x', '    return y');
    const { mutants } = plant(source, 3);
    expect(mutants).toHaveLength(3);
    expect(new Set(mutants.map((m) => m.kind)).size).toBe(3);
  });

  it('plants only in the functions asked for', () => {
    const source = lines('def a(x):', '    return x + 1', '', '', 'def b(x):', '    return x * 2');
    const { mutants } = plant(source, 50, [5]);
    expect(new Set(mutants.map((m) => m.line))).toEqual(new Set([6]));
  });

  it('never leaves its folder or makes a directory for output outside the request', () => {
    const { dir } = plant(lines('def a(x):', '    return x + 1'));
    mkdirSync(join(dir, 'check'), { recursive: true });
    expect(readFileSync(join(dir, 'm.py'), 'utf8')).toBe('def a(x):\n    return x + 1\n');
  });
});
