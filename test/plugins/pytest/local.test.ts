// The pytest plugin without a container. Needs pytest installed for the sample, and the first
// time the network for coverage.py: `npm run check:samples`.
import { describe } from 'vitest';
import { pytestPluginChecks } from './checks.js';

describe.runIf(process.env.EVIDRY_SAMPLE_TESTS)('the pytest plugin', () => pytestPluginChecks('none'));
