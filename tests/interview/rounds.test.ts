import { describe, expect, it } from 'vitest';
import { INTERVIEW_MODEL, ROUND_IDS, ROUNDS } from '../../src/interview/rounds.js';

/** The three mock FDE rounds are data: an opening question and a weighted rubric. */
describe('interview rounds', () => {
  it('has the three rounds: decomposition, system design, and the eval walkthrough', () => {
    expect([...ROUND_IDS]).toEqual(['decomposition', 'system-design', 'eval-walkthrough']);
    for (const id of ROUND_IDS) expect(ROUNDS[id].id).toBe(id);
  });

  it('gives every round an opening question, a title and a small follow-up budget', () => {
    for (const id of ROUND_IDS) {
      const round = ROUNDS[id];
      expect(round.title.trim().length, id).toBeGreaterThan(0);
      expect(round.opening.trim().length, id).toBeGreaterThan(20);
      expect(round.maxFollowUps, id).toBeGreaterThanOrEqual(1);
      expect(round.maxFollowUps, id).toBeLessThanOrEqual(3);
    }
  });

  it('gives every round a rubric of uniquely named criteria whose weights add up to 100', () => {
    for (const id of ROUND_IDS) {
      const rubric = ROUNDS[id].rubric;
      expect(rubric.length, id).toBeGreaterThanOrEqual(3);
      expect(new Set(rubric.map((c) => c.id)).size, id).toBe(rubric.length);
      expect(rubric.reduce((sum, c) => sum + c.weight, 0), id).toBe(100);
      for (const c of rubric) {
        expect(c.weight, `${id}.${c.id}`).toBeGreaterThan(0);
        expect(c.description.trim().length, `${id}.${c.id}`).toBeGreaterThan(10);
      }
    }
  });

  it('runs the interviewer on gpt-6.1-sol', () => {
    expect(INTERVIEW_MODEL).toBe('gpt-6.1-sol');
  });
});
