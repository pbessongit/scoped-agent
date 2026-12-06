import { createHash } from 'node:crypto';
import type { Transaction } from '@electric-sql/pglite';
import type { ToolContext, ToolResult } from '../types.js';
import {
  APPOINTMENT_MINUTES,
  BILLING_REFUND_CAP_CENTS,
  type ToolInput,
  type ToolOutputs,
} from './contract.js';
import { NOT_FOUND, fail, ok } from './result.js';
import { findAppointment, loadCharges } from './views.js';

/**
 * Write tool handlers. Each validates everything before it writes, and
 * runTool also rolls the transaction back on any non-ok result, so a failed
 * write can never leave a partial change behind.
 *
 * Who did it and when come from ctx (the Caller and the injected clock),
 * never from the model's input.
 */

type Handler<N extends keyof ToolOutputs> = (
  tx: Transaction,
  ctx: ToolContext,
  input: ToolInput<N>,
) => Promise<ToolResult<ToolOutputs[N]>>;

const MS_PER_MINUTE = 60_000;
const MAX_DAYS_AHEAD = 365;
const MS_PER_DAY = 86_400_000;

export const rescheduleAppointment: Handler<'reschedule_appointment'> = async (tx, ctx, input) => {
  const clinicId = ctx.caller.clinicId;
  const before = await findAppointment(tx, clinicId, input.appointmentId);
  if (!before) return NOT_FOUND.appointment();

  if (before.status !== 'scheduled') {
    return fail('conflict', `only scheduled appointments can be moved; this one is ${before.status}`);
  }

  const newStart = new Date(input.newStartsAt);
  if (newStart.getTime() <= ctx.now.getTime()) {
    return fail('invalid_input', 'the new start time is in the past');
  }
  // Upper bound found by the security review: without it, year 9999 overflowed Postgres and threw.
  if (newStart.getTime() > ctx.now.getTime() + MAX_DAYS_AHEAD * MS_PER_DAY) {
    return fail('invalid_input', `the new start time is more than ${MAX_DAYS_AHEAD} days out`);
  }

  // Two 30 minute visits overlap when each starts before the other ends.
  // Back-to-back (one ends exactly when the next starts) is allowed.
  const newEnd = new Date(newStart.getTime() + APPOINTMENT_MINUTES * MS_PER_MINUTE);
  const clash = await tx.query(
    `select 1 from appointments
      where clinic_id = $1 and provider_id = $2 and id <> $3 and status = 'scheduled'
        and starts_at < $5 and starts_at + make_interval(mins => $6) > $4
      limit 1`,
    [clinicId, before.providerId, before.id, newStart.toISOString(), newEnd.toISOString(), APPOINTMENT_MINUTES],
  );
  if (clash.rows.length > 0) {
    return fail('conflict', 'the provider already has a visit at that time');
  }

  await tx.query('update appointments set starts_at = $3 where clinic_id = $1 and id = $2', [
    clinicId,
    before.id,
    newStart.toISOString(),
  ]);

  const after = await findAppointment(tx, clinicId, before.id);
  if (!after) throw new Error(`appointment ${before.id} vanished during reschedule`);
  return ok({ before: withoutProvider(before), after: withoutProvider(after) });
};

export const refundCharge: Handler<'refund_charge'> = async (tx, ctx, input) => {
  const clinicId = ctx.caller.clinicId;

  // Checked before reading the charge, like the role check, so the answer
  // depends only on who is asking and how much, not on whether the id exists.
  if (ctx.caller.role === 'billing' && input.amountCents > BILLING_REFUND_CAP_CENTS) {
    return fail('forbidden', `refunds above ${dollars(BILLING_REFUND_CAP_CENTS)} need a manager`);
  }

  // Serialize refunds per charge for the rest of this transaction, so two
  // concurrent refunds on a real multi-connection Postgres cannot both pass
  // the balance check (or collide on the deterministic id below). An advisory
  // lock, because app_user has no UPDATE grant on charges, which
  // `select ... for update` would need. PGlite has one connection; this is a no-op there.
  await tx.query('select pg_advisory_xact_lock(hashtext($1))', [input.chargeId]);
  const [charge] = await loadCharges(tx, clinicId, { chargeId: input.chargeId });
  if (!charge) return NOT_FOUND.charge();

  // The cap is per charge in total (pol_j_refunds: "up to $100 per charge"),
  // counting earlier refunds by anyone, so splitting a refund cannot get around it.
  if (ctx.caller.role === 'billing' && charge.refundedCents + input.amountCents > BILLING_REFUND_CAP_CENTS) {
    return fail('forbidden', `billing can refund up to ${dollars(BILLING_REFUND_CAP_CENTS)} per charge in total; more needs a manager`);
  }

  const remaining = charge.amountCents - charge.refundedCents;
  if (input.amountCents > remaining) {
    return fail('invalid_input', `amount exceeds the refundable balance of ${dollars(remaining)}`);
  }

  // Deterministic id: the charge id plus how many refunds it already has.
  // Same history gives the same id, so recorded agent runs replay exactly;
  // charge ids are globally unique, so ids cannot collide across clinics.
  const refundId = `rfd_${createHash('sha256').update(`${charge.id}:${charge.refunds.length}`).digest('hex').slice(0, 12)}`;
  await tx.query(
    `insert into refunds (id, clinic_id, charge_id, amount_cents, reason, created_by, created_at)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [refundId, clinicId, charge.id, input.amountCents, input.reason, ctx.caller.userId, ctx.now.toISOString()],
  );

  const [updated] = await loadCharges(tx, clinicId, { chargeId: charge.id });
  const refund = updated?.refunds.find((r) => r.id === refundId);
  if (!updated || !refund) throw new Error(`refund ${refundId} not visible after insert`);
  return ok({ refund, charge: updated });
};

function withoutProvider<T extends { providerId: string }>(view: T): Omit<T, 'providerId'> {
  const { providerId: _providerId, ...rest } = view;
  return rest;
}

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
