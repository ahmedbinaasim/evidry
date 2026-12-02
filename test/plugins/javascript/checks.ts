// The shared language plugin checks for the TypeScript and JavaScript plugin, run against the
// shop sample with real StrykerJS: without a container, or in one.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, it } from 'vitest';
import { javascriptLanguage } from '../../../src/plugins/javascript/index.js';
import { createSession, type Session } from '../../../src/plugins/session.js';
import { vitestRunner } from '../../../src/plugins/vitest/index.js';
import { createRunner, type Runner, type Workspace } from '../../../src/runner/index.js';
import { loadSettings, type Settings } from '../../../src/settings.js';
import { type Harness, languageChecks } from '../checks.js';
import { fixture } from '../vitest/fixture.js';

export function javascriptPluginChecks(isolation: Settings['isolation'], only?: RegExp): void {
  let runner: Runner;
  const copies: Workspace[] = [];

  beforeAll(async () => {
    if (isolation === 'none' && !existsSync(join(fixture.repository, 'node_modules'))) {
      throw new Error(`Run "npm ci" in ${fixture.repository} first.`);
    }
    runner = await createRunner(fixture.repository, { ...loadSettings(fixture.repository), isolation });
  }, 600_000);
  const clear = () => copies.splice(0).forEach((copy) => copy.dispose());
  afterEach(clear);
  afterAll(clear);

  const session = (): Session => {
    const copy = runner.copy();
    copies.push(copy);
    return createSession(fixture.repository, runner, copy, fixture.project);
  };
  const harness: Harness = { fixture, session };

  const checks = languageChecks(vitestRunner).filter((check) => !only || only.test(check.name));
  // Each planting run starts StrykerJS, which needs time, and the first one installs it.
  it.each(checks)('$name', (check) => check.run(javascriptLanguage, harness), 900_000);
}
