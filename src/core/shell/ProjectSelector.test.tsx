import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Container } from '@core/container/container.ts';
import { ContainerProvider } from '@core/container/ContainerContext.tsx';
import type { Project } from '@features/settings/preferences.types.ts';
import type { ProjectCatalog, ProjectOption } from '@shared/transport/protocol.ts';
import { CHAT_ORCHESTRATOR, type ChatOrchestrator } from '@features/chat/chat-orchestrator.client.ts';
import { TAB_IDENTITY } from '@features/chat/tab-identity.ts';
import { tabIdentityFor } from '../../test/tab-identity.ts';
import { ProjectSelector } from './ProjectSelector.tsx';

const option = (path: string, name?: string): ProjectOption => ({
  id: path,
  name: name ?? path.split('/').at(-1) ?? path,
  path,
  envTier: 'normal',
});

/** Catalog with one Leeboard-known project and two browsable root trees. */
const catalog = (): ProjectCatalog => ({
  globalRoot: '/home/you/Work',
  known: [
    { id: '/home/example/projects/funkyoctopus', name: 'FunkyOctopus', path: '/home/example/projects/funkyoctopus', envTier: 'normal' },
  ],
  folders: [
    { id: '/home/you/Work', name: 'Work', path: '/home/you/Work', envTier: 'normal' },
    { id: '/home/example/projects', name: 'projects', path: '/home/example/projects', envTier: 'normal' },
    { id: '/home/example/projects/funkyoctopus', name: 'FunkyOctopus', path: '/home/example/projects/funkyoctopus', envTier: 'normal' },
    { id: '/home/example/projects/helmraiser', name: 'helmraiser', path: '/home/example/projects/helmraiser', envTier: 'normal' },
    { id: '/home/example/work', name: 'work', path: '/home/example/work', envTier: 'normal' },
    { id: '/home/example/work/acme-app', name: 'acme-app', path: '/home/example/work/acme-app', envTier: 'normal' },
  ],
});

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

interface SetupOptions {
  catalog?: ProjectCatalog;
  /** The folder the tab's slot is in; null is Global. */
  folder?: string | null;
  resolve?: (path: string) => Promise<Project>;
}

function setup({ catalog: catalogValue = catalog(), folder = null, resolve }: SetupOptions = {}) {
  const discoverProjects = vi.fn(() => Promise.resolve(catalogValue));
  const orchestrator = {
    discoverProjects,
    resolveProject: resolve ?? ((path: string) => Promise.resolve(option(path))),
  } as unknown as ChatOrchestrator;
  // Each move waits on the test: the sidecar's answer to `chat.setRoot`.
  const answers: ReturnType<typeof deferred>[] = [];
  const move = vi.fn((_folder: string | null) => {
    const answer = deferred();
    answers.push(answer);
    return answer.promise;
  });
  const { identity, moveTo } = tabIdentityFor('main', { folder, move });
  const container = new Container();
  container.registerInstance(CHAT_ORCHESTRATOR, orchestrator);
  container.registerInstance(TAB_IDENTITY, identity);
  render(
    <ContainerProvider container={container}>
      <ProjectSelector />
    </ContainerProvider>,
  );
  return {
    discoverProjects,
    move,
    /** The sidecar answers the latest move. */
    land: () =>
      act(async () => {
        answers.at(-1)?.resolve();
        await answers.at(-1)?.promise;
      }),
    refuse: (message: string) =>
      act(async () => {
        answers.at(-1)?.reject(new Error(message));
        await answers.at(-1)?.promise.catch(() => undefined);
      }),
    /** The sidecar reports the tab in another folder: another window, `fo`, an opened chat. */
    moveTo: (root: string | null) => act(() => moveTo(root)),
  };
}

const selector = () => screen.getByRole('combobox', { name: 'Working folder' });

describe('ProjectSelector: the tab’s folder, from its slot', () => {
  it('shows a known project by its catalog entry, without moving anything', async () => {
    const { move } = setup({ folder: '/home/example/projects/funkyoctopus' });
    await vi.waitFor(() => expect(selector()).toHaveValue('/home/example/projects/funkyoctopus'));
    expect(move).not.toHaveBeenCalled();
  });

  it('shows Global for the global root', async () => {
    setup({ folder: null });
    await screen.findByRole('group', { name: 'Folders' });
    expect(selector()).toHaveValue('');
  });

  it('keeps a folder in neither list selectable, named by its last segment', async () => {
    setup({ folder: '/outside/catalog/project' });
    await screen.findByRole('group', { name: 'Folders' });
    expect(screen.getByRole('option', { name: 'project' })).toBeInTheDocument();
    expect(selector()).toHaveValue('/outside/catalog/project');
  });

  it('follows another window’s move without moving the tab itself', async () => {
    const { move, moveTo } = setup({ folder: '/home/example/work/acme-app' });
    await vi.waitFor(() => expect(selector()).toHaveValue('/home/example/work/acme-app'));

    moveTo('/home/example/projects/helmraiser');

    expect(selector()).toHaveValue('/home/example/projects/helmraiser');
    expect(move).not.toHaveBeenCalled();
  });
});

