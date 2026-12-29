import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { useService } from '@core/container/useService.ts';
import { humaneError, type HumaneError } from '@core/transport/humane-error.ts';
import { NotInstalled } from '@core/transport/NotInstalled.tsx';
import { CHAT_ORCHESTRATOR } from '@features/chat/chat-orchestrator.client.ts';
import type { ProjectCandidate, ProjectOption, ProjectScan } from '@shared/transport/protocol.ts';

export type ProjectSetupMode = 'create' | 'find';

const FIELD = 'min-w-0 rounded border border-border bg-bg px-2 py-1.5 text-text disabled:opacity-60';
const PRIMARY = 'rounded border border-accent px-3 py-1.5 text-accent hover:bg-accent-soft disabled:opacity-40';
const SECONDARY = 'rounded border border-border px-3 py-1.5 text-muted hover:text-text disabled:opacity-40';

const reason = (error: unknown, fallback: string): string => humaneError(error, fallback).message;

/**
 * Create a project (T14), or register the ones Leeboard does not know (T15).
 * The sidecar does the work and decides what is allowed; nothing is written
 * until the owner presses CREATE or REGISTER.
 */
export function ProjectSetupDialog({ mode, onClose, onCreated, onRegistered }: {
  mode: ProjectSetupMode;
  onClose: () => void;
  onCreated: (project: ProjectOption) => void;
  /** At least one folder was registered: the project list has changed. */
  onRegistered: () => void;
}) {
  const orchestrator = useService(CHAT_ORCHESTRATOR);
  const [scan, setScan] = useState<ProjectScan | null>(null);
  const [scanError, setScanError] = useState<HumaneError | null>(null);
  const [busy, setBusyState] = useState(false);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    void orchestrator.scanProjects().then(
      (found) => live && setScan(found),
      (error: unknown) => live && setScanError(humaneError(error, 'could not read the project folders')),
    );
    return () => {
      live = false;
    };
  }, [orchestrator]);

  // Focus moves in on open and back to where it was on close.
  useEffect(() => {
    const before = document.activeElement;
    panel.current?.focus();
    return () => {
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);

  // Working disables the focused control, which would drop focus to the page
  // behind: Esc there stops a running chat turn.
  const setBusy = (next: boolean) => {
    if (next) panel.current?.focus();
    setBusyState(next);
  };

  const close = () => {
    if (!busy) onClose();
  };
  const onKeyDown = (event: ReactKeyboardEvent) => {
    // Keep window shortcuts out of the modal without canceling native control behavior.
    event.stopPropagation();
    if (event.key === 'Escape') {
      // Marked handled: the chat view's window listener stops a turn on Esc.
      event.preventDefault();
      close();
    } else if (event.key === 'Tab') {
      const stops = [...(panel.current?.querySelectorAll<HTMLElement>('button, input, select') ?? [])].filter((stop) => !stop.matches(':disabled'));
      const edge = event.shiftKey ? stops[0] : stops.at(-1);
      if (stops.length === 0 || document.activeElement === edge || (event.shiftKey && document.activeElement === panel.current)) {
        event.preventDefault();
        (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
      }
    }
  };

  const title = mode === 'create' ? 'New project' : 'Find projects';
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]">
      {/* Keeping the default stops the press taking focus out of the dialog. */}
      <div
        aria-hidden="true"
        onMouseDown={(event) => {
          event.preventDefault();
          close();
        }}
        className="absolute inset-0 bg-bg/70"
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="relative flex max-h-[76vh] w-[44rem] max-w-full flex-col rounded border border-border bg-surface font-mono text-sm shadow-glow-accent outline-none"
      >
        <header className="flex items-center justify-between border-b border-border px-4 py-2.5 tracking-widest text-accent">
          {title.toUpperCase()}
          <button type="button" aria-label="Close" disabled={busy} onClick={close} className="text-xs text-muted hover:text-text disabled:opacity-40">
            ✕
          </button>
        </header>
        {scanError?.unavailable ? (
          <div className="p-4"><NotInstalled tool="leeboard" /></div>
        ) : scanError ? (
          <p role="alert" className="break-words p-4 text-danger">{scanError.message}</p>
        ) : !scan ? (
          <div className="p-4"><Note>reading the project folders…</Note></div>
        ) : mode === 'create' ? (
          <CreateForm roots={scan.roots} busy={busy} setBusy={setBusy} onCancel={close} onCreated={onCreated} />
        ) : (
          <FindList candidates={scan.candidates} busy={busy} setBusy={setBusy} onCancel={close} onRegistered={onRegistered} />
        )}
      </div>
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted">{children}</p>;
}

function CreateForm({ roots, busy, setBusy, onCancel, onCreated }: {
  roots: string[];
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onCancel: () => void;
  onCreated: (project: ProjectOption) => void;
}) {
  const orchestrator = useService(CHAT_ORCHESTRATOR);
  const [name, setName] = useState('');
  const [root, setRoot] = useState(roots[0] ?? '');
  const [error, setError] = useState<string | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  // A refusal is nearly always about the name: back to it, ready to change.
  useEffect(() => {
    if (error) nameInput.current?.focus();
  }, [error]);

  if (roots.length === 0) {
    return (
      <div className="p-4">
        <Note>No project root exists. Set FUNKYOCTOPUS_PROJECT_ROOTS to the folder your projects live in.</Note>
      </div>
    );
  }

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const project = await orchestrator.createProject(name.trim(), root);
      setBusy(false);
      onCreated(project);
    } catch (failure) {
      setBusy(false);
      setError(reason(failure, 'could not create the project'));
    }
  };

  return (
    <form
      className="flex min-h-0 flex-col gap-4 overflow-y-auto p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && name.trim()) void create();
      }}
    >
      <label className="flex flex-col gap-1 text-xs text-muted">
        NAME
        <input
          ref={nameInput}
          autoFocus
          value={name}
          disabled={busy}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          className={`${FIELD} text-sm`}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted">
        IN
        <select value={root} disabled={busy} onChange={(event) => {
            setRoot(event.target.value);
            setError(null);
          }} className={`${FIELD} text-sm`}>
          {roots.map((path) => (
            <option key={path} value={path}>{path}</option>
          ))}
        </select>
      </label>
      <Note>
        Makes the folder and a git repo with a first commit (.gitignore, README, AGENTS, CLAUDE, CURRENT_STATE and TASKS),
        then registers it with Leeboard, which is also where Helmraiser&apos;s project list comes from. No remote is added.
      </Note>
      {error && <p role="alert" className="break-words text-danger">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy || !name.trim()} className={PRIMARY}>{busy ? 'CREATING…' : 'CREATE'}</button>
        <button type="button" disabled={busy} onClick={onCancel} className={SECONDARY}>CANCEL</button>
      </div>
    </form>
  );
}

