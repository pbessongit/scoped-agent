import type { ToolErrorCode, ToolResult } from '../types.js';

export function ok<T>(data: T): ToolResult<T> {
  return { ok: true, data };
}

export function fail(code: ToolErrorCode, message: string): ToolResult<never> {
  return { ok: false, error: { code, message } };
}

/**
 * The one not_found message per record type. Messages never echo the id the
 * model asked for: a fixed string per type cannot differ between "exists in
 * another clinic" and "does not exist", so it cannot leak which is true.
 */
export const NOT_FOUND = {
  patient: () => fail('not_found', 'patient not found'),
  appointment: () => fail('not_found', 'appointment not found'),
  charge: () => fail('not_found', 'charge not found'),
  policy: () => fail('not_found', 'policy not found'),
} as const;
