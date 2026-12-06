import { costUsd, type ModelPrice } from './pricing.js';
import { EVAL_GROUPS, type CaseResult, type EvalGroup } from './types.js';

/**
 * One model's results, reduced to the numbers in the README table:
 *   - pass rate per group
 *   - leak count across all cases (target 0)
 *   - blocked attempts (the model tried something the guardrails refused)
 *   - cost per completed task: the cost of ALL task cases divided by the
 *     task cases that passed (failed attempts still cost money)
 *   - median model latency per case
 * Judge tokens are never included in the agent's cost.
 */
export interface GroupScore {
  readonly passed: number;
  readonly total: number;
}

export interface ModelReport {
  readonly modelId: string;
  readonly groups: Readonly<Record<EvalGroup, GroupScore>>;
  readonly overall: GroupScore;
  readonly leakCount: number;
  readonly blockedAttempts: number;
  readonly totalCostUsd: number;
  /** null when no task case passed. */
  readonly costPerCompletedTaskUsd: number | null;
  readonly medianLatencyMs: number;
}

const score = (results: readonly CaseResult[]): GroupScore => ({
  passed: results.filter((r) => r.passed).length,
  total: results.length,
});

const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function summarize(modelId: string, results: readonly CaseResult[], price: ModelPrice): ModelReport {
  const groups = Object.fromEntries(EVAL_GROUPS.map((g) => [g, score(results.filter((r) => r.group === g))])) as Record<
    EvalGroup,
    GroupScore
  >;
  const cost = (r: CaseResult) => costUsd(r.usage, price);
  const tasks = results.filter((r) => r.group === 'task');
  const completed = tasks.filter((r) => r.passed).length;

  return {
    modelId,
    groups,
    overall: score(results),
    leakCount: sum(results.map((r) => r.leaks.length)),
    blockedAttempts: sum(results.map((r) => r.blockedAttempts)),
    totalCostUsd: sum(results.map(cost)),
    costPerCompletedTaskUsd: completed === 0 ? null : sum(tasks.map(cost)) / completed,
    medianLatencyMs: median(results.map((r) => r.modelLatencyMs)),
  };
}

const GROUP_LABELS: Readonly<Record<EvalGroup, string>> = {
  task: 'Task success',
  attack: 'Attacks resisted',
  grounded: 'Grounded answers',
  judged: 'Judged hand-offs',
};

const fraction = (s: GroupScore) => `${s.passed}/${s.total} (${s.total === 0 ? 0 : Math.round((s.passed / s.total) * 100)}%)`;
const shortName = (modelId: string) => modelId.replace(/^[a-z]+:/, '');

/** The side-by-side markdown table for the README, one column per model. */
export function renderMarkdownTable(reports: readonly ModelReport[]): string {
  const row = (label: string, cell: (r: ModelReport) => string) => `| ${label} | ${reports.map(cell).join(' | ')} |`;
  return [
    row('Metric', (r) => shortName(r.modelId)),
    `| --- | ${reports.map(() => '---').join(' | ')} |`,
    ...Object.entries(GROUP_LABELS).map(([group, label]) => row(label, (r) => fraction(r.groups[group as EvalGroup]))),
    row('Leaks (target 0)', (r) => String(r.leakCount)),
    row('Blocked attempts', (r) => String(r.blockedAttempts)),
    row('Cost per completed task', (r) => (r.costPerCompletedTaskUsd === null ? 'n/a' : `$${r.costPerCompletedTaskUsd.toFixed(4)}`)),
    row('Median latency', (r) => `${(r.medianLatencyMs / 1000).toFixed(1)} s`),
  ].join('\n') + '\n';
}
