// Makes the recordings again, after what Evidry asks has changed:
//   EVIDRY_RECORD_QA=1 npx vitest run test/qa/record.test.ts
// The replies come from the stand-in in standin.ts. Each sample is run twice, as a person would, so
// that the second run's requests (which hold the first run's rules and cases) are recorded too.
import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { ModelService, recordTransport } from '../../src/model/index.js';
import { proposeCases, proposeRules } from '../../src/qa/index.js';
import { settingsWith } from '../model/helpers.js';
import { folder } from '../runner/helpers.js';
import { recordingOf } from './recorder.js';
import { SAMPLES, samples, standIn } from './standin.js';

const settings = settingsWith();
const identity = { provider: 'anthropic', model: 'claude-haiku-5-5' };

describe.runIf(process.env.EVIDRY_RECORD_QA).each(SAMPLES)('recording $name', (sample) => {
  it('records both runs', async () => {
    const repository = folder();
    cpSync(join(samples, 'repo', sample.name, 'docs'), join(repository, 'docs'), { recursive: true });
    const recorder = recordTransport(recordingOf(sample), identity, standIn(sample));
    for (let run = 0; run < 2; run++) {
      const service = new ModelService({ repository, settings, env: {}, transport: () => recorder, yesSend: true });
      const rules = await proposeRules({ repository, settings, service, files: [sample.document], env: {} });
      await proposeCases({ repository, service, features: rules.files.map((file) => file.feature) });
    }
  }, 60_000);
});
