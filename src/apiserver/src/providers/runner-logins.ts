import { BadRequestException } from '@nestjs/common';
import {
  ACCOUNT_DIR_VAR,
  ACCOUNT_ENGINES,
  AgentProvider,
  ENGINE_CLI_NAMES,
  isAccountEngine,
  isOpenCodeFreeModelId,
  NO_LOGIN_HERE_KEYS,
  NO_TEAM_KEY,
  NO_TEAM_KEY_KEY,
  noLoginHereOf,
  noLoginHereText,
  noTeamKeyOf,
  noTeamKeyText,
  type NoLoginWhy,
  openCodeKeyOf,
  type PlanUsageSnapshot,
  type RunnerEngineAccount,
  type RunnerEngineHealth,
} from '@orbit/shared';
import type { Prisma } from '@prisma/client';
import { withErrorKey } from '../common/human-error';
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
  ownerId: true,
  owner: { select: { name: true } },
  managedRunner: { select: { teamShared: true } },
  logins: { select: { engine: true, slot: true, userId: true } },
} as const satisfies Prisma.RunnerSelect;

/** The work a runner is read for: the account it is of, and who asked for it. */
export interface LoginWork {
  ownerId: string;
  requestedById: string | null;
}

type LoginRecords = {
  ownerId: string;
  owner?: { name?: string | null } | null;
  managedRunner?: { teamShared?: boolean } | null;
  logins: Array<{ engine: string; slot: string; userId: string | null }>;
};
type RunnerWithLogins = Pick<AccountRunner, 'engines' | 'defaultRemoved'> & { planUsage?: unknown; accountPauses?: unknown } & LoginRecords;
type LoginView = Pick<AccountRunner, 'noLoginFor'>;

