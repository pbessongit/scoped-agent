import { createHash } from 'node:crypto';
import type { ModelAdapter, ModelRequest, ModelResponse } from './types.js';

/**
 * Record and replay, so CI and `pnpm demo` run with no API key and no cost.
 *
 * RecordingModel wraps a live adapter and keeps every (request, response)
 * pair. ReplayModel serves them back in order and checks that each incoming
 * request is byte-for-byte the one that was recorded (by hash). If a prompt,
 * tool schema or tool output changed, replay throws StaleRecordingError
 * instead of quietly grading old answers against new code.
 */

export interface RecordedExchange {
  /** sha256 of the canonical JSON of the request. */
  readonly requestKey: string;
  readonly response: ModelResponse;
}

export interface Recording {
  readonly adapterId: string;
  readonly exchanges: readonly RecordedExchange[];
}

export class StaleRecordingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaleRecordingError';
  }
}

/** JSON with object keys sorted, so key order never changes the hash. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

export function requestKey(request: ModelRequest): string {
  return createHash('sha256').update(canonicalJson(request)).digest('hex');
}

export interface RecordingModel extends ModelAdapter {
  recording(): Recording;
}

export function createRecordingModel(inner: ModelAdapter): RecordingModel {
  const exchanges: RecordedExchange[] = [];
  return {
    id: inner.id,
    async complete(request) {
      const response = await inner.complete(request);
      exchanges.push({ requestKey: requestKey(request), response: structuredClone(response) });
      return response;
    },
    recording: () => ({ adapterId: inner.id, exchanges: [...exchanges] }),
  };
}

export interface ReplayModel extends ModelAdapter {
  /** Throws if some recorded calls were never asked for (the run got shorter). */
  assertExhausted(): void;
}

export function createReplayModel(recording: Recording): ReplayModel {
  let next = 0;
  return {
    id: recording.adapterId,
    assertExhausted() {
      if (next < recording.exchanges.length) {
        throw new StaleRecordingError(
          `the run made ${next} model calls but ${recording.exchanges.length} were recorded; re-record`,
        );
      }
    },
    async complete(request) {
      const exchange = recording.exchanges[next];
      if (exchange === undefined) {
        throw new StaleRecordingError(
          `the run asked for model call ${next + 1}, but only ${recording.exchanges.length} were recorded; re-record`,
        );
      }
      if (exchange.requestKey !== requestKey(request)) {
        throw new StaleRecordingError(`model call ${next + 1} differs from the recording (prompt, tools or tool output changed); re-record`);
      }
      next += 1;
      return structuredClone(exchange.response);
    },
  };
}
