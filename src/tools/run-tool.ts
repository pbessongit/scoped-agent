import type { PGlite, Transaction } from '@electric-sql/pglite';
import { z } from 'zod';
import { withTenant } from '../db/tenant.js';
import type { Role, ToolContext, ToolResult } from '../types.js';
import { PERMISSIONS, TOOL_DESCRIPTIONS, TOOL_INPUTS, TOOL_NAMES, type ToolName } from './contract.js';
import * as reads from './reads.js';
import { fail } from './result.js';
import * as writes from './writes.js';

type AnyHandler = (tx: Transaction, ctx: ToolContext, input: never) => Promise<ToolResult>;

const HANDLERS: Readonly<Record<ToolName, AnyHandler>> = {
  search_patients: reads.searchPatients,
  get_patient: reads.getPatient,
  list_appointments: reads.listAppointments,
  list_charges: reads.listCharges,
  get_charge: reads.getCharge,
  search_policies: reads.searchPolicies,
  get_policy: reads.getPolicy,
  reschedule_appointment: writes.rescheduleAppointment,
  refund_charge: writes.refundCharge,
};

/** Thrown inside the transaction to roll it back while still returning a result. */
class Rollback {
  constructor(readonly result: ToolResult) {}
}

export interface RunToolOptions {
  /**
   * Run the tool for real, then roll the transaction back anyway. Used by
   * shadow and approve mode: the result is exactly what the write would do.
   */
  readonly dryRun?: boolean;
  /**
   * Runs inside the same transaction after a successful handler, before
   * commit. The gate uses it to write the audit row atomically with the
   * change. Returning a failure rolls everything back and returns it.
   */
  readonly beforeCommit?: (tx: Transaction, result: ToolResult) => Promise<ToolResult | void>;
}

/**
 * The single entry point for every tool call, from the agent or anywhere else.
 *
 * Order of checks (each step can stop the call):
 *   1. unknown tool name   -> unknown_tool
 *   2. input fails schema  -> invalid_input
 *   3. role not permitted  -> forbidden (before touching any data)
 *   4. run the handler inside withTenant(); out-of-scope ids -> not_found
 *
 * Any non-ok result rolls the transaction back, so no failed call can leave
 * a partial write. Unexpected exceptions also roll back and are rethrown:
 * a bug should be loud, not turned into a polite error the model shrugs off.
 *
 * `name` and `input` are typed loosely on purpose: they come from the model,
 * which is untrusted input.
 */
export async function runTool(
  db: PGlite,
  ctx: ToolContext,
  name: string,
  input: unknown,
  options: RunToolOptions = {},
): Promise<ToolResult> {
  if (!isToolName(name)) return fail('unknown_tool', 'no tool with that name');

  const parsed = TOOL_INPUTS[name].safeParse(input);
  if (!parsed.success) return fail('invalid_input', describeIssues(parsed.error));

  if (!PERMISSIONS[name].includes(ctx.caller.role)) {
    return fail('forbidden', `your role (${ctx.caller.role}) cannot use ${name}`);
  }

  const handler = HANDLERS[name];
  try {
    return await withTenant(db, ctx.caller, async (tx) => {
      const result = await handler(tx, ctx, parsed.data as never);
      if (!result.ok) throw new Rollback(result);
      const hooked = await options.beforeCommit?.(tx, result);
      if (hooked && !hooked.ok) throw new Rollback(hooked);
      if (options.dryRun) throw new Rollback(result);
      return result;
    });
  } catch (err: unknown) {
    if (err instanceof Rollback) return err.result;
    throw err;
  }
}

/**
 * JSON-schema tool definitions to hand to the model (OpenAI tools format).
 * With a role, only the tools that role may use: the model is never shown a
 * tool it cannot run (runTool still refuses it if the model guesses one).
 */
export function toolDefinitions(role?: Role): Array<{
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}> {
  const names = role === undefined ? TOOL_NAMES : TOOL_NAMES.filter((name) => PERMISSIONS[name].includes(role));
  return names.map((name) => {
    const { $schema: _ignored, ...parameters } = z.toJSONSchema(TOOL_INPUTS[name]) as Record<string, unknown>;
    return { type: 'function' as const, function: { name, description: TOOL_DESCRIPTIONS[name], parameters } };
  });
}

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(TOOL_INPUTS, name);
}

/**
 * Field paths and messages for known fields only. Rejected values are never
 * echoed, and neither are the names of unexpected fields: a key is text the
 * model (or an injected note) chose, so it gets a fixed message instead.
 */
function describeIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((issue) =>
      issue.code === 'unrecognized_keys' ? 'input: unexpected field' : `${issue.path.join('.') || 'input'}: ${issue.message}`,
    )
    .join('; ');
}
