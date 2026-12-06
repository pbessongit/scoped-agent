import type { PGlite } from '@electric-sql/pglite';
import { ROLES, type Caller, type Role } from '../types.js';

/**
 * Turns a trusted user id (from the app's session, not from the model) into
 * a Caller: which clinic they belong to and what role they hold.
 * Returns null for unknown or deactivated users.
 *
 * This runs as the bootstrap (admin) connection on purpose: it is the
 * authentication step that decides which tenant the rest of the request is
 * locked to, the same place a real app would read its session table.
 */
export async function resolveCaller(db: PGlite, userId: string): Promise<Caller | null> {
  const res = await db.query<{ id: string; clinic_id: string; role: string }>(
    'select id, clinic_id, role from users where id = $1 and active',
    [userId],
  );
  const row = res.rows[0];
  if (!row || !isRole(row.role)) return null;
  return { userId: row.id, clinicId: row.clinic_id, role: row.role };
}

function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}
