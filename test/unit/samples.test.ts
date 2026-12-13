// `unit` and `diff` on the three samples as one repository, without a container. Needs the samples'
// dependencies: `npm run check:samples`.
import { describe } from 'vitest';
import { sampleFlow } from './samples.js';

describe.runIf(process.env.EVIDRY_SAMPLE_TESTS)('unit and diff on the three samples as one repository', () => sampleFlow('none'));
