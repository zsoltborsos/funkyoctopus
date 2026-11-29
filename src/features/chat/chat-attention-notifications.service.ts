import { token } from '@core/container/container.ts';
import type { PreferencesService } from '@features/settings/preferences.service.ts';
import type { ChatTimelineItem } from './chat.types.ts';
import { isChatEventItem, isCrewAuditItem } from './chat.types.ts';
import type { CrewTransition } from './crew-ledger.ts';

export interface TurnAttentionTicket {
  readonly eligibleAtArrival: boolean;
  /** The tab the turn ended in: a click shows it. */
  readonly chatId: string;
}

/**
 * Browser-only attention policy for chat and crew completion and Vault approvals.
 *
 * ChatSession supplies only events from its live ingestion paths. This class
 * owns the browser conditions, notification click action, turn de-duplication,
 * and the pending scroll hand-off needed when ChatPanel is unmounted.
 */
export class ChatAttentionNotifications {
  /** Shows the chat view on that tab; true when that switched tabs (its panel mounts next). */
  private openChat: ((chatId: string) => boolean) | null = null;
  private scrollToLatest: (() => void) | null = null;
  private pendingScroll = false;
  /**
   * An end without a later matching start is a duplicate, not a new turn. Keyed
   * by tab and origin: one client can run turns in two tabs.
   */
  private readonly endedOrigins = new Set<string>();

  constructor(private readonly preferences: PreferencesService) {}

  /** Keep click navigation active for the app lifetime. */
  start(openChat: (chatId: string) => boolean): () => void {
    this.openChat = openChat;
    return () => {
      if (this.openChat === openChat) this.openChat = null;
    };
  }

  /** Register the mounted transcript's real jump-to-latest action. */
  attachScroller(scrollToLatest: () => void): () => void {
    this.scrollToLatest = scrollToLatest;
    if (this.pendingScroll) {
      this.pendingScroll = false;
      scrollToLatest();
    }
    return () => {
      if (this.scrollToLatest === scrollToLatest) this.scrollToLatest = null;
    };
  }

  turnStarted(chatId: string, origin: string | null): void {
    this.endedOrigins.delete(JSON.stringify([chatId, origin]));
  }

  /** Capture eligibility synchronously, before transcript reconciliation awaits. */
  beginTurnEnded(chatId: string, origin: string | null): TurnAttentionTicket | null {
    const key = JSON.stringify([chatId, origin]);
    if (this.endedOrigins.has(key)) return null;
    this.endedOrigins.add(key);
    return { eligibleAtArrival: this.canNotify(), chatId };
  }

  /** Deliver after the completed transcript is available, if still eligible. */
  finishTurnEnded(ticket: TurnAttentionTicket | null, timeline: ChatTimelineItem[], title: string | null): void {
    if (!ticket?.eligibleAtArrival || !this.canNotify()) return;
    const body = title?.trim() || lastAssistantText(timeline).slice(0, 80);
    this.show('FO: turn finished', body, ticket.chatId);
  }

  /** Notify the crew transitions the ledger decided, never unchanged snapshots. */
  crewTransitions(
    chatId: string,
    transitions: readonly CrewTransition[],
    liveEvent: boolean,
  ): void {
    if (!liveEvent || !this.canNotify()) return;
    for (const transition of transitions) {
      this.show(`FO: crew agent ${transition.status}`, transition.agentName, chatId);
    }
  }

  approvalRequested(chatId: string, requestId: string, target: string): void {
    if (
      !this.preferences.get().notifyChat ||
      typeof Notification === 'undefined' ||
      Notification.permission !== 'granted'
    ) return;
    try {
      this.show('Funky Octopus needs approval', `Vault escalation: ${target}`, chatId, requestId);
    } catch {
      // Some browsers reject construction even with permission. The inline card must still be shown.
    }
  }

  private canNotify(): boolean {
    return (
      this.preferences.get().notifyChat &&
      document.visibilityState !== 'visible' &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted'
    );
  }

  private show(title: string, body: string, chatId: string, tag?: string): void {
    const notification = new Notification(title, tag === undefined ? { body } : { body, tag });
    notification.onclick = (): void => {
      window.focus();
      // Showing another tab mounts its panel: the scroll waits for that one.
      const switched = this.openChat?.(chatId) === true;
      const scroll = this.scrollToLatest;
      if (scroll && !switched) scroll();
      else this.pendingScroll = true;
    };
  }
}

function lastAssistantText(timeline: ChatTimelineItem[]): string {
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const item = timeline[index];
    if (!item || isChatEventItem(item) || isCrewAuditItem(item) || item.role !== 'assistant') continue;
    return item.steps
      .filter((step): step is Extract<(typeof item.steps)[number], { kind: 'text' }> => step.kind === 'text')
      .map((step) => step.text)
      .join('');
  }
  return '';
}

export const CHAT_ATTENTION_NOTIFICATIONS = token<ChatAttentionNotifications>(
  'ChatAttentionNotifications',
);
