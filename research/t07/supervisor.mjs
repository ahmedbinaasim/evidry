// T07 throwaway: stands in for Evidry itself, so it can be killed mid-run.
import { BEST, METHODS } from './kill.mjs';

const [command, ...args] = process.argv.slice(2);
await METHODS[BEST](command, args, { limit: 60_000, env: process.env });
