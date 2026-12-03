// Copied into the project's temporary copy. Starts the Jest that the project itself resolves,
// wherever its packages are installed, with Evidry's runner wrapper and reporter added.
const { createRequire } = require('node:module');
const { dirname, join } = require('node:path');

const packageOf = (from, name) => dirname(from.resolve(`${name}/package.json`));
const project = createRequire(join(process.cwd(), 'package.json'));
const jest = createRequire(join(packageOf(project, 'jest'), 'package.json'));
const cli = createRequire(join(packageOf(jest, 'jest-cli'), 'package.json'));

async function main() {
  // The project's own test runner (jest-circus unless it chose another) is started by the wrapper.
  const { readConfigs } = cli('jest-config');
  const { configs } = await readConfigs({ $0: 'jest', _: [] }, [process.cwd()]);
  process.env.EVIDRY_JEST_RUNNER = configs[0].testRunner;
  await jest('jest-cli').run([
    ...process.argv.slice(2),
    `--testRunner=${join(__dirname, 'runner.cjs')}`,
    '--reporters=default',
    `--reporters=${join(__dirname, 'reporter.cjs')}`,
  ]);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
