import type { PGlite, Transaction } from '@electric-sql/pglite';
import type { Caller } from '../types.js';

/**
 * Runs `fn` inside a transaction that is locked to the caller's tenant:
 * the connection switches to the restricted `app_user` role and sets
 * `app.clinic_id`, so Postgres row-level security applies to every query.
 * Both settings are LOCAL, so they end with the transaction.
 *
 * If `fn` throws, the transaction rolls back. Milestone 2 reuses this for
 * shadow mode: run the real write, record what it did, then roll back.
 */
export async function withTenant<T>(
  db: PGlite,
  caller: Caller,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    // Order matters: set the tenant first, then drop privileges. `set_config`
    // with is_local = true is the parameterized form of SET LOCAL, so the
    // clinic id is never spliced into SQL text.
    await tx.query("select set_config('app.clinic_id', $1, true)", [caller.clinicId]);
    await tx.query("select set_config('app.user_id', $1, true)", [caller.userId]);
    await tx.exec('set local role app_user');
    return fn(tx);
  });
}
