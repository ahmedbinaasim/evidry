// The two sample projects. Vitest gets TypeScript and ES modules, Jest plain JavaScript and CommonJS.
// Chosen to include: a weak test (boundary survives), an uncovered function, a mutant that only runs
// at load time, nested describes, regex characters in names, and the same test name in two files.

const body = (ts) => {
  const n = ts ? ': number' : '';
  return `const FREE_FROM = 50 * 100;

function discount(total${n}, percent${n})${n} {
  if (percent > 100) {
    percent = 100;
  }
  return total - (total * percent) / 100;
}

function shipping(total${n})${n} {
  return total >= FREE_FROM ? 0 : 499;
}

function unused(x${n})${n} {
  return x + 1;
}
`;
};

const discountTests = `describe('discount', () => {
  it('applies a percentage (20%)', () => {
    expect(discount(1000, 20)).toBe(800);
  });
  describe('limits', () => {
    it('caps at 100 [percent]', () => {
      expect(discount(1000, 150)).toBe(0);
    });
  });
  it('works', () => {
    expect(discount(500, 0)).toBe(500);
  });
});
`;

const shippingTests = `describe('shipping', () => {
  it('is free for a large order', () => {
    expect(shipping(10000)).toBe(0);
  });
  it('works', () => {
    expect(shipping(100)).toBe(499);
  });
});
`;

export function files(runner, extra) {
  if (runner === 'vitest') {
    const head = (names) => `import { describe, expect, it } from 'vitest';\nimport { ${names} } from '../src/price';\n\n`;
    return {
      'src/price.ts': `${body(true)}\nexport { discount, shipping, unused };\n`,
      'test/discount.test.ts': head('discount') + discountTests,
      'test/shipping.test.ts': head('shipping') + shippingTests,
      'vitest.config.ts': `import { defineConfig } from 'vitest/config';\n\nexport default defineConfig({\n  test: { include: ['test/**/*.test.ts'] },\n});\n`,
    };
  }
  const head = (name) => `const { ${name} } = require('../src/price');\n\n`;
  // A common line in real Jest projects: a per-file environment chosen by comment.
  const docblock = extra === 'docblock' ? `/**\n * @jest-environment node\n */\n` : '';
  return {
    'src/price.js': `${body(false)}\nmodule.exports = { discount, shipping, unused };\n`,
    'test/discount.test.js': head('discount') + discountTests,
    'test/shipping.test.js': docblock + head('shipping') + shippingTests,
    'jest.config.js': `module.exports = { testEnvironment: 'node', testMatch: ['**/test/**/*.test.js'] };\n`,
  };
}
