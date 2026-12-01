// Copied into the project's temporary copy. Starts the Vitest that the project itself resolves,
// wherever its packages are installed: in the copy, or in a container image.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(join(process.cwd(), 'package.json'));
const manifest = require.resolve('vitest/package.json');
await import(pathToFileURL(join(dirname(manifest), 'vitest.mjs')).href);
