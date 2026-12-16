import type { randomUUID } from 'node:crypto';
import { WireCallError } from '../../../src/shared/transport/errors.ts';
import type { ChatChunk } from '../../../src/shared/transport/protocol.ts';
import type { AsyncQueue } from '../util/async-queue.ts';
import { CLAUDE_NOT_LOGGED_IN, type ChunkMapper } from './chunks.ts';

/**
 * One prompt of the owner's and the turn it starts. The prompt carries `uuid`;
 * the CLI stamps it on the turn it starts for that prompt, which is how this
 * turn is told from one the CLI starts on its own.
 */
export interface Turn {
  uuid: ReturnType<typeof randomUUID>;
  /** The client that sent the prompt, for what its turn announces to the others. */
  origin: string | null;
  queue: Pick<AsyncQueue<ChatChunk>, 'push' | 'close' | 'fail'>;
  /** The request's abort signal: Esc, or the socket closing. */
  signal: AbortSignal;
  /** The owner stopped it: it is still draining, but nothing of it is shown or allowed. */
  stopped: boolean;
  /** Its `system/init` has arrived. */
  started: boolean;
  /** Its `result` has been consumed, or the session died: the CLI is done with it. */
  done: boolean;
  /** Resolves when `done` becomes true. */
  settled: Promise<void>;
  settle: () => void;
}

/**
 * Whose messages are arriving now, decided at each `system/init` (a turn's
 * first frame) and cleared by its `result`: `human` is the owner's live turn,
 * `stopped` one of the owner's that was stopped before it began, `foreign` a turn
 * the CLI started by itself (a finished background task, a cron).
 */
type Routing = 'idle' | 'human' | 'stopped' | 'foreign';

export interface FrameRoutingState {
  mapper: Pick<ChunkMapper, 'map'>;
  /** The owner's latest prompt; once `done`, no longer live. */
  turn: Turn | null;
  routing: Routing;
  /** Set while a `foreign` turn runs; a send waits it out. */
  foreign: { promise: Promise<void>; resolve: () => void } | null;
  /** The owner's turn whose messages are arriving now (`human` or `stopped` routing). */
  active: Turn | null;
  /**
   * Whether this CLI stamps the turns it starts for a prompt. Assumed, which is
   * what 2.1.302 does: an unstamped turn is then not the owner's. `absent` only on
   * evidence of an older CLI, which is then trusted by position.
   */
  stamping: 'assumed' | 'seen' | 'absent';
  modified: number;
}

export interface FrameRouterEffects {
  interrupt(): void;
  signedOut(): void;
  close(error: Error): void;
}

/** The prompt uuids a frame says it answers; null when the CLI stamped nothing on it. */
function stampsOf(message: Record<string, unknown>): string[] | null {
  const many = message.user_message_uuids;
  if (Array.isArray(many)) return many.filter((uuid): uuid is string => typeof uuid === 'string');
  return typeof message.user_message_uuid === 'string' ? [message.user_message_uuid] : null;
}

/**
 * A turn begins. It is the owner's if the CLI stamped it with the live prompt's
 * uuid. The CLI is assumed to stamp (2.1.302 does), so an unstamped turn is one
 * it started by itself, or the tail of a prompt the owner stopped before it
 * began: both are interrupted at once and dropped, by a plain interrupt so a
 * prompt waiting behind them still runs. Only an init that reports its
 * capabilities without `msg_lifecycle_v1`, the protocol that echoes prompt
 * uuids, shows an older CLI, and that one is trusted by position instead.
 */
export function startTurn(session: FrameRoutingState, init: Record<string, unknown>, effects: FrameRouterEffects): void {
  // An init inside a turn (a re-initialisation) starts nothing.
  if (session.routing !== 'idle') return;
  const stamps = stampsOf(init);
  if (stamps !== null) session.stamping = 'seen';
  else if (
    session.stamping === 'assumed' &&
    Array.isArray(init.capabilities) &&
    !init.capabilities.includes('msg_lifecycle_v1')
  ) {
    session.stamping = 'absent';
  }
  const turn = session.turn;
  const ours =
    turn !== null &&
    !turn.done &&
    (stamps !== null ? stamps.includes(turn.uuid) : session.stamping === 'absent' && !turn.started);
  if (ours) {
    turn.started = true;
    session.active = turn;
    if (!turn.stopped) {
      session.routing = 'human';
      return;
    }
    session.routing = 'stopped';
  } else {
    session.routing = 'foreign';
    let resolve = (): void => undefined;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    session.foreign = { promise, resolve };
  }
  effects.interrupt();
}

/** Hands one frame to the turn it belongs to; true when it closed the session. */
export function deliver(session: FrameRoutingState, message: Record<string, unknown>, effects: FrameRouterEffects): boolean {
  if (message.type === 'rate_limit_event') {
    session.mapper.map(message);
    return false;
  }
  if (message.type === 'command_lifecycle') {
    lifecycle(session, message);
    return false;
  }
  const active = session.active;
  if (message.type !== 'result') {
    if (session.routing !== 'human' || !active) return false;
    for (const chunk of session.mapper.map(message).chunks) active.queue.push(chunk);
    return false;
  }
  const stamps = stampsOf(message);
  // The owner's live prompt, if this result names it: it ends then, whatever turn is current.
  const named = session.turn && !session.turn.done && stamps?.includes(session.turn.uuid) ? session.turn : null;
  if (session.routing === 'human' && active) {
    // A result that names another prompt is not this turn's end.
    if (stamps !== null && !stamps.includes(active.uuid)) {
      if (named) noAnswer(named);
      return false;
    }
    const step = session.mapper.map(message);
    for (const chunk of step.chunks) active.queue.push(chunk);
    session.modified = Date.now();
    const error = step.end?.error;
    if (error instanceof WireCallError && error.code === CLAUDE_NOT_LOGGED_IN) {
      effects.signedOut();
      // A process started logged out would never see a later `/login`.
      effects.close(error);
      return true;
    }
    if (error) active.queue.fail(error);
    else active.queue.close();
    settleTurn(active);
  } else if (session.routing === 'stopped' && active) {
    if (stamps === null || stamps.includes(active.uuid)) settleTurn(active);
  } else if (session.routing === 'foreign') {
    session.foreign?.resolve();
    session.foreign = null;
  }
  session.routing = 'idle';
  session.active = null;
  if (named && !named.done) noAnswer(named);
  return false;
}

/**
 * The CLI's own word on a prompt (`msg_lifecycle_v1`). One it completed or
 * cancelled without ever starting a turn for it (its error path emits no
 * `init`) is over, though no result may follow.
 */
function lifecycle(session: FrameRoutingState, frame: Record<string, unknown>): void {
  const turn = session.turn;
  if (!turn || turn.done || turn.started || frame.command_uuid !== turn.uuid) return;
  if (frame.state === 'completed' || frame.state === 'cancelled') noAnswer(turn);
}

/** What the owner is told when a prompt is over and no turn of it was ever shown. */
const noAnswerError = (): WireCallError =>
  new WireCallError('Claude Code ended this prompt without showing an answer — send it again', 'claude_no_answer');

/**
 * End a prompt whose turn the engine never saw: nothing of it was shown. The
 * owner is told, unless they stopped it themselves.
 */
function noAnswer(turn: Turn): void {
  if (turn.stopped) turn.queue.close();
  else turn.queue.fail(noAnswerError());
  settleTurn(turn);
}

export function settleTurn(turn: Turn): void {
  turn.done = true;
  turn.settle();
}
