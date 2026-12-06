import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CASES } from '../../evals/cases/index.js';
import { EVAL_MODELS } from '../../src/evals/pricing.js';
import { caseRecordingPath, loadReplayModels, resultsPath } from '../../src/evals/recordings.js';
import { runSuite } from '../../src/evals/runner.js';
import type { CaseResult } from '../../src/evals/types.js';
import type { ReplayModel } from '../../src/model/replay.js';

/**
 * Recorded mode, for CI: replays every case for every compared model with no
 * API key and checks the graded results match the committed ones exactly.
 * A prompt, tool, seed or grader change that alters any result fails here,
 * which is the signal to re-run live (pnpm eval --live) and commit the new numbers.
 */
describe.each(EVAL_MODELS)('recorded eval suite: %s', (model) => {
  it('has a recording for every case and a committed results file', () => {
    const missing = CASES.filter((c) => !existsSync(caseRecordingPath(model, c.id))).map((c) => c.id);
    expect(missing).toEqual([]);
    expect(existsSync(resultsPath(model))).toBe(true);
  });

  it('replays to exactly the committed results, using every recorded call', async () => {
    const committed = JSON.parse(readFileSync(resultsPath(model), 'utf8')) as CaseResult[];
    const replays: ReplayModel[] = [];
    const results = await runSuite(CASES, (c) => {
      const models = loadReplayModels(model, c.id);
      replays.push(...models.replays);
      return models;
    });
    expect(results).toEqual(committed);
    for (const replay of replays) replay.assertExhausted();
  }, 600_000);
});
