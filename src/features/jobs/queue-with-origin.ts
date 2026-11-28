import type { HelmraiserQueueResult } from '@shared/transport/protocol.ts';
import { CHAT_NOT_FOUND, wireErrorCode } from '@shared/transport/errors.ts';
import type { ChatOrchestrator } from '@features/chat/chat-orchestrator.client.ts';
import type { WorkflowClient } from './workflow.client.ts';

export const QUEUED_WITHOUT_ORIGIN = 'queued without an origin — the chat was closed, so the review will not reopen a chat';

/**
 * Queue a proposed task file with the current chat as its review origin
 * (`fo:<path>`). No current chat: queue without an origin. A chat whose tab has
 * closed (CHAT_NOT_FOUND): queue without an origin and report `closedChat`.
 * Any other lookup failure is thrown and nothing is queued.
 */
export async function queueWithOrigin(
  workflow: Pick<WorkflowClient, 'queue'>,
  orchestrator: Pick<ChatOrchestrator, 'currentChat'>,
  path: string,
): Promise<{ result: HelmraiserQueueResult; closedChat: boolean }> {
  let origin: string | undefined;
  let closedChat = false;
  try {
    const current = await orchestrator.currentChat();
    if (current) origin = `fo:${current.path}`;
  } catch (error) {
    if (wireErrorCode(error) !== CHAT_NOT_FOUND) throw error;
    closedChat = true;
  }
  const result = await workflow.queue(path, origin);
  return { result, closedChat };
}
