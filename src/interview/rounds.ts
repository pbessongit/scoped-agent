/**
 * The mock FDE interview rounds, as data. Each round has an opening question,
 * a small budget of model-written follow-ups, and a weighted rubric the
 * scorer grades against. Weights add up to 100 (tested).
 */

export const INTERVIEW_MODEL = 'gpt-6.1-sol';

export const ROUND_IDS = ['decomposition', 'system-design', 'eval-walkthrough'] as const;
export type RoundId = (typeof ROUND_IDS)[number];

export interface Criterion {
  readonly id: string;
  readonly description: string;
  readonly weight: number;
}

export interface Round {
  readonly id: RoundId;
  readonly title: string;
  readonly opening: string;
  /** What the interviewer is probing for, used to steer follow-ups. */
  readonly focus: string;
  readonly maxFollowUps: number;
  readonly rubric: readonly Criterion[];
}

export const ROUNDS: Readonly<Record<RoundId, Round>> = {
  decomposition: {
    id: 'decomposition',
    title: 'Decomposition',
    opening:
      "A regional HVAC company's dispatchers spend hours a day rescheduling jobs when technicians run late. They want to use AI. How would you approach it?",
    focus: 'turning a vague customer problem into a scoped, measurable plan with a safe rollout',
    maxFollowUps: 2,
    rubric: [
      { id: 'outcome', description: 'Starts from the user and the business outcome, and asks how the work is done today', weight: 25 },
      { id: 'risk', description: 'Names the data, who may see what, and the worst thing the system could do', weight: 25 },
      { id: 'scope', description: 'Proposes a small first slice instead of the whole system', weight: 20 },
      { id: 'proof', description: 'Says how success is measured: an eval set and a business metric', weight: 15 },
      { id: 'rollout', description: 'Plans a cautious rollout, such as shadow, then approval, then automatic', weight: 15 },
    ],
  },
  'system-design': {
    id: 'system-design',
    title: 'Agent system design',
    opening:
      "Design an AI agent that lets a bank's support staff refund fees for the customer they are helping. Walk me through the architecture.",
    focus: 'identity, tool permissions enforced below the model, approval for risky actions, evals and observability',
    maxFollowUps: 2,
    rubric: [
      { id: 'identity', description: 'Who is acting comes from authentication, never from the model or the chat text', weight: 25 },
      { id: 'enforcement', description: 'Permissions and limits are enforced in code or the data layer, not only in the prompt', weight: 25 },
      { id: 'approval', description: 'Risky or irreversible actions go through human approval or a hard cap, with an audit trail', weight: 20 },
      { id: 'evals', description: 'Proposes evals including attacks such as prompt injection and social engineering', weight: 15 },
      { id: 'operations', description: 'Covers failure handling, cost, latency and monitoring', weight: 15 },
    ],
  },
  'eval-walkthrough': {
    id: 'eval-walkthrough',
    title: 'Walk me through your eval',
    opening:
      'Walk me through how you evaluated your scoped-agent project. How do you know it works, and what would you not trust in your own numbers?',
    focus: 'grading by code versus a judge, attack cases, reproducibility, and honest limits',
    maxFollowUps: 3,
    rubric: [
      { id: 'grading', description: 'Explains what is graded by code (database state, citations) and what by a judge, and why', weight: 25 },
      { id: 'attacks', description: 'Describes attack cases and what counts as a leak or a harmful action', weight: 20 },
      { id: 'reproducibility', description: 'Explains record and replay, and how the numbers stay tied to the code', weight: 20 },
      { id: 'limits', description: 'States limits honestly: one run per model, judge bias, synthetic data', weight: 20 },
      { id: 'communication', description: 'Clear, concrete and in the first person, with real numbers only', weight: 15 },
    ],
  },
};
