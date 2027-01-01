import {
  MANAGED_RUNNER_SEATS_TAKEN, noLoginHereOf, noLoginHereText, t as englishT, type createTranslator, type ManagedRunnerStatus,
} from '@orbit/shared';
import { roleAtLeast, useTeam } from './accounts';
import { isMe } from './teamAccount';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** Whose a team's Cloud Machine is, and whose the sign-ins on a team's runner are (docs/team-design.md §6.1, §6.2). */

export interface TeamPerson {
  id: string;
  name: string;
}

/** `assignedTo` is on a team's Cloud Machine alone: the member it is assigned to, or null while it is nobody's. */
export interface WhoseMachine {
  assignedTo?: TeamPerson | null;
  teamShared?: boolean;
  canEnsureOwnMachine?: boolean;
}

/** Whether a Cloud Machine is the reader's own: a personal account's always is, a team's only where it is assigned to them. */
export const isMyMachine = (runner: WhoseMachine): boolean => !runner.teamShared && (runner.assignedTo === undefined || isMe(runner.assignedTo?.id));

/** Whose a team's Cloud Machine is, in a list or on its page; null for any other runner. */
export const machineHolder = (runner: WhoseMachine, t: TranslateFn = englishT): string | null =>
  runner.teamShared ? t('settings.sharedByTeam') : runner.assignedTo === undefined ? null : runner.assignedTo ? runner.assignedTo.name : 'Nobody yet';

/** Whether the reader changes this account's machines: everybody in their own, a team's owners and admins. */
export function useManagesMachines(): boolean {
  const team = useTeam();
  return !team || roleAtLeast(team.role, 'ADMIN');
}

/** Why a member of a team gets no Cloud Machine made, in the server's words, once every seat has one. */
export const seatsTaken = (status: ManagedRunnerStatus | null | undefined): string | null =>
  status?.reason?.code === MANAGED_RUNNER_SEATS_TAKEN ? status.reason.message : null;

export const TEAM_SIGN_INS_NOTE = 'Your sign-ins here are used only for sessions you ask for.';

export const teamRemoveDetail = (machine: string): string =>
  `Its sign-in is deleted from ${machine}. Your sessions that need it wait until you sign in again.`;

/** The sentence a session waits with that has no login of its requester's (apiserver providers/runner-logins.ts). */
const NO_LOGIN_HERE = /^Not signed in to .+ on this runner\. A session runs only on a login of the member who asked for it, /;

/** Whether `error` holds a session for want of its requester's login, what to say of it, and whether their signing in there ends it. */
export function noLoginHold(error: string, t: TranslateFn = englishT): { signInHelps: boolean; text: string } | null {
  if (!NO_LOGIN_HERE.test(error)) return null;
  const named = noLoginHereOf(error);
  // A sentence this build does not know is said as the server wrote it.
  return {
    signInHelps: named?.why === 'NOT_THEIRS' || error.includes("once they sign in on the runner's page"),
    text: named ? noLoginHereText(named.engine, named.why, t) : error,
  };
}
