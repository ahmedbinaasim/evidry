// `--dry-run` (spec section 3): which files would be sent and roughly what it would cost, without
// calling a model or needing a key. Later requests depend on what the model answers, so only the
// first can be shown.
import type { Settings } from '../settings.js';
import { selectFiles, type LeftOut, type SendableFile } from './files.js';
import { priceFor, pricesAreOld, PRICES_CHECKED } from './prices.js';
import { endpointOf } from './providers.js';
import { money } from './spend.js';
import { ModelConfigError } from './types.js';

export interface DryRun {
  provider: string;
  model: string;
  host: string;
  files: Omit<SendableFile, 'text'>[];
  leftOut: LeftOut[];
  inputTokens: number;
  /** What the model is assumed to write. */
  outputTokens: number;
  /** Absent when the model has no known price. */
  costUsd?: number;
  notes: string[];
}

export interface DryRunOptions {
  repository: string;
  settings: Settings;
  /** The files the command would work from. */
  files: string[];
  /** For the instructions around the files. */
  instructionTokens?: number;
  outputTokens?: number;
  env?: Record<string, string | undefined>;
  now?: Date;
}

export function dryRun(options: DryRunOptions): DryRun {
  const { settings, repository, env } = options;
  if (!settings.model) throw new ModelConfigError('No model is set. Add "model" to evidry.yaml.');
  const endpoint = endpointOf(settings.model);
  const { send, leftOut } = selectFiles(repository, options.files, settings, env);

  const inputTokens = send.reduce((sum, file) => sum + file.tokens, 0) + (options.instructionTokens ?? 1000);
  const outputTokens = options.outputTokens ?? 2000;
  const price = priceFor(settings.model.name, settings.prices);
  const costUsd = price && (inputTokens * price.input + outputTokens * price.output) / 1_000_000;

  const notes = ['Nothing was sent. Later requests depend on the replies and cannot be shown exactly.'];
  if (!price) notes.push(`No price is known for ${settings.model.name}: set "prices" in evidry.yaml or "token_limit".`);
  else if (pricesAreOld(options.now)) notes.push(`Built-in prices were last checked on ${PRICES_CHECKED} and may be out of date.`);
  const replaced = send.reduce((n, file) => n + Object.values(file.redactions).reduce((a, b) => a + b, 0), 0);
  if (replaced > 0) notes.push(`${replaced} secret(s) in these files would be replaced before sending.`);

  return {
    provider: endpoint.provider,
    model: settings.model.name,
    host: new URL(endpoint.url).host,
    files: send.map(({ path, tokens, redactions }) => ({ path, tokens, redactions })),
    leftOut,
    inputTokens,
    outputTokens,
    costUsd,
    notes,
  };
}

export function formatDryRun(report: DryRun): string {
  const lines = [
    `Would send to ${report.provider} (${report.host}), model ${report.model}:`,
    ...report.files.map((file) => `  ${file.path}  ~${file.tokens} tokens`),
    ...(report.leftOut.length ? ['Left out:', ...report.leftOut.map((l) => `  ${l.path} ${l.reason}`)] : []),
    `About ${report.inputTokens} tokens in and up to ${report.outputTokens} out` +
      (report.costUsd === undefined ? '; price unknown.' : `, roughly $${money(report.costUsd)}.`),
    ...report.notes,
  ];
  return lines.join('\n');
}
