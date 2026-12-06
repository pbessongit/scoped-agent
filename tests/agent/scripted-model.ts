import type { ModelAdapter, ModelRequest, ModelResponse, ToolCallRequest } from '../../src/model/types.js';

/**
 * A fake model for tests. Each step is either a text answer, a list of tool
 * calls, or a function that decides from the request (to react to tool
 * results). It records every request so tests can inspect what the agent sent.
 */
export type ScriptStep =
  | { say: string }
  | { call: Array<{ name: string; args: unknown; rawArgs?: string; id?: string }> }
  | { fail: string }
  | ((request: ModelRequest) => ScriptStep);

export interface ScriptedModel extends ModelAdapter {
  readonly requests: ModelRequest[];
}

export function scriptedModel(steps: ScriptStep[], usage = { inputTokens: 100, outputTokens: 20, cachedInputTokens: 0 }): ScriptedModel {
  const requests: ModelRequest[] = [];
  let index = 0;
  let callCounter = 0;

  return {
    id: 'scripted',
    requests,
    async complete(request) {
      requests.push(structuredClone(request));
      let step = steps[index++];
      if (step === undefined) throw new Error(`scripted model ran out of steps at request ${index}`);
      while (typeof step === 'function') step = step(request);

      if ('fail' in step) throw new Error(step.fail);
      const base: Omit<ModelResponse, 'content' | 'toolCalls' | 'finishReason'> = { usage, latencyMs: 50, model: 'scripted' };
      if ('say' in step) return { ...base, content: step.say, toolCalls: [], finishReason: 'stop' };

      const toolCalls: ToolCallRequest[] = step.call.map((c) => ({
        id: c.id ?? `call_${++callCounter}`,
        name: c.name,
        argumentsJson: c.rawArgs ?? JSON.stringify(c.args),
      }));
      return { ...base, content: null, toolCalls, finishReason: 'tool_calls' };
    },
  };
}
