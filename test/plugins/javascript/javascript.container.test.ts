// The same in a real container. Needs Docker; see test/runner/container.test.ts. Only the checks
// that run code are repeated here: reading source does not depend on where tests run.
import { describe } from 'vitest';
import { javascriptPluginChecks } from './checks.js';

describe.runIf(process.env.EVIDRY_DOCKER_TESTS)('the TypeScript and JavaScript plugin in a container', () =>
  javascriptPluginChecks('container', /plants bugs inside|weak test|limit of bugs/),
);
