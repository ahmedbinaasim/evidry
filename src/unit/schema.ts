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

export const breakReply = z.object({
  possible: z.boolean().describe('False when no small change to the code can break this one rule.'),
  reason: z.string().describe('When not possible, why. Otherwise empty.'),
  file: z.string().describe('The file to change, as given.'),
  find: z.string().describe('Text copied exactly from the function, occurring once in the file, which the change replaces. One line where possible.'),
  replace: z.string().describe('What it is replaced with. The code must still be valid.'),
  description: z.string().describe('One sentence saying what was changed and how that breaks the rule.'),
});

export const failureReply = z.object({
  agrees: z.boolean().describe('True only when the test, as written, states the rule correctly: its inputs and expected value are what the rule says.'),
  reason: z.string().describe('One sentence saying why, naming what in the test is right or wrong.'),
});
