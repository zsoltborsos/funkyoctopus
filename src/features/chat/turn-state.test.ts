import { describe, expect, it } from 'vitest';
import type { ChatTimelineItem } from '@shared/transport/protocol.ts';
import {
  COMPACT_NOTICE,
  IDLE_TURN,
  SWITCH_NOTICE,
  TURN_NOTICE,
  reduceTurn,
  turnView,
  type QueuedMessage,
  type TurnEffect,
  type TurnEvent,
  type TurnState,
} from './turn-state.ts';

const msg = (id: string): QueuedMessage => ({ id, text: id });

const own = { type: 'local-started' } as const;
const ownEnds = { type: 'local-ended' } as const;
const refusal = { type: 'local-ended', refused: true } as const;
const lostRace = (foreignEnded = false, requeue: QueuedMessage | null = msg('retry')): TurnEvent =>
  ({ type: 'local-rejected', requeue, foreignEnded });
const starts = (origin: string | null): TurnEvent => ({ type: 'foreign-started', origin });
const ends = (origin: string | null): TurnEvent => ({ type: 'foreign-ended', origin });
type PlaybackEvent = TurnEvent | { type: 'reload-latest' };
const reloaded = { type: 'reload-latest' } as const;
const enqueue = (id: string): TurnEvent => ({ type: 'enqueue', message: msg(id) });
const cancel = { type: 'cancel' } as const;
const compacts = { type: 'compact-started' } as const;
const compacted = { type: 'compact-ended' } as const;
const forgotten = { type: 'foreign-forgotten' } as const;
const switches = { type: 'switch-started' } as const;
const switched = { type: 'switch-ended' } as const;
const switchFailed = { type: 'switch-ended', failed: true } as const;

/** One readable word per effect, so a row's expectations fit on a line. */
const label = (effect: TurnEffect): string => {
  switch (effect.kind) {
    case 'start':
      return `start ${effect.message.id}`;
    case 'hand-back':
      return `hand-back ${effect.messages.map((m) => m.id).join(',')}`;
    default:
      return effect.kind;
  }
};

/** Feed the events in order; collect every effect and the final view. */
function play(events: PlaybackEvent[], from: TurnState = IDLE_TURN) {
  let state = from;
  const effects: string[] = [];
  for (const event of events) {
    const step = reduceTurn(state, event.type === 'reload-latest'
      ? { type: 'reload-settled', reloadId: state.reloadId, transcript: [] }
      : event);
    state = step.state;
    effects.push(...step.effects.map(label));
  }
  const view = turnView(state);
  return { state, effects, busy: view.busy, notice: view.turnNotice, queued: view.queued.map((m) => m.id) };
}

interface Row {
  events: PlaybackEvent[];
  busy: boolean;
  notice: string | null;
  queued: string[];
  effects: string[];
}

