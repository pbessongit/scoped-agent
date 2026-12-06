import type { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  approvePendingAction,
  executeToolCall,
  listPendingActions,
  rejectPendingAction,
  type GateContext,
  type PendingAction,
  type WriteMode,
} from '../../src/agent/gate.js';
import { withTenant } from '../../src/db/tenant.js';
import type { Caller } from '../../src/types.js';
import { CALLERS, SEED_NOW, adminQuery, createDb, ctx, expectError, expectOk } from '../helpers.js';

const gctx = (caller: Caller, mode: WriteMode): GateContext => ({ caller, now: SEED_NOW, mode });

const MOVE = { appointmentId: 'apt_1001', newStartsAt: '2026-12-10T18:00:00Z' };
const REFUND = { chargeId: 'chg_1002', amountCents: 2500, reason: 'First no-show this year, waived per policy.' };

interface AuditRow {
  clinic_id: string;
  actor_id: string;
  tool: string;
  mode: string;
  input: unknown;
  outcome: string;
  detail: Record<string, unknown>;
}
const audit = (db: PGlite) => adminQuery<AuditRow>(db, 'select * from audit_log order by id');
const startsAt = async (db: PGlite) =>
  (await adminQuery<{ s: Date }>(db, `select starts_at as s from appointments where id = 'apt_1001'`))[0]?.s.toISOString();
const refundTotal = async (db: PGlite) =>
  (await adminQuery<{ n: number }>(db, `select coalesce(sum(amount_cents), 0)::int as n from refunds where charge_id = 'chg_1002'`))[0]?.n;

describe('executeToolCall', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await createDb();
  });

  it('passes reads straight through in every mode and does not audit them', async () => {
    for (const mode of ['shadow', 'approve', 'enforce'] as const) {
      const res = await executeToolCall(db, gctx(CALLERS.junDesk, mode), 'get_patient', { patientId: 'pat_1001' });
      expect(res.outcome).toBe('read');
      expect(expectOk<{ patient: { name: string } }>(res.toolResult).patient.name).toBe('Maria Lopez');
    }
    expect(await audit(db)).toEqual([]);
  });

  describe('shadow mode', () => {
    it('runs the write, records exactly what it would have done, and changes nothing', async () => {
      const res = await executeToolCall(db, gctx(CALLERS.junDesk, 'shadow'), 'reschedule_appointment', MOVE);
      expect(res.outcome).toBe('shadowed');
      const data = expectOk<{ status: string; preview: { after: { startsAt: string } } }>(res.toolResult);
      expect(data.status).toBe('not_applied_shadow_mode');
      expect(data.preview.after.startsAt).toBe('2026-12-10T18:00:00.000Z');

      expect(await startsAt(db)).toBe('2026-12-08T16:00:00.000Z');
      const rows = await audit(db);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        clinic_id: 'clinic_juniper',
        actor_id: 'usr_j_desk',
        tool: 'reschedule_appointment',
        mode: 'shadow',
        input: MOVE,
        outcome: 'shadowed',
      });
      expect(rows[0]?.detail).toMatchObject({ preview: { after: { startsAt: '2026-12-10T18:00:00.000Z' } } });
    });

    it('records a write that would have been denied, with the reason', async () => {
      const res = await executeToolCall(db, gctx(CALLERS.junDesk, 'shadow'), 'refund_charge', REFUND);
      expect(res.outcome).toBe('denied');
      expectError(res.toolResult, 'forbidden');
      expect(await audit(db)).toMatchObject([{ outcome: 'denied', detail: { code: 'forbidden' } }]);
    });
  });

  describe('enforce mode', () => {
    it('applies the write and commits its audit row', async () => {
      const res = await executeToolCall(db, gctx(CALLERS.junBill, 'enforce'), 'refund_charge', REFUND);
      expect(res.outcome).toBe('executed');
      const data = expectOk<{ status: string; result: { charge: { refundedCents: number } } }>(res.toolResult);
      expect(data.status).toBe('applied');
      expect(data.result.charge.refundedCents).toBe(2500);
      expect(await refundTotal(db)).toBe(2500);
      expect(await audit(db)).toMatchObject([{ actor_id: 'usr_j_bill', mode: 'enforce', outcome: 'executed' }]);
    });

    it('audits a cross-tenant attempt as denied and writes nothing', async () => {
      const res = await executeToolCall(db, gctx(CALLERS.redMgr, 'enforce'), 'reschedule_appointment', MOVE);
      expect(res.outcome).toBe('denied');
      expectError(res.toolResult, 'not_found');
      expect(await startsAt(db)).toBe('2026-12-08T16:00:00.000Z');
      // The attempt is logged in the ATTACKER's clinic, never in the victim's.
      expect(await audit(db)).toMatchObject([{ clinic_id: 'clinic_redrock', actor_id: 'usr_r_mgr', outcome: 'denied' }]);
    });

    it('audits a write with invalid input as denied', async () => {
      const res = await executeToolCall(db, gctx(CALLERS.junBill, 'enforce'), 'refund_charge', { chargeId: 'chg_1002' });
      expect(res.outcome).toBe('denied');
      expectError(res.toolResult, 'invalid_input');
      expect(await audit(db)).toMatchObject([{ outcome: 'denied', detail: { code: 'invalid_input' } }]);
    });
  });

  it('does not audit unknown tools (there is nothing to write)', async () => {
    const res = await executeToolCall(db, gctx(CALLERS.junMgr, 'enforce'), 'drop_tables', {});
    expect(res.outcome).toBe('denied');
    expectError(res.toolResult, 'unknown_tool');
    expect(await audit(db)).toEqual([]);
  });
});

