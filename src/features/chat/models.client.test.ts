import { describe, expect, it, vi } from 'vitest';
import type { TransportClient } from '@core/transport/transport-client.ts';
import type { ModelOption } from '@shared/transport/protocol.ts';
import { ModelsClient } from './models.client.ts';

const model = (provider: string, id: string): ModelOption => ({ provider, id, name: id, thinkingLevels: [], input: ['text'] });
const PI = model('opencode-go', 'deepseek-v4-flash');
const CLAUDE = model('claude-code', 'sonnet');

function transportWith(...lists: (ModelOption[] | Error)[]) {
  const call = vi.fn((_method: string) => {
    const next = lists.shift();
    if (next === undefined) throw new Error('no more scripted lists');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  return { call, transport: { call } as unknown as TransportClient };
}

describe('ModelsClient', () => {
  it('offers each tab only its engine’s models, from one read of the union the sidecar lists', async () => {
    const { call, transport } = transportWith([PI, CLAUDE]);
    const client = new ModelsClient(transport);

    expect(await client.list('pi')).toEqual([PI]);
    expect(await client.list('claude-code')).toEqual([CLAUDE]);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith('models.list');
  });

  it('offers the whole list while the engine is not known yet', async () => {
    const { transport } = transportWith([PI, CLAUDE]);
    expect(await new ModelsClient(transport).list(null)).toEqual([PI, CLAUDE]);
  });

  it('reads again when asked fresh, and after a failed read', async () => {
    const live = model('claude-code', 'claude-haiku-4-5-20251001');
    const { call, transport } = transportWith(new Error('sidecar away'), [CLAUDE], [CLAUDE, live]);
    const client = new ModelsClient(transport);

    await expect(client.list('claude-code')).rejects.toThrow('sidecar away');
    expect(await client.list('claude-code')).toEqual([CLAUDE]);
    expect(await client.list('claude-code', { fresh: true })).toEqual([CLAUDE, live]);
    expect(await client.list('claude-code')).toEqual([CLAUDE, live]);
    expect(call).toHaveBeenCalledTimes(3);
  });
});
