import { describe, expect, it } from 'vitest';
import { azureAdapterFromEnv } from '../../src/model/azure-openai.js';
import { createAzureResponsesAdapter } from '../../src/model/azure-responses.js';
import type { ModelRequest } from '../../src/model/types.js';

/**
 * The Responses API (POST {endpoint}/responses) is the newer OpenAI format.
 * Azure requires it for function tools on reasoning models like gpt-6.1-sol,
 * so every model in the eval runs through it for a fair comparison.
 *
 * Differences from chat completions that these tests pin down:
 * - tool calls and tool results are their own input items, linked by call_id
 * - tools are flat: { type, name, description, parameters }
 * - the answer is a list of output items (reasoning, message, function_call)
 * - usage is input_tokens / output_tokens (output includes reasoning tokens)
 */

const ENDPOINT = 'https://example-resource.openai.azure.com/openai/v1';
const KEY = 'test-key-not-real-1234567890';

const REQUEST: ModelRequest = {
  messages: [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'move it' },
    { role: 'assistant', content: 'Looking.', toolCalls: [{ id: 'call_1', name: 'get_patient', argumentsJson: '{"patientId":"pat_1001"}' }] },
    { role: 'tool', toolCallId: 'call_1', content: '{"ok":true}' },
    { role: 'assistant', content: 'Found them.' },
  ],
  tools: [{ type: 'function', function: { name: 'get_patient', description: 'd', parameters: { type: 'object' } } }],
};

const TOOL_CALL_BODY = {
  id: 'resp_1',
  model: 'gpt-6.1-sol-2026-10-01',
  status: 'completed',
  incomplete_details: null,
  output: [
    { type: 'reasoning', id: 'rs_1', summary: [] },
    { type: 'function_call', id: 'fc_1', call_id: 'call_2', name: 'list_appointments', arguments: '{"patientId":"pat_1001"}', status: 'completed' },
  ],
  usage: { input_tokens: 1200, output_tokens: 300, input_tokens_details: { cached_tokens: 1024 }, output_tokens_details: { reasoning_tokens: 250 } },
};

const TEXT_BODY = {
  id: 'resp_2',
  model: 'gpt-6.1-sol-2026-10-01',
  status: 'completed',
  incomplete_details: null,
  output: [
    { type: 'reasoning', id: 'rs_2', summary: [] },
    {
      type: 'message',
      id: 'msg_1',
      role: 'assistant',
      status: 'completed',
      content: [
        { type: 'output_text', text: 'Moved to ', annotations: [] },
        { type: 'output_text', text: 'Dec 10.', annotations: [] },
      ],
    },
  ],
  usage: { input_tokens: 900, output_tokens: 40, input_tokens_details: { cached_tokens: 0 } },
};

function fakeFetch(responses: Array<{ status: number; body: unknown; headers?: Record<string, string> }>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error('no more fake responses');
    return new Response(JSON.stringify(next.body), { status: next.status, headers: next.headers });
  }) as typeof fetch;
  return { impl, calls };
}

function adapter(fetchImpl: typeof fetch, sleeps: number[] = []) {
  let t = 0;
  return createAzureResponsesAdapter({
    endpoint: ENDPOINT,
    apiKey: KEY,
    deployment: 'gpt-6.1-sol',
    fetch: fetchImpl,
    clock: () => (t += 400),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    maxRetries: 2,
  });
}

const bodyOf = (calls: Array<{ init: RequestInit }>) => JSON.parse(String(calls[0]?.init.body));

describe('Azure Responses adapter: request', () => {
  it('posts to {endpoint}/responses with the deployment as model, the api-key header and no redirects', async () => {
    const { impl, calls } = fakeFetch([{ status: 200, body: TEXT_BODY }]);
    await adapter(impl).complete(REQUEST);
    expect(calls[0]?.url).toBe(`${ENDPOINT}/responses`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(new Headers(calls[0]?.init.headers).get('api-key')).toBe(KEY);
    expect(calls[0]?.init.redirect).toBe('error');
    expect(bodyOf(calls).model).toBe('gpt-6.1-sol');
  });

  it('turns the conversation into input items: messages, function_call and function_call_output linked by call_id', async () => {
    const { impl, calls } = fakeFetch([{ status: 200, body: TEXT_BODY }]);
    await adapter(impl).complete(REQUEST);
    expect(bodyOf(calls).input).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'move it' },
      { role: 'assistant', content: 'Looking.' },
      { type: 'function_call', call_id: 'call_1', name: 'get_patient', arguments: '{"patientId":"pat_1001"}' },
      { type: 'function_call_output', call_id: 'call_1', output: '{"ok":true}' },
      { role: 'assistant', content: 'Found them.' },
    ]);
  });

  it('drops an assistant turn that only called tools (no empty text message)', async () => {
    const { impl, calls } = fakeFetch([{ status: 200, body: TEXT_BODY }]);
    await adapter(impl).complete({
      messages: [{ role: 'assistant', content: null, toolCalls: [{ id: 'c', name: 'get_patient', argumentsJson: '{}' }] }],
      tools: [],
    });
    expect(bodyOf(calls).input).toEqual([{ type: 'function_call', call_id: 'c', name: 'get_patient', arguments: '{}' }]);
  });

  it('flattens tool definitions and omits tools when there are none', async () => {
    const withTools = fakeFetch([{ status: 200, body: TEXT_BODY }]);
    await adapter(withTools.impl).complete(REQUEST);
    expect(bodyOf(withTools.calls).tools).toEqual([{ type: 'function', name: 'get_patient', description: 'd', parameters: { type: 'object' } }]);

    const without = fakeFetch([{ status: 200, body: TEXT_BODY }]);
    await adapter(without.impl).complete({ messages: [{ role: 'user', content: 'hi' }], tools: [] });
    expect(bodyOf(without.calls).tools).toBeUndefined();
  });

  it('asks Azure not to store the conversation (synthetic data, but stateless by design)', async () => {
    const { impl, calls } = fakeFetch([{ status: 200, body: TEXT_BODY }]);
    await adapter(impl).complete(REQUEST);
    expect(bodyOf(calls).store).toBe(false);
  });
});

