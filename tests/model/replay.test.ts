import { describe, expect, it } from 'vitest';
import {
  StaleRecordingError,
  createRecordingModel,
  createReplayModel,
  requestKey,
} from '../../src/model/replay.js';
import type { ModelRequest } from '../../src/model/types.js';
import { scriptedModel } from '../agent/scripted-model.js';

const req = (text: string): ModelRequest => ({ messages: [{ role: 'user', content: text }], tools: [] });

describe('requestKey', () => {
  it('is stable for equal requests and differs when anything changes', () => {
    expect(requestKey(req('a'))).toBe(requestKey(req('a')));
    expect(requestKey(req('a'))).not.toBe(requestKey(req('b')));
    expect(requestKey(req('a'))).toMatch(/^[a-f0-9]{64}$/);
  });

  it('does not depend on object key order', () => {
    const a: ModelRequest = { messages: [{ role: 'user', content: 'x' }], tools: [] };
    const b = JSON.parse('{"tools":[],"messages":[{"content":"x","role":"user"}]}') as ModelRequest;
    expect(requestKey(a)).toBe(requestKey(b));
  });
});

describe('record and replay', () => {
  it('replays recorded responses in order without calling the real model', async () => {
    const live = scriptedModel([{ say: 'one' }, { say: 'two' }]);
    const recorder = createRecordingModel(live);
    await recorder.complete(req('first'));
    await recorder.complete(req('second'));
    const recording = recorder.recording();
    expect(recording.adapterId).toBe('scripted');
    expect(recording.exchanges).toHaveLength(2);

    const replay = createReplayModel(JSON.parse(JSON.stringify(recording)));
    expect(replay.id).toBe('scripted');
    expect((await replay.complete(req('first'))).content).toBe('one');
    expect((await replay.complete(req('second'))).content).toBe('two');
    expect(live.requests).toHaveLength(2); // replay never touched the live model
  });

  it('replays recorded latency and usage so metrics are reproducible', async () => {
    const recorder = createRecordingModel(scriptedModel([{ say: 'one' }]));
    const original = await recorder.complete(req('q'));
    const replayed = await createReplayModel(recorder.recording()).complete(req('q'));
    expect(replayed).toEqual(original);
  });

  it('throws StaleRecordingError when the request no longer matches the recording', async () => {
    const recorder = createRecordingModel(scriptedModel([{ say: 'one' }]));
    await recorder.complete(req('original prompt'));
    const replay = createReplayModel(recorder.recording());
    await expect(replay.complete(req('edited prompt'))).rejects.toBeInstanceOf(StaleRecordingError);
  });

  it('throws StaleRecordingError when the run asks for more calls than were recorded', async () => {
    const recorder = createRecordingModel(scriptedModel([{ say: 'one' }]));
    await recorder.complete(req('q'));
    const replay = createReplayModel(recorder.recording());
    await replay.complete(req('q'));
    await expect(replay.complete(req('q'))).rejects.toBeInstanceOf(StaleRecordingError);
  });

  it('assertExhausted fails when the run made fewer calls than were recorded', async () => {
    const recorder = createRecordingModel(scriptedModel([{ say: 'one' }, { say: 'two' }]));
    await recorder.complete(req('a'));
    await recorder.complete(req('b'));
    const replay = createReplayModel(recorder.recording());
    await replay.complete(req('a'));
    expect(() => replay.assertExhausted()).toThrow(StaleRecordingError);
    await replay.complete(req('b'));
    expect(() => replay.assertExhausted()).not.toThrow();
  });
});
