// The shared language plugin checks for the Python plugin, run against the library sample: without
// a container, or in one.
import { afterAll, afterEach, beforeAll, it } from 'vitest';
import { pythonLanguage } from '../../../src/plugins/python/index.js';
import { pytestRunner } from '../../../src/plugins/pytest/index.js';
import { createSession, type Session } from '../../../src/plugins/session.js';
import { createRunner, type Runner, type Workspace } from '../../../src/runner/index.js';
import { loadSettings, type Settings } from '../../../src/settings.js';
import { type Harness, languageChecks } from '../checks.js';
import { fixture } from '../pytest/fixture.js';

export function pythonPluginChecks(isolation: Settings['isolation'], only?: RegExp): void {
  let runner: Runner;
  const copies: Workspace[] = [];

  beforeAll(async () => {
    runner = await createRunner(fixture.repository, { ...loadSettings(fixture.repository), isolation });
  }, 600_000);
  const clear = () => copies.splice(0).forEach((copy) => copy.dispose());
  afterEach(clear);
  afterAll(clear);

  const session = (): Session => {
    const copy = runner.copy();
    copies.push(copy);
    return createSession(fixture.repository, runner, copy, fixture.project, process.env.EVIDRY_PYTHON);
  };
  const harness: Harness = { fixture, session };

  const checks = languageChecks(pytestRunner).filter((check) => !only || only.test(check.name));
  // Each planting run starts pytest many times.
  it.each(checks)('$name', (check) => check.run(pythonLanguage, harness), 900_000);
}