describe('turn state: own and foreign turns interleaved', () => {
  it.each<[string, Row]>([
    ['an own turn alone ends free', {
      events: [own, ownEnds], busy: false, notice: null, queued: [], effects: [],
    }],
    ['a foreign turn alone holds the chat, with the notice', {
      events: [starts('cli-1')], busy: true, notice: TURN_NOTICE, queued: [], effects: [],
    }],
    ['while a foreign end reloads, the chat stays held and the notice stays', {
      events: [starts('cli-1'), ends('cli-1')], busy: true, notice: TURN_NOTICE, queued: [], effects: ['reload'],
    }],
    ['a foreign end with nothing held before reloads without holding', {
      events: [ends('cli-1')], busy: false, notice: null, queued: [], effects: ['reload'],
    }],
    ['a foreign turn ending under an own turn defers its reload and drops its partial', {
      events: [own, enqueue('b'), starts('agent'), ends('agent')],
      busy: true, notice: null, queued: ['b'], effects: ['drop-agent-partial'],
    }],
    ['the owed reload runs when the own turn ends, and the queue waits for it', {
      events: [own, enqueue('b'), starts('agent'), ends('agent'), ownEnds],
      busy: true, notice: null, queued: ['b'], effects: ['drop-agent-partial', 'reload'],
    }],
    ['once that reload settles the queue drains', {
      events: [own, enqueue('b'), starts('agent'), ends('agent'), ownEnds, reloaded],
      busy: true, notice: null, queued: [], effects: ['drop-agent-partial', 'reload', 'show-transcript', 'start b'],
    }],
    ['a queue waits until every overlapping foreign turn has ended', {
      events: [starts('agent'), starts('cli-1'), enqueue('b'), ends('agent'), reloaded],
      busy: true, notice: TURN_NOTICE, queued: ['b'], effects: ['reload', 'show-transcript'],
    }],
    ['the last foreign end drains it', {
      events: [starts('agent'), starts('cli-1'), enqueue('b'), ends('agent'), reloaded, ends('cli-1'), reloaded],
      busy: true, notice: null, queued: [], effects: ['reload', 'show-transcript', 'reload', 'show-transcript', 'start b'],
    }],
    ['an own turn ending under an open foreign turn does not drain', {
      events: [own, enqueue('b'), starts('cli-1'), ownEnds],
      busy: true, notice: TURN_NOTICE, queued: ['b'], effects: [],
    }],
    ['a reload settling under an own turn is owed again', {
      events: [ends('cli-1'), own, reloaded],
      busy: true, notice: null, queued: [], effects: ['reload'],
    }],
    ['…and runs when that turn ends', {
      events: [ends('cli-1'), own, reloaded, ownEnds],
      busy: true, notice: null, queued: [], effects: ['reload', 'reload'],
    }],
  ])('%s', (_name, row) => {
    const result = play(row.events);
    expect(result).toMatchObject({ busy: row.busy, notice: row.notice, queued: row.queued, effects: row.effects });
  });
});

describe('turn state: a send that lost the race to a foreign turn', () => {
  it.each<[string, Row]>([
    ['is requeued at the front and held with the notice, before the winner shows', {
      events: [own, enqueue('b'), lostRace()],
      busy: true, notice: TURN_NOTICE, queued: ['retry', 'b'], effects: [],
    }],
    ['is retried once the winner starts, ends and its reload settles', {
      events: [own, lostRace(), starts('cli-1'), ends('cli-1'), reloaded],
      busy: true, notice: null, queued: [], effects: ['reload', 'show-transcript', 'start retry'],
    }],
    ['reloads at once when the winner already ended under it', {
      events: [own, starts('cli-1'), ends('cli-1'), lostRace(true)],
      busy: true, notice: null, queued: ['retry'], effects: ['drop-agent-partial', 'reload'],
    }],
    ['waits quietly for a winner whose end arrived but is not yet followed', {
      events: [own, lostRace(true)],
      busy: true, notice: null, queued: ['retry'], effects: [],
    }],
    ['is not requeued for a caller awaiting that exact turn', {
      events: [own, lostRace(false, null)],
      busy: true, notice: TURN_NOTICE, queued: [], effects: [],
    }],
  ])('%s', (_name, row) => {
    expect(play(row.events)).toMatchObject({ busy: row.busy, notice: row.notice, queued: row.queued, effects: row.effects });
  });
});

describe('turn state: cancel', () => {
  it.each<[string, Row]>([
    ['frees the chat and empties the queue', {
      events: [own, enqueue('b'), cancel], busy: false, notice: null, queued: [], effects: [],
    }],
    ['leaves the chat busy while another client’s turn is open', {
      events: [own, starts('agent'), enqueue('b'), cancel], busy: true, notice: TURN_NOTICE, queued: [], effects: [],
    }],
    ['…which frees it when it ends and reloads', {
      events: [own, starts('agent'), cancel, ends('agent'), reloaded],
      busy: false, notice: null, queued: [], effects: ['reload', 'show-transcript'],
    }],
    ['re-reads a foreign turn that ended under the stopped turn', {
      events: [own, starts('cli-1'), ends('cli-1'), cancel, enqueue('b')],
      busy: true, notice: null, queued: ['b'], effects: ['drop-agent-partial', 'reload'],
    }],
    ['releases a hold left by a lost send race', {
      events: [own, lostRace(), cancel], busy: false, notice: null, queued: [], effects: [],
    }],
    ['does nothing to a compaction', {
      events: [compacts, enqueue('b'), cancel], busy: true, notice: COMPACT_NOTICE, queued: ['b'], effects: [],
    }],
  ])('%s', (_name, row) => {
    expect(play(row.events)).toMatchObject({ busy: row.busy, notice: row.notice, queued: row.queued, effects: row.effects });
  });
});

