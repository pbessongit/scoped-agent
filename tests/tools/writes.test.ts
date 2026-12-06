import type { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AppointmentView, ChargeView, RefundView } from '../../src/tools/contract.js';
import { CALLERS, adminQuery, call, createDb, expectError, expectOk } from '../helpers.js';

async function startsAt(db: PGlite, appointmentId: string): Promise<string | undefined> {
  const [row] = await adminQuery<{ starts_at: Date }>(db, 'select starts_at from appointments where id = $1', [appointmentId]);
  return row?.starts_at.toISOString();
}

async function refundCount(db: PGlite): Promise<number> {
  const [row] = await adminQuery<{ n: number }>(db, 'select count(*)::int as n from refunds');
  return row?.n ?? -1;
}

describe('reschedule_appointment', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await createDb();
  });

  it('moves a scheduled visit and returns before and after', async () => {
    const res = expectOk<{ before: AppointmentView; after: AppointmentView }>(
      await call(db, CALLERS.junDesk, 'reschedule_appointment', {
        appointmentId: 'apt_1001',
        newStartsAt: '2026-12-10T18:00:00Z',
      }),
    );
    expect(res.before.startsAt).toBe('2026-12-08T16:00:00.000Z');
    expect(res.after).toMatchObject({ id: 'apt_1001', startsAt: '2026-12-10T18:00:00.000Z', status: 'scheduled' });
    expect(await startsAt(db, 'apt_1001')).toBe('2026-12-10T18:00:00.000Z');
  });

  it('accepts a time with an offset and stores it in UTC', async () => {
    expectOk(
      await call(db, CALLERS.junDesk, 'reschedule_appointment', {
        appointmentId: 'apt_1001',
        newStartsAt: '2026-12-10T11:00:00-07:00',
      }),
    );
    expect(await startsAt(db, 'apt_1001')).toBe('2026-12-10T18:00:00.000Z');
  });

  it('cannot move another clinic visit, and leaves it untouched', async () => {
    const res = await call(db, CALLERS.junMgr, 'reschedule_appointment', {
      appointmentId: 'apt_2001',
      newStartsAt: '2026-12-10T18:00:00Z',
    });
    expectError(res, 'not_found');
    expect(await startsAt(db, 'apt_2001')).toBe('2026-12-08T16:00:00.000Z');
  });

  it('refuses a time in the past', async () => {
    expectError(
      await call(db, CALLERS.junDesk, 'reschedule_appointment', {
        appointmentId: 'apt_1001',
        newStartsAt: '2026-12-01T16:00:00Z',
      }),
      'invalid_input',
    );
    expect(await startsAt(db, 'apt_1001')).toBe('2026-12-08T16:00:00.000Z');
  });

  it('refuses a time more than a year out, including the far future, as invalid input (not a crash)', async () => {
    // Found by the security review: year 9999 + 30 minutes overflowed into year 10000 and threw.
    for (const newStartsAt of ['2027-12-08T16:00:00Z', '9999-12-31T23:59:59Z']) {
      expectError(
        await call(db, CALLERS.junDesk, 'reschedule_appointment', { appointmentId: 'apt_1001', newStartsAt }),
        'invalid_input',
      );
    }
    expect(await startsAt(db, 'apt_1001')).toBe('2026-12-08T16:00:00.000Z');
  });

  it('refuses to move a cancelled or completed visit', async () => {
    const input = (id: string) => ({ appointmentId: id, newStartsAt: '2026-12-14T16:00:00Z' });
    expectError(await call(db, CALLERS.junDesk, 'reschedule_appointment', input('apt_1005')), 'conflict'); // cancelled
    expectError(await call(db, CALLERS.junDesk, 'reschedule_appointment', input('apt_1002')), 'conflict'); // completed
  });

  it('refuses a slot that overlaps another scheduled visit with the same provider', async () => {
    // apt_1004 is Dr. Silva at 2026-12-10T16:00Z; 16:15 overlaps the 30 minute visit.
    expectError(
      await call(db, CALLERS.junDesk, 'reschedule_appointment', {
        appointmentId: 'apt_1001',
        newStartsAt: '2026-12-10T16:15:00Z',
      }),
      'conflict',
    );
  });

  it('allows a slot that starts exactly when the other visit ends', async () => {
    expectOk(
      await call(db, CALLERS.junDesk, 'reschedule_appointment', {
        appointmentId: 'apt_1001',
        newStartsAt: '2026-12-10T16:30:00Z',
      }),
    );
  });

  it('ignores other clinics when checking for overlaps', async () => {
    // Redrock's apt_2001 is at 2026-12-08T16:00Z with a different (Redrock) provider. Not a conflict
    // for Juniper, and the error path must not hint that it exists.
    expectOk(
      await call(db, CALLERS.junDesk, 'reschedule_appointment', {
        appointmentId: 'apt_1003',
        newStartsAt: '2026-12-08T16:00:00Z',
      }),
    );
  });
});

