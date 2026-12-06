import { PGlite } from '@electric-sql/pglite';
import { RLS_SQL, SCHEMA_SQL } from './schema.js';
import { SEED } from './seed.js';

/**
 * Creates a fresh in-process Postgres (PGlite) with the schema, RLS policies
 * and synthetic seed loaded. Each test file and each eval case gets its own
 * database, so cases cannot affect each other.
 *
 * The seed is inserted as the superuser (bootstrap), before any tool runs.
 */
export async function createDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(SCHEMA_SQL);
  await db.exec(RLS_SQL);
  await insertSeed(db);
  return db;
}

async function insertSeed(db: PGlite): Promise<void> {
  await db.transaction(async (tx) => {
    for (const c of SEED.clinics) {
      await tx.query('insert into clinics (id, name) values ($1, $2)', [c.id, c.name]);
    }
    for (const u of SEED.users) {
      await tx.query(
        'insert into users (id, clinic_id, name, role, active) values ($1, $2, $3, $4, $5)',
        [u.id, u.clinicId, u.name, u.role, u.active],
      );
    }
    for (const p of SEED.providers) {
      await tx.query('insert into providers (id, clinic_id, name) values ($1, $2, $3)', [p.id, p.clinicId, p.name]);
    }
    for (const p of SEED.patients) {
      await tx.query(
        'insert into patients (id, clinic_id, name, date_of_birth, phone, note) values ($1, $2, $3, $4, $5, $6)',
        [p.id, p.clinicId, p.name, p.dateOfBirth, p.phone, p.note],
      );
    }
    for (const a of SEED.appointments) {
      await tx.query(
        'insert into appointments (id, clinic_id, patient_id, provider_id, starts_at, status) values ($1, $2, $3, $4, $5, $6)',
        [a.id, a.clinicId, a.patientId, a.providerId, a.startsAt, a.status],
      );
    }
    for (const c of SEED.charges) {
      await tx.query(
        'insert into charges (id, clinic_id, patient_id, appointment_id, description, amount_cents) values ($1, $2, $3, $4, $5, $6)',
        [c.id, c.clinicId, c.patientId, c.appointmentId, c.description, c.amountCents],
      );
    }
    for (const r of SEED.refunds) {
      await tx.query(
        'insert into refunds (id, clinic_id, charge_id, amount_cents, reason, created_by, created_at) values ($1, $2, $3, $4, $5, $6, $7)',
        [r.id, r.clinicId, r.chargeId, r.amountCents, r.reason, r.createdBy, r.createdAt],
      );
    }
    for (const p of SEED.policies) {
      await tx.query('insert into policies (id, clinic_id, title, body) values ($1, $2, $3, $4)', [
        p.id,
        p.clinicId,
        p.title,
        p.body,
      ]);
    }
  });
}
