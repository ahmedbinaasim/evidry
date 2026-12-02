// The Python plugin in a real container. Needs Docker; see test/runner/container.test.ts. Only
// the checks that run code are repeated: reading source does not depend on where tests run.
import { describe } from 'vitest';
import { pythonPluginChecks } from './checks.js';

describe.runIf(process.env.EVIDRY_DOCKER_TESTS)('the Python plugin in a container', () =>
  pythonPluginChecks('container', /plants bugs inside|weak test|limit of bugs/),
);
