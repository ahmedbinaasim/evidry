// `unit` and `diff` on the three samples as one repository, in a real container. Needs Docker; see
// container.test.ts.
import { describe } from 'vitest';
import { sampleFlow } from './samples.js';

describe.runIf(process.env.EVIDRY_DOCKER_TESTS)('unit and diff on the three samples in a container', () => sampleFlow('container'));
