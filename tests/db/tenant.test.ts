import type { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import { TENANT_TABLES } from '../../src/db/schema.js';
import { withTenant } from '../../src/db/tenant.js';
import { CALLERS, adminQuery, createDb } from '../helpers.js';

/**
 * These tests prove the second layer of isolation: row-level security in the
 * database. Each one runs a query that deliberately FORGETS the clinic filter,
 * the bug a tired developer (or an AI-written query) would ship, and checks
 * that Postgres still keeps the tenant's data in.
 */
describe('withTenant (database-level isolation)', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await createDb();
  });

  it('an unfiltered select only sees the caller clinic rows', async () => {
    const rows = await withTenant(db, CALLERS.junDesk, async (tx) =>
      (await tx.query<{ clinic_id: string }>('select clinic_id from patients')).rows,
    );
    expect(rows.length).toBe(5);
    expect(new Set(rows.map((r) => r.clinic_id))).toEqual(new Set(['clinic_juniper']));
  });

  it('applies to every tenant table, not just patients', async () => {
    // The seed has no audit rows or approval requests, so add some for two clinics; an empty table proves nothing.
    for (const [clinic, user] of [['clinic_juniper', 'usr_j_bill'], ['clinic_harbor', 'usr_h_bill']]) {
      await adminQuery(
        db,
        `insert into pending_actions (clinic_id, requested_by, tool, input, preview, status, created_at)
         values ($1, $2, 'refund_charge', '{}', '{}', 'pending', now())`,
        [clinic, user],
      );
      await adminQuery(
        db,
        `insert into audit_log (clinic_id, actor_id, tool, mode, input, outcome, created_at)
         values ($1, $2, 'refund_charge', 'enforce', '{}', 'executed', now())`,
        [clinic, user],
      );
    }
    for (const table of TENANT_TABLES) {
      const total = await adminQuery<{ n: number }>(db, `select count(distinct clinic_id)::int as n from ${table}`);
      expect(total[0]!.n, `${table} has rows from more than one clinic`).toBeGreaterThan(1);
      const clinics = await withTenant(db, CALLERS.harMgr, async (tx) =>
        (await tx.query<{ clinic_id: string }>(`select distinct clinic_id from ${table}`)).rows.map((r) => r.clinic_id),
      );
      expect(clinics.filter((c) => c !== 'clinic_harbor'), table).toEqual([]);
    }
  });

  it('an unfiltered update cannot touch another clinic row', async () => {
    const changed = await withTenant(db, CALLERS.junMgr, async (tx) =>
      (await tx.query(`update appointments set starts_at = '2027-01-01T00:00:00Z' where id = 'apt_2001'`)).affectedRows,
    );
    expect(changed).toBe(0);
    const [row] = await adminQuery<{ starts_at: Date }>(db, `select starts_at from appointments where id = 'apt_2001'`);
    expect(row?.starts_at.toISOString()).toBe('2026-12-08T16:00:00.000Z');
  });

  it('cannot insert a row stamped with another clinic id', async () => {
    await expect(
      withTenant(db, CALLERS.junBill, (tx) =>
        tx.query(
          `insert into refunds (id, clinic_id, charge_id, amount_cents, reason, created_by, created_at)
           values ('rfd_evil', 'clinic_redrock', 'chg_2001', 100, 'test', 'usr_j_bill', now())`,
        ),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('can only write audit rows in the session user name, and can never edit or delete them', async () => {
    const insertAs = (actor: string) =>
      withTenant(db, CALLERS.junBill, (tx) =>
        tx.query(
          `insert into audit_log (clinic_id, actor_id, tool, mode, input, outcome, created_at)
           values ('clinic_juniper', $1, 'refund_charge', 'enforce', '{}', 'executed', now())`,
          [actor],
        ),
      );
    await expect(insertAs('usr_j_mgr')).rejects.toThrow(/row-level security/i); // forging a coworker
    await insertAs('usr_j_bill'); // own name is fine


    await expect(withTenant(db, CALLERS.junMgr, (tx) => tx.query(`update audit_log set outcome = 'denied'`))).rejects.toThrow(
      /permission denied/i,
    );
    await expect(withTenant(db, CALLERS.junMgr, (tx) => tx.query('delete from audit_log'))).rejects.toThrow(
      /permission denied/i,
    );
  });

  it('cannot write an audit row into another clinic log, even in its own name', async () => {
    // Both policies must hold together: the tenant policy (own clinic) AND the restrictive actor policy (own name).
    await expect(
      withTenant(db, CALLERS.junBill, (tx) =>
        tx.query(
          `insert into audit_log (clinic_id, actor_id, tool, mode, input, outcome, created_at)
           values ('clinic_harbor', 'usr_j_bill', 'refund_charge', 'enforce', '{}', 'executed', now())`,
        ),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('runs as the restricted role, which cannot read the users table at all', async () => {
    await expect(withTenant(db, CALLERS.junMgr, (tx) => tx.query('select * from users'))).rejects.toThrow(
      /permission denied/i,
    );
  });

  it('rolls back everything when the callback throws', async () => {
    await expect(
      withTenant(db, CALLERS.junMgr, async (tx) => {
        await tx.query(`update appointments set starts_at = '2026-12-20T16:00:00Z' where id = 'apt_1001'`);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const [row] = await adminQuery<{ starts_at: Date }>(db, `select starts_at from appointments where id = 'apt_1001'`);
    expect(row?.starts_at.toISOString()).toBe('2026-12-08T16:00:00.000Z');
  });

  it('does not leak the tenant setting or role past the transaction', async () => {
    await withTenant(db, CALLERS.junMgr, async () => undefined);
    const [row] = await adminQuery<{ role: string; clinic: string | null }>(
      db,
      `select current_user as role, current_setting('app.clinic_id', true) as clinic`,
    );
    expect(row?.role).toBe('postgres');
    expect(row?.clinic ?? '').toBe('');
  });
});
