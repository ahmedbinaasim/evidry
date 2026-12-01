// The Vitest plugin without a container. Needs the sample's dependencies: `npm run check:samples`.
import { describe } from 'vitest';
import { vitestPluginChecks } from './checks.js';

describe.runIf(process.env.EVIDRY_SAMPLE_TESTS)('the Vitest plugin', () => vitestPluginChecks('none'));
