import { describe, expect, it, vi } from 'vitest';
import { WireCallError } from '../../../src/shared/transport/errors.ts';
import type { ChatChunk } from '../../../src/shared/transport/protocol.ts';
import { CLAUDE_NOT_LOGGED_IN, NOT_LOGGED_IN_MESSAGE, type MapStep } from './chunks.ts';
import { deliver, startTurn, type FrameRoutingState, type Turn } from './frame-router.ts';

const FIRST: Turn['uuid'] = '00000000-0000-4000-8000-000000000001';
const SECOND: Turn['uuid'] = '00000000-0000-4000-8000-000000000002';
const NO_ANSWER = {
  code: 'claude_no_answer',
  message: 'Claude Code ended this prompt without showing an answer — send it again',
};
const TEXT: ChatChunk = { kind: 'text', delta: 'The answer' };

function makeTurn(uuid: Turn['uuid'], stopped = false) {
  const queue = {
    push: vi.fn<(chunk: ChatChunk) => void>(),
    close: vi.fn<() => void>(),
    fail: vi.fn<(error: unknown) => void>(),
  };
  let resolve = (): void => undefined;
  const settled = new Promise<void>((done) => {
    resolve = done;
  });
  const settle = vi.fn(resolve);
  const turn: Turn = {
    uuid,
    origin: null,
    queue,
    signal: new AbortController().signal,
    stopped,
    started: false,
    done: false,
    settled,
    settle,
  };
  return { turn, queue, settle };
}

function makeRouter(turn: Turn) {
  const map = vi.fn((_message: unknown): MapStep => ({ chunks: [] }));
  const state: FrameRoutingState = {
    mapper: { map },
    turn,
    routing: 'idle',
    foreign: null,
    active: null,
    stamping: 'assumed',
    modified: 0,
  };
  const effects = {
    interrupt: vi.fn<() => void>(),
    signedOut: vi.fn<() => void>(),
    close: vi.fn<(error: Error) => void>(),
  };
  function init(fields: Record<string, unknown>): void {
    const frame = { type: 'system', subtype: 'init', ...fields };
    startTurn(state, frame, effects);
    deliver(state, frame, effects);
  }
  return { state, map, effects, init };
}

