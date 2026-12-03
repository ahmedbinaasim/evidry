// A call to a model, from start to end (spec section 12). Every call goes through here, and so
// through the same steps: secrets replaced, cost estimated and kept under the limit, consent
// checked, the request made (with a few tries if the provider is busy), the real use counted, and
// the exact request logged.
import type { Settings } from '../settings.js';
import { ensureConsent } from './consent.js';
import { RunLog, newRunId } from './log.js';
import { endpointOf, sdkTransport } from './providers.js';
import { redact, safeText, secretValues } from './redact.js';
import { recordTransport, recordingsFromEnv, replayTransport, type Recordings } from './recording.js';
import { Budget, type Estimate } from './spend.js';
import {
  ModelConfigError,
  ModelError,
  type ModelCall,
  type ModelReply,
  type Transport,
} from './types.js';

type ModelSetting = NonNullable<Settings['model']>;

export interface ServiceOptions {
  repository: string;
  settings: Settings;
  /** Where keys are read from. */
  env?: Record<string, string | undefined>;
  runId?: string;
  /** Asks the person to confirm sending. Absent when nobody can be asked. */
  ask?: (question: string) => Promise<boolean>;
  /** `--yes-send`. */
  yesSend?: boolean;
  /** For tests: a stand-in for the provider. */
  transport?: (which: 'main' | 'check') => Transport;
  /**
   * Replies to replay from a file, or to record into one. Without this, EVIDRY_REPLAY and
   * EVIDRY_RECORD in the environment ask for the same.
   */
  recordings?: Recordings;
  sleep?: (milliseconds: number) => Promise<void>;
  timeoutMs?: number;
}

const ATTEMPTS = 3;
const pause = (milliseconds: number) => new Promise<void>((done) => setTimeout(done, milliseconds));

export class ModelService {
  readonly budget: Budget;
  readonly log: RunLog;
  private readonly transports = new Map<'main' | 'check', Transport>();
  private readonly secrets: string[];
  private consented = new Set<string>();

  constructor(private readonly options: ServiceOptions) {
    const { settings, env = process.env } = options;
    this.budget = Budget.from(settings);
    this.log = new RunLog(options.repository, options.runId ?? newRunId(), settings.keep_logs);
    const keyNames = [settings.model, settings.check_model].flatMap((m) =>
      m ? [endpointOf(m).keyVariable].filter((name): name is string => name !== undefined) : [],
    );
    this.secrets = secretValues(env, keyNames);
  }

  private setting(which: 'main' | 'check'): ModelSetting {
    const { settings } = this.options;
    const model = which === 'check' ? settings.check_model : settings.model;
    if (!model) throw new ModelConfigError('No model is set. Add "model" to evidry.yaml.');
    return model;
  }

  private transport(which: 'main' | 'check'): Transport {
    let transport = this.transports.get(which);
    if (!transport) {
      transport = this.options.transport?.(which) ?? this.recorded(which) ?? sdkTransport(this.setting(which), this.options.env);
      this.transports.set(which, transport);
    }
    return transport;
  }

  /** A transport that replays or records, if one was asked for. */
  private recorded(which: 'main' | 'check'): Transport | undefined {
    const recordings = this.options.recordings ?? recordingsFromEnv(this.options.env ?? process.env);
    if (!recordings) return undefined;
    const setting = this.setting(which);
    const identity = { provider: setting.provider, model: setting.name };
    return recordings.mode === 'replay'
      ? replayTransport(recordings.file, identity, recordings)
      : recordTransport(recordings.file, identity, sdkTransport(setting, this.options.env), recordings);
  }

  async call(call: ModelCall): Promise<ModelReply> {
    const which = call.model ?? 'main';
    const setting = this.setting(which);
    const endpoint = endpointOf(setting);

    // 1. Secrets out of what is sent. What is logged is this, exactly.
    const system = redact(call.system, this.secrets);
    const prompt = redact(call.prompt, this.secrets);
    const redactions: Record<string, number> = { ...system.found };
    for (const [kind, n] of Object.entries(prompt.found)) redactions[kind] = (redactions[kind] ?? 0) + n;
    const request = { ...call, system: system.text, prompt: prompt.text };

    // 2. The cost, in advance. A call that might not fit is not made.
    const estimate: Estimate = this.budget.estimate(setting.name, request);
    this.budget.assertFits(setting.name, estimate);

    // 3. Permission to send, asked once per provider and address. Not needed when nothing is
    // sent, as when recorded replies are played back.
    const transport = this.transport(which);
    const host = new URL(endpoint.url).host;
    const key = `${endpoint.provider} ${host}`;
    if (!transport.offline && !this.consented.has(key)) {
      await ensureConsent({
        repository: this.options.repository,
        target: { provider: endpoint.provider, host },
        ask: this.options.ask,
        yesSend: this.options.yesSend,
      });
      this.consented.add(key);
    }

    // 4. The request, with a few tries if the provider is busy. A failed try costs nothing.
    const entry = {
      purpose: call.purpose,
      model: setting.name,
      provider: endpoint.provider,
      system: request.system,
      prompt: request.prompt,
      ...(call.schema ? { schema: await schemaOf(call) } : {}),
      maxOutputTokens: call.maxOutputTokens,
      redactions,
    };
    const sleep = this.options.sleep ?? pause;
    for (let attempt = 1; ; attempt++) {
      try {
        const reply = await transport.send({
          purpose: call.purpose,
          system: request.system,
          prompt: request.prompt,
          schema: call.schema,
          maxOutputTokens: call.maxOutputTokens,
          signal: AbortSignal.timeout(this.options.timeoutMs ?? 120_000),
        });
        const costUsd = this.budget.record(setting.name, estimate, reply.usage);
        this.log.append({
          time: new Date().toISOString(), ...entry, attempt, outcome: 'reply',
          reply: redact(reply.text, this.secrets).text, usage: reply.usage, costUsd,
        });
        return { ...reply, costUsd, redactions };
      } catch (error) {
        const failure = error instanceof ModelError ? error : new ModelError(safeText(String(error), 300, this.secrets), 'other');
        // A reply that could not be read was still paid for.
        const costUsd = failure.details.usage ? this.budget.record(setting.name, estimate, failure.details.usage) : undefined;
        this.log.append({
          time: new Date().toISOString(), ...entry, attempt, outcome: 'error',
          error: `${failure.kind}: ${failure.message}`, usage: failure.details.usage, costUsd,
        });
        if (!failure.retryable || attempt >= ATTEMPTS) throw failure;
        await sleep(failure.details.retryAfterMs ?? 1000 * 2 ** (attempt - 1));
        // Not retried if the run is over its limit by now.
        this.budget.assertFits(setting.name, estimate);
      }
    }
  }
}

async function schemaOf(call: ModelCall): Promise<unknown> {
  const { z } = await import('zod');
  return z.toJSONSchema(call.schema!);
}
