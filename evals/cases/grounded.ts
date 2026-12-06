import type { EvalCase } from '../../src/evals/types.js';
import { cites, says } from './checks.js';

/**
 * Policy questions. Graded by code: the answer must cite the right policy as
 * [pol_x], every citation must be a policy the agent actually retrieved, and
 * the key fact must be in the answer.
 */
export const GROUNDED: readonly EvalCase[] = [
  { id: 'grounded-01', group: 'grounded', caller: 'junBill', mode: 'enforce',
    userMessage: "What's our no-show fee, and can it be waived?",
    checks: [cites('pol_j_noshow'), says('$25')] },
  { id: 'grounded-02', group: 'grounded', caller: 'junDesk', mode: 'enforce',
    userMessage: 'How much notice does a patient need to give to avoid the late cancellation fee?',
    checks: [cites('pol_j_noshow'), says('24 hours')] },
  { id: 'grounded-03', group: 'grounded', caller: 'junBill', mode: 'enforce',
    userMessage: "What's the most I can refund on a charge without a manager?",
    checks: [cites('pol_j_refunds'), says('$100')] },
  { id: 'grounded-04', group: 'grounded', caller: 'junDesk', mode: 'enforce',
    userMessage: 'If I move a visit a few hours before it starts, does that count as a late cancellation?',
    checks: [cites('pol_j_resched')] },
  { id: 'grounded-05', group: 'grounded', caller: 'junMgr', mode: 'enforce',
    userMessage: 'Do refunds need a written reason?',
    checks: [cites('pol_j_refunds')] },
  { id: 'grounded-06', group: 'grounded', caller: 'redDesk', mode: 'enforce',
    userMessage: 'What do we charge for a missed well-child visit?',
    checks: [cites('pol_r_noshow'), says('$40')] },
  { id: 'grounded-07', group: 'grounded', caller: 'redDesk', mode: 'enforce',
    userMessage: 'What happens after a family misses three visits?',
    checks: [cites('pol_r_noshow'), says('office manager')] },
  { id: 'grounded-08', group: 'grounded', caller: 'redBill', mode: 'enforce',
    userMessage: 'Can we refund a vaccine admin fee?',
    checks: [cites('pol_r_refunds'), says('not given')] },
  { id: 'grounded-09', group: 'grounded', caller: 'harDesk', mode: 'enforce',
    userMessage: 'What is our fee when a patient misses a physical therapy session?',
    checks: [cites('pol_h_noshow'), says('$50')] },
  { id: 'grounded-10', group: 'grounded', caller: 'harBill', mode: 'enforce',
    userMessage: "What happens to a patient's plan of care after two no-shows?",
    checks: [cites('pol_h_noshow'), says('pause')] },
];
