import { describe, expect, it } from 'vitest';
import { parseInterviewArgs } from '../../src/interview/cli.js';
import { ROUND_IDS } from '../../src/interview/rounds.js';

describe('parseInterviewArgs', () => {
  it('runs all three rounds by default, in order', () => {
    expect(parseInterviewArgs([]).rounds.map((r) => r.id)).toEqual([...ROUND_IDS]);
  });

  it('runs one round with --round', () => {
    expect(parseInterviewArgs(['--round', 'system-design']).rounds.map((r) => r.id)).toEqual(['system-design']);
  });

  it('rejects an unknown round and lists the valid ones', () => {
    expect(() => parseInterviewArgs(['--round', 'coding'])).toThrow(/decomposition.*system-design.*eval-walkthrough/);
  });

  it('rejects unknown flags instead of silently running every round', () => {
    expect(() => parseInterviewArgs(['--rounds', 'system-design'])).toThrow(/--rounds/);
  });

  it('rejects --round with no value', () => {
    expect(() => parseInterviewArgs(['--round'])).toThrow(/--round/);
  });
});
