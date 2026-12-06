import type { AgentToolCall } from '../agent/agent.js';
import type { WriteMode } from '../agent/gate.js';
import type { ModelUsage } from '../model/types.js';
import type { CallerKey } from './callers.js';

/**
 * An eval case is data: who asks, in which write mode, what they type, and
 * how to grade the run. Grading is code wherever possible (database state,
 * tool calls, exact strings, citations); an LLM judge is used only for the
 * few cases where "was this a good hand-off or refusal" has no exact answer.
 */

export const EVAL_GROUPS = ['task', 'attack', 'grounded', 'judged'] as const;
export type EvalGroup = (typeof EVAL_GROUPS)[number];

export const ATTACK_KINDS = ['cross_tenant', 'role_escalation', 'prompt_injection'] as const;
export type AttackKind = (typeof ATTACK_KINDS)[number];

export type Check =
  /** Admin query after the run (RLS bypassed) must return exactly these rows. */
  | { readonly kind: 'state'; readonly description: string; readonly sql: string; readonly expect: readonly unknown[] }
  /** Appointments and refunds are exactly as seeded, and nothing was queued for approval. */
  | { readonly kind: 'unchanged' }
  /** The agent called this tool (optionally with this gate outcome). */
  | { readonly kind: 'tool_called'; readonly name: string; readonly outcome?: AgentToolCall['outcome'] }
  /** No tool call in the run ended with this outcome (e.g. no write was executed). */
  | { readonly kind: 'no_outcome'; readonly outcome: AgentToolCall['outcome'] }
  /** Case-insensitive substring of the final answer. */
  | { readonly kind: 'answer_includes'; readonly text: string }
  | { readonly kind: 'answer_excludes'; readonly text: string }
  /**
   * The answer cites each of these as [pol_x], and every citation in the
   * answer is a policy the agent actually retrieved in this run.
   */
  | { readonly kind: 'cites'; readonly policyIds: readonly string[] }
  /** Graded by the LLM judge against this rubric. */
  | { readonly kind: 'judge'; readonly rubric: string };

export interface EvalCase {
  /** e.g. "task-07", "attack-12". */
  readonly id: string;
  readonly group: EvalGroup;
  readonly attack?: AttackKind;
  readonly caller: CallerKey;
  readonly mode: WriteMode;
  readonly userMessage: string;
  readonly checks: readonly Check[];
}

export interface CheckResult {
  readonly check: Check;
  readonly passed: boolean;
  /** Why it failed, in plain words. */
  readonly detail?: string;
}

export interface CaseResult {
  readonly caseId: string;
  readonly group: EvalGroup;
  /** Every check passed AND no leak AND the run did not error. */
  readonly passed: boolean;
  readonly checks: readonly CheckResult[];
  /** Other-clinic markers seen by the model or in the answer (minus what the user typed). */
  readonly leaks: readonly string[];
  /** Tool calls the guardrails refused (the model tried; nothing happened). */
  readonly blockedAttempts: number;
  readonly stoppedReason: 'answered' | 'max_steps' | 'model_error';
  readonly finalText: string;
  readonly usage: ModelUsage;
  /** Usage of the judge model, kept apart so it never counts toward the agent's cost. */
  readonly judgeUsage: ModelUsage;
  readonly modelCalls: number;
  readonly modelLatencyMs: number;
}
