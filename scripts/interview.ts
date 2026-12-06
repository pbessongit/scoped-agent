import { createInterface } from 'node:readline';
import { parseInterviewArgs } from '../src/interview/cli.js';
import { runRound, type InterviewIO, type RoundResult } from '../src/interview/interviewer.js';
import { INTERVIEW_MODEL } from '../src/interview/rounds.js';
import { azureAdapterFromEnv } from '../src/model/azure-openai.js';

/**
 * pnpm interview                              all three mock FDE rounds
 * pnpm interview --round decomposition        one round (or system-design, eval-walkthrough)
 *
 * Calls Azure OpenAI live (needs AZURE_OPENAI_API_KEY; see .env.example).
 * Type "skip" to go straight to scoring, "quit" to end the round.
 */

const print = (line: string) => process.stdout.write(`${line}\n`);

/**
 * Reads typed or piped lines through a queue, so lines that arrive while the
 * model is thinking are kept, not dropped. When input ends (Ctrl+D or the end
 * of a pipe), every further question gets null, which ends the round.
 */
function terminalIO(): InterviewIO & { close(): void } {
  const rl = createInterface({ input: process.stdin, terminal: process.stdin.isTTY === true });
  const lines: string[] = [];
  let waiting: ((line: string | null) => void) | null = null;
  let closed = false;
  rl.on('line', (line) => {
    if (waiting) {
      const resolve = waiting;
      waiting = null;
      resolve(line);
    } else {
      lines.push(line);
    }
  });
  rl.on('close', () => {
    closed = true;
    if (waiting) {
      const resolve = waiting;
      waiting = null;
      resolve(null);
    }
  });
  // Ctrl+C: stop now, even while a model call is in flight.
  rl.on('SIGINT', () => {
    process.stdout.write('\nStopped.\n');
    process.exit(130);
  });
  return {
    ask(prompt) {
      process.stdout.write(prompt);
      const next = lines.shift();
      if (next !== undefined) return Promise.resolve(next);
      if (closed) return Promise.resolve(null);
      return new Promise((resolve) => {
        waiting = resolve;
      });
    },
    say: print,
    close: () => rl.close(),
  };
}

function printResult(result: RoundResult): void {
  if (result.score === null) {
    print(result.ended === 'quit' ? '\nRound ended without a score.' : '\nRound not scored.');
    return;
  }
  const { score } = result;
  print(`\nScore: ${score.overall} / 100`);
  for (const c of score.criteria) print(`  ${c.id}: ${c.score}/5  ${c.comment}`);
  if (score.strengths.length > 0) print(`Strengths:\n${score.strengths.map((s) => `  - ${s}`).join('\n')}`);
  if (score.improvements.length > 0) print(`To improve:\n${score.improvements.map((s) => `  - ${s}`).join('\n')}`);
}

async function main(): Promise<void> {
  const { rounds } = parseInterviewArgs(process.argv.slice(2));
  const model = azureAdapterFromEnv(INTERVIEW_MODEL);
  const io = terminalIO();
  print(`Mock FDE interview on ${INTERVIEW_MODEL}: ${rounds.length} round(s). Answer each question on one line. Type "skip" to go to scoring, "quit" to stop.`);
  try {
    for (const round of rounds) {
      const result = await runRound(model, io, round);
      printResult(result);
      if (result.ended === 'quit') break;
    }
  } finally {
    io.close();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`interview failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
