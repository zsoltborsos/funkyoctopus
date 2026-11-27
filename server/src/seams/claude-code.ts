import type { MethodRegistry } from '../transport/registry.ts';
import type { ClaudeCodeStatus } from '../claude-code/status.ts';

/**
 * Registers the read-only Claude Code awareness seam: `claude.status` for the
 * status chip and popover (sign-in, quota, running sessions) and
 * `claude.sessions` for a project's recent sessions. Neither starts a model
 * turn, logs in or reads a credential file.
 */
export function registerClaudeCodeSeam(registry: MethodRegistry, claude: ClaudeCodeStatus): void {
  registry.call('claude.status', (params) => claude.status(params.refreshUsage === true));
  registry.call('claude.sessions', (params) => claude.recent(params.root));
}
