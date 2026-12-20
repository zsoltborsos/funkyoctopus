import { useEffect, useState, useSyncExternalStore } from 'react';
import { useService } from '@core/container/useService.ts';
import type { ChatCommandsResult } from '@shared/transport/protocol.ts';
import { CHAT_ORCHESTRATOR } from './chat-orchestrator.client.ts';
import { CHAT_SESSION } from './chat-session.service.ts';
import { TAB_IDENTITY } from './tab-identity.ts';

/** Each tab's last list, reusable on remount only in the folder it came from. */
const known = new Map<string, { folder: string | null; list: ChatCommandsResult }>();

function knownFor(chatId: string, folder: string | null): ChatCommandsResult | null {
  const entry = known.get(chatId);
  return entry?.folder === folder ? entry.list : null;
}

/**
 * The shown tab's `/` commands, once `wanted` (a `/` was typed in this tab):
 * read then, after a folder switch settles, and after each turn ends (a Claude
 * tab's first turn starts the process that lists them; a turn can also change
 * them). Not read before the first `/`: listing builds a pi tab's session,
 * and a tab only shown must stay as restored (T2.3).
 */
export function useSlashCommands(wanted: boolean): ChatCommandsResult | null {
  const orchestrator = useService(CHAT_ORCHESTRATOR);
  const session = useService(CHAT_SESSION);
  const tab = useService(TAB_IDENTITY);
  const { folder, switching } = useSyncExternalStore(tab.subscribe, tab.get);
  const chatId = orchestrator.chatId;
  const [list, setList] = useState(() => switching ? null : knownFor(chatId, folder));
  const [shownFor, setShownFor] = useState({ chatId, folder, switching });
  if (shownFor.chatId !== chatId || shownFor.folder !== folder || shownFor.switching !== switching) {
    setShownFor({ chatId, folder, switching });
    // A move within this tab needs a fresh read, even if it returns to a cached folder.
    setList(!switching && shownFor.chatId !== chatId ? knownFor(chatId, folder) : null);
  }
  useEffect(() => {
    if (!wanted || switching) return undefined;
    let live = true;
    const isCurrent = (): boolean => {
      const current = tab.get();
      return live && !current.switching && current.folder === folder;
    };
    const load = (): void => {
      if (!isCurrent()) return;
      orchestrator.commands().then(
        (result) => {
          if (!isCurrent()) return;
          known.set(chatId, { folder, list: result });
          setList(result);
        },
        // Best effort: the palette keeps what it had, and the next turn's end asks again.
        () => undefined,
      );
    };
    load();
    const stop = session.subscribeActivity((activity) => {
      if (activity.kind === 'turn-ended') load();
    });
    return () => {
      live = false;
      stop();
    };
  }, [orchestrator, session, tab, chatId, folder, switching, wanted]);
  return switching ? null : list;
}
