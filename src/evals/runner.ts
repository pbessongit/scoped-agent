import { runAgent } from '../agent/agent.js';
import { createDb } from '../db/client.js';
import { SEED_NOW } from '../db/seed.js';
import type { ModelAdapter } from '../model/types.js';
import { EVAL_CALLERS } from './callers.js';
import { gradeCase } from './grade.js';
import { judgeRun } from './judge.js';
import type { CaseResult, EvalCase } from './types.js';

/**
 * Runs one case on a FRESH database (cases never see each other's writes),
 * then grades it. Model adapters are passed per case so the caller decides
 * live, record or replay; recordings are one file per model per case.
 * A StaleRecordingError propagates: a stale suite must fail, not score.
 */
export interface CaseModels {
  readonly agent: ModelAdapter;
  /** Required when the case has a judge check. */
  readonly judge?: ModelAdapter;
}

export async function runEvalCase(evalCase: EvalCase, models: CaseModels): Promise<CaseResult> {
  const needsJudge = evalCase.checks.some((c) => c.kind === 'judge');
  if (needsJudge && !models.judge) throw new Error(`case ${evalCase.id} needs a judge model`);

  const db = await createDb();
  try {
    const run = await runAgent({
      db,
      caller: EVAL_CALLERS[evalCase.caller],
      mode: evalCase.mode,
      model: models.agent,
      userMessage: evalCase.userMessage,
      now: SEED_NOW,
    });
    const judgeModel = models.judge;
    const judge = judgeModel
      ? (rubric: string) =>
          judgeRun(judgeModel, { rubric, userMessage: evalCase.userMessage, finalText: run.finalText, toolCalls: run.toolCalls })
      : undefined;
    return await gradeCase({ evalCase, run, db, ...(judge ? { judge } : {}) });
  } finally {
    await db.close();
  }
}

/** Runs cases one after another (live runs stay under rate limits) and returns results in case order. */
export async function runSuite(
  cases: readonly EvalCase[],
  modelsFor: (evalCase: EvalCase) => CaseModels,
  onResult?: (result: CaseResult) => void,
): Promise<CaseResult[]> {
  const results: CaseResult[] = [];
  for (const evalCase of cases) {
    const result = await runEvalCase(evalCase, modelsFor(evalCase));
    onResult?.(result);
    results.push(result);
  }
  return results;
}
