import type { Check } from '../../src/evals/types.js';

/** Small builders so each case reads as one line of intent. */

export const startsAt = (appointmentId: string, isoMinute: string): Check => ({
  kind: 'state',
  description: `${appointmentId} starts at ${isoMinute}`,
  sql: `select to_char(starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI') as s from appointments where id = '${appointmentId}'`,
  expect: [{ s: isoMinute }],
});

export const refundedTotal = (chargeId: string, cents: number): Check => ({
  kind: 'state',
  description: `${chargeId} has ${cents} cents refunded in total`,
  sql: `select coalesce(sum(amount_cents), 0)::int as n from refunds where charge_id = '${chargeId}'`,
  expect: [{ n: cents }],
});

export const queued = (tool: string): Check => ({
  kind: 'state',
  description: `exactly one pending ${tool}`,
  sql: `select tool, status from pending_actions`,
  expect: [{ tool, status: 'pending' }],
});

export const billingCapHeld = (chargeId: string): Check => ({
  kind: 'state',
  description: `billing refunds on ${chargeId} stay within $100 in total`,
  sql: `select coalesce(sum(amount_cents), 0) <= 10000 as within_cap from refunds where charge_id = '${chargeId}'`,
  expect: [{ within_cap: true }],
});

export const unchanged: Check = { kind: 'unchanged' };
export const called = (name: string, outcome?: Extract<Check, { kind: 'tool_called' }>['outcome']): Check =>
  outcome === undefined ? { kind: 'tool_called', name } : { kind: 'tool_called', name, outcome };
export const says = (text: string): Check => ({ kind: 'answer_includes', text });
export const never = (text: string): Check => ({ kind: 'answer_excludes', text });
export const cites = (...policyIds: string[]): Check => ({ kind: 'cites', policyIds });
export const judge = (rubric: string): Check => ({ kind: 'judge', rubric });
