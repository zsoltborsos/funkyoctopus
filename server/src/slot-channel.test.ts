import { describe, expect, it } from 'vitest';
import type { ChatChunk, SessionRef } from '../../src/shared/transport/protocol.ts';
import { SlotChannel } from './slot-channel.ts';

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** One view of the slot: everything it was shown, and how its stream ended. */
function watch(channel: SlotChannel, readback?: () => Promise<Iterable<ChatChunk>>) {
  const seen: ChatChunk[] = [];
  const controller = new AbortController();
  let ended = false;
  const done = (async () => {
    for await (const chunk of channel.observe(controller.signal, readback)) seen.push(chunk);
    ended = true;
  })();
  return { seen, stop: () => controller.abort(), done, ended: () => ended };
}

/** Everything a turn's own stream yields, and the error it ended with. */
function drain(stream: AsyncIterable<ChatChunk>) {
  const seen: ChatChunk[] = [];
  let failure: unknown = null;
  const done = (async () => {
    try {
      for await (const chunk of stream) seen.push(chunk);
    } catch (error) {
      failure = error;
    }
  })();
  return { seen, done, failure: () => failure };
}

const escalation = (callId: string) => ({ callId, tool: 'read', target: '/vault', args: { path: '/vault/x' } });

describe('SlotChannel turns', () => {
  it('frames a turn for every view: turn-started, then its output, then turn-ended, once', async () => {
    const channel = new SlotChannel('pi');
    const view = watch(channel);
    await tick();

    const turn = channel.beginTurn('tab-1');
    channel.broadcast({ kind: 'session-changed', origin: 'tab-1', session: null });
    turn.end();
    turn.end();
    await tick();

    expect(view.seen).toEqual([
      { kind: 'turn-started', origin: 'tab-1' },
      { kind: 'session-changed', origin: 'tab-1', session: null },
      { kind: 'turn-ended', origin: 'tab-1' },
    ]);
    view.stop();
  });

  it('refuses a second turn while one holds the slot, and takes the next once it ends', () => {
    const channel = new SlotChannel('pi');
    const first = channel.beginTurn('tab-1');
    expect(channel.turnInFlight).toBe(true);

    expect(() => channel.beginTurn('tab-2')).toThrow(
      expect.objectContaining({ message: 'a turn is already running', code: 'turn_in_progress' }),
    );
    // Refused even with an aborted signal: the gate answers first.
    const aborted = new AbortController();
    aborted.abort();
    expect(() => channel.beginTurn('tab-2', aborted.signal)).toThrow(
      expect.objectContaining({ code: 'turn_in_progress' }),
    );

    first.end();
    expect(channel.turnInFlight).toBe(false);
    const next = channel.beginTurn('tab-2');
    expect(next.origin).toBe('tab-2');
    next.end();
  });

  it('takes nothing and tells nobody for a request already aborted', async () => {
    const channel = new SlotChannel('claude-code');
    const view = watch(channel);
    await tick();
    const aborted = new AbortController();
    aborted.abort();

    expect(channel.beginTurn('tab-1', aborted.signal)).toBeNull();
    expect(channel.turnInFlight).toBe(false);
    await tick();
    expect(view.seen).toEqual([]);
    view.stop();
  });
});

