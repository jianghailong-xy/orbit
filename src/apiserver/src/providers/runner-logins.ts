import { BadRequestException } from '@nestjs/common';
import {
  ACCOUNT_DIR_VAR,
  ACCOUNT_ENGINES,
  AgentProvider,
  ENGINE_CLI_NAMES,
  isAccountEngine,
  isOpenCodeFreeModelId,
  openCodeKeyOf,
  type PlanUsageSnapshot,
  type RunnerEngineAccount,
  type RunnerEngineHealth,
} from '@orbit/shared';
import type { Prisma } from '@prisma/client';
import { isLoginEngine, LOGIN_ENGINES, sanitizeRunnerEngines } from '../common/runner-engines';
import { DEFAULT_ACCOUNT, envOutranksLogin, type AccountRunner } from './account';

/**
 * Whose login a session runs on (docs/team-design.md §6.2): one of the member who asked for it, never another's.
 *
 * On a person's own runner every login is theirs. On a team's runner a login is the member's who signed it in from Orbit,
 * which `RunnerLogin` records. Any other there, a Default somebody signed in from a terminal included, is nobody's and
 * runs nothing. A member who opens their own runner to the team lends the machine, not their logins.
 *
 * So wherever a runner is read to pick or judge an account, it is read for the work in question (`loginsFor`). Everything
 * past that works as it always has, on a runner that lists only the requester's accounts, with Default left out the way a
 * removed one is. An engine none of theirs signs in is in `noLoginFor`, and a session on it waits (`noLoginHere`): a
 * queued one with the sentence (queue.service.ts pausedPendingSessions), and `resolveProviderExec` refuses to build one.
 */

/** What a runner is read with for `loginsFor`, beside the columns of AccountRunner. */
export const RUNNER_LOGINS = {
  ownerId: true, logins: { select: { engine: true, slot: true, userId: true } },
} as const satisfies Prisma.RunnerSelect;

/** The work a runner is read for: the account it is of, and who asked for it. */
export interface LoginWork {
  ownerId: string;
  requestedById: string | null;
}

type LoginRecords = Prisma.RunnerGetPayload<{ select: typeof RUNNER_LOGINS }>;
type RunnerWithLogins = Pick<AccountRunner, 'engines' | 'defaultRemoved'> & { planUsage?: unknown; accountPauses?: unknown } & LoginRecords;
type LoginView = Pick<AccountRunner, 'noLoginFor'>;

/** Whether a login is this person's: any on a runner of their own, and on a team's the one they signed in. */
export function isTheirLogin(runner: LoginRecords, person: string | null, engine: string, slot: string): boolean {
  return runner.ownerId === person
    || (person !== null && runner.logins.some((login) => login.userId === person && login.engine === engine && login.slot === slot));
}

/** The engines signed in on the machine itself, where Orbit neither starts nor tells apart a login. */
const SET_UP_ON_THE_MACHINE: readonly string[] = [AgentProvider.OPENCODE, AgentProvider.PI];

/** Default on a runner others use too: nobody's. Listed, so that it is left out where a removed one is (usedRunnerEngines). */
const NOBODYS: RunnerEngineAccount = { id: DEFAULT_ACCOUNT, home: '/', auth: 'no' };

/** Their accounts' quota out of an engine's: what is not under one of their accounts is Default's or another member's. */
function theirUsage(snapshot: PlanUsageSnapshot, own: readonly RunnerEngineAccount[]): PlanUsageSnapshot {
  const reported = Object.entries(snapshot.accounts ?? {}).filter(([slot]) => own.some(({ id }) => id === slot));
  return { ...(snapshot.provider ? { provider: snapshot.provider } : {}), accounts: Object.fromEntries(reported) };
}

