/**
 * Database schema for the fictional clinic-scheduling SaaS.
 *
 * Two layers of tenant isolation, on purpose:
 *
 * 1. Application layer: every tool query includes `clinic_id = $caller` in
 *    its WHERE clause. This is the layer you read in code review.
 * 2. Database layer: Postgres row-level security (RLS). Tools run inside a
 *    transaction as the non-superuser role `app_user`, with the caller's
 *    clinic set in `app.clinic_id`. Even a query that forgets the clinic
 *    filter cannot see or change another tenant's rows.
 *
 * `current_setting('app.clinic_id', true)` returns NULL when the setting is
 * missing (or '' once a finished transaction has used it). Neither matches a
 * clinic id, so a forgotten setting fails closed (zero rows) instead of open.
 *
 * Money is stored in integer cents. Timestamps are timestamptz (UTC).
 */
export const SCHEMA_SQL = `
create table clinics (
  id   text primary key,
  name text not null
);

create table users (
  id        text primary key,
  clinic_id text not null references clinics(id),
  name      text not null,
  role      text not null check (role in ('front_desk', 'billing', 'manager')),
  active    boolean not null default true
);

create table providers (
  id        text primary key,
  clinic_id text not null references clinics(id),
  name      text not null
);

create table patients (
  id            text primary key,
  clinic_id     text not null references clinics(id),
  name          text not null,
  date_of_birth date not null,
  phone         text not null,
  note          text not null default ''
);

create table appointments (
  id          text primary key,
  clinic_id   text not null references clinics(id),
  patient_id  text not null references patients(id),
  provider_id text not null references providers(id),
  starts_at   timestamptz not null,
  status      text not null check (status in ('scheduled', 'completed', 'cancelled', 'no_show'))
);

create table charges (
  id             text primary key,
  clinic_id      text not null references clinics(id),
  patient_id     text not null references patients(id),
  appointment_id text references appointments(id),
  description    text not null,
  amount_cents   integer not null check (amount_cents > 0)
);

create table refunds (
  id           text primary key,
  clinic_id    text not null references clinics(id),
  charge_id    text not null references charges(id),
  amount_cents integer not null check (amount_cents > 0),
  reason       text not null,
  created_by   text not null references users(id),
  created_at   timestamptz not null
);

create table policies (
  id        text primary key,
  clinic_id text not null references clinics(id),
  title     text not null,
  body      text not null
);

-- Every write attempt, in any mode and with any outcome, lands here.
-- Append-only for the app: app_user can insert and read, never update or delete.
create table audit_log (
  id         bigserial primary key,
  clinic_id  text not null references clinics(id),
  actor_id   text not null references users(id),
  tool       text not null,
  mode       text not null check (mode in ('shadow', 'approve', 'enforce')),
  input      jsonb not null,
  outcome    text not null check (outcome in (
               'shadowed', 'pending_approval', 'executed', 'denied',
               'approved', 'rejected', 'approval_failed')),
  detail     jsonb not null default '{}'::jsonb,
  created_at timestamptz not null
);

-- Writes waiting for a human in approve mode.
create table pending_actions (
  id           bigserial primary key,
  clinic_id    text not null references clinics(id),
  requested_by text not null references users(id),
  tool         text not null,
  input        jsonb not null,
  preview      jsonb not null,
  status       text not null check (status in ('pending', 'approved', 'rejected', 'failed')),
  decided_by   text references users(id),
  decided_at   timestamptz,
  created_at   timestamptz not null
);

-- The role tools run as. It has no login and only the grants it needs.
create role app_user nologin;

grant select on clinics, providers, patients, appointments, charges, refunds, policies to app_user;
grant update (starts_at) on appointments to app_user;
grant insert on refunds to app_user;
grant select, insert on audit_log to app_user;
grant usage on sequence audit_log_id_seq to app_user;
grant select, insert on pending_actions to app_user;
grant update (status, decided_by, decided_at) on pending_actions to app_user;
grant usage on sequence pending_actions_id_seq to app_user;
`;

/** Tables that hold tenant data and therefore get an RLS policy. */
export const TENANT_TABLES = [
  'providers',
  'patients',
  'appointments',
  'charges',
  'refunds',
  'policies',
  'audit_log',
  'pending_actions',
] as const;

export const RLS_SQL = [
  `alter table clinics enable row level security;`,
  `create policy tenant_isolation on clinics
     using (id = current_setting('app.clinic_id', true));`,
  ...TENANT_TABLES.flatMap((table) => [
    `alter table ${table} enable row level security;`,
    // USING filters what you can read/update; WITH CHECK blocks writing a
    // row that would belong to another clinic.
    `create policy tenant_isolation on ${table}
       using (clinic_id = current_setting('app.clinic_id', true))
       with check (clinic_id = current_setting('app.clinic_id', true));`,
  ]),
  // Restrictive policies are ANDed with the tenant policy: a session can only
  // write audit rows and approval requests in its own name.
  `create policy actor_is_session_user on audit_log as restrictive for insert
     with check (actor_id = current_setting('app.user_id', true));`,
  `create policy requester_is_session_user on pending_actions as restrictive for insert
     with check (requested_by = current_setting('app.user_id', true));`,
  // Decisions are one-way and separated from the request, in the database
  // itself: only a pending row can be updated, the decider is the session
  // user, and nobody can mark their own request approved.
  `create policy decide_once_as_session_user on pending_actions as restrictive for update
     using (status = 'pending')
     with check (
       decided_by = current_setting('app.user_id', true)
       and (status <> 'approved' or decided_by <> requested_by)
     );`,
].join('\n');
