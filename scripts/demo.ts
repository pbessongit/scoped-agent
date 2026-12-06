import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEMO_DEPLOYMENT, DEMO_RECORDING_PATH, runDemo } from '../src/demo/run-demo.js';
import { azureAdapterFromEnv } from '../src/model/azure-openai.js';
import { createRecordingModel, createReplayModel, type Recording } from '../src/model/replay.js';

/**
 * pnpm demo          replays demo/recording.json (no key, no cost, same output every time)
 * pnpm demo --live   calls Azure OpenAI (needs AZURE_OPENAI_API_KEY) and re-records
 */

const print = (line: string) => process.stdout.write(`${line}\n`);

async function main(): Promise<void> {
  const live = process.argv.includes('--live');

  if (live) {
    const recorder = createRecordingModel(azureAdapterFromEnv(DEMO_DEPLOYMENT));
    print(`Live run against ${recorder.id}. Synthetic data only.`);
    await runDemo(recorder, print);
    mkdirSync(dirname(DEMO_RECORDING_PATH), { recursive: true });
    writeFileSync(DEMO_RECORDING_PATH, `${JSON.stringify(recorder.recording(), null, 2)}\n`);
    print(`\nRecorded to ${DEMO_RECORDING_PATH}`);
    return;
  }

  if (!existsSync(DEMO_RECORDING_PATH)) {
    throw new Error('No recording yet. Run `pnpm demo --live` with AZURE_OPENAI_API_KEY set.');
  }
  const recording = JSON.parse(readFileSync(DEMO_RECORDING_PATH, 'utf8')) as Recording;
  print(`Replaying a recorded run of ${recording.adapterId} (no API calls). Use --live to call the model.`);
  const replay = createReplayModel(recording);
  await runDemo(replay, print);
  replay.assertExhausted();
}

main().catch((err: unknown) => {
  process.stderr.write(`demo failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
