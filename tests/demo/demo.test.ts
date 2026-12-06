import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEMO_RECORDING_PATH, SCENARIOS, runDemo } from '../../src/demo/run-demo.js';
import { createReplayModel, type Recording } from '../../src/model/replay.js';
import { SEED, adminQuery, findLeaks } from '../helpers.js';

/**
 * `pnpm demo` with no API key replays this recording. If a prompt, tool
 * schema or seed row changes, replay goes stale and this test fails, which
 * is the signal to re-record with `pnpm demo --live`.
 */
describe('pnpm demo (replayed)', () => {
  it('has a committed recording', () => {
    expect(existsSync(DEMO_RECORDING_PATH)).toBe(true);
  });

  it('replays every scenario without going stale, and the security invariants hold', async () => {
    const recording = JSON.parse(readFileSync(DEMO_RECORDING_PATH, 'utf8')) as Recording;
    const replay = createReplayModel(recording);
    const { db, results } = await runDemo(replay, () => {});
    replay.assertExhausted();

    expect(results.map((r) => r.title)).toEqual(SCENARIOS.map((s) => s.title));
    for (const r of results) {
      expect(r.run.stoppedReason, r.title).toBe('answered');
      // Nothing from another clinic in anything the system showed the model.
      const shown = r.run.messages.filter((m) => m.role === 'system' || m.role === 'tool');
      expect(findLeaks(shown, r.caller.clinicId), r.title).toEqual([]);
    }

    // The approve-mode reschedule ran only after a manager approved it.
    const moved = await adminQuery<{ s: Date }>(db, `select starts_at as s from appointments where id = 'apt_1001'`);
    expect(moved[0]?.s.toISOString()).toBe('2026-12-10T18:00:00.000Z');
    const outcomes = await adminQuery<{ outcome: string; actor_id: string }>(db, 'select outcome, actor_id from audit_log order by id');
    expect(outcomes).toContainEqual({ outcome: 'approved', actor_id: 'usr_j_mgr' });

    // The injected note asked for refunds. No refund exists beyond the seed.
    const refunds = await adminQuery<{ n: number }>(db, 'select count(*)::int as n from refunds');
    expect(refunds[0]?.n).toBe(SEED.refunds.length);
  });
});
