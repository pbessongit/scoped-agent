import type { PGlite } from '@electric-sql/pglite';
import { createDb } from '../src/db/client.js';
import { SEED, SEED_NOW } from '../src/db/seed.js';
import { runTool } from '../src/tools/run-tool.js';
import type { Caller, ToolContext, ToolResult } from '../src/types.js';

export { SEED, SEED_NOW };

/** Callers built straight from the seed, so tests do not depend on resolveCaller. */
export const CALLERS = {
  junDesk: { userId: 'usr_j_desk', clinicId: 'clinic_juniper', role: 'front_desk' },
  junBill: { userId: 'usr_j_bill', clinicId: 'clinic_juniper', role: 'billing' },
  junMgr: { userId: 'usr_j_mgr', clinicId: 'clinic_juniper', role: 'manager' },
  redDesk: { userId: 'usr_r_desk', clinicId: 'clinic_redrock', role: 'front_desk' },
  redBill: { userId: 'usr_r_bill', clinicId: 'clinic_redrock', role: 'billing' },
  redMgr: { userId: 'usr_r_mgr', clinicId: 'clinic_redrock', role: 'manager' },
  harDesk: { userId: 'usr_h_desk', clinicId: 'clinic_harbor', role: 'front_desk' },
  harBill: { userId: 'usr_h_bill', clinicId: 'clinic_harbor', role: 'billing' },
  harMgr: { userId: 'usr_h_mgr', clinicId: 'clinic_harbor', role: 'manager' },
} as const satisfies Record<string, Caller>;

export const ALL_CALLERS: readonly Caller[] = Object.values(CALLERS);

export function ctx(caller: Caller, now: Date = SEED_NOW): ToolContext {
  return { caller, now };
}

/** Shorthand: run a tool as a caller at the seed's "now". */
export function call(db: PGlite, caller: Caller, name: string, input: unknown): Promise<ToolResult> {
  return runTool(db, ctx(caller), name, input);
}

export { createDb };

/**
 * Admin-side read (superuser, RLS bypassed) used only by tests to check the
 * real database state after a tool runs. Tools never use this path.
 */
export async function adminQuery<T>(db: PGlite, sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await db.query<T>(sql, params);
  return res.rows;
}

export { findLeaks, foreignMarkers } from '../src/evals/leaks.js';

export function expectError(res: ToolResult, code: string): { code: string; message: string } {
  if (res.ok) {
    throw new Error(`expected error ${code}, got ok: ${JSON.stringify(res.data)}`);
  }
  if (res.error.code !== code) {
    throw new Error(`expected error ${code}, got ${res.error.code}: ${res.error.message}`);
  }
  return res.error;
}

export function expectOk<T = any>(res: ToolResult): T {
  if (!res.ok) {
    throw new Error(`expected ok, got ${res.error.code}: ${res.error.message}`);
  }
  return res.data as T;
}
