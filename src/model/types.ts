/**
 * Provider-neutral model interface. The agent loop only knows these types,
 * so swapping Azure OpenAI for Claude (or a recorded replay) is one new
 * adapter file, not a change to the agent.
 */

export interface ToolCallRequest {
  readonly id: string;
  readonly name: string;
  /** Raw JSON text from the model. It may be malformed; the agent parses it. */
  readonly argumentsJson: string;
}

export type ChatMessage =
  | { readonly role: 'system'; readonly content: string }
  | { readonly role: 'user'; readonly content: string }
  | { readonly role: 'assistant'; readonly content: string | null; readonly toolCalls?: readonly ToolCallRequest[] }
  | { readonly role: 'tool'; readonly toolCallId: string; readonly content: string };

export interface ToolDefinition {
  readonly type: 'function';
  readonly function: { readonly name: string; readonly description: string; readonly parameters: Record<string, unknown> };
}

export interface ModelRequest {
  readonly messages: readonly ChatMessage[];
  readonly tools: readonly ToolDefinition[];
}

export interface ModelUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Input tokens served from the provider's prompt cache (billed cheaper). */
  readonly cachedInputTokens: number;
}

export interface ModelResponse {
  readonly content: string | null;
  readonly toolCalls: readonly ToolCallRequest[];
  readonly usage: ModelUsage;
  readonly latencyMs: number;
  /** The deployment or model id that answered. */
  readonly model: string;
  readonly finishReason: string;
}

export interface ModelAdapter {
  /** Stable id used in reports and recordings, e.g. "azure:gpt-5.4-mini". */
  readonly id: string;
  complete(request: ModelRequest): Promise<ModelResponse>;
}

export const ZERO_USAGE: ModelUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };

export function addUsage(a: ModelUsage, b: ModelUsage): ModelUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
  };
}