interface Row extends ProjectCandidate {
  ticked: boolean;
  error: string | null;
}

function FindList({ candidates, busy, setBusy, onCancel, onRegistered }: {
  candidates: ProjectCandidate[];
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onCancel: () => void;
  onRegistered: () => void;
}) {
  const orchestrator = useService(CHAT_ORCHESTRATOR);
  const [rows, setRows] = useState<Row[]>(() => candidates.map((found) => ({ ...found, ticked: false, error: null })));
  const [done, setDone] = useState<string[]>([]);
  const change = (path: string, patch: Partial<Row>) =>
    setRows((current) => current.map((row) => (row.path === path ? { ...row, ...patch } : row)));

  const ticked = rows.filter((row) => row.ticked);
  const failed = rows.filter((row) => row.error).length;
  const committed = ticked.filter((row) => row.kind !== 'repo').length;

  const register = async () => {
    setBusy(true);
    let registered = 0;
    // One at a time, and one refusal does not stop the rest: its row says why and stays.
    for (const row of ticked) {
      change(row.path, { error: null });
      try {
        const project = await orchestrator.registerProject(row.path, row.name.trim());
        registered += 1;
        setRows((current) => current.filter((other) => other.path !== row.path));
        setDone((names) => [...names, project.name]);
      } catch (failure) {
        change(row.path, { error: reason(failure, 'could not register it') });
      }
    }
    setBusy(false);
    if (registered > 0) onRegistered();
  };

  const groups = [
    { title: 'Git repos', rows: rows.filter((row) => row.kind !== 'folder') },
    { title: 'Folders without git', rows: rows.filter((row) => row.kind === 'folder') },
  ].filter((group) => group.rows.length > 0);

  return (
    <>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-4">
        {rows.length === 0 ? (
          <Note>{done.length > 0 ? 'Nothing else to register.' : 'Every folder in the project roots is already registered.'}</Note>
        ) : (
          <Note>
            Not registered with Leeboard, so missing from Helmraiser&apos;s project list. Tick the ones that are projects; change a
            name before registering if you like.
          </Note>
        )}
        {groups.map((group) => (
          <section key={group.title} aria-label={group.title} className="flex flex-col gap-1.5">
            <h3 className="text-xs uppercase tracking-widest text-accent">
              {group.title} <span className="text-muted">{group.rows.length}</span>
            </h3>
            <ul className="flex flex-col gap-1.5">
              {group.rows.map((row) => (
                <li key={row.path} className="flex flex-col gap-1 rounded border border-border px-3 py-2">
                  <div className="flex items-center gap-3">
                    <input
                      type="checkbox"
                      aria-label={`Register ${row.path}`}
                      checked={row.ticked}
                      disabled={busy}
                      onChange={(event) => change(row.path, { ticked: event.target.checked })}
                      className="shrink-0 accent-accent"
                    />
                    <input
                      aria-label={`Name for ${row.path}`}
                      value={row.name}
                      disabled={busy}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) => change(row.path, { name: event.target.value, error: null })}
                      className={`${FIELD} w-56 shrink-0`}
                    />
                    <span className="min-w-0 flex-1 truncate text-xs text-muted" title={row.path}>{row.path}</span>
                  </div>
                  {row.kind === 'empty-repo' && <Note>no commit yet: gets one with only a .gitignore</Note>}
                  {row.error && <p role="alert" className="break-words text-xs text-danger">{row.error}</p>}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {/* Outside the scrolling list, so a long one never hides the result, the warning or the buttons. */}
      <div role="group" aria-label="Actions" className="flex flex-col gap-3 border-t border-border p-4">
        {done.length > 0 && <p role="status" className="break-words text-ok">registered {done.join(', ')}</p>}
        {failed > 0 && <p className="text-xs text-danger">{failed} not registered: see why in the list.</p>}
        {committed > 0 && (
          <p className="text-xs text-attention">
            {committed} of these {committed === 1 ? 'has' : 'have'} no commit yet: registering makes a git repo if needed and commits only a
            .gitignore. Your other files stay uncommitted.
          </p>
        )}
        <div className="flex gap-2">
          {rows.length > 0 && (
            <button type="button" disabled={busy || ticked.length === 0} onClick={() => void register()} className={PRIMARY}>
              {busy ? 'REGISTERING…' : `REGISTER ${ticked.length}`}
            </button>
          )}
          <button type="button" disabled={busy} onClick={onCancel} className={SECONDARY}>CLOSE</button>
        </div>
      </div>
    </>
  );
}
