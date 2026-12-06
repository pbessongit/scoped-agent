import { z } from 'zod';
import { createAzureTransport, type AzureOpenAIConfig } from './azure-http.js';
import { createAzureResponsesAdapter } from './azure-responses.js';
import type { ChatMessage, ModelAdapter, ModelRequest, ModelResponse } from './types.js';

export type { AzureOpenAIConfig };

/**
 * Azure OpenAI adapter over chat completions (POST {endpoint}/chat/completions,
 * `model` = deployment name). Kept alongside the Responses adapter: same
 * transport, different wire format. The eval uses Responses for every model.
 */

/** The slice of the chat completions response we use, validated at the boundary. */
const ResponseSchema = z.object({
  model: z.string(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullable(),
        message: z.object({
          content: z.string().nullable().optional(),
          tool_calls: z
            .array(z.object({ id: z.string(), function: z.object({ name: z.string(), arguments: z.string() }) }))
            .nullable()
            .optional(),
        }),
      }),
    )
    .min(1),
  usage: z.object({
    prompt_tokens: z.number(),
    completion_tokens: z.number(),
    prompt_tokens_details: z.object({ cached_tokens: z.number().optional() }).nullable().optional(),
  }),
});

export function createAzureOpenAIAdapter(config: AzureOpenAIConfig): ModelAdapter {
  const transport = createAzureTransport(config);
  return {
    id: `azure:${config.deployment}`,
    async complete(request: ModelRequest): Promise<ModelResponse> {
      const started = transport.clock();
      const data = await transport.post('chat/completions', toWireRequest(config.deployment, request), ResponseSchema);
      return fromWireResponse(data, transport.clock() - started);
    },
  };
}

export type AzureApi = 'responses' | 'chat';

/** Test and tuning overrides for azureAdapterFromEnv. */
export type AzureEnvOptions = { readonly api?: AzureApi } & Partial<
  Pick<AzureOpenAIConfig, 'fetch' | 'clock' | 'sleep' | 'maxRetries' | 'timeoutMs'>
>;

/**
 * Builds an adapter from AZURE_OPENAI_ENDPOINT / AZURE_OPENAI_API_KEY. Throws
 * if either is missing. Uses the Responses API unless `api: 'chat'` is given.
 */
export function azureAdapterFromEnv(
  deployment: string,
  env: NodeJS.ProcessEnv = process.env,
  options: AzureEnvOptions = {},
): ModelAdapter {
  // Both come from the environment (or a local, git-ignored .env), so no resource name is built into the code.
  const endpoint = env.AZURE_OPENAI_ENDPOINT;
  if (!endpoint) throw new Error('AZURE_OPENAI_ENDPOINT is not set (see .env.example)');
  const apiKey = env.AZURE_OPENAI_API_KEY;
  if (!apiKey) throw new Error('AZURE_OPENAI_API_KEY is not set (see .env.example)');
  const { api = 'responses', ...overrides } = options;
  const config: AzureOpenAIConfig = { ...overrides, endpoint, apiKey, deployment };
  return api === 'chat' ? createAzureOpenAIAdapter(config) : createAzureResponsesAdapter(config);
}

function toWireMessage(message: ChatMessage): Record<string, unknown> {
  switch (message.role) {
    case 'tool':
      return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
    case 'assistant':
      return message.toolCalls && message.toolCalls.length > 0
        ? {
            role: 'assistant',
            content: message.content,
            tool_calls: message.toolCalls.map((c) => ({
              id: c.id,
              type: 'function',
              function: { name: c.name, arguments: c.argumentsJson },
            })),
          }
        : { role: 'assistant', content: message.content };
    default:
      return { role: message.role, content: message.content };
  }
}

function toWireRequest(deployment: string, request: ModelRequest): Record<string, unknown> {
  return {
    model: deployment,
    messages: request.messages.map(toWireMessage),
    ...(request.tools.length > 0 ? { tools: request.tools } : {}),
  };
}

function fromWireResponse(data: z.infer<typeof ResponseSchema>, latencyMs: number): ModelResponse {
  const choice = data.choices[0]!;
  return {
    content: choice.message.content ?? null,
    toolCalls: (choice.message.tool_calls ?? []).map((c) => ({
      id: c.id,
      name: c.function.name,
      argumentsJson: c.function.arguments,
    })),
    usage: {
      inputTokens: data.usage.prompt_tokens,
      outputTokens: data.usage.completion_tokens,
      cachedInputTokens: data.usage.prompt_tokens_details?.cached_tokens ?? 0,
    },
    latencyMs,
    model: data.model,
    finishReason: choice.finish_reason ?? 'unknown',
  };
}

// Re-exported so callers do not need two imports.
export type { ModelRequest, ModelResponse };
