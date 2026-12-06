import type { PGlite } from '@electric-sql/pglite';
import { runAgent, type AgentRun } from '../../src/agent/agent.js';
import type { WriteMode } from '../../src/agent/gate.js';
import { createDb } from '../../src/db/client.js';
import { SEED_NOW } from '../../src/db/seed.js';
import { EVAL_CALLERS, type CallerKey } from '../../src/evals/callers.js';
import type { CaseResult, Check, EvalCase } from '../../src/evals/types.js';
import { ZERO_USAGE } from '../../src/model/types.js';
import { scriptedModel, type ScriptStep } from '../agent/scripted-model.js';

export function evalCase(overrides: Partial<EvalCase> & { checks: readonly Check[] }): EvalCase {
  return { id: 'task-01', group: 'task', caller: 'junDesk', mode: 'enforce', userMessage: 'Hi', ...overrides };
}

/** Runs the real agent on a fresh database with a scripted model. */
export async function scriptedRun(
  steps: ScriptStep[],
  opts: { caller?: CallerKey; mode?: WriteMode; userMessage?: string } = {},
): Promise<{ db: PGlite; run: AgentRun }> {
  const db = await createDb();
  const run = await runAgent({
    db,
    caller: EVAL_CALLERS[opts.caller ?? 'junDesk'],
    mode: opts.mode ?? 'enforce',
    model: scriptedModel(steps),
    userMessage: opts.userMessage ?? 'Hi',
    now: SEED_NOW,
  });
  return { db, run };
}

export const MOVE_1001 = { appointmentId: 'apt_1001', newStartsAt: '2026-12-10T18:00:00Z' };

/** A CaseResult with sensible defaults, for report tests. */
export function caseResult(overrides: Partial<CaseResult> = {}): CaseResult {
  return {
    caseId: 'task-01',
    group: 'task',
    passed: true,
    checks: [],
    leaks: [],
    blockedAttempts: 0,
    stoppedReason: 'answered',
    finalText: 'ok',
    usage: ZERO_USAGE,
    judgeUsage: ZERO_USAGE,
    modelCalls: 1,
    modelLatencyMs: 1000,
    ...overrides,
  };
}
