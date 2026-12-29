import { useCallback, useEffect, useRef, useState } from 'react';
import { useService } from '@core/container/useService.ts';
import { CHAT_ORCHESTRATOR } from '@features/chat/chat-orchestrator.client.ts';
import { useTabIdentity } from '@features/chat/useTabIdentity.ts';
import type { Project } from '@features/settings/preferences.types.ts';
import type { ProjectCatalog } from '@shared/transport/protocol.ts';
import { BusyMarker } from './BusyMarker.tsx';
import { ProjectSetupDialog, type ProjectSetupMode } from './ProjectSetupDialog.tsx';

/** Sentinel select value for the "Open folder…" typed-path option. */
const OPEN_FOLDER = '__open-folder__';
/** Sentinel select values that open the project dialog. */
const SETUP: Record<string, ProjectSetupMode> = { '__new-project__': 'create', '__find-projects__': 'find' };

/** A configured root that is not a strict descendant of another remaining folder. */
function topLevelRoots(paths: string[]): string[] {
  const roots: string[] = [];
  for (const path of paths) {
    if (
      !roots.some((root) => path.startsWith(root + '/')) &&
      !paths.some((other) => other !== path && path.startsWith(other + '/'))
    ) {
      roots.push(path);
    }
  }
  return roots.sort((a, b) => a.localeCompare(b));
}

/** The configured root containing `path`, or null for a path outside every root. */
function containingRoot(path: string, roots: string[]): string | null {
  return roots.find((root) => path.startsWith(root + '/')) ?? null;
}

/**
 * Label a folder relative to its root's parent (`/home/you/projects`
 * → `projects`, `/home/you/projects/helmraiser` → `projects/helmraiser`)
 * so folders from different roots with equal basenames stay distinguishable.
 */
function relativeLabel(path: string, roots: string[]): string {
  const root = containingRoot(path, roots) ?? (roots.includes(path) ? path : null);
  const parent = root ? root.slice(0, root.lastIndexOf('/')) || '/' : null;
  return parent && path.startsWith(parent + '/') ? path.slice(parent.length + 1) : path;
}

/** Represent the sidecar's live working folder in the selector catalog. */
function projectForCwd(cwd: string, catalog: ProjectCatalog | null): Project | null {
  if (cwd === catalog?.globalRoot) return null;
  const listed = [...(catalog?.known ?? []), ...(catalog?.folders ?? [])].find(
    (project) => project.path === cwd,
  );
  if (listed) return listed;
  return {
    id: cwd,
    name: cwd.split('/').filter(Boolean).at(-1) ?? cwd,
    path: cwd,
    envTier: 'normal',
  };
}

