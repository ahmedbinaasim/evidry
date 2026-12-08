// Planting bugs in a Vitest project with real StrykerJS, beside tests that already fail. Needs the
// sample's dependencies: `npm run check:samples`. EVIDRY_VITEST_SAMPLE names another copy of it.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { javascriptLanguage } from '../../../src/plugins/javascript/index.js';
import { createSession } from '../../../src/plugins/session.js';
import { vitestRunner } from '../../../src/plugins/vitest/index.js';
import { createRunner } from '../../../src/runner/index.js';
import { loadSettings } from '../../../src/settings.js';
import { folder } from '../../runner/helpers.js';
import { fixture } from './fixture.js';

describe.runIf(process.env.EVIDRY_SAMPLE_TESTS)('planting bugs in a Vitest project', () => {
  it('goes on without a test that fails only in StrykerJS', async () => {
    const repository = folder({});
    cpSync(fixture.repository, repository, { recursive: true });
    const runner = await createRunner(repository, { ...loadSettings(repository), isolation: 'none' });
    const copy = runner.copy();
    try {
      const session = createSession(repository, runner, copy, fixture.project);
      mkdirSync(join(session.dir, 'test'), { recursive: true });
      writeFileSync(
        join(session.dir, 'test', 'sum.test.ts'),
        "import { describe, expect, it } from 'vitest';\nimport { subtotal } from '../src/cart';\ndescribe('sum', () => {\n  it('adds one line', () => {\n    expect(subtotal([{ price: 250, quantity: 2 }])).toBe(500);\n  });\n  // As a flaky test can: it passes when Evidry looks and fails in StrykerJS's own first run.\n  it('fails only while bugs are planted', () => {\n    expect(process.cwd()).not.toContain('stryker');\n  });\n});\n",
      );
      const before = readFileSync(join(session.dir, 'test', 'sum.test.ts'), 'utf8');
      const functions = (await javascriptLanguage.functions(session.dir, ['src/cart.ts'])).filter((f) => f.name === 'subtotal');

      const report = await javascriptLanguage.plantBugs(session, vitestRunner, { functions, testFiles: ['test/sum.test.ts'], limitPerFunction: 5 });

      const killers = new Set(report.files['src/cart.ts']!.mutants.flatMap((m) => m.killedBy ?? []));
      expect([...killers].join()).toContain('adds one line');
      expect([...killers].join()).not.toContain('only while');
      expect(readFileSync(join(session.dir, 'test', 'sum.test.ts'), 'utf8')).toBe(before);
    } finally {
      copy.dispose();
    }
  }, 600_000);
});
