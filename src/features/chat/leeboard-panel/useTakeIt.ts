import { useRef, useState, useSyncExternalStore } from 'react';
import { useService } from '@core/container/useService.ts';
import type { EngineKind, LeeboardEntry } from '@shared/transport/protocol.ts';
import { CHAT_SESSIONS } from '../chat-sessions.service.ts';
import { PROMPT_HAND_OFF, type HandOffTarget } from '../prompt-hand-off.service.ts';
import { LEEBOARD } from './leeboard.client.ts';
import { reviewPrompt, takePrompt } from './take-prompt.ts';

export interface UseTakeIt {
  /** This panel's tab. */
  chatId: string;
  /** The entry id or 'digest' being routed; one action at a time. */
  pending: string | null;
  /** Another hand-off holds the window's review lock: every route waits. */
  waiting: boolean;
  error: string | null;
  /** Prefill this tab's composer; true when the hand-off was admitted. */
  take: (entry: LeeboardEntry) => boolean;
  /** Show the open tab the entry belongs in, and prefill its composer; true when admitted. */
  goTo: (entry: LeeboardEntry, chatId: string) => boolean;
  /** Open a tab of `kind` in the project's folder, and prefill its composer; true when admitted. */
  openTab: (entry: LeeboardEntry, project: string, folder: string, kind: EngineKind) => boolean;
  /** Open a global tab for an owner digest review, and prefill its composer; true when admitted. */
  reviewDigest: (counts: { new: number; changed: number; closed: number }, kind: EngineKind) => boolean;
}

/**
 * "Take it" (T3 L5): put an entry's prompt, unsent and focused, into the
 * composer of the tab that should work on it. Never sends: the owner reads it
 * and presses Enter (decision 12). Leeboard keeps the entry; FO stores nothing.
 *
 * The hand-off service holds the window's review lock, so a take-it can no
 * longer race a Helmraiser review into the same or another tab; while another
 * hand-off holds it, every route here waits disabled.
 */
export function useTakeIt(): UseTakeIt {
  const leeboard = useService(LEEBOARD);
  const tabs = useService(CHAT_SESSIONS);
  const handOff = useService(PROMPT_HAND_OFF);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The action that owns `pending`, so a refused call can never clear another's.
  const action = useRef<symbol | null>(null);
  const waiting = useSyncExternalStore(tabs.reviewNavigation.subscribe, tabs.reviewNavigation.isPending);

  const route = (entry: LeeboardEntry, to: HandOffTarget): boolean => {
    // Refuse before touching the panel's own state: a busy hand-off is a no-op.
    if (pending || handOff.busy()) return false;
    const mine = Symbol('take');
    let admitted = false;
    void (async () => {
      try {
        const outcome = await handOff.handOff({
          to,
          focus: true,
          onAdmitted: () => {
            admitted = true;
            action.current = mine;
            setPending(entry.id);
            setError(null);
          },
          prompt: async () => {
            // The body is read under the lock, so the prompt carries what the entry says today.
            const shown = await leeboard.show(entry.id).catch(() => null);
            return takePrompt(entry, shown?.entry?.body ?? null);
          },
        });
        if (outcome === 'busy') return;
      } catch (e) {
        if (action.current === mine) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (action.current === mine) {
          action.current = null;
          setPending(null);
        }
      }
    })();
    return admitted;
  };

  const reviewDigest: UseTakeIt['reviewDigest'] = (counts, kind) => {
    if (pending || handOff.busy()) return false;
    const mine = Symbol('digest');
    let admitted = false;
    void (async () => {
      try {
        const outcome = await handOff.handOff({
          to: { create: { kind, root: null } },
          prompt: reviewPrompt(counts),
          focus: true,
          onAdmitted: () => {
            admitted = true;
            action.current = mine;
            setPending('digest');
            setError(null);
          },
        });
        if (outcome === 'busy') return;
      } catch (e) {
        if (action.current === mine) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (action.current === mine) {
          action.current = null;
          setPending(null);
        }
      }
    })();
    return admitted;
  };

  return {
    chatId: leeboard.chatId,
    pending,
    waiting,
    error,
    reviewDigest,
    take: (entry) => route(entry, { tab: leeboard.chatId }),
    goTo: (entry, chatId) => route(entry, { show: chatId }),
    openTab: (entry, _project, folder, kind) =>
      // The new tab keeps the project's folder as its own.
      route(entry, { create: { kind, root: folder } }),
  };
}