describe('ProjectSelector: a pick', () => {
  it('shows at once, marked switching, and moves the tab exactly once; the answer ends the switch', async () => {
    const { move, land } = setup();
    const folders = await screen.findByRole('group', { name: 'Folders' });

    await userEvent.selectOptions(selector(), within(folders).getByRole('option', { name: 'projects/helmraiser' }));

    expect(selector()).toHaveValue('/home/example/projects/helmraiser');
    expect(selector()).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('switching…');
    expect(move).toHaveBeenCalledExactlyOnceWith('/home/example/projects/helmraiser');

    await land();

    expect(selector()).toHaveValue('/home/example/projects/helmraiser');
    expect(selector()).toBeEnabled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('picking Global moves the tab to the global root', async () => {
    const { move } = setup({ folder: '/home/example/work/acme-app' });
    await vi.waitFor(() => expect(selector()).toHaveValue('/home/example/work/acme-app'));

    await userEvent.selectOptions(selector(), screen.getByRole('option', { name: /^Global · / }));

    expect(selector()).toHaveValue('');
    expect(move).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('goes back to the folder before, and says why, when the move fails', async () => {
    const { refuse, land } = setup({ folder: '/home/example/work/acme-app' });
    await screen.findByRole('group', { name: 'Folders' });

    await userEvent.selectOptions(selector(), screen.getByRole('option', { name: 'projects/helmraiser' }));
    await refuse('folder not found: /home/example/projects/helmraiser');

    expect(selector()).toHaveValue('/home/example/work/acme-app');
    expect(selector()).toBeEnabled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'could not switch folder: folder not found: /home/example/projects/helmraiser',
    );

    // The next pick clears it.
    await userEvent.selectOptions(selector(), screen.getByRole('option', { name: 'work' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await land();
  });

  it('Open folder… resolves a typed path and moves the tab there', async () => {
    const resolve = vi.fn(() => Promise.resolve(option('/somewhere/else', 'Elsewhere')));
    const { move } = setup({ resolve });
    await userEvent.selectOptions(selector(), screen.getByRole('option', { name: 'Open folder…' }));

    await userEvent.type(screen.getByRole('textbox', { name: 'Folder path' }), '~/somewhere/else');
    await userEvent.click(screen.getByRole('button', { name: 'OPEN' }));

    expect(resolve).toHaveBeenCalledWith('~/somewhere/else');
    expect(move).toHaveBeenCalledExactlyOnceWith('/somewhere/else');
    expect(selector()).toHaveValue('/somewhere/else');
    expect(screen.queryByRole('textbox', { name: 'Folder path' })).not.toBeInTheDocument();
  });

  it('Open folder… shows the failure message and keeps the form open', async () => {
    const resolve = vi.fn(() => Promise.reject(new Error('no such folder: /gone')));
    const { move } = setup({ resolve });
    await userEvent.selectOptions(selector(), screen.getByRole('option', { name: 'Open folder…' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Folder path' }), '/gone');
    await userEvent.click(screen.getByRole('button', { name: 'OPEN' }));

    expect(await screen.findByText('no such folder: /gone')).toHaveClass('text-danger');
    expect(screen.getByRole('textbox', { name: 'Folder path' })).toBeInTheDocument();
    expect(move).not.toHaveBeenCalled();
  });
});

describe('ProjectSelector: the catalog', () => {
  it('lists Global first, then Known projects and Folders groups', async () => {
    setup();
    const options = await screen.findAllByRole('option');
    expect(options[0]).toHaveAccessibleName('Global · /home/you/Work');
    const group = screen.getByRole('group', { name: 'Known projects' });
    expect(within(group).getAllByRole('option').map((o) => o.textContent)).toEqual(['FunkyOctopus']);
    expect(screen.getByRole('group', { name: 'Folders' })).toBeTruthy();
  });

  it('refreshes the catalog when reopened so newly created folders appear', async () => {
    const { discoverProjects } = setup();
    await screen.findByRole('option', { name: 'projects/helmraiser' });

    const refreshed = catalog();
    refreshed.folders.push(option('/home/example/projects/new-folder'));
    discoverProjects.mockResolvedValue(refreshed);

    await userEvent.click(selector());

    expect(await screen.findByRole('option', { name: 'projects/new-folder' })).toBeInTheDocument();
    expect(discoverProjects).toHaveBeenCalledTimes(2);
  });

  it('de-duplicates folders against known projects, drops the global root, and labels them relative to their root', async () => {
    setup();
    const folders = await screen.findByRole('group', { name: 'Folders' });
    expect(within(folders).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'projects',
      'projects/helmraiser',
      'work',
      'work/acme-app',
    ]);
  });

  it('labels a child folder by its root even when the root itself is a known project', async () => {
    const rootAsKnown: ProjectCatalog = {
      globalRoot: '/home/you/Work',
      known: [
        { id: '/home/example/projects', name: 'projects', path: '/home/example/projects', envTier: 'normal' },
      ],
      folders: [
        { id: '/home/example/projects', name: 'projects', path: '/home/example/projects', envTier: 'normal' },
        { id: '/home/example/projects/child', name: 'child', path: '/home/example/projects/child', envTier: 'normal' },
      ],
    };
    setup({ catalog: rootAsKnown });
    const folders = await screen.findByRole('group', { name: 'Folders' });
    expect(within(folders).getAllByRole('option').map((o) => o.textContent)).toEqual(['projects/child']);
  });
});
