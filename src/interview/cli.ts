import { ROUND_IDS, ROUNDS, type Round, type RoundId } from './rounds.js';

export interface InterviewArgs {
  readonly rounds: readonly Round[];
}

function isRoundId(value: string): value is RoundId {
  return (ROUND_IDS as readonly string[]).includes(value);
}

/** `pnpm interview` runs every round; `pnpm interview --round <id>` runs one. */
export function parseInterviewArgs(argv: readonly string[]): InterviewArgs {
  const unknown = argv.filter((arg, j) => arg.startsWith('--') && arg !== '--round' && argv[j - 1] !== '--round');
  if (unknown.length > 0) throw new Error(`unknown option ${unknown.join(', ')}; the only option is --round <${ROUND_IDS.join('|')}>`);
  const i = argv.indexOf('--round');
  if (i === -1) return { rounds: ROUND_IDS.map((id) => ROUNDS[id]) };
  const value = argv[i + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`--round needs a value: ${ROUND_IDS.join(', ')}`);
  if (!isRoundId(value)) throw new Error(`unknown round "${value}"; choose one of ${ROUND_IDS.join(', ')}`);
  return { rounds: [ROUNDS[value]] };
}
