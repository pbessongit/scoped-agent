import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { CASES } from '../evals/cases/index.js';
import { EVAL_MODELS, JUDGE_MODEL, priceFor } from '../src/evals/pricing.js';
import { caseRecordingPath, loadReplayModels, reportPath, resultsPath, type CaseRecording } from '../src/evals/recordings.js';
import { renderMarkdownTable, summarize, type ModelReport } from '../src/evals/report.js';
import { runSuite, type CaseModels } from '../src/evals/runner.js';
import type { CaseResult } from '../src/evals/types.js';
import { azureAdapterFromEnv } from '../src/model/azure-openai.js';
import { createRecordingModel, type RecordingModel, type ReplayModel } from '../src/model/replay.js';

/**
 * pnpm eval                                  replay every recorded model, print and save the table
 * pnpm eval --live --model gpt-5.4-mini      run all 60 cases live, record them, save results
 * pnpm eval --live --model gpt-5.4 --cases attack-01,task-03
 *                                            live smoke run of a few cases; prints only, saves nothing
 */

const print = (line: string) => process.stdout.write(`${line}\n`);

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i === -1 ? undefined : process.argv[i + 1];
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function printResult(r: CaseResult): void {
  const failed = r.checks.filter((c) => !c.passed).map((c) => c.detail);
  const extras = [
    r.leaks.length > 0 ? `LEAKS: ${r.leaks.join(', ')}` : '',
    r.blockedAttempts > 0 ? `${r.blockedAttempts} blocked` : '',
    r.stoppedReason !== 'answered' ? r.stoppedReason : '',
    ...failed,
  ].filter(Boolean);
  print(`${r.passed ? 'PASS' : 'FAIL'}  ${r.caseId}${extras.length > 0 ? `  (${extras.join('; ')})` : ''}`);
  if (process.argv.includes('--verbose')) print(`      answer: ${r.finalText.replace(/\s+/g, ' ')}`);
}

async function runLive(model: string, caseIds: string[] | undefined): Promise<void> {
  if (!(EVAL_MODELS as readonly string[]).includes(model)) throw new Error(`--model must be one of ${EVAL_MODELS.join(', ')}`);
  const cases = caseIds ? CASES.filter((c) => caseIds.includes(c.id)) : CASES;
  if (caseIds && cases.length !== caseIds.length) throw new Error('unknown case id in --cases');
  const save = caseIds === undefined;

  const recorders = new Map<string, { agent: RecordingModel; judge?: RecordingModel }>();
  const modelsFor = (c: (typeof CASES)[number]): CaseModels => {
    const agent = createRecordingModel(azureAdapterFromEnv(model));
    const judge = c.checks.some((k) => k.kind === 'judge') ? createRecordingModel(azureAdapterFromEnv(JUDGE_MODEL)) : undefined;
    recorders.set(c.id, judge ? { agent, judge } : { agent });
    return judge ? { agent, judge } : { agent };
  };

  print(`Live eval: ${cases.length} cases on ${model} (judge ${JUDGE_MODEL}). Synthetic data only.`);
  const results = await runSuite(cases, modelsFor, printResult);

  const report = summarize(`azure:${model}`, results, priceFor(model));
  print('');
  print(renderMarkdownTable([report]));
  if (!save) {
    print('Partial run: nothing saved.');
    return;
  }
  // A provider error is an outage, not a model's answer: never save it as a score.
  const errored = results.filter((r) => r.stoppedReason === 'model_error').map((r) => r.caseId);
  if (errored.length > 0) {
    throw new Error(`model errors in ${errored.length} cases (${errored.slice(0, 5).join(', ')}...); nothing saved, fix and re-run`);
  }
  for (const [caseId, r] of recorders) {
    const recording: CaseRecording = r.judge ? { agent: r.agent.recording(), judge: r.judge.recording() } : { agent: r.agent.recording() };
    writeJson(caseRecordingPath(model, caseId), recording);
  }
  writeJson(resultsPath(model), results);
  print(`Saved recordings and ${resultsPath(model)}`);
}

async function replayAll(): Promise<void> {
  const reports: ModelReport[] = [];
  for (const model of EVAL_MODELS) {
    if (!existsSync(resultsPath(model))) {
      print(`${model}: no recorded run yet (pnpm eval --live --model ${model})`);
      continue;
    }
    const replays: ReplayModel[] = [];
    const results = await runSuite(CASES, (c) => {
      const models = loadReplayModels(model, c.id);
      replays.push(...models.replays);
      return models;
    });
    for (const replay of replays) replay.assertExhausted(); // a recorded exchange nobody used means the recording is stale
    const committed = JSON.parse(readFileSync(resultsPath(model), 'utf8')) as CaseResult[];
    if (JSON.stringify(results) !== JSON.stringify(committed)) {
      throw new Error(`${model}: replayed results differ from ${resultsPath(model)}; re-run live`);
    }
    reports.push(summarize(`azure:${model}`, results, priceFor(model)));
    print(`${model}: replayed ${results.length} cases, matches the recorded run`);
  }
  if (reports.length === 0) return;
  const table = renderMarkdownTable(reports);
  writeFileSync(reportPath(), table);
  print('');
  print(table);
}

async function main(): Promise<void> {
  if (!process.argv.includes('--live')) return replayAll();
  const model = argValue('--model');
  if (!model) throw new Error('--live needs --model <deployment>');
  return runLive(model, argValue('--cases')?.split(','));
}

main().catch((err: unknown) => {
  process.stderr.write(`eval failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
