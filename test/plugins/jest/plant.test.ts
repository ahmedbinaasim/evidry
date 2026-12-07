// Planting bugs in a Jest project with real StrykerJS, beside tests that already fail. Needs the
// sample's dependencies: `npm run check:samples`. EVIDRY_JEST_SAMPLE names another copy of it.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { javascriptLanguage } from '../../../src/plugins/javascript/index.js';
import { jestRunner } from '../../../src/plugins/jest/index.js';
import { createSession } from '../../../src/plugins/session.js';
import { createRunner } from '../../../src/runner/index.js';
import { loadSettings } from '../../../src/settings.js';
import { folder } from '../../runner/helpers.js';

const sample = process.env.EVIDRY_JEST_SAMPLE ?? join(fileURLToPath(new URL('../../../samples/', import.meta.url)), 'repo', 'booking-js');

describe.runIf(process.env.EVIDRY_SAMPLE_TESTS)('planting bugs in a Jest project', () => {
  it('says which tests catch each bug, and puts the copy back', async () => {
    const repository = folder({});
    cpSync(sample, repository, { recursive: true });
    const runner = await createRunner(repository, { ...loadSettings(repository), isolation: 'none' });
    const copy = runner.copy();
    try {
      const session = createSession(repository, runner, copy, { path: '.', language: 'javascript', test_runner: 'jest' });
      mkdirSync(join(session.dir, 'test'), { recursive: true });
      writeFileSync(
        join(session.dir, 'test', 'price.test.js'),
        "const { price } = require('../src/booking');\ndescribe('price', () => {\n  it('is the rate for one night', () => {\n    expect(price({ rate: 100 }, '2027-03-01', '2027-03-02')).toBe(100);\n  });\n  // As a flaky test can: it passes when Evidry looks and fails in StrykerJS's own first run.\n  it('fails only while bugs are planted', () => {\n    expect(process.cwd()).not.toContain('stryker');\n  });\n});\n",
      );
      const files = ['test/booking.test.js', 'test/price.test.js'];
      const before = files.map((file) => readFileSync(join(session.dir, file), 'utf8'));
      const functions = (await javascriptLanguage.functions(session.dir, ['src/booking.js'])).filter((f) => f.name === 'price');

      // One of the sample's tests always fails and one is flaky; only the first is named.
      const report = await javascriptLanguage.plantBugs(session, jestRunner, {
        functions,
        testFiles: files,
        skip: [{ file: 'test/booking.test.js', name: 'gives an even queue position' }],
        limitPerFunction: 10,
      });

      const mutants = report.files['src/booking.js']!.mutants;
      const killers = new Set(mutants.filter((m) => m.status === 'Killed').flatMap((m) => m.killedBy ?? []));
      expect(killers).toContain('test/price.test.js::price is the rate for one night');
      expect(killers).toContain('test/booking.test.js::booking charges the nightly rate for each night');
      expect([...killers].join()).not.toMatch(/queue position|labels a room|only while/);
      expect(files.map((file) => readFileSync(join(session.dir, file), 'utf8'))).toEqual(before);
    } finally {
      copy.dispose();
    }
  }, 600_000);
});
