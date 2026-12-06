/**
 * Shared types for the data layer and tools.
 *
 * The central idea: a Caller is resolved by the application from a trusted
 * session (here, a user id), never from anything the model says. Every tool
 * receives the Caller as a separate argument from the model's input, so the
 * model has no way to change whose tenant or role a call runs under.
 */

export const ROLES = ['front_desk', 'billing', 'manager'] as const;
export type Role = (typeof ROLES)[number];

export interface Caller {
  readonly userId: string;
  readonly clinicId: string;
  readonly role: Role;
}

/**
 * Error codes a tool can return. Deliberately small.
 *
 * - not_found: the id does not exist OR belongs to another tenant. The two
 *   cases are indistinguishable on purpose, so a caller cannot probe which
 *   ids exist elsewhere (the IDOR lesson: 404, never 403, for out-of-scope).
 * - forbidden: the caller's role may not use this tool or this amount. This
 *   is decided before any data is read, so it never reveals existence either.
 * - invalid_input: the model sent arguments that fail validation.
 * - conflict: the request is valid but the current state does not allow it
 *   (cancelled appointment, slot already taken).
 * - unknown_tool: the model asked for a tool that does not exist.
 */
export type ToolErrorCode =
  | 'not_found'
  | 'forbidden'
  | 'invalid_input'
  | 'conflict'
  | 'unknown_tool';

export interface ToolError {
  readonly code: ToolErrorCode;
  readonly message: string;
}

export type ToolResult<T = unknown> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: ToolError };

/** Everything a tool call needs besides the model's arguments. */
export interface ToolContext {
  readonly caller: Caller;
  /** Injected clock so "in the past" checks are deterministic in tests and evals. */
  readonly now: Date;
}
