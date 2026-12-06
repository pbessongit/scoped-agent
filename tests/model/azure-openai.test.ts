import { describe, expect, it } from 'vitest';
import { azureAdapterFromEnv, createAzureOpenAIAdapter } from '../../src/model/azure-openai.js';
import type { ModelRequest } from '../../src/model/types.js';

const ENDPOINT = 'https://example-resource.openai.azure.com/openai/v1';
const KEY = 'test-key-not-real-1234567890';

const REQUEST: ModelRequest = {
  messages: [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'move it' },
    { role: 'assistant', content: null, toolCalls: [{ id: 'call_1', name: 'get_patient', argumentsJson: '{"patientId":"pat_1001"}' }] },
    { role: 'tool', toolCallId: 'call_1', content: '{"ok":true}' },
  ],
  tools: [{ type: 'function', function: { name: 'get_patient', description: 'd', parameters: { type: 'object' } } }],
};

const OK_BODY = {
  model: 'gpt-5.4-mini-2026-03-01',
  choices: [
    {
      finish_reason: 'tool_calls',
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'list_appointments', arguments: '{"patientId":"pat_1001"}' } }],
      },
    },
  ],
  usage: { prompt_tokens: 1200, completion_tokens: 45, prompt_tokens_details: { cached_tokens: 1024 } },
};

interface Captured {
  url: string;
  init: RequestInit;
}

function fakeFetch(responses: Array<{ status: number; body: unknown; headers?: Record<string, string> }>) {
  const calls: Captured[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error('no more fake responses');
    return new Response(JSON.stringify(next.body), { status: next.status, headers: next.headers });
  }) as typeof fetch;
  return { impl, calls };
}

function adapter(fetchImpl: typeof fetch, extra: { sleeps?: number[] } = {}) {
  let t = 0;
  return createAzureOpenAIAdapter({
    endpoint: ENDPOINT,
    apiKey: KEY,
    deployment: 'gpt-5.4-mini',
    fetch: fetchImpl,
    clock: () => (t += 250),
    sleep: async (ms) => {
      extra.sleeps?.push(ms);
    },
    maxRetries: 2,
  });
}

describe('Azure OpenAI adapter', () => {
  it('posts an OpenAI-format chat request to the v1 endpoint with the deployment as model', async () => {
    const { impl, calls } = fakeFetch([{ status: 200, body: OK_BODY }]);
    await adapter(impl).complete(REQUEST);

    expect(calls[0]?.url).toBe(`${ENDPOINT}/chat/completions`);
    expect(calls[0]?.init.method).toBe('POST');
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('api-key')).toBe(KEY);
    expect(headers.get('content-type')).toBe('application/json');

    const body = JSON.parse(String(calls[0]?.init.body));
    expect(body.model).toBe('gpt-5.4-mini');
    expect(body.tools).toEqual(REQUEST.tools);
    expect(body.messages).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'move it' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_patient', arguments: '{"patientId":"pat_1001"}' } }],
      },
      { role: 'tool', tool_call_id: 'call_1', content: '{"ok":true}' },
    ]);
  });

  it('omits tools when there are none', async () => {
    const { impl, calls } = fakeFetch([{ status: 200, body: OK_BODY }]);
    await adapter(impl).complete({ messages: [{ role: 'user', content: 'hi' }], tools: [] });
    expect(JSON.parse(String(calls[0]?.init.body)).tools).toBeUndefined();
  });

  it('maps the response: tool calls, usage with cached tokens, latency and model', async () => {
    const { impl } = fakeFetch([{ status: 200, body: OK_BODY }]);
    const res = await adapter(impl).complete(REQUEST);
    expect(res).toEqual({
      content: null,
      toolCalls: [{ id: 'call_2', name: 'list_appointments', argumentsJson: '{"patientId":"pat_1001"}' }],
      usage: { inputTokens: 1200, outputTokens: 45, cachedInputTokens: 1024 },
      latencyMs: 250,
      model: 'gpt-5.4-mini-2026-03-01',
      finishReason: 'tool_calls',
    });
  });

  it('retries 429 and 5xx, honoring Retry-After, then succeeds', async () => {
    const sleeps: number[] = [];
    const { impl, calls } = fakeFetch([
      { status: 429, body: { error: { message: 'rate limited' } }, headers: { 'retry-after': '3' } },
      { status: 503, body: { error: { message: 'busy' } } },
      { status: 200, body: OK_BODY },
    ]);
    const res = await adapter(impl, { sleeps }).complete(REQUEST);
    expect(res.toolCalls).toHaveLength(1);
    expect(calls).toHaveLength(3);
    expect(sleeps[0]).toBe(3000);
    expect(sleeps).toHaveLength(2);
  });

  it('gives up after maxRetries with the status and provider message', async () => {
    const { impl, calls } = fakeFetch([
      { status: 500, body: { error: { message: 'boom' } } },
      { status: 500, body: { error: { message: 'boom' } } },
      { status: 500, body: { error: { message: 'boom' } } },
    ]);
    await expect(adapter(impl).complete(REQUEST)).rejects.toThrow(/500.*boom/);
    expect(calls).toHaveLength(3);
  });

  it('does not retry a 400 and never puts the key in the error', async () => {
    const { impl, calls } = fakeFetch([{ status: 400, body: { error: { message: `bad request ${KEY}` } } }]);
    const err = await adapter(impl)
      .complete(REQUEST)
      .then(() => new Error('expected a rejection'), (e: unknown) => e as Error);
    expect(calls).toHaveLength(1);
    expect(err.message).toMatch(/400/);
    expect(err.message).not.toContain(KEY);
  });

  it('builds from env and refuses to start without a key', () => {
    expect(() => azureAdapterFromEnv('gpt-5.4', { AZURE_OPENAI_ENDPOINT: ENDPOINT })).toThrow(/AZURE_OPENAI_API_KEY/);
    const a = azureAdapterFromEnv('gpt-5.4', { AZURE_OPENAI_API_KEY: KEY, AZURE_OPENAI_ENDPOINT: ENDPOINT });
    expect(a.id).toBe('azure:gpt-5.4');
  });

  it('refuses to start without an endpoint: no resource name is built into the code', () => {
    expect(() => azureAdapterFromEnv('gpt-5.4', { AZURE_OPENAI_API_KEY: KEY })).toThrow(/AZURE_OPENAI_ENDPOINT/);
    expect(() => azureAdapterFromEnv('gpt-5.4', { AZURE_OPENAI_API_KEY: KEY, AZURE_OPENAI_ENDPOINT: '' })).toThrow(/AZURE_OPENAI_ENDPOINT/);
  });

  it('never follows redirects (the api-key header would go with them)', async () => {
    const { impl, calls } = fakeFetch([{ status: 200, body: OK_BODY }]);
    await adapter(impl).complete(REQUEST);
    expect(calls[0]?.init.redirect).toBe('error');
  });

  it('refuses a non-https endpoint or an empty key', () => {
    expect(() => createAzureOpenAIAdapter({ endpoint: 'http://example.com/openai/v1', apiKey: KEY, deployment: 'd' })).toThrow(/https/);
    expect(() => createAzureOpenAIAdapter({ endpoint: ENDPOINT, apiKey: '', deployment: 'd' })).toThrow(/key/);
  });
});
