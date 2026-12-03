// The Jest plugin without a container. Needs the sample's dependencies: `npm run check:samples`.
import { describe } from 'vitest';
import { jestPluginChecks } from './checks.js';

describe.runIf(process.env.EVIDRY_SAMPLE_TESTS)('the Jest plugin', () => jestPluginChecks('none'));