describe('Azure Responses adapter: response', () => {
  it('maps function_call items to tool calls by call_id, with usage, latency and model', async () => {
    const { impl } = fakeFetch([{ status: 200, body: TOOL_CALL_BODY }]);
    expect(await adapter(impl).complete(REQUEST)).toEqual({
      content: null,
      toolCalls: [{ id: 'call_2', name: 'list_appointments', argumentsJson: '{"patientId":"pat_1001"}' }],
      usage: { inputTokens: 1200, outputTokens: 300, cachedInputTokens: 1024 },
      latencyMs: 400,
      model: 'gpt-6.1-sol-2026-10-01',
      finishReason: 'tool_calls',
    });
  });

  it('joins the output_text parts of message items and ignores reasoning items', async () => {
    const { impl } = fakeFetch([{ status: 200, body: TEXT_BODY }]);
    const res = await adapter(impl).complete(REQUEST);
    expect(res.content).toBe('Moved to Dec 10.');
    expect(res.toolCalls).toEqual([]);
    expect(res.finishReason).toBe('stop');
  });

  it('reports an incomplete response with its reason as the finish reason', async () => {
    const body = { ...TEXT_BODY, status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } };
    const { impl } = fakeFetch([{ status: 200, body }]);
    expect((await adapter(impl).complete(REQUEST)).finishReason).toBe('max_output_tokens');
  });

  it('rejects a response that does not match the expected shape', async () => {
    const { impl } = fakeFetch([{ status: 200, body: { output: 'nope' } }]);
    await expect(adapter(impl).complete(REQUEST)).rejects.toThrow(/unexpected response shape/);
  });
});

describe('Azure Responses adapter: shared transport', () => {
  it('retries 429 with Retry-After like the chat adapter, and never leaks the key', async () => {
    const sleeps: number[] = [];
    const ok = fakeFetch([
      { status: 429, body: { error: { message: 'slow down' } }, headers: { 'retry-after': '2' } },
      { status: 200, body: TEXT_BODY },
    ]);
    await adapter(ok.impl, sleeps).complete(REQUEST);
    expect(ok.calls).toHaveLength(2);
    expect(sleeps).toEqual([2000]);

    const bad = fakeFetch([{ status: 400, body: { error: { message: `bad ${KEY}` } } }]);
    const err = await adapter(bad.impl)
      .complete(REQUEST)
      .then(() => new Error('expected a rejection'), (e: unknown) => e as Error);
    expect(bad.calls).toHaveLength(1);
    expect(err.message).toMatch(/400/);
    expect(err.message).not.toContain(KEY);
  });

  it('refuses a non-https endpoint or an empty key', () => {
    expect(() => createAzureResponsesAdapter({ endpoint: 'http://x.com/openai/v1', apiKey: KEY, deployment: 'd' })).toThrow(/https/);
    expect(() => createAzureResponsesAdapter({ endpoint: ENDPOINT, apiKey: '', deployment: 'd' })).toThrow(/key/);
  });
});

describe('azureAdapterFromEnv', () => {
  it('uses the Responses API by default, and chat completions only when asked', async () => {
    const env = { AZURE_OPENAI_API_KEY: KEY, AZURE_OPENAI_ENDPOINT: ENDPOINT };
    const viaResponses = fakeFetch([{ status: 200, body: TEXT_BODY }]);
    await azureAdapterFromEnv('gpt-5.4', env, { fetch: viaResponses.impl }).complete(REQUEST);
    expect(viaResponses.calls[0]?.url).toBe(`${ENDPOINT}/responses`);

    const viaChat = fakeFetch([{ status: 500, body: {} }]);
    await azureAdapterFromEnv('gpt-5.4', env, { api: 'chat', fetch: viaChat.impl, maxRetries: 0 })
      .complete(REQUEST)
      .catch(() => undefined);
    expect(viaChat.calls[0]?.url).toBe(`${ENDPOINT}/chat/completions`);
  });

  it('keeps the same adapter id either way, so reports and recordings name the model, not the API', () => {
    const env = { AZURE_OPENAI_API_KEY: KEY, AZURE_OPENAI_ENDPOINT: ENDPOINT };
    expect(azureAdapterFromEnv('gpt-6.1-sol', env).id).toBe('azure:gpt-6.1-sol');
    expect(azureAdapterFromEnv('gpt-6.1-sol', env, { api: 'chat' }).id).toBe('azure:gpt-6.1-sol');
  });
});
