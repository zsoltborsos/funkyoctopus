import { useEffect } from 'react';
import { useService } from '@core/container/useService.ts';
import { useShell } from '@core/shell/useShell.ts';
import { PROMPT_HAND_OFF } from './prompt-hand-off.service.ts';

/** Registers the shell's composer as the prompt hand-off sink; renders nothing. */
export function HandOffSink() {
  const handOff = useService(PROMPT_HAND_OFF);
  const { composeInChat } = useShell();
  useEffect(
    () => handOff.setSink((chatId, text, { focus }) => composeInChat(text, chatId, { focus, append: true })),
    [handOff, composeInChat],
  );
  return null;
}
