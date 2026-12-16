import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Container } from '@core/container/container.ts';
import { ContainerProvider } from '@core/container/ContainerContext.tsx';
import { TRANSPORT } from '@core/transport/transport-client.ts';
import { CHAT_ORCHESTRATOR } from '@features/chat/chat-orchestrator.client.ts';
import { CHAT_SESSION } from '@features/chat/chat-session.service.ts';
import { CHAT_SESSIONS, ReviewNavigation } from '@features/chat/chat-sessions.service.ts';
import { PROMPT_HAND_OFF, PromptHandOff } from '@features/chat/prompt-hand-off.service.ts';
import { TAB_IDENTITY } from '@features/chat/tab-identity.ts';
import { TAB_MODEL, TabModels } from '@features/chat/tab-models.ts';
import { MemoryStorageAdapter } from '@shared/storage/memory-storage.adapter.ts';
import { tabIdentityFor } from '../../test/tab-identity.ts';
import { makeHelmraiserReport } from './__fixtures__/helmraiser-report.ts';
import { makeHelmraiserStats } from './__fixtures__/helmraiser-stats.ts';
import { makeHelmraiserStatus, PREFLIGHT_CHECK } from './__fixtures__/helmraiser-status.ts';
import { HELMRAISER_MONITOR, type HelmraiserMonitorSnapshot } from './helmraiser-monitor.service.ts';
import { JobsPanel } from './JobsPanel.tsx';
import { PreflightCheck } from './PreflightCheck.tsx';
import { scoutSettingsFixture } from './scout-settings.fixture.ts';
import { WORKFLOW } from './workflow.client.ts';

const setAge = (seconds: number) => vi.setSystemTime((PREFLIGHT_CHECK.started_at + seconds) * 1_000);

describe('PreflightCheck', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('shows the project, full path tooltip and whole elapsed minutes', () => {
    setAge(179);
    render(<PreflightCheck check={PREFLIGHT_CHECK} projectName="demo-api" />);

    expect(screen.getByText('demo-api')).toHaveAttribute('title', PREFLIGHT_CHECK.repo);
    expect(screen.getByText('checking a task before queueing')).toBeVisible();
    expect(screen.getByText('2 min')).toBeVisible();
  });

  it('shows <1 min before the first minute has elapsed', () => {
    setAge(59);
    render(<PreflightCheck check={PREFLIGHT_CHECK} projectName="demo-api" />);

    expect(screen.getByText('<1 min')).toBeVisible();
  });

  it('updates the elapsed time without a new status', () => {
    setAge(120);
    render(<PreflightCheck check={PREFLIGHT_CHECK} projectName="demo-api" />);

    expect(screen.getByText('2 min')).toBeVisible();
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByText('3 min')).toBeVisible();
  });

  it('renders nothing for a null check', () => {
    const { container } = render(<PreflightCheck check={null} projectName="" />);
    expect(container).toBeEmptyDOMElement();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('renders nothing when the check is absent', () => {
    const { container } = render(<PreflightCheck projectName="" />);
    expect(container).toBeEmptyDOMElement();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('appears in JobsPanel even when there are no runs', async () => {
    setAge(120);
    const status = makeHelmraiserStatus({ includePreflightCheck: true });
    status.running = [];
    status.queue_next = [];
    status.awaiting = [];
    status.failed = [];
    status.queued_count = 0;
    status.awaiting_count = 0;
    status.failed_24h_count = 0;
    status.queue = { failed: 0, landed: 0, queued: 0, running: 0, awaiting_approval: 0 };
    status.scouts = { focus_projects: [], paused_projects: [], pending: [], running: [], recent: [] };
    const snapshot: HelmraiserMonitorSnapshot = { status, loading: false, error: null, unavailable: false };
    const subscribe = () => () => undefined;
    const tabs = { reviewNavigation: new ReviewNavigation() };
    const chatSnapshot = { busy: false, activeSession: null };
    const container = new Container();
    container.registerInstance(WORKFLOW, {
      report: vi.fn().mockResolvedValue(makeHelmraiserReport()),
      stats: vi.fn().mockResolvedValue(makeHelmraiserStats()),
      drafts: vi.fn().mockResolvedValue([]),
      allDrafts: vi.fn().mockResolvedValue([]),
      scoutSettings: vi.fn().mockResolvedValue(scoutSettingsFixture()),
    } as never);
    container.registerInstance(HELMRAISER_MONITOR, { getSnapshot: () => snapshot, subscribe, refresh: vi.fn().mockResolvedValue(undefined) } as never);
    container.registerInstance(CHAT_ORCHESTRATOR, {
      discoverProjects: vi.fn().mockResolvedValue({ globalRoot: '/home/example/projects', known: [], folders: [] }),
    } as never);
    container.registerInstance(CHAT_SESSION, { getSnapshot: () => chatSnapshot, subscribe } as never);
    container.registerInstance(CHAT_SESSIONS, tabs as never);
    container.registerInstance(PROMPT_HAND_OFF, new PromptHandOff(tabs as never));
    container.registerInstance(TAB_IDENTITY, tabIdentityFor().identity);
    container.registerInstance(TAB_MODEL, new TabModels(new MemoryStorageAdapter()).forTab('main', () => 'pi'));
    container.registerInstance(TRANSPORT, { getState: () => 'open', subscribe } as never);

    await act(async () => {
      render(<ContainerProvider container={container}><JobsPanel /></ContainerProvider>);
      await Promise.resolve();
    });

    const project = screen.getByText('demo-api');
    expect(project).toHaveAttribute('title', PREFLIGHT_CHECK.repo);
    expect(project.closest('p')).toBeVisible();
    expect(project.closest('p')).toHaveTextContent('demo-api: checking a task before queueing · 2 min');
    expect(screen.queryByRole('heading', { name: /^RUNNING\b/ })).not.toBeInTheDocument();
    expect(screen.queryByText('queue empty')).not.toBeInTheDocument();
  });
});
