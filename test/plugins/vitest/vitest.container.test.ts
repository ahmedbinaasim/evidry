// The Vitest plugin in a real container. Needs Docker; see test/runner/container.test.ts.
import { describe } from 'vitest';
import { vitestPluginChecks } from './checks.js';

describe.runIf(process.env.EVIDRY_DOCKER_TESTS)('the Vitest plugin in a container', () =>
  vitestPluginChecks('container'),
);
