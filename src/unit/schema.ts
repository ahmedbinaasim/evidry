// What the model is asked to answer for `unit` (spec sections 7 and 12). The core checks these
// shapes again; a model's reply is never trusted as it stands.
import { z } from 'zod';

export const matchReply = z.object({
  functions: z.array(
    z.object({
      name: z.string().describe('The function exactly as listed, such as "src/cart.ts::subtotal".'),
      rules: z.array(z.string()).describe('IDs of the listed rules that this function is meant to obey. Empty when none applies.'),
    }),
  ),
});

export const testsReply = z.object({
  header: z.string().describe('The import and setup lines the tests need, once. Empty when none are needed.'),
  tests: z.array(
    z.object({
      name: z.string().describe('The exact name the test is declared with.'),
      rules: z.array(z.string()).describe('IDs of the rules the test checks. Empty only when the test records what the code does now.'),
      code: z.string().describe('The whole test, from its declaration to its last line, without the header.'),
    }),
  ),
});

export const repairReply = z.object({
  header: z.string(),
  code: z.string(),
});
