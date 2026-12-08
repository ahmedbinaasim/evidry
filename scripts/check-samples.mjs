// Runs the sample projects and compares them with samples/expected (see samples/README.md).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));
const result = spawnSync(process.execPath, [vitest, 'run', 'test/samples.test.ts', 'test/unit/shop.test.ts', 'test/unit/samples.test.ts', 'test/report/shop.test.ts', 'test/plugins/vitest/local.test.ts', 'test/plugins/vitest/plant.test.ts', 'test/plugins/jest/local.test.ts', 'test/plugins/jest/plant.test.ts', 'test/plugins/javascript/local.test.ts', 'test/plugins/pytest/local.test.ts', 'test/plugins/python/local.test.ts', 'test/plugins/python/source.test.ts'], {
  stdio: 'inherit',
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  env: { ...process.env, EVIDRY_SAMPLE_TESTS: '1' },
});
process.exitCode = result.status ?? 1;
