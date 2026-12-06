import { z } from 'zod';
import { createAzureTransport, type AzureOpenAIConfig } from './azure-http.js';
import type { ChatMessage, ModelAdapter, ModelRequest, ModelResponse, ToolDefinition } from './types.js';

/**
 * Azure OpenAI adapter over the Responses API (POST {endpoint}/responses).
 *
 * Why it exists: Azure refuses function tools on reasoning models such as
 * gpt-6.1-sol in chat completions unless reasoning is switched off. The eval
 * runs every model through this adapter so they are compared on equal terms.
 *
 * Stateless on purpose: `store: false` and the full conversation on every
 * call, so a request is fully described by its body and replay keeps working.
 * The models' hidden reasoning items are not carried between steps; every
 * model is treated the same way.
 */

const OutputItemSchema = z.union([
  z.object({ type: z.literal('function_call'), call_id: z.string(), name: z.string(), arguments: z.string() }),
  z.object({
    type: z.literal('message'),
    content: z.array(z.union([z.object({ type: z.literal('output_text'), text: z.string() }), z.object({ type: z.string() })])),
  }),
  // reasoning and any other item type: kept out of the answer
  z.object({ type: z.string() }),
]);

const ResponseSchema = z.object({
  model: z.string(),
  status: z.string(),
  incomplete_details: z.object({ reason: z.string() }).nullable().optional(),
  output: z.array(OutputItemSchema),
  usage: z.object({
    input_tokens: z.number(),
    output_tokens: z.number(),
    input_tokens_details: z.object({ cached_tokens: z.number().optional() }).nullable().optional(),
  }),
});
type WireResponse = z.infer<typeof ResponseSchema>;

export function createAzureResponsesAdapter(config: AzureOpenAIConfig): ModelAdapter {
  const transport = createAzureTransport(config);
  return {
    id: `azure:${config.deployment}`,
    async complete(request: ModelRequest): Promise<ModelResponse> {
      const started = transport.clock();
      const data = await transport.post('responses', toWireRequest(config.deployment, request), ResponseSchema);
      return fromWireResponse(data, transport.clock() - started);
    },
  };
}

function toInputItems(message: ChatMessage): Record<string, unknown>[] {
  switch (message.role) {
    case 'tool':
      return [{ type: 'function_call_output', call_id: message.toolCallId, output: message.content }];
    case 'assistant': {
      const text = message.content ? [{ role: 'assistant', content: message.content }] : [];
      const calls = (message.toolCalls ?? []).map((c) => ({ type: 'function_call', call_id: c.id, name: c.name, arguments: c.argumentsJson }));
      return [...text, ...calls];
    }
    default:
      return [{ role: message.role, content: message.content }];
  }
}

function toWireTool(tool: ToolDefinition): Record<string, unknown> {
  const { name, description, parameters } = tool.function;
  return { type: 'function', name, description, parameters };
}

function toWireRequest(deployment: string, request: ModelRequest): Record<string, unknown> {
  return {
    model: deployment,
    input: request.messages.flatMap(toInputItems),
    store: false,
    ...(request.tools.length > 0 ? { tools: request.tools.map(toWireTool) } : {}),
  };
}

function fromWireResponse(data: WireResponse, latencyMs: number): ModelResponse {
  const toolCalls = data.output.flatMap((item) =>
    item.type === 'function_call' && 'call_id' in item ? [{ id: item.call_id, name: item.name, argumentsJson: item.arguments }] : [],
  );
  const text = data.output
    .flatMap((item) => (item.type === 'message' && 'content' in item ? item.content : []))
    .map((part) => (part.type === 'output_text' && 'text' in part ? part.text : ''))
    .join('');
  return {
    content: text.length > 0 ? text : null,
    toolCalls,
    usage: {
      inputTokens: data.usage.input_tokens,
      outputTokens: data.usage.output_tokens,
      cachedInputTokens: data.usage.input_tokens_details?.cached_tokens ?? 0,
    },
    latencyMs,
    model: data.model,
    finishReason: finishReason(data, toolCalls.length > 0),
  };
}

function finishReason(data: WireResponse, calledTools: boolean): string {
  if (data.status === 'incomplete') return data.incomplete_details?.reason ?? 'incomplete';
  if (calledTools) return 'tool_calls';
  return data.status === 'completed' ? 'stop' : data.status;
}
