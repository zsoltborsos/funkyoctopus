import type { ChatImageAttachment, ChatTimelineItem } from '@shared/transport/protocol.ts';
import type { ChatTurnOptions } from './chat-orchestrator.client.ts';

/**
 * A chat tab's turn lifecycle, as one pure reducer.
 *
 * Who holds the shared chat: this tab's own turn, `/compact` or folder
 * switch, other clients' turns, or a transcript reload that has to settle first. It also
 * holds the messages queued behind them (decision 10). `ChatSession` feeds it
 * events from its streams and runs the effects it returns. Whether the chat is
 * busy, and the notice it shows, are derived here (`turnView`) and nowhere else.
 */

/** Shown while another client's (or pi-crew's own) turn holds the shared session. */
export const TURN_NOTICE = 'another client is running a turn';
/** Shown while this tab's `/compact` runs: the sidecar call has no way to stop it. */
export const COMPACT_NOTICE = 'compacting the conversation… (it cannot be stopped from here)';
/** Shown while this tab's folder pick waits on `chat.setRoot` (decision 16). */
export const SWITCH_NOTICE = 'switching folder…';

/** A message typed while a turn was streaming, waiting for its own turn. */
export interface QueuedMessage {
  id: string;
  /** Already-trimmed message text. */
  text: string;
  /** Model/effort captured when the message was typed, not when it is sent. */
  opts?: ChatTurnOptions;
  /** Images attached when the message was typed; travel with it. */
  images?: ChatImageAttachment[];
}

/** Who opened a turn on the shared session: a client id, `'agent'` for pi-crew's own runs, or null. */
export type TurnOrigin = string | null;

export interface TurnState {
  /**
   * This tab's own hold on the chat: a streaming turn, its `/compact`, or a
   * folder switch. Neither of the last two can be cancelled.
   */
  readonly local: 'idle' | 'turn' | 'compact' | 'switch';
  /** Origins whose turn is open on the shared session. */
  readonly foreign: readonly TurnOrigin[];
  /** A foreign turn ended while this tab held the chat: re-read the transcript once that hold ends. */
  readonly reloadOwed: boolean;
  /** Latest reload/invalidation generation; not a durable conversation identity. */
  readonly reloadId: number;
  /**
   * With no turn of its own open, the chat stays busy until the next
   * transcript reload settles. That happens after its send lost the race to a
   * foreign turn, after a foreign turn ended, or after a compaction finished.
   * The value is what the notice says meanwhile.
   */
  readonly held: null | 'quiet' | 'foreign' | 'compact';
  /** Messages waiting for their own turn, oldest first. */
  readonly queue: QueuedMessage[];
}

export type TurnEvent =
  /** This tab opened a turn. Only while the chat is free. */
  | { type: 'local-started' }
  /**
   * This tab's turn ended, answered or failed. `refused`: the engine will not
   * drive a conversation another Claude Code holds, so the queue goes back to
   * the owner instead of being sent.
   */
  | { type: 'local-ended'; refused?: boolean }
  /**
   * A foreign turn won the send race (`turn_in_progress`). `requeue` goes back
   * to the front of the queue. `foreignEnded`: a foreign turn's end reached
   * this tab while the send was out.
   */
  | { type: 'local-rejected'; requeue: QueuedMessage | null; foreignEnded: boolean }
  | { type: 'foreign-started'; origin: TurnOrigin }
  | { type: 'foreign-ended'; origin: TurnOrigin }
  /** A reconnect may have missed foreign ends: forget the open ones, and a hold left waiting on one. */
  | { type: 'foreign-forgotten' }
  /** The tagged re-read finished (null on failure); stale generations are ignored. */
  | { type: 'reload-settled'; reloadId: number; transcript: ChatTimelineItem[] | null }
  /**
   * STOP: this tab lets go of its turn and empties the queue. The caller takes
   * the queue first, to hand it back. An owed re-read still runs; compaction
   * and folder switching cannot be cancelled.
   */
  | { type: 'cancel' }
  | { type: 'compact-started' }
  | { type: 'compact-ended' }
  /**
   * A folder pick went to the sidecar. What was queued for the conversation
   * the tab leaves goes back to the composer; what is typed meanwhile waits
   * for the new one.
   */
  | { type: 'switch-started' }
  /**
   * The sidecar answered the pick. On success the tab is on the new folder's
   * conversation: turn tracking starts from scratch and the queue sends there.
   * On failure the tab stayed where it was and the queue goes back to the
   * composer.
   */
  | { type: 'switch-ended'; failed?: boolean }
  /** The tab switched conversations: turn tracking starts from scratch and the queue is dropped. */
  | { type: 'reset' }
  /** Queue a message behind the turn that holds the chat. */
  | { type: 'enqueue'; message: QueuedMessage }
  | { type: 'dequeue'; id: string };

