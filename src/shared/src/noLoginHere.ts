import { t as englishT } from './i18n/generated/en.js';
import type { createTranslator, MessageKey } from './i18n/generated/keys.js';

/**
 * Why a team's run waits: the one who asked for it is not signed in there (docs/team-design.md §6.2). The server stores
 * and sends these sentences in English, the catalogue's own, and matches the stored ones (queue/hold-notice.ts); a client
 * reads what each names back out of it and says it in the reader's language.
 */

type TranslateFn = ReturnType<typeof createTranslator>['t'];

export type NoLoginWhy = 'NOT_THEIRS' | 'NOBODY_ASKED' | 'MEMBERS_OWN';

export const NO_LOGIN_HERE_KEYS = {
  NOT_THEIRS: 'sessions.noLoginHereNotTheirs',
  NOBODY_ASKED: 'sessions.noLoginHereNobodyAsked',
  MEMBERS_OWN: 'sessions.noLoginHereMembersOwn',
} as const satisfies Record<NoLoginWhy, MessageKey>;

/** What a session with no login of its requester's waits with, in `session.error`. `engine` is its CLI's name. */
export const noLoginHereText = (engine: string, why: NoLoginWhy, t: TranslateFn = englishT): string =>
  t(NO_LOGIN_HERE_KEYS[why], { engine });

/** What such a stored sentence names; null for any other error. */
export function noLoginHereOf(error: string | null | undefined): { engine: string; why: NoLoginWhy } | null {
  for (const why of Object.keys(NO_LOGIN_HERE_KEYS) as NoLoginWhy[]) {
    const [before, after] = noLoginHereText('\0', why).split('\0');
    if (error && error.length > before.length + after.length && error.startsWith(before) && error.endsWith(after)) {
      return { engine: error.slice(before.length, -after.length), why };
    }
  }
  return null;
}

/** Why the router left a provider out for work whose requester is not signed in to `engine` there. */
export const askerNotSignedInText = (engine: string, where: string, t: TranslateFn = englishT): string =>
  t('sessions.subagentRemovedNotSignedIn', { engine, where });

/** The router's reason in the reader's language where it is that one, else as the server wrote it. */
export function routeReasonText(reason: string, t: TranslateFn): string {
  const [before, between] = askerNotSignedInText('\0', '\0').split('\0');
  // An engine is one word (`claude`), so the first `between` ends it, whatever the machine is called.
  const at = reason.startsWith(before) ? reason.indexOf(between, before.length) : -1;
  return at > before.length
    ? askerNotSignedInText(reason.slice(before.length, at), reason.slice(at + between.length), t)
    : reason;
}

/**
 * Why a held task waits: its engine is signed out on the machine or, in a team, the one who asked for the task
 * (`askedBy`, whose `name` is null where the task keeps nobody) is not signed in to it there.
 */
export function signInHoldText(
  hold: { engineLabel: string; runnerName: string; askedBy?: { name: string | null } }, t: TranslateFn = englishT,
): string {
  const where = { engine: hold.engineLabel, runner: hold.runnerName };
  if (!hold.askedBy) return t('projects.taskSignedOut', where);
  return hold.askedBy.name
    ? t('projects.taskNotSignedIn', { name: hold.askedBy.name, ...where })
    : t('projects.taskNotSignedInAsker', where);
}
