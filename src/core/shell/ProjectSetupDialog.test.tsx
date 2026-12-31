import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Container } from '@core/container/container.ts';
import { ContainerProvider } from '@core/container/ContainerContext.tsx';
import { UNAVAILABLE_CODES, WireCallError } from '@shared/transport/errors.ts';
import type { ProjectOption, ProjectScan } from '@shared/transport/protocol.ts';
import { CHAT_ORCHESTRATOR, type ChatOrchestrator } from '@features/chat/chat-orchestrator.client.ts';
import { TAB_IDENTITY } from '@features/chat/tab-identity.ts';
import { tabIdentityFor } from '../../test/tab-identity.ts';
import { ProjectSelector } from './ProjectSelector.tsx';

const option = (path: string, name: string): ProjectOption => ({ id: path, name, path, envTier: 'normal' });
const SCAN: ProjectScan = {
  roots: ['/home/you/projects', '/home/you/work'],
  candidates: [
    { path: '/home/you/projects/robot', name: 'robot', kind: 'repo' },
    { path: '/home/you/projects/notes', name: 'notes', kind: 'folder' },
    { path: '/home/you/work/started', name: 'started', kind: 'empty-repo' },
  ],
};

/** Through the selector, as the owner reaches it. */
async function open(item: 'New project…' | 'Find projects to register…', scan: () => Promise<ProjectScan> = () => Promise.resolve(SCAN)) {
  const orchestrator = {
    discoverProjects: vi.fn(() => Promise.resolve({ globalRoot: '/home/you/Work', known: [], folders: [] })),
    scanProjects: vi.fn(scan),
    createProject: vi.fn((name: string, root: string) => Promise.resolve(option(`${root}/${name}`, name))),
    registerProject: vi.fn((path: string, name: string) => Promise.resolve(option(path, name))),
  };
  const move = vi.fn(() => Promise.resolve());
  const container = new Container();
  container.registerInstance(CHAT_ORCHESTRATOR, orchestrator as unknown as ChatOrchestrator);
  container.registerInstance(TAB_IDENTITY, tabIdentityFor('main', { folder: null, move }).identity);
  render(
    <ContainerProvider container={container}>
      <ProjectSelector />
    </ContainerProvider>,
  );
  await userEvent.selectOptions(screen.getByLabelText('Working folder'), item);
  return { ...orchestrator, move, dialog: within(screen.getByRole('dialog')) };
}

function expectShortcutBubbling(target: HTMLElement, reachesWindow: boolean) {
  const shortcuts: KeyboardEventInit[] = [
    { altKey: true, key: 'n', code: 'KeyN' },
    { ctrlKey: true, key: 'n', code: 'KeyN' },
    { altKey: true, key: 't', code: 'KeyT' },
    { altKey: true, key: '1', code: 'Digit1' },
    { altKey: true, key: 'PageUp', code: 'PageUp' },
    { altKey: true, key: 'PageDown', code: 'PageDown' },
    { ctrlKey: true, key: 'k', code: 'KeyK' },
    { ctrlKey: true, key: 'End', code: 'End' },
  ];
  const listener = vi.fn<(event: KeyboardEvent) => void>();
  window.addEventListener('keydown', listener);
  try {
    for (const shortcut of shortcuts) {
      listener.mockClear();
      const chord = `${shortcut.altKey ? 'Alt' : 'Ctrl'}+${shortcut.key}`;
      expect(fireEvent.keyDown(target, shortcut), chord).toBe(true);
      expect(listener, chord).toHaveBeenCalledTimes(reachesWindow ? 1 : 0);
    }
  } finally {
    window.removeEventListener('keydown', listener);
  }
}

it.each([
  ['New project…', 'NAME'],
  ['Find projects to register…', 'Name for /home/you/projects/robot'],
] as const)('%s keeps shortcuts from reaching window until it closes', async (item, label) => {
  const { dialog } = await open(item);
  const input = await dialog.findByLabelText(label);
  input.focus();
  expect(input).toHaveFocus();
  expectShortcutBubbling(input, false);

  expect(fireEvent.keyDown(input, { key: 'Escape' })).toBe(false);
  expect(screen.queryByRole('dialog')).toBeNull();
  const workingFolder = screen.getByLabelText('Working folder');
  expect(workingFolder).toHaveFocus();
  expectShortcutBubbling(workingFolder, true);
});

