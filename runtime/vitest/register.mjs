// Loaded with --import into Vitest and its workers when Evidry attached the coverage package.
import { register } from 'node:module';

register('./resolve.mjs', import.meta.url, { data: process.env.EVIDRY_VITEST_TOOLS });
