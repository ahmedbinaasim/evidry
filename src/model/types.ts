// Evidry's own interface to a model (spec section 12). The rest of Evidry knows nothing of the
// library behind it, so it can be replaced, and tests can stand in for it.
import type { z } from 'zod';

/** What a call is for. The commands use these; the log and the report name them. */
export const PURPOSES = [
  'rules',
  'questions',
  'conflicts',
  'cases',
  'case-check',
  'duplicates',
  'rule-matching',
  'test-generation',
  'test-repair',
  'rule-break',
  'failure-check',
] as const;
export type Purpose = (typeof PURPOSES)[number];

export interface ModelCall {
  purpose: Purpose;
  /** Which of the two models in the settings: the main one, or the one that checks. */
  model?: 'main' | 'check';
  system: string;
  prompt: string;
  /** When given, the reply is read as this shape. */
  schema?: z.ZodType;
  /** The most the model may write. The spending limit counts all of it, in advance. */
  maxOutputTokens: number;
}

/** What a provider says it used. Either may be missing, as some servers report nothing. */
export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface TransportRequest {
  /** What the call is for. Providers ignore it; a recording keeps it. */
  purpose: Purpose;
  system: string;
  prompt: string;
  schema?: z.ZodType;
  maxOutputTokens: number;
  signal: AbortSignal;
}

export interface TransportReply {
  text: string;
  /** The reply as the schema's shape, when a schema was given. */
  object?: unknown;
  usage: Usage;
  finishReason: string;
}

/** One request to one model. The library sits behind this. */
export interface Transport {
  /** True when nothing leaves this machine, as when replies are replayed from a file. */
  offline?: boolean;
  send(request: TransportRequest): Promise<TransportReply>;
}

export interface ModelReply extends TransportReply {
  /** The estimated cost of this call in US dollars, from the tokens it used; 0 when unpriced. */
  costUsd: number;
  /** How many secrets were replaced in what was sent, by kind. */
  redactions: Record<string, number>;
}

export type ErrorKind =
  | 'auth'
  | 'rate-limit'
  | 'server'
  | 'too-long'
  | 'network'
  | 'timeout'
  | 'bad-reply'
  | 'other';

/** A call that failed. The message never holds the request, which holds the user's code. */
export class ModelError extends Error {
  override name = 'ModelError';
  constructor(
    message: string,
    readonly kind: ErrorKind,
    readonly details: { status?: number; retryAfterMs?: number; usage?: Usage } = {},
  ) {
    super(message);
  }

  /** Worth trying again: the provider was busy or the network failed. */
  get retryable(): boolean {
    return this.kind === 'rate-limit' || this.kind === 'server' || this.kind === 'network';
  }
}

/** A call was not made because it could take the run over its limit. */
export class SpendLimitError extends Error {
  override name = 'SpendLimitError';
}

/** Evidry would send code and nobody has said it may. */
export class ConsentError extends Error {
  override name = 'ConsentError';
}

/** The settings do not say enough to call a model. */
export class ModelConfigError extends Error {
  override name = 'ModelConfigError';
}
