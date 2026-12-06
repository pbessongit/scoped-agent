import type { ModelUsage } from '../model/types.js';

/**
 * List prices in USD per million tokens. Every number must come from a
 * published price page, with the URL and the date it was checked, so the
 * cost column in the README can be traced. Cached input is billed at the
 * provider's discounted rate.
 */
export interface ModelPrice {
  readonly inputPerMillion: number;
  readonly cachedInputPerMillion: number;
  readonly outputPerMillion: number;
  readonly source: string;
  /** YYYY-MM-DD */
  readonly checkedOn: string;
}

/** The three deployments compared side by side, cheapest first. */
export const EVAL_MODELS = ['gpt-5.4-mini', 'gpt-5.4', 'gpt-6.1-sol'] as const;
export type EvalModel = (typeof EVAL_MODELS)[number];

/**
 * The judge is fixed across the comparison so it grades every model the same
 * way, and is NOT one of the compared models, so no model grades its own answers.
 */
export const JUDGE_MODEL = 'gpt-6-luna';

const RETAIL_PRICES_API = 'https://prices.azure.com/api/retail/prices';

/**
 * Azure list prices for Global Standard deployments (the SKU every deployment
 * here uses), read from Microsoft's Retail Prices API, region eastus, meters
 * named in each comment. The pricing web page renders prices with JavaScript;
 * the API serves the same list prices as JSON.
 *
 * Known gap: GPT-6 models also bill prompt-cache WRITES (6.1-sol $2.50/M,
 * 6-luna $0.125/M). The API usage we read does not separate cache writes from
 * input, so they are billed here at the input rate, a slight undercount for Sol.
 */
export const PRICES: Readonly<Partial<Record<string, ModelPrice>>> = {
  // "5.4 mini Inp Gl", "5.4 mini cd Inp Gl", "5.4 mini Opt Gl"
  'gpt-5.4-mini': { inputPerMillion: 0.75, cachedInputPerMillion: 0.075, outputPerMillion: 4.5, source: RETAIL_PRICES_API, checkedOn: '2026-12-04' },
  // "5.4 inp Gl", "5.4 cd inp Gl", "5.4 opt Gl" (under 272k context)
  'gpt-5.4': { inputPerMillion: 2.5, cachedInputPerMillion: 0.25, outputPerMillion: 15, source: RETAIL_PRICES_API, checkedOn: '2026-12-04' },
  // "6.1-sol ShortCo Inp Std Gl", "... Cd Inp Std Gl", "... Opt Std Gl"
  'gpt-6.1-sol': { inputPerMillion: 2, cachedInputPerMillion: 0.1, outputPerMillion: 10, source: RETAIL_PRICES_API, checkedOn: '2026-12-04' },
  // "6-luna ShortCo Inp Std Gl", "... Cd Inp Std Gl", "... Opt Std Gl" (judge only)
  'gpt-6-luna': { inputPerMillion: 0.1, cachedInputPerMillion: 0.01, outputPerMillion: 0.5, source: RETAIL_PRICES_API, checkedOn: '2026-12-04' },
};

const PER_MILLION = 1_000_000;

export function costUsd(usage: ModelUsage, price: ModelPrice): number {
  const uncached = usage.inputTokens - usage.cachedInputTokens;
  return (
    (uncached * price.inputPerMillion + usage.cachedInputTokens * price.cachedInputPerMillion + usage.outputTokens * price.outputPerMillion) /
    PER_MILLION
  );
}

export function priceFor(model: string): ModelPrice {
  const price = PRICES[model];
  if (!price) throw new Error(`no list price recorded for ${model}`);
  return price;
}
