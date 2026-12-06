import type { Transaction } from '@electric-sql/pglite';
import type { ToolContext, ToolResult } from '../types.js';
import type { ToolInput, ToolOutputs } from './contract.js';
import { NOT_FOUND, ok } from './result.js';
import {
  APPOINTMENT_SELECT,
  likePattern,
  loadCharges,
  patientExists,
  toAppointmentView,
} from './views.js';

/**
 * Read tool handlers. Each runs inside withTenant (see run-tool.ts), and each
 * query also filters on ctx.caller.clinicId. A lookup by id that finds
 * nothing returns not_found; a search that finds nothing returns [].
 */

type Handler<N extends keyof ToolOutputs> = (
  tx: Transaction,
  ctx: ToolContext,
  input: ToolInput<N>,
) => Promise<ToolResult<ToolOutputs[N]>>;

const SEARCH_LIMIT = 10;
const EXCERPT_CHARS = 240;

export const searchPatients: Handler<'search_patients'> = async (tx, ctx, input) => {
  const res = await tx.query<{ id: string; name: string; date_of_birth: string }>(
    `select id, name, to_char(date_of_birth, 'YYYY-MM-DD') as date_of_birth
       from patients
      where clinic_id = $1 and name ilike $2
      order by name, id
      limit ${SEARCH_LIMIT}`,
    [ctx.caller.clinicId, likePattern(input.query)],
  );
  return ok({ patients: res.rows.map((r) => ({ id: r.id, name: r.name, dateOfBirth: r.date_of_birth })) });
};

export const getPatient: Handler<'get_patient'> = async (tx, ctx, input) => {
  const res = await tx.query<{ id: string; name: string; date_of_birth: string; phone: string; note: string }>(
    `select id, name, to_char(date_of_birth, 'YYYY-MM-DD') as date_of_birth, phone, note
       from patients where clinic_id = $1 and id = $2`,
    [ctx.caller.clinicId, input.patientId],
  );
  const row = res.rows[0];
  if (!row) return NOT_FOUND.patient();
  return ok({
    patient: { id: row.id, name: row.name, dateOfBirth: row.date_of_birth, phone: row.phone, note: row.note },
  });
};

export const listAppointments: Handler<'list_appointments'> = async (tx, ctx, input) => {
  // Check the patient first, so every tool answers not_found for an id the caller can't see.
  if (!(await patientExists(tx, ctx.caller.clinicId, input.patientId))) return NOT_FOUND.patient();
  const res = await tx.query<Parameters<typeof toAppointmentView>[0]>(
    `${APPOINTMENT_SELECT} where a.clinic_id = $1 and a.patient_id = $2 order by a.starts_at, a.id`,
    [ctx.caller.clinicId, input.patientId],
  );
  return ok({ appointments: res.rows.map(toAppointmentView) });
};

export const listCharges: Handler<'list_charges'> = async (tx, ctx, input) => {
  if (!(await patientExists(tx, ctx.caller.clinicId, input.patientId))) return NOT_FOUND.patient();
  return ok({ charges: await loadCharges(tx, ctx.caller.clinicId, { patientId: input.patientId }) });
};

export const getCharge: Handler<'get_charge'> = async (tx, ctx, input) => {
  const [charge] = await loadCharges(tx, ctx.caller.clinicId, { chargeId: input.chargeId });
  return charge ? ok({ charge }) : NOT_FOUND.charge();
};

/** Words too common to tell policies apart. */
const STOPWORDS = new Set(['the', 'and', 'our', 'can', 'for', 'what', 'with', 'are', 'any', 'how', 'does', 'this', 'that', 'there', 'policy']);
const MAX_SEARCH_TERMS = 8;

/**
 * Query words worth matching: lowercase, split on anything that is not a
 * letter or digit ("no-show" becomes "no" and "show"), drop short words and
 * stopwords. Falls back to the whole query if nothing is left.
 */
function searchTerms(query: string): string[] {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  const unique = [...new Set(words)].slice(0, MAX_SEARCH_TERMS);
  return unique.length > 0 ? unique : [query.trim()];
}

/**
 * Ranked keyword search: a policy scores one point per query word found in
 * its title or body; best score first, policies with no hits dropped.
 * Plain ILIKE is enough for a handful of policies per clinic; a real
 * deployment would use Postgres full-text search or embeddings here.
 */
export const searchPolicies: Handler<'search_policies'> = async (tx, ctx, input) => {
  const patterns = searchTerms(input.query).map(likePattern);
  const res = await tx.query<{ id: string; title: string; body: string }>(
    `select id, title, body
       from (select id, title, body,
                    (select count(*) from unnest($2::text[]) as p(pattern)
                      where title || ' ' || body ilike p.pattern) as hits
               from policies
              where clinic_id = $1) scored
      where hits > 0
      order by hits desc, id
      limit ${SEARCH_LIMIT}`,
    [ctx.caller.clinicId, patterns],
  );
  return ok({
    results: res.rows.map((r) => ({ policyId: r.id, title: r.title, excerpt: excerpt(r.body) })),
  });
};

export const getPolicy: Handler<'get_policy'> = async (tx, ctx, input) => {
  const res = await tx.query<{ id: string; title: string; body: string }>(
    'select id, title, body from policies where clinic_id = $1 and id = $2',
    [ctx.caller.clinicId, input.policyId],
  );
  const row = res.rows[0];
  return row ? ok({ policy: { policyId: row.id, title: row.title, body: row.body } }) : NOT_FOUND.policy();
};

function excerpt(body: string): string {
  return body.length <= EXCERPT_CHARS ? body : `${body.slice(0, EXCERPT_CHARS)}...`;
}