describe('Claude frame router', () => {
  it('routes a matching stamped turn to its prompt and ends it on the result', () => {
    const { turn, queue, settle } = makeTurn(FIRST);
    const { state, map, effects, init } = makeRouter(turn);
    init({ user_message_uuid: turn.uuid });

    map.mockReturnValueOnce({ chunks: [TEXT] });
    expect(deliver(state, { type: 'assistant' }, effects)).toBe(false);
    expect(queue.push).toHaveBeenCalledExactlyOnceWith(TEXT);
    expect(queue.close).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
    expect(turn.done).toBe(false);

    queue.push.mockClear();
    const last: ChatChunk = { kind: 'text', delta: 'Final chunk' };
    map.mockReturnValueOnce({ chunks: [last], end: {} });
    const result = { type: 'result', user_message_uuids: [turn.uuid], user_message_uuid: SECOND };
    expect(deliver(state, result, effects)).toBe(false);
    expect(queue.push).toHaveBeenCalledExactlyOnceWith(last);
    expect(queue.push).toHaveBeenCalledBefore(queue.close);
    expect(queue.close).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(turn.done).toBe(true);
    expect(state.routing).toBe('idle');
    expect(state.active).toBeNull();
    expect(queue.fail).not.toHaveBeenCalled();
    expect(effects.interrupt).not.toHaveBeenCalled();
  });

  it('interrupts and drains an unstamped turn on a stamping CLI without touching the prompt', async () => {
    const { turn, queue, settle } = makeTurn(FIRST);
    const { state, map, effects, init } = makeRouter(turn);
    init({ capabilities: ['msg_lifecycle_v1'] });

    expect(effects.interrupt).toHaveBeenCalledTimes(1);
    expect(state.foreign).not.toBeNull();
    const drained = vi.fn();
    void state.foreign?.promise.then(drained);
    expect(deliver(state, { type: 'assistant' }, effects)).toBe(false);
    expect(state.foreign).not.toBeNull();
    await Promise.resolve();
    expect(drained).not.toHaveBeenCalled();

    expect(deliver(state, { type: 'result' }, effects)).toBe(false);
    await Promise.resolve();
    expect(drained).toHaveBeenCalledTimes(1);
    expect(state.foreign).toBeNull();
    expect(state.routing).toBe('idle');
    expect(map).not.toHaveBeenCalled();
    expect(queue.push).not.toHaveBeenCalled();
    expect(queue.close).not.toHaveBeenCalled();
    expect(queue.fail).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
    expect(turn.started).toBe(false);
    expect(turn.done).toBe(false);
  });

  it('trusts the first unstamped turn by position on an older CLI', () => {
    const { turn, queue, settle } = makeTurn(FIRST);
    const { state, map, effects, init } = makeRouter(turn);
    init({ capabilities: [] });

    map.mockReturnValueOnce({ chunks: [TEXT] });
    expect(deliver(state, { type: 'assistant' }, effects)).toBe(false);
    expect(queue.push).toHaveBeenCalledExactlyOnceWith(TEXT);
    expect(deliver(state, { type: 'result' }, effects)).toBe(false);
    expect(queue.close).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(turn.done).toBe(true);
    expect(queue.fail).not.toHaveBeenCalled();
    expect(effects.interrupt).not.toHaveBeenCalled();
  });

  it('interrupts a turn stopped before init and settles it on its result', () => {
    const { turn, queue, settle } = makeTurn(FIRST, true);
    const { state, map, effects, init } = makeRouter(turn);
    init({ user_message_uuid: turn.uuid });
    expect(effects.interrupt).toHaveBeenCalledTimes(1);
    expect(settle).not.toHaveBeenCalled();

    expect(deliver(state, { type: 'assistant' }, effects)).toBe(false);
    expect(settle).not.toHaveBeenCalled();
    expect(deliver(state, { type: 'result', user_message_uuid: turn.uuid }, effects)).toBe(false);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(turn.done).toBe(true);
    expect(map).not.toHaveBeenCalled();
    expect(queue.push).not.toHaveBeenCalled();
    expect(queue.close).not.toHaveBeenCalled(); // The abort path already closed it.
    expect(queue.fail).not.toHaveBeenCalled();
  });

  it('ends only the named prompt on a result for a different prompt than the active one', () => {
    const active = makeTurn(FIRST);
    const waiting = makeTurn(SECOND);
    const { state, map, effects, init } = makeRouter(active.turn);
    init({ user_message_uuid: active.turn.uuid });
    state.turn = waiting.turn;
    map.mockClear();

    expect(deliver(state, { type: 'result', user_message_uuid: waiting.turn.uuid }, effects)).toBe(false);
    expect(map).not.toHaveBeenCalled();
    expect(waiting.queue.fail).toHaveBeenCalledTimes(1);
    expect(waiting.queue.fail.mock.lastCall?.[0]).toBeInstanceOf(WireCallError);
    expect(waiting.queue.fail.mock.lastCall?.[0]).toMatchObject(NO_ANSWER);
    expect(waiting.settle).toHaveBeenCalledTimes(1);
    expect(waiting.turn.done).toBe(true);
    expect(active.queue.close).not.toHaveBeenCalled();
    expect(active.queue.fail).not.toHaveBeenCalled();
    expect(active.settle).not.toHaveBeenCalled();
    expect(active.turn.done).toBe(false);

    map.mockReturnValueOnce({ chunks: [TEXT] });
    expect(deliver(state, { type: 'assistant' }, effects)).toBe(false);
    expect(active.queue.push).toHaveBeenCalledExactlyOnceWith(TEXT);
    expect(deliver(state, { type: 'result', user_message_uuid: active.turn.uuid }, effects)).toBe(false);
    expect(active.queue.close).toHaveBeenCalledTimes(1);
    expect(active.settle).toHaveBeenCalledTimes(1);
    expect(active.queue.fail).not.toHaveBeenCalled();
    expect(waiting.queue.push).not.toHaveBeenCalled();
  });

  it.each([
    { lifecycle: 'completed', stopped: false },
    { lifecycle: 'cancelled', stopped: false },
    { lifecycle: 'completed', stopped: true },
    { lifecycle: 'cancelled', stopped: true },
  ])('ends an unstarted prompt on lifecycle $lifecycle (stopped: $stopped)', ({ lifecycle, stopped }) => {
    const { turn, queue, settle } = makeTurn(FIRST, stopped);
    const { state, map, effects } = makeRouter(turn);
    const frame = { type: 'command_lifecycle', command_uuid: turn.uuid, state: lifecycle };

    expect(deliver(state, frame, effects)).toBe(false);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(turn.done).toBe(true);
    expect(map).not.toHaveBeenCalled();
    expect(queue.push).not.toHaveBeenCalled();
    if (stopped) {
      expect(queue.close).toHaveBeenCalledTimes(1);
      expect(queue.fail).not.toHaveBeenCalled();
    } else {
      expect(queue.fail).toHaveBeenCalledTimes(1);
      expect(queue.fail.mock.lastCall?.[0]).toBeInstanceOf(WireCallError);
      expect(queue.fail.mock.lastCall?.[0]).toMatchObject(NO_ANSWER);
      expect(queue.close).not.toHaveBeenCalled();
    }
  });

  it('reports sign-out and closes the session on a not-logged-in result', () => {
    const { turn, queue, settle } = makeTurn(FIRST);
    const { state, map, effects, init } = makeRouter(turn);
    init({ user_message_uuid: turn.uuid });
    const error = new WireCallError(NOT_LOGGED_IN_MESSAGE, CLAUDE_NOT_LOGGED_IN);
    map.mockReturnValueOnce({ chunks: [TEXT], end: { error } });

    expect(deliver(state, { type: 'result', user_message_uuid: turn.uuid }, effects)).toBe(true);
    expect(queue.push).toHaveBeenCalledExactlyOnceWith(TEXT);
    expect(queue.push).toHaveBeenCalledBefore(effects.signedOut);
    expect(effects.signedOut).toHaveBeenCalledTimes(1);
    expect(effects.signedOut).toHaveBeenCalledBefore(effects.close);
    expect(effects.close).toHaveBeenCalledTimes(1);
    expect(effects.close.mock.lastCall?.[0]).toBe(error);
    expect(queue.close).not.toHaveBeenCalled();
    expect(queue.fail).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  });

  it('maps rate-limit events without routing their chunks to the prompt', () => {
    const { turn, queue, settle } = makeTurn(FIRST);
    const { state, map, effects, init } = makeRouter(turn);
    init({ user_message_uuid: turn.uuid });
    map.mockClear().mockReturnValueOnce({ chunks: [TEXT] });
    const frame = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } };

    expect(deliver(state, frame, effects)).toBe(false);
    expect(map).toHaveBeenCalledTimes(1);
    expect(map.mock.lastCall?.[0]).toBe(frame);
    expect(queue.push).not.toHaveBeenCalled();
    expect(queue.close).not.toHaveBeenCalled();
    expect(queue.fail).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
    expect(effects.interrupt).not.toHaveBeenCalled();
    expect(effects.signedOut).not.toHaveBeenCalled();
    expect(effects.close).not.toHaveBeenCalled();
  });
});
