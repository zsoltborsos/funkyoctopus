import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { PI_BUILTINS } from '../../../src/features/chat/slash-commands.ts';
import type { ChatCommand } from '../../../src/shared/transport/protocol.ts';

export { PI_BUILTINS };

/**
 * What `prompt()` dispatches itself, read from the session as pi's RPC
 * `get_commands` assembles it: extension commands, prompt templates, then
 * skills as `skill:<name>`. A slot without pi-crew has none of crew's: its
 * resource loader dropped them (`crew.ts`). FO's built-ins come first and win
 * a name another source also uses, as pi's TUI built-ins do.
 */
export function piCommands(
  session: Pick<AgentSession, 'extensionRunner' | 'promptTemplates' | 'resourceLoader'>,
): ChatCommand[] {
  const listed: ChatCommand[] = [
    ...session.extensionRunner.getRegisteredCommands().map(
      (command): ChatCommand => ({
        name: command.invocationName,
        description: command.description ?? '',
        source: 'extension',
        kind: 'text',
      }),
    ),
    ...session.promptTemplates.map(
      (template): ChatCommand => ({
        name: template.name,
        description: template.description,
        ...(template.argumentHint ? { argumentHint: template.argumentHint } : {}),
        source: 'template',
        kind: 'text',
      }),
    ),
    ...session.resourceLoader.getSkills().skills.map(
      (skill): ChatCommand => ({
        name: `skill:${skill.name}`,
        description: skill.description,
        source: 'skill',
        kind: 'text',
      }),
    ),
  ];
  const seen = new Set(PI_BUILTINS.flatMap((command) => [command.name, ...(command.aliases ?? [])]));
  const commands = [...PI_BUILTINS];
  for (const command of listed) {
    if (seen.has(command.name)) continue;
    seen.add(command.name);
    commands.push(command);
  }
  return commands;
}