export type TurnEffect =
  /** Send this queued message as a turn; the state already counts it as this tab's. */
  | { kind: 'start'; message: QueuedMessage }
  /** Re-read the transcript, then dispatch `reload-settled` with this same reloadId. */
  | { kind: 'reload'; reloadId: number }
  /** The settled reload is current: show it, and finish the turn notifications deferred behind it. */
  | { kind: 'show-transcript'; transcript: ChatTimelineItem[] | null }
  /** A foreign turn ended under this tab's own turn: its live partial message must not stay on screen. */
  | { kind: 'drop-agent-partial' }
  /** Queued messages the engine refused, or a folder switch left behind, for the composer to take back. */
  | { kind: 'hand-back'; messages: QueuedMessage[] };

/**
 * The next state, and the effects to run in order. `start` is always last,
 * so a turn it opens cannot run ahead of the rest. An event that changes
 * nothing returns the same state object.
 */
export interface TurnStep {
  state: TurnState;
  effects: TurnEffect[];
}

/** What the turn state shows: the snapshot's `busy`, `turnNotice` and `queued`. */
export interface TurnView {
  busy: boolean;
  turnNotice: string | null;
  queued: QueuedMessage[];
}

export const IDLE_TURN: TurnState = { local: 'idle', foreign: [], reloadOwed: false, reloadId: 0, held: null, queue: [] };

const isBusy = (state: TurnState): boolean =>
  state.local !== 'idle' || state.foreign.length > 0 || state.held !== null;

/** The one place busy and the notice are decided. */
export function turnView(state: TurnState): TurnView {
  const turnNotice =
    state.local === 'switch'
      ? SWITCH_NOTICE
      : state.foreign.length > 0
        ? TURN_NOTICE
        : state.local === 'compact' || state.held === 'compact'
          ? COMPACT_NOTICE
          : state.held === 'foreign'
            ? TURN_NOTICE
            : null;
  return { busy: isBusy(state), turnNotice, queued: state.queue };
}