/** Whether a login is this person's: never on the Team Cloud Machine, any on a runner of their own, and on a team's the one they signed in. */
export function isTheirLogin(runner: LoginRecords, person: string | null, engine: string, slot: string): boolean {
  if (runner.managedRunner?.teamShared) return false;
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
  const teamShared = runner.managedRunner?.teamShared === true;
  if (!teamShared && runner.ownerId === person) return everyLogin(runner);
  const theirs = (engine: string, slot: string) => !teamShared && isTheirLogin(runner, person, engine, slot);
  // Somebody else's own runner, open to the team: what is set up on that machine is that person's too.
  // The Team Cloud Machine also uses only the team's keys, never any member login or machine-local setup.
  const membersOwn = !teamShared && runner.ownerId !== work.ownerId;
  const hideMachineSetup = membersOwn || teamShared;
  const signedIn = new Set<string>();
  const engines = sanitizeRunnerEngines(runner.engines)?.map((entry): RunnerEngineHealth => {
    const { engine } = entry;
    if (!isLoginEngine(engine)) return hideMachineSetup && SET_UP_ON_THE_MACHINE.includes(engine) ? { ...entry, auth: 'no' } : entry;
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
  const without = [...LOGIN_ENGINES, ...(hideMachineSetup ? SET_UP_ON_THE_MACHINE : [])].filter((engine) => !signedIn.has(engine));
  const teamName = runner.owner?.name?.trim() || 'your team';
  const messageFor = (engine: string) =>
    teamShared ? noTeamKeyText(teamName, ENGINE_CLI_NAMES[engine as AgentProvider] ?? engine) : noLoginMessage(engine, why);
  return {
    ...runner, engines, defaultRemoved: [...ACCOUNT_ENGINES], ...(runner.planUsage ? { planUsage: Object.fromEntries(usage) } : {}),
    ...(runner.accountPauses ? { accountPauses: Object.fromEntries(pauses) } : {}),
    noLoginFor: Object.fromEntries(without.map((engine) => [engine, messageFor(engine)])),
  };
}

/** The same engines for somebody else to read: whether each is signed in for this work, and nothing of whose account it is. */
export function withoutAccounts(engines: RunnerEngineHealth[] | null): RunnerEngineHealth[] | null {
  return engines && engines.map(({ accounts: _accounts, planUsage: _planUsage, removedDefault: _removedDefault, ...entry }) => entry);
}

/**
 * What a claim and a reclaim say of it: nothing where every login is the requester's, the payload runners have always had,
 * and `noMachineLogin` anywhere else, so that the runner uses the machine's own login for nothing of the session: neither
 * for what it writes itself, the message of a commit or the summary of an earlier conversation, nor in an engine it starts
 * beside that login. On a member's own runner, `noMachineSetup` too: what OpenCode is set up with there is that person's.
 */
export function machineLoginClaimFields(runner: LoginView | null | undefined): { noMachineLogin?: true; noMachineSetup?: true } {
  if (!runner?.noLoginFor) return {};
  return { noMachineLogin: true, ...(runner.noLoginFor[AgentProvider.OPENCODE] ? { noMachineSetup: true as const } : {}) };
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

/** The variables that name where an engine looks for a login: the folder it keeps its own in, or a place beside that. */
const LOGIN_FOLDERS: readonly string[] = [...Object.values(ACCOUNT_DIR_VAR), 'GROK_HOME', 'GROK_AUTH_PATH', 'ANTHROPIC_CONFIG_DIR'];

/** `env` without the folders it names, where not every login is the requester's: each may hold another member's. */
export function withoutLoginFolders<E extends Record<string, string> | null | undefined>(env: E, runner: LoginView | null | undefined): E {
  if (!env || !runner?.noLoginFor) return env;
  return Object.fromEntries(Object.entries(env).filter(([name]) => !LOGIN_FOLDERS.includes(name))) as E;
}

/** What has Claude Code run on a cloud's models, with that cloud's credentials. */
const CLAUDE_CLOUDS: readonly string[] = [
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
];

/** What an engine takes out of the environment the machine's runner was started with, ahead of the login or key it is handed or
 *  beside it: a key or token, a header that carries one, the file or the command of a sign-in, a switch to another provider.
 *  Cursor CLI is absent: it is started with nothing of that environment. */
const MACHINE_CREDENTIALS: Readonly<Record<string, readonly string[]>> = {
  claude: [
    'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS',
    'ANTHROPIC_PROFILE', 'ANTHROPIC_FEDERATION_RULE_ID', ...CLAUDE_CLOUDS,
  ],
  codex: ['CODEX_ACCESS_TOKEN'],
  // The rest the runner keeps from it beside a Google sign-in, and a key outranks it.
  antigravity: ['AGY_ADC_AUTH', 'AGY_LLM_GATEWAY_URL'],
  kimi: ['KIMI_MODEL_NAME', 'KIMI_MODEL_API_KEY', 'KIMI_CODE_CUSTOM_HEADERS'],
  grok: [
    'XAI_API_KEY', 'GROK_CODE_XAI_API_KEY',
    'GROK_AUTH_PATH', 'GROK_AUTH_PROVIDER_COMMAND', 'GROK_AUTH_PROVIDER_ACCESS_TOKEN', 'GROK_DEPLOYMENT_KEY',
  ],
  opencode: ['OPENCODE_API_KEY'],
};

/**
 * The env `engine` starts on where not every login is the requester's: without the folders it names, and with an empty value
 * for each credential the machine's own environment may hold. The runner lays the env over its own, so an empty value hides
 * the machine's, and each of these engines takes it for none.
 */
export function withoutOthersCredentials(
  env: Record<string, string> | null, engine: string | null | undefined, runner: LoginView | null | undefined,
): Record<string, string> | null {
  // What a team's own runner has OpenCode set up with is the machine's, and so the team's.
  const hidden = engine === AgentProvider.OPENCODE && !runner?.noLoginFor?.[engine] ? [] : MACHINE_CREDENTIALS[engine ?? ''] ?? [];
  if (!runner?.noLoginFor || hidden.length === 0) return withoutLoginFolders(env, runner);
  return { ...Object.fromEntries(hidden.map((name) => [name, ''])), ...withoutLoginFolders(env, runner) };
}

/**
 * `env` for an engine that runs on a key where not every login is the requester's. Claude Code does so in the machine's own
 * folder, and is told there that whoever starts it chose its provider. It then uses nothing of a login stored in that folder,
 * which it otherwise sends as it starts and refreshes when it has expired, and goes by no endpoint, key or key helper of a
 * settings file, which otherwise outrank the key it is handed. A session on a login is never told so: it would not find it.
 * On a cloud's models Claude Code reports nothing to Anthropic, but does once it is told so, and is therefore told not to.
 */
export function onKeyBesideOthers<E extends Record<string, string> | null>(
  env: E, engine: string | null | undefined, runner: LoginView | null | undefined,
): E | Record<string, string> {
  if (engine !== AgentProvider.CLAUDE || !runner?.noLoginFor) return env;
  const onCloud = CLAUDE_CLOUDS.some((name) => env?.[name]?.trim());
  return { ...(onCloud ? { DISABLE_TELEMETRY: '1' } : {}), ...env, CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1' };
}

/**
 * `env` for an engine that runs on the requester's own login, kept in `dir`, where not every login is theirs. Claude Code looks
 * for an Anthropic profile in a folder of the machine's as well, and runs on the one it finds there once the login no longer
 * works, or even ahead of it. It is told to look in `dir`, which has none.
 */
export function onLoginBesideOthers(
  env: Record<string, string>, engine: string, dir: string, runner: LoginView | null | undefined,
): Record<string, string> {
  return engine === AgentProvider.CLAUDE && runner?.noLoginFor ? { ...env, ANTHROPIC_CONFIG_DIR: dir } : env;
}

export const NO_LOGIN_HERE = 'NO_LOGIN_HERE';
export { NO_TEAM_KEY };

/** Dispatch's refusal, which puts a session back to wait (custom-provider.ts credentialHoldMessage). */
export function noLoginRefusal(message: string): BadRequestException {
  const teamKey = noTeamKeyOf(message);
  if (teamKey) {
    return new BadRequestException(withErrorKey({ code: NO_TEAM_KEY, message }, NO_TEAM_KEY_KEY, teamKey));
  }
  const named = noLoginHereOf(message);
  const body = { code: NO_LOGIN_HERE, message };
  return new BadRequestException(named ? withErrorKey(body, NO_LOGIN_HERE_KEYS[named.why], { engine: named.engine }) : body);
}

/**
 * The pattern every such sentence matches (queue/hold-notice.ts, SQL LIKE), the ones already stored included. The
 * sentences are the English catalogue's (shared noLoginHere.ts): changing their opening there needs the old one matched here too.
 */
export const NO_LOGIN_HERE_ERROR_LIKE =
  'Not signed in to % on this runner. A session runs only on a login of the member who asked for it, %';

/** The pattern every Team Cloud Machine no-team-key wait sentence matches (queue/hold-notice.ts, SQL LIKE). */
export const NO_TEAM_KEY_ERROR_LIKE =
  "Team Cloud Machine uses only the team's keys, and % has none for %.";

const noLoginMessage = (engine: string, why: NoLoginWhy): string =>
  noLoginHereText(ENGINE_CLI_NAMES[engine as AgentProvider] ?? engine, why);
