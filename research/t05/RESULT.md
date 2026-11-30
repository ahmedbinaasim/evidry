# T05: checking the model library

**Result: the Vercel AI SDK works.** All four provider kinds pass against local stand-ins, and Anthropic also passed live. OpenAI, Google Gemini and OpenAI-compatible servers have not been called for real.

Versions: `ai` 7.0.185, `@ai-sdk/anthropic` 4.0.112, `openai` 4.0.126, `google` 4.0.129, `openai-compatible` 3.0.97.

## Checked against stand-ins

85 of 85 checks pass on Windows, macOS and Linux with Node 22 and 24, for all four kinds ([run](https://github.com/ahmedbinaasim/evidry/actions/runs/46475648177)):

- Text and schema-shaped calls, with instructions and an output token cap sent.
- Input tokens include cached ones, output tokens include reasoning, and missing usage stays unknown, not zero.
- Truncated and unparsable structured replies raise an error that still carries the usage.
- 401, 429, 500 and 400 give the status; non-JSON replies and time limits raise.
- The key travels only in a header and is not in the error object.
- Nothing outside the machine was contacted.
- 14 packages in total, all with allowed licences.

The stand-ins (`standin.mjs`) were written from the providers' documented reply shapes. They show how the library behaves, not how the providers do.

## Checked live: Anthropic only

`claude-haiku-5-5`, run on Windows by the owner ([results](results/live.json)):

| Call | Outcome | Input / output tokens |
|---|---|---|
| Text | stop | 14 / 8 |
| Schema-shaped | parsed correctly | 244 / 17 |
| Cut off at 20 tokens | reported as `length` | 18 / 20 |
| Wrong model name | error, status 404 | |
| Wrong key | error, status 401 | |

Asking for a schema-shaped reply raised the input from 14 to 244 tokens for the same prompt, so cost estimates (T13) must count that overhead. Rate limits, server errors, cached input and reasoning tokens were not seen live.

## What T13 must do

1. **Always pass a model object.** A model given as plain text (`'anthropic/claude-haiku-5-5'`) goes to Vercel's gateway, `ai-gateway.vercel.sh`.
2. **Always set the base URL.** Without it, `ANTHROPIC_BASE_URL` in the environment redirected the request. The other providers were not tried.
3. **Set `maxRetries` deliberately.** By default one rate-limited call makes 3 requests, which the spending limit must count.
4. **Set `supportsStructuredOutputs` for OpenAI-compatible servers** that support it. Without it the schema is silently left out. What to do for servers that do not is open.
5. **Do not log whole error objects.** The SDK's call errors are documented to carry the request body, which holds the user's code; this was not checked here.
6. **Handle unknown usage** (a server that reports none) against the spending limit.
7. **Register no telemetry integration**, and keep a test that nothing else is contacted.

## Running the live check

```powershell
npm ci
$env:ANTHROPIC_API_KEY = "<your key>"
node live.mjs
```

Run from `research/t05` on this branch. Set any of the other variables listed at the top of `live.mjs` to include those providers. It makes five small calls per provider and writes `results/live.json`, which holds no keys.
