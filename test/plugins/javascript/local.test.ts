// The TypeScript and JavaScript plugin without a container. Needs the sample's dependencies and,
// the first time, the network: `npm run check:samples`.
import { describe } from 'vitest';
import { javascriptPluginChecks } from './checks.js';

describe.runIf(process.env.EVIDRY_SAMPLE_TESTS)('the TypeScript and JavaScript plugin', () =>
  javascriptPluginChecks('none'),
);
