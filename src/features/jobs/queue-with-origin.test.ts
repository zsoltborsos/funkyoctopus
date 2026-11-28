import { describe, expect, it, vi } from 'vitest';
import type { HelmraiserQueueResult } from '@shared/transport/protocol.ts';
import { CHAT_NOT_FOUND, WireCallError } from '@shared/transport/errors.ts';
import type { ChatOrchestrator } from '@features/chat/chat-orchestrator.client.ts';
import type { WorkflowClient } from './workflow.client.ts';
import { queueWithOrigin } from './queue-with-origin.ts';

const PATH = '/work/project/.helmraiser/tasks/task.md';
const RESULT: HelmraiserQueueResult = {
  task_id: 'project:task', id: 'task', status: 'queued', path: PATH, proposal: null, notes: [],
};
function setup() {
  return {
    workflow: { queue: vi.fn<WorkflowClient['queue']>().mockResolvedValue(RESULT) },
    orchestrator: { currentChat: vi.fn<ChatOrchestrator['currentChat']>().mockResolvedValue(null) },
  };
}

describe('queueWithOrigin', () => {
  it('queues with the current chat as origin', async () => {
    const { workflow, orchestrator } = setup();
    orchestrator.currentChat.mockResolvedValue({
      path: '/sessions/chat.jsonl', engine: 'pi', id: 'chat', cwd: '/work/project', title: 'Current chat',
      created: '2026-11-28T10:00:00Z', modified: '2026-11-28T10:01:00Z',
    });
    await expect(queueWithOrigin(workflow, orchestrator, PATH)).resolves.toEqual({ result: RESULT, closedChat: false });
    expect(workflow.queue).toHaveBeenCalledExactlyOnceWith(PATH, 'fo:/sessions/chat.jsonl');
  });

  it('queues without an origin when there is no current chat', async () => {
    const { workflow, orchestrator } = setup();
    await expect(queueWithOrigin(workflow, orchestrator, PATH)).resolves.toEqual({ result: RESULT, closedChat: false });
    expect(workflow.queue).toHaveBeenCalledExactlyOnceWith(PATH, undefined);
  });

  it('queues without an origin when the chat has closed', async () => {
    const { workflow, orchestrator } = setup();
    orchestrator.currentChat.mockRejectedValue(new WireCallError('no chat x', CHAT_NOT_FOUND));
    await expect(queueWithOrigin(workflow, orchestrator, PATH)).resolves.toEqual({ result: RESULT, closedChat: true });
    expect(workflow.queue).toHaveBeenCalledExactlyOnceWith(PATH, undefined);
  });

  it('does not queue when the chat lookup fails for another reason', async () => {
    const { workflow, orchestrator } = setup();
    const error = new Error('lookup failed');
    orchestrator.currentChat.mockRejectedValue(error);
    await expect(queueWithOrigin(workflow, orchestrator, PATH)).rejects.toBe(error);
    expect(workflow.queue).not.toHaveBeenCalled();
  });

  it('does not swallow a closed-chat error from the queue itself', async () => {
    const { workflow, orchestrator } = setup();
    const error = new WireCallError('queue failed', CHAT_NOT_FOUND);
    workflow.queue.mockRejectedValue(error);
    await expect(queueWithOrigin(workflow, orchestrator, PATH)).rejects.toBe(error);
    expect(workflow.queue).toHaveBeenCalledExactlyOnceWith(PATH, undefined);
  });
});