export function ProjectSelector() {
  const orchestrator = useService(CHAT_ORCHESTRATOR);
  // The shown tab's folder, from its slot record plus a pick in flight (decision 16).
  const { folder, switching, error, pick: pickFolder } = useTabIdentity();
  const [catalog, setCatalog] = useState<ProjectCatalog | null>(null);
  const [opening, setOpening] = useState(false);
  const [setup, setSetup] = useState<ProjectSetupMode | null>(null);
  const [typedPath, setTypedPath] = useState('');
  const [typedError, setTypedError] = useState<string | null>(null);
  const catalogRequest = useRef<Promise<void> | null>(null);

  const refreshCatalog = useCallback(() => {
    // Pointer focus and pointer down can arrive together; share their request.
    if (catalogRequest.current) return;
    const request = orchestrator
      .discoverProjects()
      .then((found) => setCatalog(found))
      .catch(() => setCatalog(null))
      .finally(() => {
        if (catalogRequest.current === request) catalogRequest.current = null;
      });
    catalogRequest.current = request;
  }, [orchestrator]);

  useEffect(() => {
    refreshCatalog();
    return () => {
      catalogRequest.current = null;
    };
  }, [refreshCatalog]);

  const globalRoot = catalog?.globalRoot ?? '';
  const known = catalog?.known ?? [];
  const folders = catalog?.folders ?? [];
  const knownPaths = new Set(known.map((project) => project.path));
  const shownFolders = folders.filter(
    (folder) => !knownPaths.has(folder.path) && folder.path !== globalRoot,
  );
  // Roots are derived before the known-dedup so a folder under a root that is
  // itself a known project still labels as `personal/child`, not `child`.
  const roots = topLevelRoots(folders.filter((f) => f.path !== globalRoot).map((f) => f.path));
  const current = folder === null ? null : projectForCwd(folder, catalog);
  // The tab's folder stays selectable when it is in neither list.
  const retained =
    current && !knownPaths.has(current.path) && !shownFolders.some((f) => f.path === current.path)
      ? [current]
      : [];

  const pick = (project: Project | null) => {
    // The pick shows at once, marked switching; a failure is shown below.
    void pickFolder(project?.path ?? null);
    setOpening(false);
    setTypedPath('');
    setTypedError(null);
  };

  const openTyped = async () => {
    const submitted = typedPath.trim();
    if (!submitted) return;
    try {
      const resolved = await orchestrator.resolveProject(submitted);
      pick(resolved);
    } catch (error) {
      setTypedError(error instanceof Error ? error.message : String(error));
    }
  };

  const selected = current?.id ?? '';

  return (
    <>
      <label className="mb-3 flex flex-col gap-1 border-b border-border pb-3 font-mono text-xs text-muted">
        <span className="flex items-center justify-between gap-2 whitespace-nowrap">
          WORKING FOLDER
          {switching && <BusyMarker label="switching…" />}
        </span>
        <select
          aria-label="Working folder"
          value={selected}
          disabled={switching}
          onFocus={refreshCatalog}
          onPointerDown={refreshCatalog}
          onChange={(event) => {
            const value = event.target.value;
            if (value === OPEN_FOLDER) {
              setOpening(true);
              return;
            }
            const mode = SETUP[value];
            if (mode) {
              setSetup(mode);
              return;
            }
            const project =
              [...known, ...shownFolders, ...retained].find(
                (candidate) => candidate.id === value,
              ) ?? null;
            pick(project);
          }}
          className="min-w-0 rounded border border-border bg-bg py-1.5 pl-2 pr-6 text-text disabled:cursor-wait disabled:opacity-60"
        >
          <option value="">Global · {globalRoot || 'workspace'}</option>
          {retained.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
          {known.length > 0 && (
            <optgroup label="Known projects">
              {[...known]
                .sort(
                  (a, b) =>
                    a.name.localeCompare(b.name) || a.path.localeCompare(b.path),
                )
                .map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
            </optgroup>
          )}
          {shownFolders.length > 0 && (
            <optgroup label="Folders">
              {shownFolders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {relativeLabel(folder.path, roots)}
                </option>
              ))}
            </optgroup>
          )}
          <option value={OPEN_FOLDER}>Open folder…</option>
          <option value="__new-project__">New project…</option>
          <option value="__find-projects__">Find projects to register…</option>
        </select>
        {opening && (
          <span className="flex items-center gap-1">
            <input
              aria-label="Folder path"
              placeholder="/path/to/folder or ~/…"
              value={typedPath}
              onChange={(event) => {
                setTypedPath(event.target.value);
                setTypedError(null);
              }}
              className="min-w-0 flex-1 rounded border border-border bg-bg px-2 py-1 text-text"
            />
            <button
              type="button"
              onClick={() => void openTyped()}
              className="rounded border border-border px-2 py-1 text-text hover:bg-border/40"
            >
              OPEN
            </button>
            <button
              type="button"
              onClick={() => {
                setOpening(false);
                setTypedPath('');
                setTypedError(null);
              }}
              className="rounded border border-border px-2 py-1 text-muted hover:bg-border/40"
            >
              CANCEL
            </button>
          </span>
        )}
        {typedError && <span className="text-danger">{typedError}</span>}
        {error && <span role="alert" className="text-danger">could not switch folder: {error}</span>}
      </label>
      {setup && (
        <ProjectSetupDialog
          mode={setup}
          onClose={() => setSetup(null)}
          onRegistered={refreshCatalog}
          onCreated={(project) => {
            setSetup(null);
            refreshCatalog();
            pick(project);
          }}
        />
      )}
    </>
  );
}