describe('turn state: cancel with an owed reload', () => {
  it('empties the old queue and holds new input until its tagged reload settles', () => {
    const owing = play([own, enqueue('before stop'), starts('agent'), ends('agent')]).state;
    expect(owing.reloadOwed).toBe(true);
    const stopped = reduceTurn(owing, cancel);
    expect(stopped.state).toEqual({
      ...owing, local: 'idle', held: 'quiet', queue: [], reloadOwed: false, reloadId: owing.reloadId + 1,
    });
    expect(stopped.effects).toEqual([{ kind: 'reload', reloadId: stopped.state.reloadId }]);
    const waiting = reduceTurn(stopped.state, enqueue('after stop'));
    expect(waiting.effects).toEqual([]);
    expect(turnView(waiting.state)).toEqual({ busy: true, turnNotice: null, queued: [msg('after stop')] });
    const settled = reduceTurn(waiting.state, { type: 'reload-settled', reloadId: stopped.state.reloadId, transcript: [] });
    expect(settled.effects).toEqual([{ kind: 'show-transcript', transcript: [] }, { kind: 'start', message: msg('after stop') }]);
    expect(settled.state.local).toBe('turn');
    expect(settled.state.queue).toEqual([]);
    expect(reduceTurn(settled.state, ownEnds).effects).toEqual([]);
  });
});

describe('turn state: compaction', () => {
  it.each<[string, Row]>([
    ['holds the chat with its own notice', {
      events: [compacts, enqueue('b')], busy: true, notice: COMPACT_NOTICE, queued: ['b'], effects: [],
    }],
    ['a foreign turn during it shows the foreign notice', {
      events: [compacts, starts('cli-1')], busy: true, notice: TURN_NOTICE, queued: [], effects: [],
    }],
    ['a foreign end during it is reloaded with the compaction, not before', {
      events: [compacts, starts('cli-1'), ends('cli-1')], busy: true, notice: COMPACT_NOTICE, queued: [], effects: ['drop-agent-partial'],
    }],
    ['ending it keeps the chat held, notice and all, until the reload settles', {
      events: [compacts, enqueue('b'), compacted], busy: true, notice: COMPACT_NOTICE, queued: ['b'], effects: ['reload'],
    }],
    ['the settled reload sends what queued meanwhile', {
      events: [compacts, enqueue('b'), compacted, reloaded],
      busy: true, notice: null, queued: [], effects: ['reload', 'show-transcript', 'start b'],
    }],
    ['a failed one frees the chat the same way', {
      events: [compacts, compacted, reloaded], busy: false, notice: null, queued: [], effects: ['reload', 'show-transcript'],
    }],
  ])('%s', (_name, row) => {
    expect(play(row.events)).toMatchObject({ busy: row.busy, notice: row.notice, queued: row.queued, effects: row.effects });
  });
});

