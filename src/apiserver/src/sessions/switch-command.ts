import { toUuid } from '@orbit/shared';

/** `/switch` sent to a chat's bot, alone or with the link of the session to switch to. */
export const SWITCH_SESSION = /^\/switch(?:\s+([\s\S]+))?$/i;

/** The session a link of Orbit's opens; null when the words have none. */
export function linkedSession(words: string): string | null {
  const id = /\/sessions\/([0-9A-Za-z-]+)/.exec(words)?.[1];
  if (!id) return null;
  try {
    return toUuid(id);
  } catch {
    return null;
  }
}
