import { token } from '@core/container/container.ts';
import type { EngineKind } from '@shared/transport/protocol.ts';
import type { ChatSessions } from './chat-sessions.service.ts';

/** Where a prepared prompt lands. */
export type HandOffTarget =
  | { tab: string } // an open tab, composed into where it is, not shown (take it)
  | { show: string } // activate an open tab first; throws when it is gone
  | { create: { kind: EngineKind; root: string | null } } // a new tab, shown (decision 16: kind and root only)
  | { origin: string }; // reviewInOrigin(path): the holder, or a new tab of its engine

export interface HandOffRequest {
  to: HandOffTarget;
  /** The text, or a step that builds it under the lock. null means nothing to hand off. */
  prompt: string | (() => Promise<string | null>);
  focus?: boolean;
  /** Runs once the lock is taken, before the prompt step: the hand-off is admitted. */
  onAdmitted?: () => void;
  /** Checked after the tab is resolved and before composing; false abandons (AwaitingRow's ticket). */
  stillWanted?: () => boolean;
}

export type HandOffOutcome = 'composed' | 'abandoned' | 'busy';
export type ComposerSink = (chatId: string, text: string, options: { focus: boolean; append: true }) => void;

/**
 * One policy for handing a prepared prompt into a chat tab: it holds the
 * window's review-navigation lock for the whole hand-off, resolves the
 * destination tab, and always appends to an unsent draft. A busy lock refuses
 * silently, as the review and discuss buttons already show.
 */
export class PromptHandOff {
  private sink: ComposerSink | null = null;

  constructor(
    private readonly tabs: Pick<
      ChatSessions,
      'reviewNavigation' | 'activate' | 'create' | 'reviewInOrigin'
    >,
  ) {}

  /** The shell's composer, registered by HandOffSink. Returns the unregister. */
  setSink(sink: ComposerSink): () => void {
    this.sink = sink;
    return () => {
      if (this.sink === sink) this.sink = null;
    };
  }

  /** Whether another hand-off holds the review lock right now. */
  busy(): boolean {
    return this.tabs.reviewNavigation.isPending();
  }

  // The lock is taken before the first await, so two clicks in one batch
  // produce exactly one hand-off; the second resolves 'busy' with no effect.
  handOff = async (request: HandOffRequest): Promise<HandOffOutcome> => {
    const release = this.tabs.reviewNavigation.tryAcquire();
    if (!release) return 'busy';
    try {
      const sink = this.sink;
      if (!sink) throw new Error('no composer is registered for prompt hand-offs');
      request.onAdmitted?.();
      const prompt = typeof request.prompt === 'string' ? request.prompt : await request.prompt();
      if (prompt === null) return 'abandoned';
      const chatId = await this.resolve(request.to);
      if (request.stillWanted && !request.stillWanted()) return 'abandoned';
      sink(chatId, prompt, { focus: request.focus ?? false, append: true });
      return 'composed';
    } finally {
      release();
    }
  };

  private async resolve(to: HandOffTarget): Promise<string> {
    if ('tab' in to) return to.tab;
    if ('show' in to) {
      if (!this.tabs.activate(to.show)) throw new Error('that tab is no longer open');
      return to.show;
    }
    if ('create' in to) return this.tabs.create(to.create.kind, to.create.root);
    return this.tabs.reviewInOrigin(to.origin);
  }
}

export const PROMPT_HAND_OFF = token<PromptHandOff>('PromptHandOff');
