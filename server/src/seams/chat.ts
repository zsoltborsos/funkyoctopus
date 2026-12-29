import { realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { getAgentDir } from '@earendil-works/pi-coding-agent';
import { guardedSessionPath } from '../pi/session-file.ts';
import type { MethodRegistry } from '../transport/registry.ts';
import type { ChatSlots, SlotEvent } from '../chat-registry.ts';
import type { ClaudeSessionStore } from '../claude-code/sessions.ts';
import { AsyncQueue } from '../util/async-queue.ts';
import { config } from '../config.ts';
import { discoverProjects, expandHome } from '../projects/project-discovery.ts';
import { ProjectSetup } from '../projects/project-setup.ts';
import { knownProjects } from '../projects/registry.ts';
import { defaultLbRunner, type LbCliRunner } from '../leeboard/cli.ts';
import type {
  ChatSlotInfo,
  ChatSlotsEvent,
} from '../../../src/shared/transport/protocol.ts';
import {
  sessionRefOf,
  type ChatOpenResult,
  type SessionRef,
} from '../../../src/shared/transport/protocol.ts';
import { sessionIdFromHeader } from '../pi/session-index.ts';
import { BAD_SESSION_PATH, FOLDER_NOT_FOUND, WireCallError } from '../../../src/shared/transport/errors.ts';

/**
 * The `chat.slotsObserve` stream: one snapshot of every slot first, then slots
 * created and closed (with the acting client) and slot-state changes. A state
 * is sent only when it differs from the last one this subscriber got, leaving
 * `lastUsedAt` out (every read of a slot's engine moves it); it is re-read on
 * every registry event and every `pollMs`, which catches what has no event of
 * its own (a crew subagent finishing in a session left behind).
 */
async function* observeSlots(chats: ChatSlots, signal: AbortSignal, pollMs: number): AsyncIterable<ChatSlotsEvent> {
  const queue = new AsyncQueue<ChatSlotsEvent>();
  const last = new Map<string, string>();
  const keyOf = ({ lastUsedAt: _lastUsedAt, ...state }: ChatSlotInfo): string => JSON.stringify(state);
  const state = (slot: ChatSlotInfo): void => {
    const key = keyOf(slot);
    if (last.get(slot.chatId) === key) return;
    last.set(slot.chatId, key);
    queue.push({ kind: 'slot-state', slot });
  };
  const sweep = (): void => {
    for (const slot of chats.list()) state(slot);
  };
  const onEvent = (event: SlotEvent): void => {
    if (event.type === 'created') {
      const slot = chats.list().find((row) => row.chatId === event.chatId);
      if (!slot) return;
      last.set(slot.chatId, keyOf(slot));
      queue.push({ kind: 'slot-created', slot, origin: event.origin });
    } else if (event.type === 'closed') {
      last.delete(event.chatId);
      queue.push({ kind: 'slot-closed', chatId: event.chatId, origin: event.origin });
    } else {
      const slot = chats.list().find((row) => row.chatId === event.chatId);
      if (slot) state(slot);
    }
  };
  const stopEvents = chats.onSlots(onEvent);
  const timer = setInterval(sweep, pollMs);
  timer.unref();
  const onAbort = (): void => queue.close();
  if (signal.aborted) queue.close();
  else signal.addEventListener('abort', onAbort, { once: true });
  try {
    const slots = chats.list();
    for (const slot of slots) last.set(slot.chatId, keyOf(slot));
    queue.push({ kind: 'slots', slots });
    yield* queue;
  } finally {
    stopEvents();
    clearInterval(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Registers the chat-orchestrator seam over the chat slots: every chat call
 * names its slot (`chatId`), and the slots themselves are listed, created,
 * closed and observed here. The Leeboard runner is injectable so tests can
 * stand in a fake `lb` CLI; `claudeSessions` answers `chat.exists` for Claude
 * Code sessions.
 */
export function registerChatSeam(
  registry: MethodRegistry,
  chats: ChatSlots,
  run: LbCliRunner = defaultLbRunner,
  sessionRoot: string = join(getAgentDir(), 'sessions'),
  claudeSessions?: Pick<ClaudeSessionStore, 'info'>,
  slotsPollMs = 5_000,
): void {
  registry.stream('chat.send', (params, ctx) => {
    const parsed = params;
    return chats.engine(parsed.chatId).send(parsed.text, ctx.signal, parsed, parsed.clientId ?? null);
  });
  // Observation-only stream of one slot's custom and shared-session control
  // events; the browser subscribes once per open chat and re-subscribes on
  // load/reconnect.
  registry.stream('chat.observe', (params, ctx) => {
    const parsed = params;
    return chats.engine(parsed.chatId).observe(ctx.signal, parsed.clientId ?? null);
  });
  registry.stream('chat.slotsObserve', (_params, ctx) => observeSlots(chats, ctx.signal, slotsPollMs));
  // Returns the resumed transcript, not an acknowledgement: re-rooting now
  // switches to that root's most recent chat instead of ending the current one.
  registry.call('chat.setRoot', (params) => {
    const parsed = params;
    return chats.engine(parsed.chatId).setRoot(parsed.path, parsed.clientId ?? null);
  });
  registry.call('chat.new', (params) => {
    const parsed = params;
    return chats.engine(parsed.chatId).newChat(parsed.clientId ?? null);
  });
  // One holder per engine session: a session another slot holds is not opened
  // twice; the caller is told which slot has it. A pi session file must lie
  // inside pi's session store (owner, 2026-10-19): the canonical path the guard
  // returns is what is opened. Claude Code handles are ids, not paths.
  registry.call('chat.open', (params) => {
    const parsed = params;
    const origin = parsed.clientId ?? null;
    const open = (ref: SessionRef | null, path: string): Promise<ChatOpenResult> => {
      if (!ref) {
        // Neither the path nor the file names a session the index can key:
        // opened as before, unclaimed.
        return chats.engine(parsed.chatId).openChat(path, origin).then((items) => ({ items }));
      }
      return chats
        .openFor(parsed.chatId, ref, path, origin)
        .then((result) => ('heldBy' in result ? { heldBy: result.heldBy } : { items: result.items }));
    };
    const handle = sessionRefOf(parsed.path);
    if (handle?.engine === 'claude-code') return open(handle, parsed.path);
    chats.engine(parsed.chatId);
    return guardedSessionPath(parsed.path, sessionRoot).then(
      (path) => {
        const ref = sessionRefOf(path);
        if (ref) return open(ref, path);
        // A pi session file whose name does not carry its id (renamed): its
        // header line does.
        return sessionIdFromHeader(path).then((id) => open(id === null ? null : { engine: 'pi', id }, path));
      },
      () => {
        throw new WireCallError(
          `cannot open ${parsed.path}: not a session file inside pi's session store`,
          BAD_SESSION_PATH,
        );
      },
    );
  });
  // Read-only existence of a session, for reviewing work in its originating
  // chat: a pi session file inside the store, or a Claude Code session the
  // sessions seam knows.
  registry.call('chat.exists', (params) => {
    const { chatId, path } = params;
    chats.engine(chatId);
    const ref = sessionRefOf(path);
    if (ref?.engine === 'claude-code') {
      if (!claudeSessions) return Promise.resolve({ exists: false });
      return claudeSessions.info(ref.id).then(
        (row) => ({ exists: row !== undefined && row !== null }),
        () => ({ exists: false }),
      );
    }
    return guardedSessionPath(path, sessionRoot).then(
      () => ({ exists: true }),
      () => ({ exists: false }),
    );
  });
  // Non-constructing readback of the live session, for followers of another
  // client's switch or turn; empty when nothing is live.
  registry.call('chat.transcript', (params) => chats.engine(params.chatId).transcript());
  registry.call('chat.list', (params) => {
    const parsed = params;
    return chats.engine(parsed.chatId).listChats(parsed.root);
  });
  registry.call('chat.current', (params) => chats.engine(params.chatId).current());
  // The `/` palette (T2.4b): what the slot's engine offers. A Claude slot with
  // no process answers its last-known list; nothing is started to ask.
  registry.call('chat.commands', (params) => chats.engine(params.chatId).commands());
  // FO's own `/compact` and `/rename`, for an engine that has them (pi). A
  // Claude Code slot runs its own, sent as text.
  registry.call('chat.compact', async (params) => {
    const parsed = params;
    const engine = chats.engine(parsed.chatId);
    if (!engine.compact) throw new Error(`${engine.kind} compacts with its own /compact, sent as a message`);
    await engine.compact(parsed.instructions, parsed.clientId ?? null);
    return { compacted: true as const };
  });
  registry.call('chat.rename', (params) => {
    const parsed = params;
    const engine = chats.engine(parsed.chatId);
    if (!engine.rename) throw new Error(`${engine.kind} renames with its own /rename, sent as a message`);
    return engine.rename(parsed.name);
  });
  registry.call('chat.slots', () => chats.list());
  registry.call('chat.create', (params) => {
    const parsed = params;
    return chats.create(parsed.kind, parsed.root, parsed.clientId ?? null);
  });
  registry.call('chat.close', async (params) => {
    const parsed = params;
    await chats.close(parsed.chatId, { force: parsed.force === true, origin: parsed.clientId ?? null });
    return { closed: true as const };
  });
  // The catalog is sidecar-owned: global root, Leeboard registry and folders
  // under the configured roots — the browser supplies nothing.
  registry.call('projects.discover', async () => {
    const [known, folders] = await Promise.all([
      knownProjects(run),
      discoverProjects([config.primaryWorkspaceRoot, ...config.projectRoots]),
    ]);
    return { globalRoot: expandHome(config.primaryWorkspaceRoot), known, folders };
  });
  // Typed-path open: canonicalise, then answer with an option whose name is the
  // known project's display name when the path is one, else the basename.
  registry.call('projects.resolve', async (params) => {
    const submitted = params.path;
    const canonical = await realpath(expandHome(submitted)).catch(() => {
      throw new WireCallError(`no such folder: ${submitted}`, FOLDER_NOT_FOUND);
    });
    if (!(await stat(canonical).then((s) => s.isDirectory()).catch(() => false))) {
      throw new WireCallError(`not a folder: ${submitted}`, FOLDER_NOT_FOUND);
    }
    const known = await knownProjects(run);
    const match = known.find((project) => project.path === canonical);
    const option = { id: canonical, name: match?.name ?? (basename(canonical) || canonical), path: canonical, envTier: 'normal' } as const;
    return option;
  });
  // The owner's clicks only (decision 14): nothing else in FO calls create or register.
  const setup = new ProjectSetup({ run, roots: config.projectRoots });
  registry.call('projects.scan', async () => {
    const [roots, candidates] = await Promise.all([setup.roots(), setup.scan()]);
    return { roots, candidates };
  });
  registry.call('projects.create', (params) => setup.create(params.name, params.root));
  registry.call('projects.register', (params) => setup.register(params.path, params.name));
  // Routed by request id, which is unique per tool call: the slot waiting on it
  // answers. No chat id, so `fo vault approve <id>` works from anywhere.
  registry.call('vault.resolve', (params) => {
    const parsed = params;
    return chats.resolveApproval(parsed.requestId, parsed.approved);
  });
}
