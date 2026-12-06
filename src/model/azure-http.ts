import { z } from 'zod';

/**
 * The HTTP part shared by both Azure adapters (chat completions and
 * Responses): one POST with the api-key header, retries, timeouts and key
 * redaction. The adapters only translate formats.
 *
 * Plain fetch instead of the OpenAI SDK: one HTTP call is easy to read, and
 * fetch is injectable so tests never touch the network.
 *
 * Retries 429, 5xx and network errors up to `maxRetries` times, honoring
 * Retry-After when present. Other errors throw immediately with the status
 * and the provider's error message, never the key.
 */
export interface AzureOpenAIConfig {
  readonly endpoint: string;
  readonly apiKey: string;
  readonly deployment: string;
  readonly fetch?: typeof fetch;
  /** Milliseconds clock, injectable for latency tests. Defaults to performance.now. */
  readonly clock?: () => number;
  /** Sleep, injectable so retry tests do not wait. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly maxRetries?: number;
  readonly timeoutMs?: number;
}

const DEFAULT_MAX_RETRIES = 3;
const MAX_RETRIES_LIMIT = 10;
const DEFAULT_TIMEOUT_MS = 120_000;
const BASE_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;

const ErrorBodySchema = z.object({ error: z.object({ message: z.string() }) });

class RetryableError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs: number | null,
  ) {
    super(message);
  }
}

export interface AzureTransport {
  readonly clock: () => number;
  /** POSTs the body to {endpoint}/{path} and returns the validated JSON. */
  post<T>(path: string, body: unknown, schema: z.ZodType<T>): Promise<T>;
}

export function createAzureTransport(config: AzureOpenAIConfig): AzureTransport {
  if (!config.apiKey) throw new Error('Azure OpenAI api key is empty');
  if (!config.endpoint.startsWith('https://')) throw new Error('Azure OpenAI endpoint must use https');
  const doFetch = config.fetch ?? fetch;
  const clock = config.clock ?? (() => performance.now());
  const sleep = config.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const maxRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES;
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > MAX_RETRIES_LIMIT) {
    throw new Error(`maxRetries must be an integer from 0 to ${MAX_RETRIES_LIMIT}`);
  }
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const base = config.endpoint.replace(/\/+$/, '');
  const redact = (text: string) => text.split(config.apiKey).join('[redacted]');

  async function attempt<T>(url: string, body: string, schema: z.ZodType<T>): Promise<T> {
    let res: Response;
    let text: string;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: { 'api-key': config.apiKey, 'content-type': 'application/json' },
        body,
        // A redirect would carry the api-key header to wherever it points.
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await res.text();
    } catch (err: unknown) {
      // Network failure or timeout (while connecting or reading): worth another try.
      throw new RetryableError(`network error: ${redact(errorMessage(err))}`, null);
    }

    if (res.ok) {
      const parsed = schema.safeParse(safeJson(text));
      if (!parsed.success) throw new Error(`Azure OpenAI returned an unexpected response shape (HTTP ${res.status})`);
      return parsed.data;
    }

    const detail = ErrorBodySchema.safeParse(safeJson(text));
    const message = redact(`Azure OpenAI HTTP ${res.status}: ${detail.success ? detail.data.error.message : text.slice(0, 200)}`);
    if (res.status === 429 || res.status >= 500) {
      throw new RetryableError(message, retryAfterMs(res.headers.get('retry-after')));
    }
    throw new Error(message);
  }

  return {
    clock,
    async post<T>(path: string, body: unknown, schema: z.ZodType<T>): Promise<T> {
      const url = `${base}/${path}`;
      const text = JSON.stringify(body);
      for (let tries = 0; ; tries++) {
        try {
          return await attempt(url, text, schema);
        } catch (err: unknown) {
          if (!(err instanceof RetryableError) || tries >= maxRetries) throw err;
          await sleep(err.retryAfterMs ?? Math.min(BASE_BACKOFF_MS * 2 ** tries, MAX_BACKOFF_MS));
        }
      }
    },
  };
}

/** Retry-After is either seconds or an HTTP date. Unparseable means "use backoff". */
function retryAfterMs(header: string | null): number | null {
  if (header === null) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_BACKOFF_MS);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.min(Math.max(date - Date.now(), 0), MAX_BACKOFF_MS);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null; // the caller reports the shape problem with the status code
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