describe('New project', () => {
  it('creates in the chosen root, refreshes the list and moves the tab there', async () => {
    const { dialog, createProject, discoverProjects, move } = await open('New project…');
    const before = discoverProjects.mock.calls.length;
    const name = await dialog.findByLabelText('NAME');
    expect(name).toHaveFocus();
    expect(dialog.getByRole('button', { name: 'CREATE' })).toBeDisabled();
    const root = dialog.getByLabelText('IN');
    await userEvent.tab();
    expect(root).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(name).toHaveFocus();
    await userEvent.selectOptions(root, '/home/you/work');
    await userEvent.type(name, ' new-thing {Enter}');
    expect(createProject.mock.calls).toEqual([['new-thing', '/home/you/work']]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(move).toHaveBeenCalledWith('/home/you/work/new-thing');
    expect(discoverProjects.mock.calls.length).toBeGreaterThan(before);
  });

  it('keeps the form, the name and the reason when creation is refused', async () => {
    const { dialog, createProject, move } = await open('New project…');
    createProject.mockRejectedValueOnce(new Error('Leeboard already has a project named robot'));
    await userEvent.type(await dialog.findByLabelText('NAME'), 'robot{Enter}');
    expect(await dialog.findByRole('alert')).toHaveTextContent('Leeboard already has a project named robot');
    expect(dialog.getByLabelText('NAME')).toHaveValue('robot');
    expect(dialog.getByLabelText('NAME')).toHaveFocus();
    expect(move).not.toHaveBeenCalled();
  });

  it('cannot be closed or sent twice while it is creating', async () => {
    const { dialog, createProject } = await open('New project…');
    createProject.mockReturnValueOnce(new Promise(() => undefined));
    await userEvent.type(await dialog.findByLabelText('NAME'), 'slow{Enter}');
    expect(dialog.getByRole('button', { name: 'CREATING…' })).toBeDisabled();
    // Focus stays inside, or Esc would reach the chat view and stop a running turn.
    const panel = screen.getByRole('dialog');
    expect(panel).toHaveFocus();
    expectShortcutBubbling(panel, false);
    expect(fireEvent.keyDown(panel, { key: 'Escape' })).toBe(false);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(createProject).toHaveBeenCalledTimes(1);
  });

  it('drops a refusal once the folder it was about changes', async () => {
    const { dialog, createProject } = await open('New project…');
    createProject.mockRejectedValueOnce(new Error('/home/you/projects/robot already exists'));
    await userEvent.type(await dialog.findByLabelText('NAME'), 'robot{Enter}');
    await dialog.findByRole('alert');
    await userEvent.selectOptions(dialog.getByLabelText('IN'), '/home/you/work');
    expect(dialog.queryByRole('alert')).toBeNull();
  });
});

describe('Find projects', () => {
  it('writes nothing until something is ticked and REGISTER is pressed', async () => {
    const { dialog, registerProject } = await open('Find projects to register…');
    expect(await dialog.findByRole('button', { name: 'REGISTER 0' })).toBeDisabled();
    expect(within(dialog.getByRole('region', { name: 'Git repos' })).getAllByRole('checkbox')).toHaveLength(2);
    expect(within(dialog.getByRole('region', { name: 'Folders without git' })).getAllByRole('checkbox')).toHaveLength(1);
    await userEvent.click(dialog.getByLabelText('Register /home/you/projects/robot'));
    expect(dialog.queryByText(/commits only a/)).toBeNull();
    await userEvent.click(dialog.getByLabelText('Register /home/you/projects/notes'));
    expect(dialog.getByText(/1 of these has no commit yet/)).toBeInTheDocument();
    expect(registerProject).not.toHaveBeenCalled();
  });

  it('registers the ticked ones under their edited names, and one refusal does not stop the rest', async () => {
    const { dialog, registerProject, discoverProjects } = await open('Find projects to register…');
    registerProject.mockRejectedValueOnce(new Error('Leeboard already has a project named robot'));
    await userEvent.click(await dialog.findByLabelText('Register /home/you/projects/robot'));
    await userEvent.click(dialog.getByLabelText('Register /home/you/projects/notes'));
    const name = dialog.getByLabelText('Name for /home/you/projects/notes');
    await userEvent.clear(name);
    await userEvent.type(name, 'my-notes');
    const before = discoverProjects.mock.calls.length;
    await userEvent.click(dialog.getByRole('button', { name: 'REGISTER 2' }));
    expect(screen.getByRole('dialog')).toHaveFocus();
    expect(await dialog.findByRole('status')).toHaveTextContent('registered my-notes');
    expect(registerProject.mock.calls).toEqual([['/home/you/projects/robot', 'robot'], ['/home/you/projects/notes', 'my-notes']]);
    expect(dialog.getByRole('alert')).toHaveTextContent('already has a project named robot');
    expect(dialog.queryByLabelText('Register /home/you/projects/notes')).toBeNull();
    expect(dialog.getByRole('button', { name: 'REGISTER 1' })).toBeEnabled();
    await waitFor(() => expect(discoverProjects.mock.calls.length).toBeGreaterThan(before));
  });

  it('keeps shortcuts inside the dialog while registering', async () => {
    const { dialog, registerProject } = await open('Find projects to register…');
    registerProject.mockReturnValueOnce(new Promise(() => undefined));
    await userEvent.click(await dialog.findByLabelText('Register /home/you/projects/robot'));
    await userEvent.click(dialog.getByRole('button', { name: 'REGISTER 1' }));
    expect(dialog.getByRole('button', { name: 'REGISTERING…' })).toBeDisabled();
    const panel = screen.getByRole('dialog');
    expect(panel).toHaveFocus();
    expectShortcutBubbling(panel, false);
    expect(fireEvent.keyDown(panel, { key: 'Escape' })).toBe(false);
    expect(panel).toBeInTheDocument();
    expect(registerProject).toHaveBeenCalledTimes(1);
  });

  it('says so when nothing is left', async () => {
    const empty = await open('Find projects to register…', () => Promise.resolve({ ...SCAN, candidates: [] }));
    expect(await empty.dialog.findByText('Every folder in the project roots is already registered.')).toBeInTheDocument();
    await userEvent.click(empty.dialog.getByRole('button', { name: 'CLOSE' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows why a scan failed', async () => {
    const { dialog } = await open('Find projects to register…', () => Promise.reject(new Error('lb project list failed: lb: broken')));
    expect(await dialog.findByRole('alert')).toHaveTextContent('lb project list failed: lb: broken');
  });

  it('keeps the actions and the commit warning outside the scrolling list', async () => {
    const { dialog } = await open('Find projects to register…');
    await userEvent.click(await dialog.findByLabelText('Register /home/you/projects/notes'));
    const gitRepos = dialog.getByRole('region', { name: 'Git repos' });
    const folders = dialog.getByRole('region', { name: 'Folders without git' });
    const actions = dialog.getByRole('group', { name: 'Actions' });

    // Find the shared candidate container without assuming either region is a direct child.
    let candidateScroller = gitRepos.parentElement;
    while (candidateScroller && !candidateScroller.contains(folders)) {
      candidateScroller = candidateScroller.parentElement;
    }

    expect(candidateScroller?.contains(actions), 'registration actions are outside the candidate scroller').toBe(false);
    const footer = within(actions);
    expect(footer.getByRole('button', { name: 'REGISTER 1' })).toBeEnabled();
    expect(footer.getByText(/commits only a/)).toBeInTheDocument();
    expect(footer.queryByRole('checkbox')).toBeNull();
  });

  it('says dimly that Leeboard is not installed, not as a fault', async () => {
    const { dialog } = await open('Find projects to register…', () => Promise.reject(new WireCallError('lb was not found on PATH', UNAVAILABLE_CODES.leeboard)));
    expect(await dialog.findByText(/Leeboard is not installed/)).toBeInTheDocument();
    expect(dialog.queryByRole('alert')).toBeNull();
  });

  it('closes on Escape without stopping a chat turn', async () => {
    const { dialog } = await open('Find projects to register…');
    await dialog.findByRole('button', { name: 'REGISTER 0' });
    // False: the key was marked handled, which the chat view's window listener checks.
    expect(fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
