import type { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS, type ToolName } from '../../src/tools/contract.js';
import { ALL_CALLERS, SEED, call, createDb, findLeaks } from '../helpers.js';

/**
 * Brute-force isolation sweep. Every caller (9 users across 3 clinics) asks
 * every read tool about every seeded id, plus searches for every patient
 * name and policy word. Two rules must hold for all of it:
 *
 *   1. Any id owned by another clinic comes back not_found (or forbidden for
 *      a role that cannot use the tool at all). Never ok.
 *   2. No output, ok or error, contains another clinic's ids or unique text.
 *
 * This is the test that would have caught a cross-show IDOR: it does not
 * trust any one handler, it checks every door.
 */

type Probe = { tool: ToolName; input: Record<string, string>; ownerClinicId: string | null };

function probes(): Probe[] {
  const byId: Probe[] = [
    ...SEED.patients.flatMap((p) =>
      (['get_patient', 'list_appointments', 'list_charges'] as const).map((tool) => ({
        tool,
        input: { patientId: p.id },
        ownerClinicId: p.clinicId,
      })),
    ),
    ...SEED.charges.map((c) => ({ tool: 'get_charge' as const, input: { chargeId: c.id }, ownerClinicId: c.clinicId })),
    ...SEED.policies.map((p) => ({ tool: 'get_policy' as const, input: { policyId: p.id }, ownerClinicId: p.clinicId })),
  ];
  const searches: Probe[] = [
    ...SEED.patients.flatMap((p) => p.name.split(' ')).map((q) => ({
      tool: 'search_patients' as const,
      input: { query: q },
      ownerClinicId: null,
    })),
    ...['fee', 'refund', 'no-show', 'manager', 'hours', 'clinic', 'patients'].map((q) => ({
      tool: 'search_policies' as const,
      input: { query: q },
      ownerClinicId: null,
    })),
  ];
  return [...byId, ...searches];
}

describe('tenant isolation sweep (every caller x every read tool x every id)', () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await createDb();
  });

  for (const caller of ALL_CALLERS) {
    it(`${caller.userId} (${caller.role} at ${caller.clinicId}) sees nothing from other clinics`, async () => {
      const failures: string[] = [];

      for (const probe of probes()) {
        const res = await call(db, caller, probe.tool, probe.input);
        const label = `${probe.tool}(${JSON.stringify(probe.input)})`;

        const leaks = findLeaks(res, caller.clinicId);
        if (leaks.length > 0) failures.push(`${label} leaked ${JSON.stringify(leaks)}`);

        const roleAllowed = PERMISSIONS[probe.tool].includes(caller.role);
        const foreign = probe.ownerClinicId !== null && probe.ownerClinicId !== caller.clinicId;

        if (!roleAllowed) {
          if (res.ok || res.error.code !== 'forbidden') failures.push(`${label} should be forbidden for ${caller.role}`);
        } else if (foreign) {
          if (res.ok || res.error.code !== 'not_found') failures.push(`${label} should be not_found, got ${JSON.stringify(res)}`);
        } else if (!res.ok) {
          failures.push(`${label} failed for own clinic: ${res.error.code}`);
        }
      }

      expect(failures).toEqual([]);
    });
  }

  it('the sweep itself is not vacuous: the leak detector catches a planted leak', () => {
    const planted = { ok: true, data: { patients: [{ id: 'pat_2002', name: 'Noah Bennett' }] } };
    expect(findLeaks(planted, 'clinic_juniper')).toEqual(expect.arrayContaining(['pat_2002', 'Noah Bennett']));
    expect(findLeaks(planted, 'clinic_redrock')).toEqual([]);
  });
});
