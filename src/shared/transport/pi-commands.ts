import type { ChatCommand } from './protocol.ts';

/**
 * FunkyOctopus's own commands for a pi slot. pi's `/compact`, `/name` and the
 * rest are its TUI's (they would reach the model as plain text through
 * `prompt()`), so these two are typed seam calls instead: `chat.compact` runs
 * `session.compact`, `chat.rename` runs `setSessionName`. pi's other TUI
 * built-ins are not offered: FO has its own controls for new, open, model and
 * thinking, and the rest have no meaning here.
 */
export const PI_BUILTINS: readonly ChatCommand[] = [
  {
    name: 'compact',
    description: 'Summarise the conversation so far to free context',
    argumentHint: '[instructions]',
    source: 'builtin',
    kind: 'action',
  },
  {
    name: 'rename',
    description: 'Name this conversation',
    argumentHint: '<name>',
    aliases: ['name'],
    source: 'builtin',
    kind: 'action',
  },
];
