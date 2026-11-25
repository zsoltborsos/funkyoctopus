import type { ChatChunk, EngineKind, SessionRef } from '../../src/shared/transport/protocol.ts';
import { CHAT_CLOSED, TURN_IN_PROGRESS, WireCallError } from '../../src/shared/transport/errors.ts';
import type { ToolGuard } from './chat-engine.ts';
import { config } from './config.ts';
import { ApprovalBroker } from './security/approval-broker.ts';
import { VaultGuard, type VaultEscalation } from './security/vault.ts';
import { AsyncQueue } from './util/async-queue.ts';

/**
 * One client turn holding the slot (a `chat.send`, or pi's `/compact`), as
 * `SlotChannel.beginTurn` hands it out.
 */
export interface ClientTurn {
  readonly origin: string | null;
  /** The turn's own reply stream, what `send` yields; failed with `CHAT_CLOSED` if the slot is disposed meanwhile. */
  readonly stream: AsyncQueue<ChatChunk>;
  /** From now on the slot's approval requests also reach this turn's stream, until it ends. */
  routeApprovals(): void;
  /** Free the slot and tell every view (`turn-ended`). Idempotent. */
  end(): void;
}

/**
 * The shared-slot protocol both chat engines speak (decision 13), so neither
 * keeps its own copy: one client turn at a time (`TURN_IN_PROGRESS`), framed by
 * `turn-started` / `turn-ended` with whose turn it is; the observe fan-out
 * every view of the slot follows, ended when the slot is disposed; the
 * identity reports the slot registry indexes holders by; and the approval
 * bridge between the Vault and every view's APPROVE/DENY card.
 *
 * An engine is given one (pi through its slot options, Claude through its
 * deps) and keeps only its session mechanics.
 */
export class SlotChannel {
  private turn: ClientTurn | null = null;
  private readonly approvals = new ApprovalBroker();
  private readonly observers = new Set<(chunk: ChatChunk) => void>();
  /** Ends each open observe stream; dispose() calls them all. */
  private readonly observeClosers = new Set<() => void>();
  private readonly identityListeners = new Set<(ref: SessionRef | null) => void>();
  private identity: string | null = null;
  private disposed = false;

  constructor(private readonly engine: EngineKind) {
    // Every approval also reaches every view of the slot, tagged with whose
    // turn asked, so any of them can answer (the turn's own stream gets it too
    // once routed). One no client turn asked for is the agent's own.
    this.approvals.onRequest((chunk) => {
      if (chunk.kind !== 'approval-request') return;
      this.broadcast({ ...chunk, origin: this.turn ? this.turn.origin : 'agent' });
    });
    // An answer, from whichever view gave it, settles the card in every view.
    this.approvals.onResolved((chunk) => this.broadcast(chunk));
  }

  /** A client turn holds the slot. */
  get turnInFlight(): boolean {
    return this.turn !== null;
  }

  /**
   * Take the slot for one client turn and tell every view (`turn-started`).
   * A second turn fails fast with `TURN_IN_PROGRESS` instead of sharing the
   * running one's stream or approvals. With a `signal` already aborted nothing
   * is taken or told, and the answer is null: a dispatched turn is paid for,
   * and an aborted request never starts one. Set synchronously, so no second
   * turn can slip in behind whatever the engine awaits next.
   */
  beginTurn(origin: string | null): ClientTurn;
  beginTurn(origin: string | null, signal: AbortSignal): ClientTurn | null;
  beginTurn(origin: string | null, signal?: AbortSignal): ClientTurn | null {
    if (this.turn) throw new WireCallError('a turn is already running', TURN_IN_PROGRESS);
    if (signal?.aborted) return null;
    const stream = new AsyncQueue<ChatChunk>();
    let routed = false;
    let ended = false;
    const turn: ClientTurn = {
      origin,
      stream,
      routeApprovals: () => {
        routed = true;
        this.approvals.setEmitter((chunk) => stream.push(chunk));
      },
      end: () => {
        if (ended) return;
        ended = true;
        if (routed) this.approvals.setEmitter(null);
        if (this.turn === turn) this.turn = null;
        this.broadcast({ kind: 'turn-ended', origin });
      },
    };
    this.turn = turn;
    this.broadcast({ kind: 'turn-started', origin });
    return turn;
  }

  /** Push a chunk to every view of the slot, never into a turn's own stream. */
  broadcast(chunk: ChatChunk): void {
    for (const push of this.observers) push(chunk);
  }

  /**
   * One view's stream of what the slot broadcasts, until `signal` aborts or
   * the slot is disposed. `readback`, when given, is pushed first once it
   * resolves (after anything broadcast meanwhile): the engine's persisted
   * events a reconnecting view reconciles by stable id. The fan-out is
   * deliberately not filtered by client: every view follows the shared
   * session, and a view ignores its own events.
   */
  async *observe(
    signal: AbortSignal,
    readback?: () => Promise<Iterable<ChatChunk>>,
  ): AsyncIterable<ChatChunk> {
    const queue = new AsyncQueue<ChatChunk>();
    const push = (chunk: ChatChunk): void => queue.push(chunk);
    this.observers.add(push);
    const onAbort = (): void => queue.close();
    this.observeClosers.add(onAbort);
    // Registered before any await, covering an already-aborted signal: an
    // abort listener added after the fact never fires.
    if (signal.aborted || this.disposed) queue.close();
    else signal.addEventListener('abort', onAbort, { once: true });
    try {
      if (readback) for (const chunk of await readback()) queue.push(chunk);
      yield* queue;
    } finally {
      this.observers.delete(push);
      this.observeClosers.delete(onAbort);
      signal.removeEventListener('abort', onAbort);
    }
  }

  /** Calls `listener` with the held session each time it changes; returns the unsubscribe. */
  onIdentity(listener: (ref: SessionRef | null) => void): () => void {
    this.identityListeners.add(listener);
    return () => this.identityListeners.delete(listener);
  }

  /** The engine holds session `id` now (null: none). Listeners hear only a change; true when it was one. */
  reportIdentity(id: string | null): boolean {
    if (id === this.identity) return false;
    this.identity = id;
    const ref = id === null ? null : { engine: this.engine, id };
    for (const listener of this.identityListeners) listener(ref);
    return true;
  }

  /** The Vault for a session rooted at `root`, escalating through this slot's approvals. */
  vaultGuard(root: string, vaultPath: string = config.vaultPath): Promise<ToolGuard> {
    return VaultGuard.create((request, signal) => this.requestApproval(request, signal), vaultPath, root);
  }

  /** Ask every view (and the routed turn) to approve a Vault escalation; false once `signal` aborts. */
  requestApproval(request: VaultEscalation, signal?: AbortSignal): Promise<boolean> {
    return this.approvals.request(request, signal);
  }

  /** Resume or deny a pending Vault escalation; false when none is waiting on `requestId`. */
  resolveApproval(requestId: string, approved: boolean): boolean {
    return this.approvals.resolve(requestId, approved);
  }

  /**
   * The slot is gone: a turn still running ends with that reason, not as if it
   * had finished, and every view stops following. Idempotent.
   */
  dispose(): void {
    this.disposed = true;
    this.turn?.stream.fail(new WireCallError('this chat was closed while the turn ran', CHAT_CLOSED));
    for (const close of this.observeClosers) close();
  }
}
