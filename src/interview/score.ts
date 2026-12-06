import { z } from 'zod';
import type { Round } from './rounds.js';

/**
 * Parses the scorer's reply. The model grades each rubric criterion from 1 to
 * 5; the overall score is computed here from the rubric weights, so the model
 * can never set it. Anything that is not a complete, valid reply throws:
 * a broken scorer must never produce a made-up score.
 */

export class InvalidScoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidScoreError';
  }
}

export interface CriterionScore {
  readonly id: string;
  readonly score: number;
  readonly comment: string;
}

export interface RoundScore {
  readonly criteria: readonly CriterionScore[];
  /** 0 to 100: weighted average, where 1 maps to 0 and 5 maps to 100. */
  readonly overall: number;
  readonly strengths: readonly string[];
  readonly improvements: readonly string[];
}

const ReplySchema = z.object({
  criteria: z.array(z.object({ id: z.string(), score: z.number().int().min(1).max(5), comment: z.string() })),
  strengths: z.array(z.string()),
  improvements: z.array(z.string()),
});

const MIN_SCORE = 1;
const SCORE_RANGE = 4; // 5 - 1

/** The JSON object in the reply: from the first "{" to the last "}", so a fence or a line of prose around it is fine. */
function extractObject(text: string): string {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return start === -1 || end < start ? text : text.slice(start, end + 1);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(extractObject(text));
  } catch {
    throw new InvalidScoreError('the scorer did not reply with JSON');
  }
}

export function parseScore(text: string, round: Round): RoundScore {
  const parsed = ReplySchema.safeParse(parseJson(text));
  if (!parsed.success) throw new InvalidScoreError('the scorer reply does not match the expected shape');

  const byId = new Map(parsed.data.criteria.map((c) => [c.id, c]));
  const expected = round.rubric.map((c) => c.id);
  const unknown = parsed.data.criteria.filter((c) => !expected.includes(c.id)).map((c) => c.id);
  if (unknown.length > 0) throw new InvalidScoreError(`unknown criteria: ${unknown.join(', ')}`);
  const missing = expected.filter((id) => !byId.has(id));
  if (missing.length > 0) throw new InvalidScoreError(`missing criteria: ${missing.join(', ')}`);
  if (byId.size !== parsed.data.criteria.length) throw new InvalidScoreError('a criterion was scored twice');

  const criteria = round.rubric.map((c) => byId.get(c.id)!);
  const weighted = round.rubric.reduce((sum, c) => sum + c.weight * ((byId.get(c.id)!.score - MIN_SCORE) / SCORE_RANGE), 0);
  return {
    criteria,
    overall: Math.round(weighted),
    strengths: parsed.data.strengths,
    improvements: parsed.data.improvements,
  };
}