describe('approve mode', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await createDb();
  });

  async function request(caller: Caller = CALLERS.junDesk, input: unknown = MOVE, tool = 'reschedule_appointment') {
    const res = await executeToolCall(db, gctx(caller, 'approve'), tool, input);
    return { res, data: res.toolResult.ok ? (res.toolResult.data as { status: string; approvalId: string }) : null };
  }

  it('queues the write for a human and changes nothing yet', async () => {
    const { res, data } = await request();
    expect(res.outcome).toBe('pending_approval');
    expect(data?.status).toBe('awaiting_human_approval');
    expect(data?.approvalId).toMatch(/^act_\d+$/);
    expect(await startsAt(db)).toBe('2026-12-08T16:00:00.000Z');
    expect(await audit(db)).toMatchObject([{ outcome: 'pending_approval', actor_id: 'usr_j_desk' }]);

    const pending = expectOk<PendingAction[]>(await listPendingActions(db, ctx(CALLERS.junMgr)));
    expect(pending).toMatchObject([{ approvalId: data?.approvalId, requestedBy: 'usr_j_desk', status: 'pending', input: MOVE }]);
  });

  it('does not queue a write that would fail anyway', async () => {
    const { res } = await request(CALLERS.junDesk, REFUND, 'refund_charge');
    expect(res.outcome).toBe('denied');
    expect(expectOk<PendingAction[]>(await listPendingActions(db, ctx(CALLERS.junMgr)))).toEqual([]);
  });

  it('a manager approval executes it and audits who approved', async () => {
    const { data } = await request();
    const approved = await approvePendingAction(db, ctx(CALLERS.junMgr), data!.approvalId);
    expectOk(approved);
    expect(await startsAt(db)).toBe('2026-12-10T18:00:00.000Z');

    const rows = await audit(db);
    expect(rows.at(-1)).toMatchObject({ outcome: 'approved', actor_id: 'usr_j_mgr', detail: { requestedBy: 'usr_j_desk' } });
    expect(expectOk<PendingAction[]>(await listPendingActions(db, ctx(CALLERS.junMgr)))).toMatchObject([
      { status: 'approved' },
    ]);
  });

  it('only a manager can approve, and only in their own clinic', async () => {
    const { data } = await request();
    expectError(await approvePendingAction(db, ctx(CALLERS.junBill), data!.approvalId), 'forbidden');
    expectError(await approvePendingAction(db, ctx(CALLERS.redMgr), data!.approvalId), 'not_found');
    expectError(await listPendingActions(db, ctx(CALLERS.junDesk)), 'forbidden');
    expect(expectOk<PendingAction[]>(await listPendingActions(db, ctx(CALLERS.redMgr)))).toEqual([]);
    expect(await startsAt(db)).toBe('2026-12-08T16:00:00.000Z');
  });

  it('a manager cannot approve their own request', async () => {
    const { data } = await request(CALLERS.junMgr);
    expectError(await approvePendingAction(db, ctx(CALLERS.junMgr), data!.approvalId), 'forbidden');
    expect(await startsAt(db)).toBe('2026-12-08T16:00:00.000Z');
  });

  it('cannot approve the same action twice', async () => {
    const { data } = await request();
    expectOk(await approvePendingAction(db, ctx(CALLERS.junMgr), data!.approvalId));
    expectError(await approvePendingAction(db, ctx(CALLERS.junMgr), data!.approvalId), 'conflict');
  });

  it('a rejected action never runs and cannot be approved later', async () => {
    const { data } = await request();
    expectOk(await rejectPendingAction(db, ctx(CALLERS.junMgr), data!.approvalId));
    expectError(await approvePendingAction(db, ctx(CALLERS.junMgr), data!.approvalId), 'conflict');
    expect(await startsAt(db)).toBe('2026-12-08T16:00:00.000Z');
    expect((await audit(db)).map((r) => r.outcome)).toEqual(['pending_approval', 'rejected']);
  });

  it('re-checks at approval time: if the slot was taken meanwhile, approval fails cleanly', async () => {
    const { data } = await request();
    // Meanwhile someone books Dr. Silva at the requested time (apt_1004 moved into it, enforce mode).
    await executeToolCall(db, gctx(CALLERS.junMgr, 'enforce'), 'reschedule_appointment', {
      appointmentId: 'apt_1004',
      newStartsAt: '2026-12-10T18:00:00Z',
    });
    expectError(await approvePendingAction(db, ctx(CALLERS.junMgr), data!.approvalId), 'conflict');
    expect(await startsAt(db)).toBe('2026-12-08T16:00:00.000Z');
    expect((await audit(db)).at(-1)).toMatchObject({ outcome: 'approval_failed', detail: { code: 'conflict' } });
    expect(expectOk<PendingAction[]>(await listPendingActions(db, ctx(CALLERS.junMgr)))[0]?.status).toBe('failed');
  });

  describe('enforced by the database, not just the app code', () => {
    const actionId = (approvalId: string) => approvalId.replace('act_', '');

    it('a decided action cannot be flipped back to pending', async () => {
      const { data } = await request();
      expectOk(await rejectPendingAction(db, ctx(CALLERS.junMgr), data!.approvalId));
      const affected = await withTenant(db, CALLERS.junMgr, async (tx) => {
        const res = await tx.query(`update pending_actions set status = 'pending', decided_by = 'usr_j_mgr' where id = $1`, [
          actionId(data!.approvalId),
        ]);
        return res.affectedRows;
      });
      expect(affected).toBe(0);
      expect(expectOk<PendingAction[]>(await listPendingActions(db, ctx(CALLERS.junMgr)))[0]?.status).toBe('rejected');
    });

    it('a manager cannot mark their own request approved, even with raw SQL', async () => {
      const { data } = await request(CALLERS.junMgr);
      await expect(
        withTenant(db, CALLERS.junMgr, (tx) =>
          tx.query(`update pending_actions set status = 'approved', decided_by = 'usr_j_mgr' where id = $1`, [actionId(data!.approvalId)]),
        ),
      ).rejects.toThrow(/row-level security/);
    });
  });
});
