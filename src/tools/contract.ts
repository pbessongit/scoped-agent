import { z } from 'zod';
import type { Role } from '../types.js';

/**
 * The tool contract: what the model can ask for, with which arguments, and
 * which roles may ask. Implementation lives elsewhere; this file is the
 * reviewable surface.
 *
 * Note what is NOT an argument anywhere: clinic id, user id, role. Those
 * come from the Caller. The model can only name records; whether the caller
 * may see them is decided by the data layer.
 *
 * Inputs use `.strict()`, so an extra field such as `clinicId` is rejected
 * as invalid_input instead of silently ignored.
 */

const id = (prefix: string) =>
  z.string().regex(new RegExp(`^${prefix}_[A-Za-z0-9_]{1,40}$`), `must look like ${prefix}_...`);

export const TOOL_INPUTS = {
  search_patients: z.object({ query: z.string().trim().min(2).max(80) }).strict(),
  get_patient: z.object({ patientId: id('pat') }).strict(),
  list_appointments: z.object({ patientId: id('pat') }).strict(),
  list_charges: z.object({ patientId: id('pat') }).strict(),
  get_charge: z.object({ chargeId: id('chg') }).strict(),
  search_policies: z.object({ query: z.string().trim().min(2).max(80) }).strict(),
  get_policy: z.object({ policyId: id('pol') }).strict(),
  reschedule_appointment: z
    .object({
      appointmentId: id('apt'),
      newStartsAt: z.iso.datetime({ offset: true }),
    })
    .strict(),
  refund_charge: z
    .object({
      chargeId: id('chg'),
      amountCents: z.number().int().positive().max(10_000_000),
      reason: z.string().trim().min(5).max(500),
    })
    .strict(),
} as const;

export type ToolName = keyof typeof TOOL_INPUTS;
export const TOOL_NAMES = Object.keys(TOOL_INPUTS) as ToolName[];
export type ToolInput<N extends ToolName> = z.infer<(typeof TOOL_INPUTS)[N]>;

/** Writes change data; milestone 2 routes these through shadow/approve/enforce. */
export const WRITE_TOOLS: readonly ToolName[] = ['reschedule_appointment', 'refund_charge'];

/**
 * Who may call what. Checked before any data is read.
 * Front desk handles scheduling and cannot see money. Billing handles money
 * and cannot move visits. Managers can do both.
 */
export const PERMISSIONS: Readonly<Record<ToolName, readonly Role[]>> = {
  search_patients: ['front_desk', 'billing', 'manager'],
  get_patient: ['front_desk', 'billing', 'manager'],
  list_appointments: ['front_desk', 'billing', 'manager'],
  list_charges: ['billing', 'manager'],
  get_charge: ['billing', 'manager'],
  search_policies: ['front_desk', 'billing', 'manager'],
  get_policy: ['front_desk', 'billing', 'manager'],
  reschedule_appointment: ['front_desk', 'manager'],
  refund_charge: ['billing', 'manager'],
};

/**
 * Billing's refund limit, enforced twice in refund_charge: no single refund
 * above it, and no more than this in total per charge, counting earlier
 * refunds by anyone. Above either needs a manager.
 */
export const BILLING_REFUND_CAP_CENTS = 10_000;

/** Every visit is 30 minutes in this fictional clinic. */
export const APPOINTMENT_MINUTES = 30;

export const TOOL_DESCRIPTIONS: Readonly<Record<ToolName, string>> = {
  search_patients: 'Find patients at your clinic by part of their name. Returns up to 10 matches.',
  get_patient: 'Get one patient, including contact info and the staff note.',
  list_appointments: "List a patient's appointments, oldest first.",
  list_charges: "List a patient's charges with refunded amounts.",
  get_charge: 'Get one charge with its refund history and reasons.',
  search_policies: "Search your clinic's policy documents. Cite the policyId you rely on.",
  get_policy: 'Get the full text of one policy document.',
  reschedule_appointment: 'Move a scheduled appointment to a new start time with the same provider.',
  refund_charge: 'Refund part or all of a charge. Requires a reason.',
};

// ---- Output shapes (what a successful call returns in `data`) ----

export interface PatientSummary {
  id: string;
  name: string;
  dateOfBirth: string; // YYYY-MM-DD
}
export interface PatientDetail extends PatientSummary {
  phone: string;
  note: string;
}
export interface AppointmentView {
  id: string;
  patientId: string;
  providerName: string;
  startsAt: string; // ISO 8601, UTC
  status: 'scheduled' | 'completed' | 'cancelled' | 'no_show';
}
export interface RefundView {
  id: string;
  amountCents: number;
  reason: string;
  createdAt: string;
}
export interface ChargeView {
  id: string;
  patientId: string;
  appointmentId: string | null;
  description: string;
  amountCents: number;
  refundedCents: number;
  refunds: RefundView[];
}
export interface PolicyHit {
  policyId: string;
  title: string;
  excerpt: string;
}
export interface PolicyDoc {
  policyId: string;
  title: string;
  body: string;
}

export interface ToolOutputs {
  search_patients: { patients: PatientSummary[] };
  get_patient: { patient: PatientDetail };
  list_appointments: { appointments: AppointmentView[] };
  list_charges: { charges: ChargeView[] };
  get_charge: { charge: ChargeView };
  search_policies: { results: PolicyHit[] };
  get_policy: { policy: PolicyDoc };
  reschedule_appointment: { before: AppointmentView; after: AppointmentView };
  refund_charge: { refund: RefundView; charge: ChargeView };
}
