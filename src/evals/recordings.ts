import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createReplayModel, type Recording, type ReplayModel } from '../model/replay.js';
import type { CaseModels } from './runner.js';

/**
 * Recordings are one JSON file per model per case:
 *   evals/recordings/<model>/<caseId>.json  ->  { agent: Recording, judge?: Recording }
 * and the graded results of the last live run per model:
 *   evals/results/<model>.json  ->  CaseResult[]
 * Replaying the recordings must reproduce the results exactly; CI checks it.
 */
export interface CaseRecording {
  readonly agent: Recording;
  readonly judge?: Recording;
}

const EVALS_DIR = fileURLToPath(new URL('../../evals/', import.meta.url));
const SAFE_NAME = /^[A-Za-z0-9._-]{1,64}$/;

/** Model and case names become path segments, so they must be plain names. */
function safe(name: string): string {
  if (!SAFE_NAME.test(name) || name.includes('..')) throw new Error(`unsafe name for a recording path: ${name}`);
  return name;
}

export function caseRecordingPath(model: string, caseId: string): string {
  return `${EVALS_DIR}recordings/${safe(model)}/${safe(caseId)}.json`;
}

export function resultsPath(model: string): string {
  return `${EVALS_DIR}results/${safe(model)}.json`;
}

export function reportPath(): string {
  return `${EVALS_DIR}results/REPORT.md`;
}

/** Replay adapters for one case, plus the replay models so the caller can check they were used up. */
export function loadReplayModels(model: string, caseId: string): CaseModels & { readonly replays: readonly ReplayModel[] } {
  const recording = JSON.parse(readFileSync(caseRecordingPath(model, caseId), 'utf8')) as CaseRecording;
  const agent = createReplayModel(recording.agent);
  if (!recording.judge) return { agent, replays: [agent] };
  const judge = createReplayModel(recording.judge);
  return { agent, judge, replays: [agent, judge] };
}
