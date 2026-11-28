import { describe, expect, it, vi } from 'vitest';
import type { EngineKind } from '@shared/transport/protocol.ts';
import { ReviewNavigation } from './chat-sessions.service.ts';
import { PromptHandOff, type ComposerSink } from './prompt-hand-off.service.ts';

function setup() {
  const navigation = new ReviewNavigation();
  const create = vi.fn((_kind: EngineKind, _root: string | null) => Promise.resolve('created-tab'));
  const activate = vi.fn((_chatId: string) => true);
  const reviewInOrigin = vi.fn((_path: string) => Promise.resolve('origin-tab'));
  const tabs = { reviewNavigation: navigation, create, activate, reviewInOrigin };
  const compose = vi.fn<ComposerSink>();
  const handOff = new PromptHandOff(tabs);
  handOff.setSink(compose);
  return { navigation, tabs, compose, handOff };
}

describe('PromptHandOff', () => {
  it('refuses a hand-off while another holds the review lock', async () => {
    const { navigation, tabs, compose, handOff } = setup();
    const release = navigation.tryAcquire();
    expect(release).not.toBeNull();
    await expect(handOff.handOff({ to: { tab: 'main' }, prompt: 'hello' })).resolves.toBe('busy');
    expect(compose).not.toHaveBeenCalled();
    expect(tabs.create).not.toHaveBeenCalled();
    expect(navigation.isPending()).toBe(true);
    release?.();
  });

  it('releases the lock when the hand-off fails', async () => {
    const { navigation, handOff } = setup();
    await expect(
      handOff.handOff({ to: { tab: 'main' }, prompt: () => Promise.reject(new Error('prompt failed')) }),
    ).rejects.toThrow('prompt failed');
    expect(navigation.isPending()).toBe(false);
    expect(navigation.tryAcquire()).not.toBeNull();
  });

  it('holds the lock until the prompt is composed', async () => {
    const { navigation, compose, handOff } = setup();
    let resolvePrompt!: (text: string) => void;
    const pending = handOff.handOff({
      to: { tab: 'main' },
      prompt: () => new Promise<string>((resolve) => { resolvePrompt = resolve; }),
    });
    expect(navigation.isPending()).toBe(true);
    expect(compose).not.toHaveBeenCalled();
    resolvePrompt('built under the lock');
    await expect(pending).resolves.toBe('composed');
    expect(navigation.isPending()).toBe(false);
    expect(compose).toHaveBeenCalledExactlyOnceWith('main', 'built under the lock', { focus: false, append: true });
  });

  it('composes into the tab it resolved, always appending', async () => {
    const { tabs, compose, handOff } = setup();
    await expect(
      handOff.handOff({ to: { show: 'open-tab' }, prompt: 'review this', focus: true }),
    ).resolves.toBe('composed');
    expect(tabs.activate).toHaveBeenCalledExactlyOnceWith('open-tab');
    expect(compose).toHaveBeenCalledExactlyOnceWith('open-tab', 'review this', { focus: true, append: true });
  });

  it('creates a tab from its kind and folder alone', async () => {
    const { tabs, compose, handOff } = setup();
    await expect(
      handOff.handOff({ to: { create: { kind: 'claude-code', root: '/work/alpha' } }, prompt: 'discuss' }),
    ).resolves.toBe('composed');
    expect(tabs.create).toHaveBeenCalledExactlyOnceWith('claude-code', '/work/alpha');
    expect(compose).toHaveBeenCalledExactlyOnceWith('created-tab', 'discuss', { focus: false, append: true });
  });

  it('abandons without composing when the prompt step returns null', async () => {
    const { navigation, compose, handOff } = setup();
    await expect(
      handOff.handOff({ to: { tab: 'main' }, prompt: () => Promise.resolve(null) }),
    ).resolves.toBe('abandoned');
    expect(compose).not.toHaveBeenCalled();
    expect(navigation.isPending()).toBe(false);
  });

  it('abandons without composing when it is no longer wanted', async () => {
    const { compose, handOff } = setup();
    await expect(
      handOff.handOff({ to: { tab: 'main' }, prompt: 'stale', stillWanted: () => false }),
    ).resolves.toBe('abandoned');
    expect(compose).not.toHaveBeenCalled();
  });

  it('refuses a hand-off to a tab that is no longer open', async () => {
    const { navigation, tabs, compose, handOff } = setup();
    tabs.activate.mockReturnValue(false);
    await expect(
      handOff.handOff({ to: { show: 'gone' }, prompt: 'review' }),
    ).rejects.toThrow('that tab is no longer open');
    expect(compose).not.toHaveBeenCalled();
    expect(navigation.isPending()).toBe(false);
  });
});
