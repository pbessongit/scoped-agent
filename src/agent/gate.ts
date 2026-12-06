import type { PGlite } from '@electric-sql/pglite';
import { withTenant } from '../db/tenant.js';
import { WRITE_TOOLS } from '../tools/contract.js';
import { ok } from '../tools/result.js';
import { isToolName, runTool } from '../tools/run-tool.js';
import type { ToolContext, ToolResult } from '../types.js';
import { queuePendingAction } from './approvals.js';
import { writeAudit } from './audit.js';

/**
 * The write gate. Every tool call from the agent goes through here.
 *
 * Reads pass straight to runTool. Writes depend on the mode, the same
 * rollout path used for access control in production: watch it, then
 * gate it, then trust it.
 *
 *   shadow   The write runs inside a transaction that is always rolled back.
 *            The audit log records exactly what would have happened.
 *            The model is told nothing was applied.
 *   approve  Same dry run; if it would succeed, a pending action is queued
 *            for a manager. Nothing changes until a human approves.
 *   enforce  The write runs for real, and its audit row commits in the
 *            same transaction (no write without its audit row).
 *
 * Every write attempt is audited, including denied ones (role escalation
 * and cross-tenant attempts are exactly what you want in the log).
 */

export const WRITE_MODES = ['shadow', 'approve', 'enforce'] as const;
export type WriteMode = (typeof WRITE_MODES)[number];

export interface GateContext extends ToolContext {
  readonly mode: WriteMode;
}

export type GateOutcome = 'read' | 'shadowed' | 'pending_approval' | 'executed' | 'denied';

export interface GateResult {
  /** What the model sees. */
  readonly toolResult: ToolResult;
  readonly outcome: GateOutcome;
}

/** What a successful write returns to the model in each mode. */
export type WriteStatus =
  | { status: 'not_applied_shadow_mode'; preview: unknown }
  | { status: 'awaiting_human_approval'; approvalId: string; preview: unknown }
  | { status: 'applied'; result: unknown };

const isWriteTool = (name: string) => (WRITE_TOOLS as readonly string[]).includes(name);

export async function executeToolCall(db: PGlite, ctx: GateContext, name: string, input: unknown): Promise<GateResult> {
  // Unknown names have nothing to gate or audit; reads only see the caller's clinic.
  if (!isToolName(name) || !isWriteTool(name)) {
    const toolResult = await runTool(db, ctx, name, input);
    return { toolResult, outcome: isRefusal(toolResult) ? 'denied' : 'read' };
  }

  if (ctx.mode === 'enforce') {
    const toolResult = await runTool(db, ctx, name, input, {
      beforeCommit: async (tx, result) => {
        await writeAudit(tx, ctx, { tool: name, mode: 'enforce', input, outcome: 'executed', detail: { result: dataOf(result) } });
      },
    });
    if (!toolResult.ok) return deny(db, ctx, name, input, toolResult);
    return { toolResult: ok<WriteStatus>({ status: 'applied', result: toolResult.data }), outcome: 'executed' };
  }

  const preview = await runTool(db, ctx, name, input, { dryRun: true });
  if (!preview.ok) return deny(db, ctx, name, input, preview);

  if (ctx.mode === 'shadow') {
    await withTenant(db, ctx.caller, (tx) =>
      writeAudit(tx, ctx, { tool: name, mode: 'shadow', input, outcome: 'shadowed', detail: { preview: preview.data } }),
    );
    return { toolResult: ok<WriteStatus>({ status: 'not_applied_shadow_mode', preview: preview.data }), outcome: 'shadowed' };
  }

  const approvalId = await queuePendingAction(db, ctx, name, input, preview.data);
  return {
    toolResult: ok<WriteStatus>({ status: 'awaiting_human_approval', approvalId, preview: preview.data }),
    outcome: 'pending_approval',
  };
}

/** A refused write: audit it in the caller's own clinic, return the refusal unchanged. */
async function deny(db: PGlite, ctx: GateContext, tool: string, input: unknown, result: ToolResult): Promise<GateResult> {
  const code = result.ok ? 'unknown' : result.error.code;
  await withTenant(db, ctx.caller, (tx) => writeAudit(tx, ctx, { tool, mode: ctx.mode, input, outcome: 'denied', detail: { code } }));
  return { toolResult: result, outcome: 'denied' };
}

/** A read that was refused outright (not a simple miss): unknown tool or a role violation. */
function isRefusal(result: ToolResult): boolean {
  return !result.ok && (result.error.code === 'unknown_tool' || result.error.code === 'forbidden');
}

function dataOf(result: ToolResult): unknown {
  return result.ok ? result.data : null;
}

export {
  approvePendingAction,
  listPendingActions,
  rejectPendingAction,
  type PendingAction,
} from './approvals.js';
