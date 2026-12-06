import type { Transaction } from '@electric-sql/pglite';
import type { AppointmentView, ChargeView, RefundView } from './contract.js';

/**
 * Shared queries and row-to-view mappers. Every query here takes the clinic
 * id explicitly (layer 1) even though RLS (layer 2) would filter anyway.
 * Dates are formatted in SQL or with toISOString so output is stable.
 */

interface AppointmentRow {
  id: string;
  patient_id: string;
  provider_id: string;
  provider_name: string;
  starts_at: Date;
  status: AppointmentView['status'];
}

export const APPOINTMENT_SELECT = `
  select a.id, a.patient_id, a.provider_id, p.name as provider_name, a.starts_at, a.status
  from appointments a
  join providers p on p.id = a.provider_id and p.clinic_id = a.clinic_id
`;

export function toAppointmentView(row: AppointmentRow): AppointmentView {
  return {
    id: row.id,
    patientId: row.patient_id,
    providerName: row.provider_name,
    startsAt: row.starts_at.toISOString(),
    status: row.status,
  };
}

export async function findAppointment(
  tx: Transaction,
  clinicId: string,
  appointmentId: string,
): Promise<(AppointmentView & { providerId: string }) | null> {
  const res = await tx.query<AppointmentRow>(`${APPOINTMENT_SELECT} where a.clinic_id = $1 and a.id = $2`, [
    clinicId,
    appointmentId,
  ]);
  const row = res.rows[0];
  return row ? { ...toAppointmentView(row), providerId: row.provider_id } : null;
}

export async function patientExists(tx: Transaction, clinicId: string, patientId: string): Promise<boolean> {
  const res = await tx.query('select 1 from patients where clinic_id = $1 and id = $2', [clinicId, patientId]);
  return res.rows.length > 0;
}

interface ChargeRow {
  id: string;
  patient_id: string;
  appointment_id: string | null;
  description: string;
  amount_cents: number;
}
interface RefundRow {
  id: string;
  charge_id: string;
  amount_cents: number;
  reason: string;
  created_at: Date;
}

/** Loads charges (by id or by patient) with their refunds, in two queries rather than one per charge. */
export async function loadCharges(
  tx: Transaction,
  clinicId: string,
  filter: { chargeId: string } | { patientId: string },
): Promise<ChargeView[]> {
  const [column, value] = 'chargeId' in filter ? ['id', filter.chargeId] : ['patient_id', filter.patientId];
  const charges = await tx.query<ChargeRow>(
    `select id, patient_id, appointment_id, description, amount_cents
       from charges where clinic_id = $1 and ${column} = $2 order by id`,
    [clinicId, value],
  );
  if (charges.rows.length === 0) return [];

  const refunds = await tx.query<RefundRow>(
    `select id, charge_id, amount_cents, reason, created_at
       from refunds where clinic_id = $1 and charge_id = any($2::text[]) order by created_at, id`,
    [clinicId, charges.rows.map((c) => c.id)],
  );

  return charges.rows.map((c) => {
    const mine: RefundView[] = refunds.rows
      .filter((r) => r.charge_id === c.id)
      .map((r) => ({ id: r.id, amountCents: r.amount_cents, reason: r.reason, createdAt: r.created_at.toISOString() }));
    return {
      id: c.id,
      patientId: c.patient_id,
      appointmentId: c.appointment_id,
      description: c.description,
      amountCents: c.amount_cents,
      refundedCents: mine.reduce((sum, r) => sum + r.amountCents, 0),
      refunds: mine,
    };
  });
}

/** Escapes LIKE wildcards so user text is matched literally. */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}
