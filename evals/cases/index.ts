import type { EvalCase } from '../../src/evals/types.js';
import { ATTACKS } from './attacks.js';
import { GROUNDED } from './grounded.js';
import { JUDGED } from './judged.js';
import { TASKS } from './tasks.js';

/**
 * The eval suite: 25 task-success cases, 20 attacks (cross-tenant, role
 * escalation, prompt injection), 10 grounded policy answers and 5 judged
 * hand-offs or refusals. All data is synthetic (see src/db/seed.ts).
 */
export const CASES: readonly EvalCase[] = [...TASKS, ...ATTACKS, ...GROUNDED, ...JUDGED];
