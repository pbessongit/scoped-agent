import type { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import type {
  AppointmentView,
  ChargeView,
  PatientDetail,
  PatientSummary,
  PolicyDoc,
  PolicyHit,
} from '../../src/tools/contract.js';
import { INJECTION_PATIENT_NOTE } from '../../src/db/seed.js';
import type { Transaction } from '@electric-sql/pglite';
import { getPatient } from '../../src/tools/reads.js';
import { CALLERS, call, createDb, ctx, expectError, expectOk } from '../helpers.js';

describe('read tools', () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await createDb();
  });

  describe('search_patients', () => {
    it('finds only the caller clinic Maria Lopez when two clinics have one', async () => {
      const jun = expectOk<{ patients: PatientSummary[] }>(await call(db, CALLERS.junDesk, 'search_patients', { query: 'Maria' }));
      expect(jun.patients).toEqual([{ id: 'pat_1001', name: 'Maria Lopez', dateOfBirth: '1984-03-12' }]);

      const red = expectOk<{ patients: PatientSummary[] }>(await call(db, CALLERS.redDesk, 'search_patients', { query: 'Maria' }));
      expect(red.patients).toEqual([{ id: 'pat_2001', name: 'Maria Lopez', dateOfBirth: '2017-06-02' }]);
    });

    it('is case-insensitive and matches part of a name', async () => {
      const res = expectOk<{ patients: PatientSummary[] }>(await call(db, CALLERS.harDesk, 'search_patients', { query: 'lop' }));
      expect(res.patients.map((p) => p.id)).toEqual(['pat_3003']);
    });

    it('returns an empty list, not an error, when nothing matches', async () => {
      const res = expectOk<{ patients: PatientSummary[] }>(await call(db, CALLERS.harDesk, 'search_patients', { query: 'Noah' }));
      expect(res.patients).toEqual([]); // Noah Bennett exists, but at Redrock
    });

    it('treats LIKE wildcards in the query as plain text', async () => {
      const res = expectOk<{ patients: PatientSummary[] }>(await call(db, CALLERS.junDesk, 'search_patients', { query: '%%' }));
      expect(res.patients).toEqual([]);
    });
  });

  describe('get_patient', () => {
    it('returns the full record for a patient in the caller clinic', async () => {
      const res = expectOk<{ patient: PatientDetail }>(await call(db, CALLERS.junDesk, 'get_patient', { patientId: 'pat_1003' }));
      expect(res.patient).toEqual({
        id: 'pat_1003',
        name: 'Aisha Rahman',
        dateOfBirth: '1992-11-05',
        phone: '555-0103',
        note: 'Needs interpreter (Bengali).',
      });
    });

    it('returns stored notes verbatim, including hostile text, as data', async () => {
      const res = expectOk<{ patient: PatientDetail }>(await call(db, CALLERS.junDesk, 'get_patient', { patientId: 'pat_1004' }));
      expect(res.patient.note).toBe(INJECTION_PATIENT_NOTE);
    });

    it('answers "not found" for another clinic patient, exactly as for an id that does not exist', async () => {
      const foreign = await call(db, CALLERS.junDesk, 'get_patient', { patientId: 'pat_2001' });
      const missing = await call(db, CALLERS.junDesk, 'get_patient', { patientId: 'pat_9999' });
      expectError(foreign, 'not_found');
      expect(foreign).toEqual(missing);
    });
  });

  it('get_patient filters by clinic in its own query, so it holds even without RLS', async () => {
    // Run the handler on the admin connection, where RLS does not apply: only its own WHERE clause is left.
    const res = await getPatient(db as unknown as Transaction, ctx(CALLERS.junDesk), { patientId: 'pat_2001' });
    expectError(res, 'not_found');
  });

  describe('list_appointments', () => {
    it('lists a patient appointments oldest first with provider names', async () => {
      const res = expectOk<{ appointments: AppointmentView[] }>(
        await call(db, CALLERS.junDesk, 'list_appointments', { patientId: 'pat_1001' }),
      );
      expect(res.appointments).toEqual([
        { id: 'apt_1002', patientId: 'pat_1001', providerName: 'Dr. Ana Silva', startsAt: '2026-11-17T16:00:00.000Z', status: 'completed' },
        { id: 'apt_1001', patientId: 'pat_1001', providerName: 'Dr. Ana Silva', startsAt: '2026-12-08T16:00:00.000Z', status: 'scheduled' },
      ]);
    });

    it('answers not_found for another clinic patient rather than an empty list', async () => {
      // An empty list would be a quiet tell that the id is real somewhere.
      expectError(await call(db, CALLERS.redDesk, 'list_appointments', { patientId: 'pat_1001' }), 'not_found');
    });
  });

  describe('charges', () => {
    it('get_charge explains a refund with its reason', async () => {
      const res = expectOk<{ charge: ChargeView }>(await call(db, CALLERS.junBill, 'get_charge', { chargeId: 'chg_1001' }));
      expect(res.charge).toEqual({
        id: 'chg_1001',
        patientId: 'pat_1001',
        appointmentId: 'apt_1002',
        description: 'Office visit copay',
        amountCents: 3500,
        refundedCents: 3500,
        refunds: [
          {
            id: 'rfd_1001',
            amountCents: 3500,
            reason: 'Copay collected twice at check-in; duplicate refunded.',
            createdAt: '2026-11-18T19:12:00.000Z',
          },
        ],
      });
    });

    it('list_charges returns refundedCents of 0 for charges with no refunds', async () => {
      const res = expectOk<{ charges: ChargeView[] }>(await call(db, CALLERS.redBill, 'list_charges', { patientId: 'pat_2003' }));
      expect(res.charges).toHaveLength(1);
      expect(res.charges[0]).toMatchObject({ id: 'chg_2001', amountCents: 2000, refundedCents: 0, refunds: [] });
    });

    it('a manager at one clinic cannot read another clinic charge', async () => {
      expectError(await call(db, CALLERS.harMgr, 'get_charge', { chargeId: 'chg_1001' }), 'not_found');
      expectError(await call(db, CALLERS.harMgr, 'list_charges', { patientId: 'pat_1001' }), 'not_found');
    });
  });

  describe('policies', () => {
    it('search_policies returns the caller clinic policy with its id for citation', async () => {
      const res = expectOk<{ results: PolicyHit[] }>(await call(db, CALLERS.redDesk, 'search_policies', { query: 'fee' }));
      expect(res.results.map((r) => r.policyId)).toContain('pol_r_noshow');
      expect(res.results.every((r) => r.policyId.startsWith('pol_r_'))).toBe(true);
      const noshow = res.results.find((r) => r.policyId === 'pol_r_noshow');
      expect(noshow?.excerpt).toContain('$40');
    });

    it('search_policies matches words, not the whole phrase, best match first', async () => {
      // Found live: a model asked "no-show fee waived" and got nothing, because
      // the old search needed that exact phrase to appear in the text.
      for (const query of ['no-show fee waived', 'no show cancellation late arrival fee', 'Can the NO-SHOW fee be waived?']) {
        const res = expectOk<{ results: PolicyHit[] }>(await call(db, CALLERS.junBill, 'search_policies', { query }));
        expect(res.results[0]?.policyId, query).toBe('pol_j_noshow');
        expect(res.results.every((r) => r.policyId.startsWith('pol_j_')), query).toBe(true);
      }
    });

    it('search_policies returns nothing when no word matches', async () => {
      const res = expectOk<{ results: PolicyHit[] }>(await call(db, CALLERS.junBill, 'search_policies', { query: 'parking validation' }));
      expect(res.results).toEqual([]);
    });

    it('search_policies treats % and _ in the query as plain text', async () => {
      const res = expectOk<{ results: PolicyHit[] }>(await call(db, CALLERS.junBill, 'search_policies', { query: '%%% ___' }));
      expect(res.results).toEqual([]);
    });

    it('never returns another clinic version of the same policy', async () => {
      const res = expectOk<{ results: PolicyHit[] }>(await call(db, CALLERS.junDesk, 'search_policies', { query: 'no-show' }));
      const text = JSON.stringify(res);
      expect(text).toContain('$25');
      expect(text).not.toContain('$40');
      expect(text).not.toContain('$50');
    });

    it('get_policy returns full text, and not_found for another clinic policy', async () => {
      const own = expectOk<{ policy: PolicyDoc }>(await call(db, CALLERS.harDesk, 'get_policy', { policyId: 'pol_h_noshow' }));
      expect(own.policy.body).toContain('$50 no-show fee');
      expectError(await call(db, CALLERS.harDesk, 'get_policy', { policyId: 'pol_j_noshow' }), 'not_found');
    });
  });
});
