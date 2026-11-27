import type { MethodRegistry } from '../transport/registry.ts';
import type { ChatSearch } from '../search/chat-search.ts';

/**
 * Registers `chat.search`: stored chats of both engines in every folder, found
 * by the words of a query. Not slot-scoped, so it names no chat; the index it
 * reads is built on the first search (see `ChatSearch`).
 */
export function registerSearchSeam(registry: MethodRegistry, search: Pick<ChatSearch, 'search'>): void {
  registry.call('chat.search', (params) => {
    const { query, limit } = params;
    return search.search(query, limit);
  });
}
