// Recording and replaying model replies, so that a run can be repeated with no model call
// (T14, and the repeatable release checks of spec section 15). A recording is made by wrapping a
// real transport; replaying it never reaches a network and never falls back on one.
//
// A recording holds what the service handed to the transport, which is after secrets were
// replaced, so it holds none, and is meant to be committed with the tests that use it.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { Purpose, Transport, TransportReply, TransportRequest } from './types.js';

const VERSION = 1;

export interface Recorded {
  key: string;
  purpose: Purpose;
  /** `provider/model`, to read a recording by eye. */
  model: string;
  /** What was asked, for finding out why a request no longer matches. */
  request: { system: string; prompt: string; schema?: unknown; maxOutputTokens: number };
  /** One reply for each time this exact request was made, in order. */
  replies: TransportReply[];
}

interface RecordingFile {
  version: typeof VERSION;
  recordings: Recorded[];
}

/** A request that was not recorded. The message says what to do; it never holds the prompt. */
export class ReplayMiss extends Error {
  override name = 'ReplayMiss';
}

export interface Identity {
  provider: string;
  model: string;
}

export interface KeyOptions {
  /** Applied to the system text and the prompt before the key is made, to remove what differs from run to run. */
  normalize?: (text: string) => string;
}

/** Windows and Unix checkouts differ in line endings, and a recording must work on both. */
const lineEndings = (text: string) => text.replace(/\r\n/g, '\n');

/** The key of a request: the same request always gives the same one, on any system. */
export function requestKey(
  identity: Identity,
  request: Pick<TransportRequest, 'system' | 'prompt' | 'schema' | 'maxOutputTokens'>,
  { normalize = (text) => text }: KeyOptions = {},
): string {
  const clean = (text: string) => normalize(lineEndings(text));
  const parts = {
    provider: identity.provider,
    model: identity.model,
    system: clean(request.system),
    prompt: clean(request.prompt),
    schema: request.schema ? z.toJSONSchema(request.schema) : null,
    maxOutputTokens: request.maxOutputTokens,
  };
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
}

function read(path: string): RecordingFile {
  if (!existsSync(path)) {
    throw new ReplayMiss(`There is no recording at ${path}. Make one with EVIDRY_RECORD=${path} and a real model.`);
  }
  let data: RecordingFile;
  try {
    data = JSON.parse(readFileSync(path, 'utf8')) as RecordingFile;
  } catch {
    throw new ReplayMiss(`${path} is not a recording: it is not valid JSON.`);
  }
  if (data.version !== VERSION || !Array.isArray(data.recordings)) {
    throw new ReplayMiss(`${path} is a recording of another format (version ${String(data.version)}); record it again.`);
  }
  return data;
}

function write(path: string, recordings: Recorded[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify({ version: VERSION, recordings } satisfies RecordingFile, null, 2)}\n`);
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/**
 * Gives back what was recorded. It makes no request of any kind: there is nothing to fall back
 * on, so a request that was not recorded fails, which is how a change in what Evidry asks shows.
 */
export function replayTransport(path: string, identity: Identity, options: KeyOptions = {}): Transport {
  const recordings = new Map(read(path).recordings.map((entry) => [entry.key, entry]));
  const used = new Map<string, number>();
  return {
    offline: true,
    async send(request) {
      const key = requestKey(identity, request, options);
      const entry = recordings.get(key);
      if (!entry) {
        throw new ReplayMiss(
          `No reply was recorded for this request (${request.purpose} to ${identity.provider}/${identity.model}, ` +
            `key ${key}). What Evidry asks has changed since ${path} was made: record it again ` +
            `with EVIDRY_RECORD=${path}.`,
        );
      }
      const time = used.get(key) ?? 0;
      if (time >= entry.replies.length) {
        throw new ReplayMiss(
          `This request (${request.purpose}, key ${key}) was recorded ${entry.replies.length} time(s) and ` +
            `was made ${time + 1} times now.`,
        );
      }
      used.set(key, time + 1);
      return structuredClone(entry.replies[time]!);
    },
  };
}

/**
 * Makes each call to a real transport and keeps its reply. The file is written after every
 * reply, so a recording that was interrupted still holds what it got. A call that fails is not
 * recorded. Recording starts a new file; it does not add to an old one.
 */
export function recordTransport(path: string, identity: Identity, inner: Transport, options: KeyOptions = {}): Transport {
  const recordings = new Map<string, Recorded>();
  return {
    async send(request) {
      const reply = await inner.send(request);
      const key = requestKey(identity, request, options);
      const clean = (text: string) => (options.normalize ?? ((t: string) => t))(lineEndings(text));
      const entry = recordings.get(key) ?? {
        key,
        purpose: request.purpose,
        model: `${identity.provider}/${identity.model}`,
        request: {
          system: clean(request.system),
          prompt: clean(request.prompt),
          ...(request.schema ? { schema: z.toJSONSchema(request.schema) } : {}),
          maxOutputTokens: request.maxOutputTokens,
        },
        replies: [],
      };
      entry.replies.push(structuredClone(reply));
      recordings.set(key, entry);
      write(path, [...recordings.values()]);
      return reply;
    },
  };
}

export type RecordingMode = 'replay' | 'record';

export interface Recordings {
  file: string;
  mode: RecordingMode;
  normalize?: (text: string) => string;
}

/** What a testing run asks for through the environment: EVIDRY_REPLAY=file, or EVIDRY_RECORD=file. */
export function recordingsFromEnv(env: Record<string, string | undefined>): Recordings | undefined {
  if (env.EVIDRY_REPLAY && env.EVIDRY_RECORD) {
    throw new Error('EVIDRY_REPLAY and EVIDRY_RECORD are both set; choose one.');
  }
  if (env.EVIDRY_REPLAY) return { file: env.EVIDRY_REPLAY, mode: 'replay' };
  if (env.EVIDRY_RECORD) return { file: env.EVIDRY_RECORD, mode: 'record' };
  return undefined;
}
