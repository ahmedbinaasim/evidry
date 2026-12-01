import type { Readable } from 'node:stream';

const LIMIT = 2 * 1024 * 1024;

/** Keeps the last part of a stream, so a test that prints forever cannot use up memory. */
export function capture(stream: Readable): () => string {
  const chunks: Buffer[] = [];
  let size = 0;
  stream.on('data', (chunk: Buffer) => {
    chunks.push(chunk);
    size += chunk.length;
    while (chunks.length > 1 && size - chunks[0]!.length >= LIMIT) size -= chunks.shift()!.length;
  });
  return () => Buffer.concat(chunks).subarray(-LIMIT).toString('utf8');
}