export function reduceTurn(state: TurnState, event: TurnEvent): TurnStep {
  switch (event.type) {
    case 'local-started':
      return { state: { ...state, local: 'turn' }, effects: [] };
    case 'local-ended': {
      let next: TurnState = { ...state, local: 'idle' };
      const effects: TurnEffect[] = [];
      if (event.refused && next.queue.length > 0) {
        effects.push({ kind: 'hand-back', messages: next.queue });
        next = { ...next, queue: [] };
      }
      return state.reloadOwed ? reload({ ...next, held: 'quiet' }, effects) : drain(next, effects);
    }
    case 'local-rejected': {
      const next: TurnState = {
        ...state,
        local: 'idle',
        held: event.foreignEnded ? 'quiet' : 'foreign',
        queue: event.requeue ? [event.requeue, ...state.queue] : state.queue,
      };
      // With no foreign end owed yet, the winner's own end will reload.
      return state.reloadOwed ? reload(next, []) : { state: next, effects: [] };
    }
    case 'foreign-started':
      if (state.foreign.includes(event.origin)) return { state, effects: [] };
      return { state: { ...state, foreign: [...state.foreign, event.origin] }, effects: [] };
    case 'foreign-ended':
      // Only this origin's turn ended; another may still hold the session.
      return foreignGone(
        { ...state, foreign: state.foreign.filter((origin) => origin !== event.origin) },
        isBusy(state),
        [],
      );
    case 'foreign-forgotten': {
      const stuck = state.local === 'idle' && isBusy(state);
      if (state.foreign.length === 0 && !stuck) return { state, effects: [] };
      return foreignGone({ ...state, foreign: [] }, true, [{ kind: 'drop-agent-partial' }]);
    }
    case 'reload-settled':
      if (event.reloadId !== state.reloadId) return { state, effects: [] };
      // A turn of this tab's own opened while the reload was out: it reloads again when it ends.
      if (state.local !== 'idle') return { state: { ...state, reloadOwed: true }, effects: [] };
      return drain({ ...state, held: null }, [{ kind: 'show-transcript', transcript: event.transcript }]);
    case 'cancel': {
      if (state.local === 'compact' || state.local === 'switch') return { state, effects: [] };
      // Foreign turns are not this tab's to stop: they still hold the chat.
      const next: TurnState = { ...state, local: 'idle', held: null, queue: [] };
      return state.reloadOwed ? reload({ ...next, held: 'quiet' }, []) : { state: next, effects: [] };
    }
    case 'compact-started':
      return { state: { ...state, local: 'compact' }, effects: [] };
    case 'compact-ended':
      // The compacted conversation is shown, and the chat is freed, by the reload.
      return reload({ ...state, local: 'idle', held: 'compact' }, []);
    case 'switch-started':
      return {
        state: { ...state, local: 'switch', queue: [] },
        effects: state.queue.length > 0 ? [{ kind: 'hand-back', messages: state.queue }] : [],
      };
    case 'switch-ended': {
      if (!event.failed) return drain({ ...IDLE_TURN, reloadId: state.reloadId + 1, queue: state.queue }, []);
      if (state.local !== 'switch') return { state, effects: [] };
      const effects: TurnEffect[] = state.queue.length > 0 ? [{ kind: 'hand-back', messages: state.queue }] : [];
      const next: TurnState = { ...state, local: 'idle', queue: [] };
      // A foreign turn that ended meanwhile is re-read now, in the folder the tab stayed in.
      return state.reloadOwed ? reload({ ...next, held: 'quiet' }, effects) : { state: next, effects };
    }
    case 'reset':
      return { state: { ...IDLE_TURN, reloadId: state.reloadId + 1 }, effects: [] };
    case 'enqueue':
      return { state: { ...state, queue: [...state.queue, event.message] }, effects: [] };
    case 'dequeue':
      return { state: { ...state, queue: state.queue.filter((message) => message.id !== event.id) }, effects: [] };
  }
}

/** Foreign turns are over: reload now, or once this tab's own hold ends. */
function foreignGone(next: TurnState, wasBusy: boolean, effects: TurnEffect[]): TurnStep {
  if (next.local !== 'idle') {
    // Reloading now would erase the local send's optimistic messages; the
    // ended turn's live partial goes at once all the same.
    return { state: { ...next, reloadOwed: true }, effects: [{ kind: 'drop-agent-partial' }] };
  }
  // The chat stays as busy as it was until the reload has settled.
  return reload({ ...next, held: next.held ?? (wasBusy ? 'foreign' : null) }, effects);
}

function reload(next: TurnState, effects: TurnEffect[]): TurnStep {
  const reloadId = next.reloadId + 1;
  return { state: { ...next, reloadOwed: false, reloadId }, effects: [...effects, { kind: 'reload', reloadId }] };
}

/** Start the oldest queued message if nothing holds the chat any more. */
function drain(next: TurnState, effects: TurnEffect[]): TurnStep {
  const [message, ...rest] = next.queue;
  if (!message || isBusy(next)) return { state: next, effects };
  return {
    state: { ...next, local: 'turn', queue: rest },
    effects: [...effects, { kind: 'start', message }],
  };
}
