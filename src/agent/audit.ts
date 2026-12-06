import type { Transaction } from '@electric-sql/pglite';
import type { ToolContext } from '../types.js';

export type AuditMode = 'shadow' | 'approve' | 'enforce';
export type AuditOutcome =
  | 'shadowed'
  | 'pending_approval'
  | 'executed'
  | 'denied'
  | 'approved'
  | 'rejected'
  | 'approval_failed';

export interface AuditEntry {
  readonly tool: string;
  readonly mode: AuditMode;
  readonly input: unknown;
  readonly outcome: AuditOutcome;
  readonly detail?: Record<string, unknown>;
}

/** Model-supplied input can be anything; keep the log row bounded. */
const MAX_INPUT_CHARS = 4_000;

function boundedInput(input: unknown): string {
  const text = JSON.stringify(input ?? null);
  return text.length <= MAX_INPUT_CHARS ? text : JSON.stringify({ truncated: true, chars: text.length });
}

/**
 * Appends one audit row. Must run inside withTenant(): RLS pins clinic_id to
 * the session clinic and actor_id to the session user, so a row can only
 * ever be written in the caller's own name and clinic. app_user has no
 * update or delete grant on audit_log, so rows are append-only.
 */
export async function writeAudit(tx: Transaction, ctx: ToolContext, entry: AuditEntry): Promise<void> {
  await tx.query(
    `insert into audit_log (clinic_id, actor_id, tool, mode, input, outcome, detail, created_at)
     values ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb, $8)`,
    [
      ctx.caller.clinicId,
      ctx.caller.userId,
      entry.tool,
      entry.mode,
      boundedInput(entry.input),
      entry.outcome,
      JSON.stringify(entry.detail ?? {}),
      ctx.now.toISOString(),
    ],
  );
}