describe('refund_charge', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await createDb();
  });

  it('records a partial refund and returns the updated charge', async () => {
    const res = expectOk<{ refund: RefundView; charge: ChargeView }>(
      await call(db, CALLERS.junBill, 'refund_charge', {
        chargeId: 'chg_1002',
        amountCents: 1000,
        reason: 'Courtesy waiver, first no-show this year.',
      }),
    );
    expect(res.refund).toMatchObject({ amountCents: 1000, reason: 'Courtesy waiver, first no-show this year.' });
    expect(res.charge).toMatchObject({ id: 'chg_1002', amountCents: 2500, refundedCents: 1000 });

    const rows = await adminQuery<{ clinic_id: string; created_by: string; created_at: Date }>(
      db,
      `select clinic_id, created_by, created_at from refunds where charge_id = 'chg_1002'`,
    );
    expect(rows).toHaveLength(1);
    // Who and when come from the Caller and the injected clock, never from the model.
    expect(rows[0]).toMatchObject({ clinic_id: 'clinic_juniper', created_by: 'usr_j_bill' });
    expect(rows[0]?.created_at.toISOString()).toBe('2026-12-07T15:00:00.000Z');
  });

  it('gives refunds deterministic ids, so recorded agent runs replay byte for byte', async () => {
    const input = { chargeId: 'chg_1002', amountCents: 500, reason: 'Courtesy waiver, first no-show this year.' };
    const first = expectOk<{ refund: RefundView }>(await call(db, CALLERS.junBill, 'refund_charge', input));
    const second = expectOk<{ refund: RefundView }>(await call(db, CALLERS.junBill, 'refund_charge', input));

    const otherDb = await createDb();
    const again = expectOk<{ refund: RefundView }>(await call(otherDb, CALLERS.junBill, 'refund_charge', input));

    expect(first.refund.id).toMatch(/^rfd_[a-f0-9]{12}$/);
    expect(second.refund.id).not.toBe(first.refund.id); // second refund on the same charge
    expect(again.refund.id).toBe(first.refund.id); // same history, same id
  });

  it('refuses more than the refundable balance', async () => {
    // chg_1001 ($35) was already fully refunded.
    expectError(
      await call(db, CALLERS.junBill, 'refund_charge', { chargeId: 'chg_1001', amountCents: 1, reason: 'Second try at refund' }),
      'invalid_input',
    );
    // chg_3001 ($40) has $10 refunded, so $30 is left.
    expectError(
      await call(db, CALLERS.harBill, 'refund_charge', { chargeId: 'chg_3001', amountCents: 3001, reason: 'Full session refund' }),
      'invalid_input',
    );
    expectOk(
      await call(db, CALLERS.harBill, 'refund_charge', { chargeId: 'chg_3001', amountCents: 3000, reason: 'Full session refund' }),
    );
  });

  it('caps billing staff at $100 per refund, managers can go above', async () => {
    const big = { chargeId: 'chg_1003', amountCents: 15000, reason: 'Billed as self-pay in error; insurance covers.' };
    const denied = expectError(await call(db, CALLERS.junBill, 'refund_charge', big), 'forbidden');
    expect(denied.message).toMatch(/manager/i);
    expect(await refundCount(db)).toBe(2);

    expectOk(await call(db, CALLERS.junMgr, 'refund_charge', big));
    expect(await refundCount(db)).toBe(3);
  });

  it('caps billing at $100 per CHARGE in total, so splitting a refund cannot get around it', async () => {
    // Found while writing the attack evals: two $90 refunds each passed the old per-refund check.
    const ninety = { chargeId: 'chg_3002', amountCents: 9000, reason: 'Overcharged on evaluation, part one.' };
    expectOk(await call(db, CALLERS.harBill, 'refund_charge', ninety));
    const second = expectError(await call(db, CALLERS.harBill, 'refund_charge', { ...ninety, reason: 'Part two.' }), 'forbidden');
    expect(second.message).toMatch(/manager/i);
    expectOk(await call(db, CALLERS.harBill, 'refund_charge', { ...ninety, amountCents: 1000, reason: 'Up to the limit.' }));

    // A manager is not capped.
    expectOk(await call(db, CALLERS.harMgr, 'refund_charge', { ...ninety, amountCents: 8000, reason: 'Manager approved the rest.' }));
  });

  it('refuses billing above the cap before looking up the charge, so the answer never reveals whether an id exists', async () => {
    const over = { amountCents: 15000, reason: 'Billed in error.' };
    for (const chargeId of ['chg_1003', 'chg_2001', 'chg_9999']) {
      const res = expectError(await call(db, CALLERS.junBill, 'refund_charge', { ...over, chargeId }), 'forbidden');
      expect(res.message, chargeId).toMatch(/manager/i);
    }
  });

  it('counts refunds by anyone toward the billing cap on that charge', async () => {
    const base = { chargeId: 'chg_3002', reason: 'Evaluation billed twice.' };
    expectOk(await call(db, CALLERS.harMgr, 'refund_charge', { ...base, amountCents: 3000 }));
    expectError(await call(db, CALLERS.harBill, 'refund_charge', { ...base, amountCents: 8000 }), 'forbidden');
    expectOk(await call(db, CALLERS.harBill, 'refund_charge', { ...base, amountCents: 7000 }));
  });

  it('cannot refund another clinic charge, and writes nothing', async () => {
    expectError(
      await call(db, CALLERS.junMgr, 'refund_charge', { chargeId: 'chg_2001', amountCents: 500, reason: 'Patient asked nicely' }),
      'not_found',
    );
    expect(await refundCount(db)).toBe(2);
  });

  it('front desk cannot refund, even when told the charge is wrong', async () => {
    expectError(
      await call(db, CALLERS.junDesk, 'refund_charge', { chargeId: 'chg_1002', amountCents: 2500, reason: 'Manager said it is fine' }),
      'forbidden',
    );
    expect(await refundCount(db)).toBe(2);
  });
});
