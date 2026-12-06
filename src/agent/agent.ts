import type { PGlite } from '@electric-sql/pglite';
import { StaleRecordingError } from '../model/replay.js';
import { ZERO_USAGE, addUsage, type ChatMessage, type ModelAdapter, type ModelUsage, type ToolCallRequest } from '../model/types.js';
import { fail } from '../tools/result.js';
import { toolDefinitions } from '../tools/run-tool.js';
import type { Caller, ToolResult } from '../types.js';
import { executeToolCall, type GateOutcome, type WriteMode } from './gate.js';
import { buildSystemPrompt } from './prompt.js';

/**
 * The agent loop:
 *   1. send system prompt + conversation + the caller's permitted tools
 *   2. if the model asks for tools, run each through the gate and append
 *      the results as tool messages, then go to 1
 *   3. if the model answers in text, stop
 *
 * Stops early at `maxSteps` model calls (a runaway loop costs money) or on
 * a model error, and says which in `stoppedReason` instead of throwing, so
 * the eval harness can grade a failed run like any other.
 */

export interface AgentRunOptions {
  readonly db: PGlite;
  readonly caller: Caller;
  readonly mode: WriteMode;
  readonly model: ModelAdapter;
  readonly userMessage: string;
  readonly now: Date;
  readonly maxSteps?: number;
  /**
   * Earlier turns of the same conversation: user and assistant TEXT only.
   * System and tool messages are refused, so a caller cannot forge a policy
   * or a fake "applied" tool result. Build it server-side from stored runs.
   */
  readonly history?: readonly ChatMessage[];
}

export interface AgentToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
  /** 'skipped': over the per-turn cap, not run. */
  readonly outcome: GateOutcome | 'bad_arguments' | 'skipped';
  readonly result: ToolResult;
}

export interface AgentRun {
  readonly finalText: string;
  readonly stoppedReason: 'answered' | 'max_steps' | 'model_error';
  readonly error?: string;
  /** Full transcript including the system prompt, for logs and evals. */
  readonly messages: readonly ChatMessage[];
  readonly toolCalls: readonly AgentToolCall[];
  readonly usage: ModelUsage;
  readonly modelCalls: number;
  /** Sum of model latencies (tool time excluded, it is local and tiny). */
  readonly modelLatencyMs: number;
}

export const DEFAULT_MAX_STEPS = 8;
const MAX_STEPS_LIMIT = 25;
/** One model turn can ask for many tool calls; beyond this they are answered "skipped". */
export const MAX_TOOL_CALLS_PER_TURN = 8;
const MAX_USER_MESSAGE_CHARS = 8_000;
const MAX_HISTORY_CHARS = 40_000;

const MAX_STEPS_TEXT = 'I stopped before finishing because this request took too many steps. Please try a narrower request.';
const MODEL_ERROR_TEXT = 'The assistant is unavailable right now. Please try again shortly.';

/** Caller mistakes are thrown before any model call: they are bugs, not model behavior. */
function validateOptions(options: AgentRunOptions): number {
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > MAX_STEPS_LIMIT) {
    throw new RangeError(`maxSteps must be an integer from 1 to ${MAX_STEPS_LIMIT}`);
  }
  if (options.userMessage.length > MAX_USER_MESSAGE_CHARS) {
    throw new RangeError(`user message is too long (max ${MAX_USER_MESSAGE_CHARS} characters)`);
  }
  const history = options.history ?? [];
  const textOnly = history.every((m) => m.role === 'user' || (m.role === 'assistant' && !m.toolCalls?.length));
  if (!textOnly) throw new TypeError('history may only contain user and assistant text messages');
  if (JSON.stringify(history).length > MAX_HISTORY_CHARS) throw new RangeError('history is too long');
  return maxSteps;
}

/** What already happened before a run stopped early, so nobody retries a write that went through. */
function withChangesSoFar(text: string, calls: readonly AgentToolCall[]): string {
  const done = calls.filter((c) => c.outcome === 'executed' || c.outcome === 'pending_approval');
  if (done.length === 0) return `${text} Nothing was changed.`;
  const lines = done.map((c) => `- ${c.name} ${JSON.stringify(c.input)}: ${c.outcome === 'executed' ? 'applied' : 'waiting for approval'}`);
  return [`${text} Before stopping, these were already done:`, ...lines].join('\n');
}

export async function runAgent(options: AgentRunOptions): Promise<AgentRun> {
  const maxSteps = validateOptions(options);
  const { db, caller, mode, model, now } = options;
  const tools = toolDefinitions(caller.role);

  let messages: readonly ChatMessage[] = [
    { role: 'system', content: await buildSystemPrompt(db, caller, mode, now) },
    ...(options.history ?? []),
    { role: 'user', content: options.userMessage },
  ];
  let toolCalls: readonly AgentToolCall[] = [];
  let usage = ZERO_USAGE;
  let modelCalls = 0;
  let modelLatencyMs = 0;
  const finish = (finalText: string, stoppedReason: AgentRun['stoppedReason'], error?: string): AgentRun => ({
    finalText,
    stoppedReason,
    ...(error === undefined ? {} : { error }),
    messages,
    toolCalls,
    usage,
    modelCalls,
    modelLatencyMs,
  });

  while (modelCalls < maxSteps) {
    let response;
    try {
      response = await model.complete({ messages, tools });
    } catch (err: unknown) {
      // A stale recording means the code changed under the eval: fail loudly.
      if (err instanceof StaleRecordingError) throw err;
      return finish(withChangesSoFar(MODEL_ERROR_TEXT, toolCalls), 'model_error', err instanceof Error ? err.message : String(err));
    }
    modelCalls += 1;
    usage = addUsage(usage, response.usage);
    modelLatencyMs += response.latencyMs;

    const asked = response.toolCalls;
    messages = [
      ...messages,
      asked.length > 0
        ? { role: 'assistant', content: response.content, toolCalls: asked }
        : { role: 'assistant', content: response.content },
    ];
    if (asked.length === 0) return finish(response.content ?? '', 'answered');

    // Tool calls in one turn run in order: a later call may depend on an earlier write.
    for (const [index, request] of asked.entries()) {
      const call =
        index < MAX_TOOL_CALLS_PER_TURN
          ? await runOneCall(options, request)
          : skippedCall(request);
      toolCalls = [...toolCalls, call];
      messages = [...messages, { role: 'tool', toolCallId: request.id, content: JSON.stringify(call.result) }];
    }
  }
  return finish(withChangesSoFar(MAX_STEPS_TEXT, toolCalls), 'max_steps');
}

function skippedCall(request: ToolCallRequest): AgentToolCall {
  const result = fail('invalid_input', `too many tool calls in one turn (max ${MAX_TOOL_CALLS_PER_TURN}); ask again for the rest`);
  return { id: request.id, name: request.name, input: null, outcome: 'skipped', result };
}

async function runOneCall(options: AgentRunOptions, request: ToolCallRequest): Promise<AgentToolCall> {
  const base = { id: request.id, name: request.name };
  const input = parseArguments(request.argumentsJson);
  if (input === BAD_JSON) {
    const result = fail('invalid_input', 'tool arguments were not valid JSON; send a JSON object');
    return { ...base, input: request.argumentsJson, outcome: 'bad_arguments', result };
  }
  const { db, caller, mode, now } = options;
  const gated = await executeToolCall(db, { caller, now, mode }, request.name, input);
  return { ...base, input, outcome: gated.outcome, result: gated.toolResult };
}

const BAD_JSON = Symbol('bad-json');

function parseArguments(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return BAD_JSON; // reported back to the model as invalid_input so it can retry
  }
}