/** The runner as this work may use it: with the logins of the one who asked for it, their quota and what they paused. */
export function loginsFor<R extends RunnerWithLogins>(runner: R, work: LoginWork): R & LoginView {
  const person = work.requestedById;
  if (runner.ownerId === person) return everyLogin(runner);
  const theirs = (engine: string, slot: string) => isTheirLogin(runner, person, engine, slot);
  // Somebody else's own runner, open to the team: what is set up on that machine is that person's too.
  const membersOwn = runner.ownerId !== work.ownerId;
  const signedIn = new Set<string>();
  const engines = sanitizeRunnerEngines(runner.engines)?.map((entry): RunnerEngineHealth => {
    const { engine } = entry;
    if (!isLoginEngine(engine)) return membersOwn && SET_UP_ON_THE_MACHINE.includes(engine) ? { ...entry, auth: 'no' } : entry;
    const own = isAccountEngine(engine)
      ? entry.accounts?.filter(({ id }) => id !== DEFAULT_ACCOUNT && theirs(engine, id)) ?? []
      // Grok's CLI keeps the one login of the machine.
      : theirs(engine, DEFAULT_ACCOUNT) ? [{ ...NOBODYS, auth: entry.auth }] : [];
    if (own.some(({ auth }) => auth !== 'no')) signedIn.add(engine);
    if (own.length === 0) {
      const { accounts: _accounts, authSource: _authSource, kimiRegion: _kimiRegion, planUsage: _planUsage, ...machine } = entry;
      return { ...machine, auth: 'no' };
    }
    if (!isAccountEngine(engine)) return entry;
    return { ...entry, accounts: [NOBODYS, ...own], ...(entry.planUsage ? { planUsage: theirUsage(entry.planUsage, own) } : {}) };
  }) ?? null;
  const usage = Object.entries((runner.planUsage ?? {}) as Record<string, PlanUsageSnapshot>).flatMap(([engine, snapshot]) => {
    const own = engines?.find((entry) => entry.engine === engine)?.accounts;
    return own ? [[engine, theirUsage(snapshot, own)]] : [];
  });
  const pauses = Object.entries((runner.accountPauses ?? {}) as Record<string, Record<string, unknown>>)
    .map(([engine, slots]) => [engine, Object.fromEntries(Object.entries(slots).filter(([slot]) => theirs(engine, slot)))]);
  const why = membersOwn ? 'MEMBERS_OWN' : person === null ? 'NOBODY_ASKED' : 'NOT_THEIRS';
  const without = [...LOGIN_ENGINES, ...(membersOwn ? SET_UP_ON_THE_MACHINE : [])].filter((engine) => !signedIn.has(engine));
  return {
    ...runner, engines, defaultRemoved: [...ACCOUNT_ENGINES], ...(runner.planUsage ? { planUsage: Object.fromEntries(usage) } : {}),
    ...(runner.accountPauses ? { accountPauses: Object.fromEntries(pauses) } : {}),
    noLoginFor: Object.fromEntries(without.map((engine) => [engine, noLoginMessage(engine, why)])),
  };
}

/** The same engines for somebody else to read: whether each is signed in for this work, and nothing of whose account it is. */
export function withoutAccounts(engines: RunnerEngineHealth[] | null): RunnerEngineHealth[] | null {
  return engines && engines.map(({ accounts: _accounts, planUsage: _planUsage, removedDefault: _removedDefault, ...entry }) => entry);
}

/**
 * What a claim and a reclaim say of it: nothing where every login is the requester's, the payload runners have always had,
 * and `noMachineLogin` anywhere else, so that the runner asks no model on the machine's own login for the session either:
 * not for the message of a commit, nor to summarize an earlier conversation.
 */
export function machineLoginClaimFields(runner: LoginView | null | undefined): { noMachineLogin?: true } {
  return runner?.noLoginFor ? { noMachineLogin: true } : {};
}

/** The runner with every login on it, for what is asked of the machine and not for anybody's work. */
export function everyLogin<R>(runner: R): R & LoginView {
  return { ...runner, noLoginFor: null };
}

/**
 * Why a session on `engine`'s own sign-in has nothing to run on there, in the words it waits with, or null when it has:
 * a login of its requester's, a credential its env brings, or a model of OpenCode's that needs none.
 */
export function noLoginHere(
  engine: string | null | undefined, runner: LoginView | null | undefined, run: { env: unknown; model?: string | null },
): string | null {
  const refusal = engine ? runner?.noLoginFor?.[engine] : undefined;
  if (!refusal || envOutranksLogin(engine, run.env)) return null;
  if (engine === AgentProvider.OPENCODE && (openCodeKeyOf(run.model) || isOpenCodeFreeModelId(run.model))) return null;
  return refusal;
}

/** The variables that name the folder an engine keeps its login in. */
const LOGIN_FOLDERS: readonly string[] = [...Object.values(ACCOUNT_DIR_VAR), 'GROK_HOME'];

/** `env` without the folders it names, where not every login is the requester's: each may hold another member's. */
export function withoutLoginFolders<E extends Record<string, string> | null | undefined>(env: E, runner: LoginView | null | undefined): E {
  if (!env || !runner?.noLoginFor) return env;
  return Object.fromEntries(Object.entries(env).filter(([name]) => !LOGIN_FOLDERS.includes(name))) as E;
}

export const NO_LOGIN_HERE = 'NO_LOGIN_HERE';

/** Dispatch's refusal, which puts a session back to wait (custom-provider.ts credentialHoldMessage). */
export function noLoginRefusal(message: string): BadRequestException {
  return new BadRequestException({ code: NO_LOGIN_HERE, message });
}

const RULE = 'on this runner. A session runs only on a login of the member who asked for it';

/** The pattern every such sentence matches (queue/hold-notice.ts, SQL LIKE). */
export const NO_LOGIN_HERE_ERROR_LIKE = `Not signed in to % ${RULE}, %`;

function noLoginMessage(engine: string, why: 'NOT_THEIRS' | 'NOBODY_ASKED' | 'MEMBERS_OWN'): string {
  const rest = {
    NOT_THEIRS: "never on another member's. It starts once they sign in on the runner's page, or with one of the team's keys.",
    NOBODY_ASKED: "and nobody asked for this one. It starts with one of the team's keys.",
    MEMBERS_OWN: "and this runner is another member's own. It starts with one of the team's keys, or on another machine.",
  }[why];
  return `Not signed in to ${ENGINE_CLI_NAMES[engine as AgentProvider] ?? engine} ${RULE}, ${rest}`;
}
