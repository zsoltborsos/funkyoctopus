import type { ChatSlotInfo, EngineKind } from '@shared/transport/protocol.ts';
import { TabIdentities } from '@features/chat/tab-identity.ts';

/** A slot as the sidecar reports one, with nothing running. */
export const slotInfo = (
  chatId: string,
  kind: EngineKind = 'pi',
  root: string | null = null,
  extra: Partial<ChatSlotInfo> = {},
): ChatSlotInfo => ({
  chatId,
  kind,
  createdAt: 0,
  lastUsedAt: 0,
  crew: false,
  crewPending: false,
  busy: false,
  attention: false,
  session: null,
  root,
  subagentsLeftRunning: 0,
  ...extra,
});

/**
 * A tab's identity as the views read it, from a real `TabIdentities`:
 * `moveTo` is the sidecar reporting the slot in another folder.
 */
export function tabIdentityFor(
  chatId = 'main',
  {
    kind = 'pi',
    folder = null,
    move = () => Promise.resolve(),
  }: { kind?: EngineKind; folder?: string | null; move?: (folder: string | null) => Promise<void> } = {},
) {
  const identities = new TabIdentities();
  const identity = identities.forTab(chatId, { move });
  const moveTo = (root: string | null): void => identities.follow(slotInfo(chatId, kind, root));
  moveTo(folder);
  return { identities, identity, moveTo };
}