describe('turn state: a folder switch (decision 16)', () => {
  it.each<[string, Row]>([
    ['holds the chat with its own notice: Enter queues', {
      events: [switches, enqueue('b')], busy: true, notice: SWITCH_NOTICE, queued: ['b'], effects: [],
    }],
    ['sends what queued meanwhile once it lands, in the new folder', {
      events: [switches, enqueue('b'), enqueue('c'), switched],
      busy: true, notice: null, queued: ['c'], effects: ['start b'],
    }],
    ['frees the chat when it lands with nothing queued', {
      events: [switches, switched], busy: false, notice: null, queued: [], effects: [],
    }],
    ['hands the queue back when it fails, as STOP does', {
      events: [switches, enqueue('b'), enqueue('c'), switchFailed],
      busy: false, notice: null, queued: [], effects: ['hand-back b,c'],
    }],
    ['hands back what was queued for the conversation it leaves', {
      events: [own, enqueue('a'), switches, enqueue('b')],
      busy: true, notice: SWITCH_NOTICE, queued: ['b'], effects: ['hand-back a'],
    }],
    ['cannot be stopped', {
      events: [switches, enqueue('b'), cancel], busy: true, notice: SWITCH_NOTICE, queued: ['b'], effects: [],
    }],
    ['starts turn tracking afresh when it lands: the old conversation’s foreign turn is not waited on', {
      events: [starts('cli-1'), switches, switched], busy: false, notice: null, queued: [], effects: [],
    }],
    ['re-reads a foreign turn that ended meanwhile when it fails, in the folder the tab stayed in', {
      events: [starts('cli-1'), switches, ends('cli-1'), switchFailed],
      busy: true, notice: null, queued: [], effects: ['drop-agent-partial', 'reload'],
    }],
  ])('%s', (_name, row) => {
    expect(play(row.events)).toMatchObject({ busy: row.busy, notice: row.notice, queued: row.queued, effects: row.effects });
  });
});

describe('turn state: the queue (decision 10)', () => {
  it('drains one message per turn, oldest first', () => {
    const result = play([own, enqueue('a'), enqueue('b'), enqueue('c'), ownEnds, ownEnds, ownEnds, ownEnds]);
    expect(result).toMatchObject({ effects: ['start a', 'start b', 'start c'], busy: false, queued: [] });
  });

  it('counts a drained message as the tab’s own turn at once', () => {
    const { state, effects } = reduceTurn(play([own, enqueue('a')]).state, ownEnds);
    expect(effects).toEqual([{ kind: 'start', message: msg('a') }]);
    expect(state.local).toBe('turn');
  });

  it('drains after a failed turn as after an answered one', () => {
    expect(play([own, enqueue('a'), { type: 'local-ended', refused: false }]).effects).toEqual(['start a']);
  });

  it('hands the queue back instead of sending it when the engine refused the chat', () => {
    expect(play([own, enqueue('a'), enqueue('b'), refusal])).toMatchObject({
      effects: ['hand-back a,b'], busy: false, queued: [],
    });
    expect(play([own, refusal]).effects).toEqual([]);
  });

  it('dequeues exactly one message by id', () => {
    expect(play([own, enqueue('a'), enqueue('b'), { type: 'dequeue', id: 'a' }]).queued).toEqual(['b']);
    expect(play([own, enqueue('a'), { type: 'dequeue', id: 'zz' }]).queued).toEqual(['a']);
  });

  it('is dropped, with all turn tracking, by a conversation switch', () => {
    const result = play([own, enqueue('a'), starts('cli-1'), { type: 'reset' }]);
    expect(result.state).toEqual({ ...IDLE_TURN, reloadId: 1 });
    expect(result.effects).toEqual([]);
  });
});

describe('turn state: a reconnect forgetting foreign turns', () => {
  it('changes nothing when nothing was open or held', () => {
    expect(reduceTurn(IDLE_TURN, forgotten).state).toBe(IDLE_TURN);
    const ownTurn = play([own]).state;
    expect(reduceTurn(ownTurn, forgotten)).toEqual({ state: ownTurn, effects: [] });
  });

  it.each<[string, Row]>([
    ['drops the partial and reloads open foreign turns, held until it settles', {
      events: [starts('agent'), enqueue('b'), forgotten], busy: true, notice: TURN_NOTICE, queued: ['b'], effects: ['drop-agent-partial', 'reload'],
    }],
    ['releases a hold left waiting on a lost race', {
      events: [own, lostRace(), forgotten, reloaded],
      busy: true, notice: null, queued: [], effects: ['drop-agent-partial', 'reload', 'show-transcript', 'start retry'],
    }],
    ['defers the reload behind an own turn', {
      events: [own, starts('cli-1'), forgotten], busy: true, notice: null, queued: [], effects: ['drop-agent-partial'],
    }],
  ])('%s', (_name, row) => {
    expect(play(row.events)).toMatchObject({ busy: row.busy, notice: row.notice, queued: row.queued, effects: row.effects });
  });
});

