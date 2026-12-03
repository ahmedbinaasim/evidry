import { parseSettings, type Settings } from '../../src/settings.js';
import type { Transport, TransportReply, TransportRequest } from '../../src/model/types.js';
import { ModelError } from '../../src/model/types.js';

const PROJECT = 'projects:\n  - { path: ., language: typescript, test_runner: vitest }\n';

export function settingsWith(extra = ''): Settings {
  return parseSettings(`${PROJECT}model: { provider: anthropic, name: claude-haiku-5-5 }\n${extra}`);
}

/** A key-shaped string made at run time, so that no scanner finds a key in the source. */
export const fakeKey = (prefix: string, length = 40) => prefix + 'Ab3dE5gH7jK9mN1pQ3sT5vW7yZ0'.repeat(4).slice(0, length);

export interface Scripted {
  /** What was asked of it, in order. */
  requests: TransportRequest[];
  transport: Transport;
}

/** A stand-in for a provider that gives the recorded replies, or throws the recorded errors, in turn. */
export function scripted(...replies: (Partial<TransportReply> | ModelError)[]): Scripted {
  const requests: TransportRequest[] = [];
  let next = 0;
  return {
    requests,
    transport: {
      async send(request) {
        requests.push(request);
        const item = replies[Math.min(next++, replies.length - 1)]!;
        if (item instanceof ModelError) throw item;
        return { text: 'ok', usage: { inputTokens: 1000, outputTokens: 200 }, finishReason: 'stop', ...item };
      },
    },
  };
}
