import { describe, expect, it } from 'vitest';
import { ROUNDS } from '../../src/interview/rounds.js';
import { InvalidScoreError, parseScore } from '../../src/interview/score.js';

const round = ROUNDS.decomposition;

/** A complete, valid score reply for the decomposition round, every criterion at `score`. */
function reply(score: number, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    criteria: round.rubric.map((c) => ({ id: c.id, score, comment: `comment on ${c.id}` })),
    strengths: ['Asked about the outcome first'],
    improvements: ['Name the worst case earlier'],
    ...extra,
  });
}

describe('parseScore', () => {
  it('parses a valid reply into per-criterion scores, strengths and improvements', () => {
    const score = parseScore(reply(4), round);
    expect(score.criteria.map((c) => c.id)).toEqual(round.rubric.map((c) => c.id));
    expect(score.criteria.every((c) => c.score === 4)).toBe(true);
    expect(score.strengths).toEqual(['Asked about the outcome first']);
    expect(score.improvements).toEqual(['Name the worst case earlier']);
  });

  it('computes the overall score in code from the weights, ignoring any overall the model sends', () => {
    // Scores are 1 to 5; overall maps them to 0 to 100: all 5s = 100, all 1s = 0, all 3s = 50.
    expect(parseScore(reply(5, { overall: 12 }), round).overall).toBe(100);
    expect(parseScore(reply(1), round).overall).toBe(0);
    expect(parseScore(reply(3), round).overall).toBe(50);
  });

  it('weights criteria by the rubric, not equally', () => {
    const [heaviest, ...rest] = [...round.rubric].sort((a, b) => b.weight - a.weight);
    const text = JSON.stringify({
      criteria: [
        { id: heaviest!.id, score: 5, comment: 'x' },
        ...rest.map((c) => ({ id: c.id, score: 1, comment: 'x' })),
      ],
      strengths: [],
      improvements: [],
    });
    expect(parseScore(text, round).overall).toBe(heaviest!.weight);
  });

  it('accepts a reply wrapped in a ```json fence', () => {
    expect(parseScore('```json\n' + reply(4) + '\n```', round).overall).toBe(75);
  });

  it('accepts a reply with a sentence of prose around the JSON', async () => {
    expect(parseScore('Here is my assessment:\n' + reply(4) + '\nHope that helps.', round).overall).toBe(75);
  });

  it('never invents a score: anything that is not a complete, valid reply throws', () => {
    const missingOne = JSON.stringify({
      criteria: round.rubric.slice(1).map((c) => ({ id: c.id, score: 4, comment: 'x' })),
      strengths: [],
      improvements: [],
    });
    const unknownCriterion = JSON.stringify({
      criteria: [...round.rubric.map((c) => ({ id: c.id, score: 4, comment: 'x' })), { id: 'charm', score: 5, comment: 'x' }],
      strengths: [],
      improvements: [],
    });
    const bad = [
      '',
      'Great answer, 9/10!',
      reply(0),
      reply(6),
      reply(4.5),
      missingOne,
      unknownCriterion,
      JSON.stringify({ criteria: 'all good', strengths: [], improvements: [] }),
    ];
    for (const text of bad) expect(() => parseScore(text, round), text).toThrow(InvalidScoreError);
  });
});
