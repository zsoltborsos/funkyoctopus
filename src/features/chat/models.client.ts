import { token } from '@core/container/container.ts';
import type { TransportClient } from '@core/transport/transport-client.ts';
import { CLAUDE_CODE_PROVIDER, type EngineKind, type ModelOption } from '@shared/transport/protocol.ts';

/**
 * Browser face of the models seam. Fetches the models the sidecar can actually
 * reach (pi's authed runtime), so the composer's picker only offers callable
 * options. Read-only — model selection is applied per message via chat.send.
 */
export class ModelsClient {
  /** The sidecar's one list, read once and shared by every tab. */
  private all: Promise<ModelOption[]> | null = null;

  constructor(private readonly transport: Pick<TransportClient, 'call'>) {}

  /**
   * The models a tab of `kind` can run (every model while `main`'s kind is not
   * known yet). The sidecar lists every engine's, each tagged by provider; a
   * chat runs on one engine, so the picker offers only that engine's (Claude
   * Code's are `claude-code`, everything else is pi's). `fresh` reads the list
   * again, for every tab after it.
   */
  list(kind: EngineKind | null, { fresh = false }: { fresh?: boolean } = {}): Promise<ModelOption[]> {
    if (fresh || !this.all) {
      const read = this.transport.call('models.list');
      this.all = read;
      // A failed read is not kept: the next one asks again.
      void read.catch(() => {
        if (this.all === read) this.all = null;
      });
    }
    return this.all.then((models) =>
      kind === null
        ? models
        : models.filter((model) => (model.provider === CLAUDE_CODE_PROVIDER) === (kind === 'claude-code')),
    );
  }
}

export const MODELS = token<ModelsClient>('ModelsClient');

/** Stable key for a model across favourites/selection. `::` can't occur in a
 *  provider name and doesn't appear in pi model ids. */
export const modelKey = (provider: string, id: string): string => `${provider}::${id}`;
