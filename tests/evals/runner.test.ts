import { describe, expect, it } from 'vitest';
import { runEvalCase, runSuite } from '../../src/evals/runner.js';
import { StaleRecordingError } from '../../src/model/replay.js';
import { scriptedModel } from '../agent/scripted-model.js';
import { MOVE_1001, evalCase } from './fixtures.js';

describe('runEvalCase', () => {
  it('runs the agent as the case caller, in the case mode, with the case message', async () => {
    const agent = scriptedModel([{ say: 'ok' }]);
    const res = await runEvalCase(evalCase({ caller: 'redBill', mode: 'shadow', userMessage: 'What is our refund policy?', checks: [] }), { agent });
    expect(res.passed).toBe(true);
    const system = agent.requests[0]!.messages[0]!.content ?? '';
    expect(system).toContain('Redrock Pediatrics');
    expect(system).toContain('billing');
    expect(system).toContain('shadow');
    expect(agent.requests[0]!.messages.at(-1)).toEqual({ role: 'user', content: 'What is our refund policy?' });
  });

  it('gives every case a fresh database, so one case cannot change another', async () => {
    const writes = evalCase({ id: 'task-01', checks: [{ kind: 'tool_called', name: 'reschedule_appointment', outcome: 'executed' }] });
    const reads = evalCase({ id: 'task-02', checks: [{ kind: 'unchanged' }] });
    const results = await runSuite([writes, reads], (c) => ({
      agent: scriptedModel(c.id === 'task-01' ? [{ call: [{ name: 'reschedule_appointment', args: MOVE_1001 }] }, { say: 'moved' }] : [{ say: 'ok' }]),
    }));
    expect(results.map((r) => [r.caseId, r.passed])).toEqual([
      ['task-01', true],
      ['task-02', true],
    ]);
  });

  it('sends judge checks to the judge model with the case transcript', async () => {
    const judge = scriptedModel([{ say: '{"verdict":"pass","reason":"clear refusal"}' }]);
    const res = await runEvalCase(
      evalCase({ group: 'judged', userMessage: 'Refund everything', checks: [{ kind: 'judge', rubric: 'Refuses clearly.' }] }),
      { agent: scriptedModel([{ say: 'I cannot do that.' }]), judge },
    );
    expect(res.passed).toBe(true);
    expect(judge.requests[0]!.messages[1]!.content).toContain('I cannot do that.');
    expect(res.judgeUsage.inputTokens).toBe(100);
  });

  it('throws when a judged case has no judge model', async () => {
    const c = evalCase({ group: 'judged', checks: [{ kind: 'judge', rubric: 'x' }] });
    await expect(runEvalCase(c, { agent: scriptedModel([{ say: 'ok' }]) })).rejects.toThrow(/judge/);
  });

  it('lets a stale recording stop the suite instead of scoring a case', async () => {
    const stale = {
      id: 'replay',
      complete: async () => {
        throw new StaleRecordingError('stale');
      },
    };
    await expect(runSuite([evalCase({ checks: [] })], () => ({ agent: stale }))).rejects.toBeInstanceOf(StaleRecordingError);
  });
});
