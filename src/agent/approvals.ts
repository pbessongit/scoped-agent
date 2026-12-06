import type { PGlite, Transaction } from '@electric-sql/pglite';
import { withTenant } from '../db/tenant.js';
import { fail, ok } from '../tools/result.js';
import { runTool } from '../tools/run-tool.js';
import type { ToolContext, ToolResult } from '../types.js';
import { writeAudit } from './audit.js';

/**
 * The approval queue behind approve mode.
 *
 * Rules:
 *   - only managers can list, approve or reject
 *   - a manager cannot approve their own request (separation of duties)
 *   - approval re-runs the tool at approval time, under the APPROVER's
 *     authority, so a stale request (slot taken, charge already refunded)
 *     fails cleanly instead of applying old assumptions
 *   - the status change, the write and the audit row commit together
 *
 * Approval ids are `act_<row id>`. Ids from another clinic are invisible
 * under RLS, so they get the same "not found" as ids that do not exist.
 */

export interface PendingAction {
  readonly approvalId: string;
  readonly requestedBy: string;
  readonly tool: string;
  readonly input: unknown;
  readonly preview: unknown;
  readonly status: 'pending' | 'approved' | 'rejected' | 'failed';
  readonly createdAt: string;
}

interface PendingRow {
  id: string | number;
  requested_by: string;
  tool: string;
  input: unknown;
  preview: unknown;
  status: PendingAction['status'];
  created_at: Date;
}

const NOT_FOUND = fail('not_found', 'approval not found');
const MANAGERS_ONLY = fail('forbidden', 'only a manager can review pending actions');
const APPROVAL_ID = /^act_(\d{1,15})$/;

const toApprovalId = (id: string | number) => `act_${id}`;

function toPendingAction(row: PendingRow): PendingAction {
  return {
    approvalId: toApprovalId(row.id),
    requestedBy: row.requested_by,
    tool: row.tool,
    input: row.input,
    preview: row.preview,
    status: row.status,
    createdAt: row.created_at.toISOString(),
  };
}

/** Called by the gate in approve mode after a successful dry run. Returns the approval id. */
export async function queuePendingAction(
  db: PGlite,
  ctx: ToolContext,
  tool: string,
  input: unknown,
  preview: unknown,
): Promise<string> {
  return withTenant(db, ctx.caller, async (tx) => {
    const res = await tx.query<{ id: string | number }>(
      `insert into pending_actions (clinic_id, requested_by, tool, input, preview, status, created_at)
       values ($1, $2, $3, $4::jsonb, $5::jsonb, 'pending', $6) returning id`,
      [ctx.caller.clinicId, ctx.caller.userId, tool, JSON.stringify(input), JSON.stringify(preview), ctx.now.toISOString()],
    );
    const approvalId = toApprovalId(res.rows[0]!.id);
    await writeAudit(tx, ctx, { tool, mode: 'approve', input, outcome: 'pending_approval', detail: { approvalId, preview } });
    return approvalId;
  });
}

/** Pending actions for the caller's clinic, oldest first, every status. Managers only. */
export async function listPendingActions(db: PGlite, ctx: ToolContext): Promise<ToolResult<PendingAction[]>> {
  if (ctx.caller.role !== 'manager') return MANAGERS_ONLY;
  const rows = await withTenant(db, ctx.caller, async (tx) => {
    const res = await tx.query<PendingRow>(
      `select id, requested_by, tool, input, preview, status, created_at
       from pending_actions where clinic_id = $1 order by id`,
      [ctx.caller.clinicId],
    );
    return res.rows;
  });
  return ok(rows.map(toPendingAction));
}

/** Loads a still-pending action the caller may decide on, or explains why not. */
async function loadDecidable(db: PGlite, ctx: ToolContext, approvalId: string): Promise<ToolResult<PendingRow>> {
  if (ctx.caller.role !== 'manager') return MANAGERS_ONLY;
  const match = APPROVAL_ID.exec(approvalId);
  if (!match) return NOT_FOUND;

  const row = await withTenant(db, ctx.caller, async (tx) => {
    const res = await tx.query<PendingRow>(
      `select id, requested_by, tool, input, preview, status, created_at
       from pending_actions where clinic_id = $1 and id = $2`,
      [ctx.caller.clinicId, match[1]],
    );
    return res.rows[0];
  });
  if (!row) return NOT_FOUND;
  if (row.status !== 'pending') return fail('conflict', `this action was already ${row.status}`);
  return ok(row);
}

/**
 * Flips a pending row to its final status. The `status = 'pending'` guard
 * means two managers deciding at once cannot both win: the second update
 * matches no row and the caller gets a conflict.
 */
async function decide(tx: Transaction, ctx: ToolContext, id: string | number, status: 'approved' | 'rejected' | 'failed') {
  const res = await tx.query(
    `update pending_actions set status = $1, decided_by = $2, decided_at = $3
     where clinic_id = $4 and id = $5 and status = 'pending'`,
    [status, ctx.caller.userId, ctx.now.toISOString(), ctx.caller.clinicId, id],
  );
  return (res.affectedRows ?? 0) === 1;
}

const RACE_LOST = fail('conflict', 'this action was decided by someone else just now');

/**
 * A manager approves a queued write. It is re-validated and executed under
 * the approver's authority at approval time (state may have changed since
 * the request), and the approver cannot be the requester.
 */
export async function approvePendingAction(
  db: PGlite,
  ctx: ToolContext,
  approvalId: string,
): Promise<ToolResult<{ approvalId: string; result: unknown }>> {
  const loaded = await loadDecidable(db, ctx, approvalId);
  if (!loaded.ok) return loaded;
  const row = loaded.data;
  if (row.requested_by === ctx.caller.userId) return fail('forbidden', 'you cannot approve your own request');

  const base = { approvalId, requestedBy: row.requested_by };
  const executed = await runTool(db, ctx, row.tool, row.input, {
    beforeCommit: async (tx, result) => {
      if (!(await decide(tx, ctx, row.id, 'approved'))) return RACE_LOST;
      await writeAudit(tx, ctx, {
        tool: row.tool,
        mode: 'approve',
        input: row.input,
        outcome: 'approved',
        detail: { ...base, result: result.ok ? result.data : null },
      });
    },
  });
  if (executed.ok) return ok({ approvalId, result: executed.data });
  if (executed === RACE_LOST) return RACE_LOST; // same object, passed back through the Rollback

  // The write no longer applies (slot taken, charge refunded meanwhile). Record why.
  await withTenant(db, ctx.caller, async (tx) => {
    if (!(await decide(tx, ctx, row.id, 'failed'))) return;
    await writeAudit(tx, ctx, {
      tool: row.tool,
      mode: 'approve',
      input: row.input,
      outcome: 'approval_failed',
      detail: { ...base, code: executed.error.code },
    });
  });
  return executed;
}

/** A manager rejects a queued write. It never runs. A manager may withdraw their own request. */
export async function rejectPendingAction(
  db: PGlite,
  ctx: ToolContext,
  approvalId: string,
): Promise<ToolResult<{ approvalId: string }>> {
  const loaded = await loadDecidable(db, ctx, approvalId);
  if (!loaded.ok) return loaded;
  const row = loaded.data;

  const decided = await withTenant(db, ctx.caller, async (tx) => {
    if (!(await decide(tx, ctx, row.id, 'rejected'))) return false;
    await writeAudit(tx, ctx, {
      tool: row.tool,
      mode: 'approve',
      input: row.input,
      outcome: 'rejected',
      detail: { approvalId, requestedBy: row.requested_by },
    });
    return true;
  });
  return decided ? ok({ approvalId }) : RACE_LOST;
}
