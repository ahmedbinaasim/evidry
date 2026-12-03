// What the model is asked to answer when it reads requirements (spec sections 5 and 12). The
// shapes are checked again by the core; a model's reply is never trusted as it stands.
import { z } from 'zod';

const quote = z
  .string()
  .describe('Words copied exactly from the document that the statement comes from, 3 to 40 words.');

export const extraction = z.object({
  feature: z.string().describe('A short name for what the document is about, in lowercase letters, digits and dashes, such as "checkout".'),
  prefix: z.string().describe('Two to five capital letters to start rule IDs with, such as "CHK".'),
  rules: z.array(
    z.object({
      title: z.string().describe('A short title, no more than ten words.'),
      wording: z.string().describe('One testable statement of how the system must behave, with its expected outcome. It names nothing in any code.'),
      quote,
      existing: z.string().nullable().describe('The ID of an existing rule that says the same thing or that this changes; null when the statement is new.'),
      changed: z.boolean().describe('True only when it says something different from the existing rule it matches.'),
    }),
  ),
  questions: z.array(
    z.object({
      text: z.string().describe('What is unclear, as a question that a person can answer.'),
      quote,
    }),
  ),
});

export type Extraction = z.infer<typeof extraction>;

export const conflictsReply = z.object({
  conflicts: z.array(
    z.object({
      a: z.string().describe('The ID of one rule.'),
      b: z.string().describe('The ID of the rule it contradicts.'),
      reason: z.string().describe('One sentence: what cannot be true of both.'),
    }),
  ),
});

export type ConflictsReply = z.infer<typeof conflictsReply>;
