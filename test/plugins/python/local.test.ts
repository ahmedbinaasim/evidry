// The Python plugin without a container. Needs Python 3.11 or newer with pytest for the
// library sample: `npm run check:samples`.
import { describe } from 'vitest';
import { pythonPluginChecks } from './checks.js';

describe.runIf(process.env.EVIDRY_SAMPLE_TESTS)('the Python plugin', () => pythonPluginChecks('none'));
