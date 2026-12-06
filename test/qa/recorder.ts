// Where the recorded replies of the sample runs are kept.
import { join } from 'node:path';
import type { Sample } from './standin.js';

export const recordingOf = (sample: Sample) => join(import.meta.dirname, 'recordings', `${sample.name}.json`);
