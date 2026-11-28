/**
 * The one live crew ledger: rows, pending control calls, unread and the
 * transition rule shared by the away digest and desktop notifications.
 *
 * ChatSession forwards its chunks and newly inserted custom events here and
 * copies the resulting rows/unread into its snapshot. Everything else reads
 * the transitions this module decides, so activity and notifications can never
 * disagree about which live crew change is worth telling the owner about.
 */

import type { ChatChunk } from '@shared/transport/protocol.ts';
import type { ChatEventItem } from './chat.types.ts';
import { crewResultDetails, type CrewResultDetails, type CrewStatus } from './crew-card.ts';
import {
  dropUnboundProvisional,
  liveCrewEventFromChunk,
  liveCrewEventFromCustom,
  reduceLiveCrew,
  shouldCountUnread,
  type LiveCrewAgent,
  type LiveCrewEvent,
  type PendingControlCalls,
} from './crew-live.ts';

/** A live crew change the owner should hear about. */
export interface CrewTransition {
  agentName: string;
  status: 'completed' | 'needs_input' | 'error';
  at: number;
}

/** Only these statuses are attention; `running`/`waiting` are not news. */
function terminalStatus(status: CrewStatus): CrewTransition['status'] | null {
  return status === 'completed' || status === 'needs_input' || status === 'error'
    ? status
    : null;
}

export class CrewLedger {
  private liveRows: LiveCrewAgent[] = [];
  private unreadCount = 0;
  private viewed = false;
  /**
   * Live crew control calls awaiting their results, keyed by callId — so a
   * result can be paired with its call. Session-local: never persisted and
   * cleared on every lifecycle exit (turn end/error/cancel, chat switch).
   */
  private readonly pendingControl: PendingControlCalls = new Map();

  get rows(): LiveCrewAgent[] {
    return this.liveRows;
  }

  get unread(): number {
    return this.unreadCount;
  }

  /** A live tool-call / tool-result chunk. True when the rows changed. */
  ingestChunk(chunk: ChatChunk, at: number): boolean {
    const event = liveCrewEventFromChunk(chunk, at, this.pendingControl);
    if (!event) return false;
    const next = reduceLiveCrew(this.liveRows, event);
    // The reducer allocates even when no row matched; only a real row change
    // should publish a new snapshot.
    if (
      next.length === this.liveRows.length &&
      next.every((row, index) => row === this.liveRows[index])
    ) {
      return false;
    }
    this.liveRows = next;
    return true;
  }

  /** A newly inserted custom timeline event (the caller has already de-duplicated it). */
  ingestEvent(event: ChatEventItem): CrewTransition[] {
    // One parse shared by the live event, the transition and the unread rule.
    const details =
      event.customType === 'crew-result' ? crewResultDetails(event.details) : undefined;
    const live = liveCrewEventFromCustom(event, details);
    const transitions = live ? this.transitionsFor(live, details) : [];
    if (live) this.liveRows = reduceLiveCrew(this.liveRows, live);
    if (shouldCountUnread(event, details) && !this.viewed) this.unreadCount += 1;
    return transitions;
  }

  /** A local turn ended, failed or was cancelled: drop unbound provisional rows and pending control calls. */
  endTurn(): void {
    this.pendingControl.clear();
    this.liveRows = dropUnboundProvisional(this.liveRows);
  }

  /** Forget control calls awaiting results without touching the live rows. */
  forgetPendingControls(): void {
    this.pendingControl.clear();
  }

  /** The observed session changed (load, folder switch): no rows, no unread, no pending calls. */
  reset(): void {
    this.pendingControl.clear();
    this.liveRows = [];
    this.unreadCount = 0;
  }

  setViewed(viewed: boolean): void {
    this.viewed = viewed;
  }

  markSeen(): void {
    this.unreadCount = 0;
  }

  /**
   * Transitions are decided against the rows *before* the event lands:
   * a `crew-result` is one for its bound row (or its own details name) unless
   * that row already shows the status, while a `crew-status` snapshot only
   * reports rows bound before it — never agents this tab has no row for.
   */
  private transitionsFor(
    live: LiveCrewEvent,
    details: CrewResultDetails | null | undefined,
  ): CrewTransition[] {
    if (live.kind === 'crew-result') {
      const status = terminalStatus(live.status);
      if (!status) return [];
      const bound = this.liveRows.find((row) => row.agentId === live.agentId);
      if (bound?.status === status) return [];
      return [
        {
          agentName: bound?.agentName ?? details?.agentName ?? 'Crew agent',
          status,
          at: live.at,
        },
      ];
    }
    if (live.kind === 'crew-status') {
      const open = new Map(live.agents.map((agent) => [agent.id, agent.status]));
      return this.liveRows.flatMap((row): CrewTransition[] => {
        if (row.agentId === undefined) return [];
        const status = open.get(row.agentId);
        if (
          (status === 'completed' || status === 'needs_input') &&
          status !== row.status
        ) {
          return [{ agentName: row.agentName, status, at: live.at }];
        }
        return [];
      });
    }
    return [];
  }
}