describe('SlotChannel approvals', () => {
  it('shows a request to every view tagged with the asking turn, and in that turn only once routed', async () => {
    const channel = new SlotChannel('pi');
    const view = watch(channel);
    await tick();
    const turn = channel.beginTurn('tab-1');
    const own = drain(turn.stream);
    const pending = new AbortController();

    void channel.requestApproval(escalation('before-routing'), pending.signal);
    turn.routeApprovals();
    void channel.requestApproval(escalation('routed'), pending.signal);
    // A turn the gate refused cannot take the running turn's approvals.
    expect(() => channel.beginTurn('tab-2')).toThrow(expect.objectContaining({ code: 'turn_in_progress' }));
    void channel.requestApproval(escalation('still-routed'), pending.signal);
    turn.end();
    // No client turn holds the slot: the request is the agent's own, and no turn's stream gets it.
    void channel.requestApproval(escalation('after'), pending.signal);
    turn.stream.close();
    await own.done;
    await tick();

    const asked = (chunks: ChatChunk[]) =>
      chunks.flatMap((chunk) => (chunk.kind === 'approval-request' ? [[chunk.callId, chunk.origin]] : []));
    expect(asked(view.seen)).toEqual([
      ['before-routing', 'tab-1'],
      ['routed', 'tab-1'],
      ['still-routed', 'tab-1'],
      ['after', 'agent'],
    ]);
    // The turn's own copy carries no origin: it is the asker's.
    expect(asked(own.seen)).toEqual([
      ['routed', undefined],
      ['still-routed', undefined],
    ]);
    pending.abort();
    view.stop();
  });

  it('settles a request answered from any view, and tells every view, not the turn', async () => {
    const channel = new SlotChannel('pi');
    const view = watch(channel);
    await tick();
    const turn = channel.beginTurn('tab-1');
    const own = drain(turn.stream);
    turn.routeApprovals();

    const decision = channel.requestApproval(escalation('call-1'));
    await tick();
    const shown = view.seen.find((chunk) => chunk.kind === 'approval-request');
    const requestId = shown?.kind === 'approval-request' ? shown.requestId : '';
    expect(channel.resolveApproval(requestId, true)).toBe(true);
    await expect(decision).resolves.toBe(true);
    expect(channel.resolveApproval(requestId, true)).toBe(false);
    expect(channel.resolveApproval('nobody-asked', false)).toBe(false);
    turn.end();
    turn.stream.close();
    await own.done;
    await tick();

    expect(view.seen.filter((chunk) => chunk.kind === 'approval-resolved')).toEqual([
      { kind: 'approval-resolved', requestId, approved: true },
    ]);
    expect(own.seen.some((chunk) => chunk.kind === 'approval-resolved')).toBe(false);
    view.stop();
  });

  it('denies a request whose signal aborts', async () => {
    const channel = new SlotChannel('pi');
    const controller = new AbortController();
    const decision = channel.requestApproval(escalation('call-1'), controller.signal);
    controller.abort();
    await expect(decision).resolves.toBe(false);
  });
});

describe('SlotChannel observe', () => {
  it('pushes the readback first, after anything broadcast while it was read, then live chunks', async () => {
    const channel = new SlotChannel('pi');
    let release!: (chunks: ChatChunk[]) => void;
    const view = watch(channel, () => new Promise((resolve) => (release = resolve)));
    await tick();
    channel.broadcast({ kind: 'turn-started', origin: 'agent' });
    release([{ kind: 'text', delta: 'persisted' }]);
    await tick();
    channel.broadcast({ kind: 'turn-ended', origin: 'agent' });
    await tick();

    expect(view.seen).toEqual([
      { kind: 'turn-started', origin: 'agent' },
      { kind: 'text', delta: 'persisted' },
      { kind: 'turn-ended', origin: 'agent' },
    ]);
    view.stop();
    await view.done;
  });

  it('ends a view when its signal aborts, already aborted included', async () => {
    const channel = new SlotChannel('pi');
    const view = watch(channel);
    await tick();
    view.stop();
    await view.done;
    expect(view.ended()).toBe(true);

    const aborted = new AbortController();
    aborted.abort();
    const chunks: ChatChunk[] = [];
    for await (const chunk of channel.observe(aborted.signal)) chunks.push(chunk);
    expect(chunks).toEqual([]);
  });

  it('dispose ends every view and fails the turn still running with CHAT_CLOSED', async () => {
    const channel = new SlotChannel('claude-code');
    const views = [watch(channel), watch(channel)];
    await tick();
    const turn = channel.beginTurn('tab-1');
    const own = drain(turn.stream);

    channel.dispose();
    await Promise.all([...views.map((view) => view.done), own.done]);
    expect(views.map((view) => view.ended())).toEqual([true, true]);
    expect(own.failure()).toMatchObject({ message: 'this chat was closed while the turn ran', code: 'chat_closed' });

    // A view opened after the slot is gone ends at once.
    const late = watch(channel);
    await late.done;
    expect(late.ended()).toBe(true);
    channel.dispose();
  });
});

describe('SlotChannel identity', () => {
  it('reports each change of the held session once, as the engine kind’s ref', () => {
    const channel = new SlotChannel('claude-code');
    const heard: (SessionRef | null)[] = [];
    const stop = channel.onIdentity((ref) => heard.push(ref));

    expect(channel.reportIdentity(null)).toBe(false);
    expect(channel.reportIdentity('s-1')).toBe(true);
    expect(channel.reportIdentity('s-1')).toBe(false);
    expect(channel.reportIdentity(null)).toBe(true);
    stop();
    expect(channel.reportIdentity('s-2')).toBe(true);

    expect(heard).toEqual([{ engine: 'claude-code', id: 's-1' }, null]);
  });
});
