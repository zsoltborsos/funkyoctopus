import { token } from '@core/container/container.ts';
import type { ChatSlotInfo, EngineKind } from '@shared/transport/protocol.ts';

/** What one tab is, as the browser shows it. */
export interface TabIdentityView {
  /** The tab's engine, from its slot; null only for `main` before the slots arrive. */
  kind: EngineKind | null;
  /** The tab's folder (null is Global): a pick in flight, else the slot's. */
  folder: string | null;
  /** A pick is in flight: shown at once, until the sidecar answers it. */
  switching: boolean;
  /** Why the last pick failed; the tab is back in its folder. Null otherwise. */
  error: string | null;
}

/** One tab's identity: what the selector, CHAT bar, composer and new tabs read. */
export interface TabIdentity {
  /** Changes to any tab's identity. For `useSyncExternalStore`, with `get`. */
  subscribe: (listener: () => void) => () => void;
  /** The same object until something it shows changes. */
  get: () => TabIdentityView;
  /**
   * Move the tab to a folder. It shows at once, marked switching, until the
   * move answers; a failure goes back to the folder before and is shown as
   * `error`. One pick at a time: a pick while one is in flight is ignored.
   */
  pick: (folder: string | null) => Promise<void>;
}

/** What a tab does when its folder moves. */
export interface TabIdentityHooks {
  /** Move the tab's chat on the sidecar (`chat.setRoot`); rejects with why it could not. */
  move: (folder: string | null) => Promise<void>;
  /** The folder the tab shows changed: its history follows. */
  onFolder?: (folder: string | null) => void;
}

const UNKNOWN: TabIdentityView = { kind: null, folder: null, switching: false, error: null };

interface Entry {
  kind: EngineKind | null;
  /** The slot's folder as the sidecar last said it, or as a move it answered left it. */
  root: string | null;
  /** The folder a pick in flight moves to. */
  pending: { folder: string | null } | null;
  error: string | null;
  view: TabIdentityView;
  hooks: TabIdentityHooks | null;
}

const shown = (entry: Pick<Entry, 'root' | 'pending'>): string | null =>
  entry.pending ? entry.pending.folder : entry.root;

/**
 * Each chat tab's engine and folder (decision 16). The sidecar's slot record
 * is the only source, plus the one pick in flight: the browser keeps no copy
 * of its own, so a reload, another window or `fo` always shows the folder the
 * sidecar has.
 */
export class TabIdentities {
  private readonly tabs = new Map<string, Entry>();
  private version = 0;
  private readonly listeners = new Set<() => void>();

  getVersion = (): number => this.version;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Any tab's identity, for views that list every tab. */
  get(chatId: string): TabIdentityView {
    return this.tabs.get(chatId)?.view ?? UNKNOWN;
  }

  /** A tab's handle, made once with the tab's own chat. */
  forTab(chatId: string, hooks: TabIdentityHooks): TabIdentity {
    this.entry(chatId).hooks = hooks;
    return {
      subscribe: this.subscribe,
      get: () => this.get(chatId),
      pick: (folder) => this.pick(chatId, folder),
    };
  }

  /** The sidecar's word on a slot. Its folder is not taken while a pick of this window is in flight. */
  follow(slot: ChatSlotInfo): void {
    // A sidecar older than this page (before T2.3) sends slots with no folder; the tab list says so.
    if ((slot.root as string | null | undefined) === undefined) throw new Error(`slot ${slot.chatId} has no folder`);
    const entry = this.entry(slot.chatId);
    this.update(entry, entry.pending ? { kind: slot.kind } : { kind: slot.kind, root: slot.root });
  }

  /** Forget the tabs that no longer exist. */
  retain(chatIds: readonly string[]): void {
    const keep = new Set(chatIds);
    for (const chatId of [...this.tabs.keys()]) if (!keep.has(chatId)) this.tabs.delete(chatId);
  }

  private async pick(chatId: string, folder: string | null): Promise<void> {
    const entry = this.tabs.get(chatId);
    if (!entry?.hooks || entry.pending) return;
    if (folder === entry.root) {
      this.update(entry, { error: null });
      return;
    }
    this.update(entry, { pending: { folder }, error: null });
    try {
      await entry.hooks.move(folder);
    } catch (error) {
      if (this.tabs.get(chatId) === entry) {
        this.update(entry, { pending: null, error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    // The answer is the sidecar's word: the move landed.
    if (this.tabs.get(chatId) === entry) this.update(entry, { pending: null, root: folder });
  }

  private entry(chatId: string): Entry {
    const existing = this.tabs.get(chatId);
    if (existing) return existing;
    const entry: Entry = { kind: null, root: null, pending: null, error: null, view: UNKNOWN, hooks: null };
    this.tabs.set(chatId, entry);
    return entry;
  }

  private update(entry: Entry, patch: Partial<Pick<Entry, 'kind' | 'root' | 'pending' | 'error'>>): void {
    const before = entry.view;
    Object.assign(entry, patch);
    const folder = shown(entry);
    if (
      before.kind === entry.kind &&
      before.folder === folder &&
      before.switching === (entry.pending !== null) &&
      before.error === entry.error
    ) {
      return;
    }
    entry.view = { kind: entry.kind, folder, switching: entry.pending !== null, error: entry.error };
    this.version += 1;
    if (before.folder !== folder) entry.hooks?.onFolder?.(folder);
    this.listeners.forEach((listener) => listener());
  }
}

export const TAB_IDENTITIES = token<TabIdentities>('TabIdentities');

/** The shown tab's identity, provided by each tab's scope. */
export const TAB_IDENTITY = token<TabIdentity>('TabIdentity');