describe('turn state: the settled reload', () => {
  it('carries the transcript it read, or null for a failed read, to be shown', () => {
    const transcript: ChatTimelineItem[] = [{ id: 'u', role: 'user', steps: [], createdAt: 1 }];
    const held = play([starts('cli-1'), ends('cli-1')]).state;
    expect(reduceTurn(held, { type: 'reload-settled', reloadId: held.reloadId, transcript }).effects).toEqual([
      { kind: 'show-transcript', transcript },
    ]);
    expect(reduceTurn(held, { type: 'reload-settled', reloadId: held.reloadId, transcript: null }).effects).toEqual([
      { kind: 'show-transcript', transcript: null },
    ]);
  });

  it('tags successive reloads and only the latest can show its transcript and drain', () => {
    const first = reduceTurn(IDLE_TURN, ends('cli-1'));
    expect(first.state.reloadId).toBe(1);
    expect(first.effects).toEqual([{ kind: 'reload', reloadId: first.state.reloadId }]);
    const second = reduceTurn(first.state, compacted);
    expect(second.state.reloadId).toBe(2);
    expect(second.effects).toEqual([{ kind: 'reload', reloadId: second.state.reloadId }]);
    const queued = reduceTurn(second.state, enqueue('b')).state;
    const transcript: ChatTimelineItem[] = [{ id: 'current', role: 'user', steps: [], createdAt: 1 }];
    for (const staleTranscript of [transcript, null]) {
      const stale = reduceTurn(queued, { type: 'reload-settled', reloadId: first.state.reloadId, transcript: staleTranscript });
      expect(stale.state).toBe(queued);
      expect(stale.effects).toEqual([]);
    }
    const latest = reduceTurn(queued, { type: 'reload-settled', reloadId: second.state.reloadId, transcript });
    expect(latest.effects).toEqual([{ kind: 'show-transcript', transcript }, { kind: 'start', message: msg('b') }]);
    expect(latest.state).toEqual({ ...queued, local: 'turn', held: null, queue: [] });
  });

  it.each<TurnEvent>([{ type: 'reset' }, switched])('%s invalidates earlier reads, even under a new local turn', (boundary) => {
    const pending = play([starts('cli-1'), ends('cli-1')]).state;
    const switchedState = reduceTurn(reduceTurn(pending, switches).state, boundary).state;
    expect(switchedState.reloadId).toBe(pending.reloadId + 1);
    for (const state of [switchedState, reduceTurn(switchedState, own).state]) {
      const stale = reduceTurn(state, { type: 'reload-settled', reloadId: pending.reloadId, transcript: [] });
      expect(stale.state).toBe(state);
      expect(stale.state.reloadOwed).toBe(false);
      expect(stale.effects).toEqual([]);
    }
  });

  it('keeps the generation after a failed switch so its conversation can still reload', () => {
    const pending = play([starts('cli-1'), ends('cli-1')]).state;
    const failed = play([switches, switchFailed], pending).state;
    expect(failed.reloadId).toBe(pending.reloadId);
    const settled = reduceTurn(failed, { type: 'reload-settled', reloadId: pending.reloadId, transcript: [] });
    expect(settled.effects).toEqual([{ kind: 'show-transcript', transcript: [] }]);
    expect(turnView(settled.state).busy).toBe(false);
  });

  it('counts a foreign origin once however often its start is seen', () => {
    const twice = play([starts('cli-1'), starts('cli-1'), ends('cli-1')]);
    expect(twice.state.foreign).toEqual([]);
  });
});
