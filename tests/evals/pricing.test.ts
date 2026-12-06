import { describe, expect, it } from 'vitest';
import { EVAL_MODELS, JUDGE_MODEL, PRICES, costUsd, type ModelPrice } from '../../src/evals/pricing.js';

const PRICE: ModelPrice = { inputPerMillion: 2, cachedInputPerMillion: 0.5, outputPerMillion: 8, source: 'https://example.com', checkedOn: '2026-12-04' };

describe('costUsd', () => {
  it('bills uncached input, cached input and output at their own rates', () => {
    // 600k uncached * $2 + 400k cached * $0.50 + 100k out * $8 = 1.2 + 0.2 + 0.8
    const usage = { inputTokens: 1_000_000, cachedInputTokens: 400_000, outputTokens: 100_000 };
    expect(costUsd(usage, PRICE)).toBeCloseTo(2.2, 10);
  });

  it('is zero for zero usage', () => {
    expect(costUsd({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }, PRICE)).toBe(0);
  });
});

describe('PRICES', () => {
  it('has a sourced, dated list price for every compared model and the judge', () => {
    for (const model of [...EVAL_MODELS, JUDGE_MODEL]) {
      const price = PRICES[model];
      expect(price, model).toBeDefined();
      expect(price!.source, model).toMatch(/^https:\/\//);
      expect(price!.checkedOn, model).toMatch(/^2026-\d{2}-\d{2}$/);
      expect(price!.inputPerMillion, model).toBeGreaterThan(0);
      expect(price!.outputPerMillion, model).toBeGreaterThan(0);
      expect(price!.cachedInputPerMillion, model).toBeLessThanOrEqual(price!.inputPerMillion);
    }
  });
});
