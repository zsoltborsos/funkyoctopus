import { CLAUDE_CODE_PROVIDER, type EngineKind, type ModelOption } from '@shared/transport/protocol.ts';
import type { ModelRef } from '@features/settings/preferences.types.ts';

export interface ChatAgent {
  /** Who answers: what the transcript labels the assistant. */
  name: 'Claude' | 'pi';
  /** The model the label shows; null for pi when no model is picked or configured. */
  model: string | null;
}

/**
 * Who answers chat: the tab's engine, from its slot (decision 16). Only `main`
 * before the slots arrive has no kind yet, and then the pick is all there is to
 * go on. A pick made under the other engine is not this engine's model.
 * Claude Code with nothing picked runs its own default; pi's default model is
 * the sidecar's, which marks it in the list (`isDefault`), so it is unknown
 * (null) until the list has loaded or when pi has none configured.
 */
export function chatAgent(kind: EngineKind | null, models: ModelOption[], chatModel: ModelRef | null): ChatAgent {
  const pickedClaude = chatModel?.provider === CLAUDE_CODE_PROVIDER;
  if ((kind ?? (pickedClaude ? 'claude-code' : 'pi')) === 'claude-code') {
    return { name: 'Claude', model: pickedClaude ? chatModel.id : 'default' };
  }
  const piDefault = models.find((m) => m.isDefault)?.id ?? null;
  return { name: 'pi', model: chatModel && !pickedClaude ? chatModel.id : piDefault };
}
