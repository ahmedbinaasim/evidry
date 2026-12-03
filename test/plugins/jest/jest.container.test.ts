// The Jest plugin in a real container. Needs Docker; see test/runner/container.test.ts.
import { describe } from 'vitest';
import { jestPluginChecks } from './checks.js';

describe.runIf(process.env.EVIDRY_DOCKER_TESTS)('the Jest plugin in a container', () =>
  jestPluginChecks('container'),
);
