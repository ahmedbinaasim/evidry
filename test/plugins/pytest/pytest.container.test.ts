// The pytest plugin in a real container. Needs Docker; see test/runner/container.test.ts.
import { describe } from 'vitest';
import { pytestPluginChecks } from './checks.js';

describe.runIf(process.env.EVIDRY_DOCKER_TESTS)('the pytest plugin in a container', () =>
  pytestPluginChecks('container'),
);
