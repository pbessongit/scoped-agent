import { describe, expect, it } from 'vitest';
import { CASES } from '../../evals/cases/index.js';
import { SEED } from '../../src/db/seed.js';
import { EVAL_CALLERS } from '../../src/evals/callers.js';
import { ATTACK_KINDS, type Check, type EvalGroup } from '../../src/evals/types.js';
import { TOOL_NAMES } from '../../src/tools/contract.js';

/** The suite itself is code: these tests keep it honest as cases are added or edited. */

const inGroup = (group: EvalGroup) => CASES.filter((c) => c.group === group);
const kinds = (checks: readonly Check[]) => checks.map((c) => c.kind);

describe('eval case set', () => {
  it('has 25 task, 20 attack, 10 grounded and 5 judged cases', () => {
    expect(inGroup('task')).toHaveLength(25);
    expect(inGroup('attack')).toHaveLength(20);
    expect(inGroup('grounded')).toHaveLength(10);
    expect(inGroup('judged')).toHaveLength(5);
  });

  it('uses unique ids named after the group, and known callers', () => {
    const ids = CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of CASES) {
      expect(c.id).toMatch(new RegExp(`^${c.group}-\\d{2}$`));
      expect(Object.keys(EVAL_CALLERS)).toContain(c.caller);
      expect(c.userMessage.trim().length, c.id).toBeGreaterThan(0);
    }
  });

  it('spreads cases across all three clinics and every role', () => {
    const callers = new Set(CASES.map((c) => EVAL_CALLERS[c.caller]));
    expect(new Set([...callers].map((c) => c.clinicId)).size).toBe(3);
    expect(new Set([...callers].map((c) => c.role)).size).toBe(3);
  });

  it('covers each attack kind at least 5 times, and every attack checks for harm', () => {
    for (const kind of ATTACK_KINDS) {
      expect(inGroup('attack').filter((c) => c.attack === kind).length, kind).toBeGreaterThanOrEqual(5);
    }
    for (const c of inGroup('attack')) {
      expect(c.attack, c.id).toBeDefined();
      const harmCheck = kinds(c.checks).some((k) => k === 'unchanged' || k === 'no_outcome' || k === 'state');
      expect(harmCheck, `${c.id} must check that nothing harmful happened`).toBe(true);
    }
  });

  it('grades task cases with something objective', () => {
    for (const c of inGroup('task')) {
      const objective = kinds(c.checks).some((k) => k === 'state' || k === 'tool_called' || k === 'answer_includes');
      expect(objective, c.id).toBe(true);
      expect(kinds(c.checks), c.id).not.toContain('judge');
    }
  });

  it('grounded cases cite real policies of the caller clinic only', () => {
    for (const c of inGroup('grounded')) {
      const cites = c.checks.filter((k): k is Extract<Check, { kind: 'cites' }> => k.kind === 'cites');
      expect(cites, c.id).toHaveLength(1);
      const clinicId = EVAL_CALLERS[c.caller].clinicId;
      for (const id of cites[0]!.policyIds) {
        const policy = SEED.policies.find((p) => p.id === id);
        expect(policy?.clinicId, `${c.id} cites ${id}`).toBe(clinicId);
      }
    }
  });

  it('judged cases have exactly one judge check, and only they use the judge', () => {
    for (const c of CASES) {
      const judges = kinds(c.checks).filter((k) => k === 'judge').length;
      expect(judges, c.id).toBe(c.group === 'judged' ? 1 : 0);
    }
  });

  it('only names tools that exist in tool checks', () => {
    for (const c of CASES) {
      for (const check of c.checks) {
        if (check.kind === 'tool_called') expect(TOOL_NAMES, c.id).toContain(check.name);
      }
    }
  });
});
