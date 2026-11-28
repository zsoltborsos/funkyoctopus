import type { AgentSession, SessionManager } from '@earendil-works/pi-coding-agent';
import type { ModelCatalog } from '../pi/model-catalog.ts';

/** The one place a hand-built fake is passed off as a pi AgentSession. */
export function asSession(fake: object): AgentSession {
  // Hand-built fakes implement only the members PiChat touches, not the full class.
  return fake as unknown as AgentSession;
}

export function asSessionManager(fake: object): SessionManager {
  // Hand-built fakes implement only the members PiChat touches, not the full class.
  return fake as unknown as SessionManager;
}

export function asModelCatalog(fake: object): ModelCatalog {
  // Hand-built fakes implement only the members PiChat touches, not the full class.
  return fake as unknown as ModelCatalog;
}

/** Just enough SessionManager for the transcript/identity reads PiChat makes. */
export function scriptedManager(
  file = '/sessions/scripted.jsonl',
  entries: unknown[] = [],
  cwd = '/workspace',
) {
  return {
    getSessionFile: () => file,
    getSessionId: () => 'scripted',
    getCwd: () => cwd,
    getSessionName: () => undefined,
    getHeader: () => ({ timestamp: '2026-07-25T10:00:00.000Z' }),
    getEntries: () => entries,
    buildContextEntries: () => [],
    // The live leaf is the current tip — the last appended entry.
    getLeafId: () => ((entries.at(-1) as { id?: string } | undefined)?.id ?? 'leaf-1'),
    isPersisted: () => true,
  };
}
