// A local stand-in for the four providers' wire formats, written from their documented shapes
// (found in T05). It shows how the library and Evidry handle each kind of reply; it is not the
// real providers. The first part of the path says what the stand-in should do.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Seen {
  scenario: string;
  kind: 'anthropic' | 'openai' | 'google' | 'compatible' | 'unknown';
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown>;
}

const JSON_TEXT = '{"rules":[{"id":"CHK-1","text":"Totals are never negative."}]}';

const kindOf = (path: string): Seen['kind'] =>
  path.includes(':generateContent') ? 'google'
  : path.endsWith('/messages') ? 'anthropic'
  : path.endsWith('/responses') ? 'openai'
  : path.endsWith('/chat/completions') ? 'compatible'
  : 'unknown';

/** 1000 tokens in of which 600 cached, and 200 out of which 50 for reasoning. */
function reply(kind: Seen['kind'], scenario: string, body: Record<string, unknown>) {
  const truncated = scenario === 'truncated';
  const noUsage = scenario === 'no-usage';
  const wantsJson = JSON.stringify(body).includes('"properties"') || Boolean(body.response_format);
  const text = scenario === 'bad-json' ? 'Sure! Here are the rules:' : !wantsJson ? 'ok' : truncated ? JSON_TEXT.slice(0, 25) : JSON_TEXT;
  if (kind === 'anthropic') {
    const tool = (body.tools as { name: string }[] | undefined)?.find((t) => t.name === 'json');
    return {
      id: 'msg_1', type: 'message', role: 'assistant', model: body.model,
      content: tool && scenario !== 'bad-json' && !truncated
        ? [{ type: 'tool_use', id: 'toolu_1', name: 'json', input: JSON.parse(JSON_TEXT) }]
        : [{ type: 'text', text }],
      stop_reason: truncated ? 'max_tokens' : tool ? 'tool_use' : 'end_turn', stop_sequence: null,
      usage: noUsage ? undefined : { input_tokens: 400, cache_read_input_tokens: 600, cache_creation_input_tokens: 0, output_tokens: 200 },
    };
  }
  if (kind === 'openai') {
    return {
      id: 'resp_1', object: 'response', created_at: 1, model: body.model,
      status: truncated ? 'incomplete' : 'completed',
      incomplete_details: truncated ? { reason: 'max_output_tokens' } : null,
      output: [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
      usage: noUsage ? undefined : {
        input_tokens: 1000, input_tokens_details: { cached_tokens: 600 },
        output_tokens: 200, output_tokens_details: { reasoning_tokens: 50 }, total_tokens: 1200,
      },
    };
  }
  if (kind === 'google') {
    return {
      candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: truncated ? 'MAX_TOKENS' : 'STOP' }],
      usageMetadata: noUsage ? undefined : {
        promptTokenCount: 1000, cachedContentTokenCount: 600, candidatesTokenCount: 150, thoughtsTokenCount: 50, totalTokenCount: 1200,
      },
    };
  }
  return {
    id: 'chatcmpl-1', object: 'chat.completion', created: 1, model: body.model,
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: truncated ? 'length' : 'stop' }],
    usage: noUsage ? undefined : {
      prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 600 },
      completion_tokens: 200, completion_tokens_details: { reasoning_tokens: 50 }, total_tokens: 1200,
    },
  };
}

const ERRORS: Record<string, [number, string, string]> = {
  'bad-key': [401, 'authentication_error', 'invalid api key'],
  'rate-limit': [429, 'rate_limit_error', 'slow down'],
  'server-error': [500, 'api_error', 'internal error'],
  'too-long': [400, 'invalid_request_error', 'prompt is too long: context window exceeded'],
};

function errorBody(kind: Seen['kind'], [status, type, message]: [number, string, string]) {
  if (kind === 'anthropic') return { type: 'error', error: { type, message } };
  if (kind === 'google') return { error: { code: status, message, status: type.toUpperCase() } };
  return { error: { message, type, code: type } };
}

export async function startStandIn() {
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => (raw += chunk));
    request.on('end', () => {
      const scenario = request.url!.split('/')[1]!;
      const path = request.url!.split('?')[0]!;
      const kind = kindOf(path);
      const body = JSON.parse(raw || '{}') as Record<string, unknown>;
      seen.push({ scenario, kind, path, headers: request.headers, body });
      if (scenario === 'slow') return; // never answers
      const send = (status: number, value: unknown, headers: Record<string, string> = {}) => {
        response.writeHead(status, { 'content-type': 'application/json', ...headers });
        response.end(JSON.stringify(value));
      };
      const error = ERRORS[scenario];
      if (error) return send(error[0], errorBody(kind, error), error[0] === 429 ? { 'retry-after-ms': '10' } : {});
      send(200, reply(kind, scenario, body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    seen,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
