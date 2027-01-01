import { ConflictException, ForbiddenException, type Logger, NotFoundException } from '@nestjs/common';
import { type AccountRemoveCommand, ENGINE_CLI_NAMES, isAccountEngine, type LoginEngine, type RunnerMemberLogin } from '@orbit/shared';
import { Prisma } from '@prisma/client';
import { adminsOf } from '../auth/work-decisions';
import { sanitizeRunnerEngines } from '../common/runner-engines';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import type { PrismaService } from '../prisma/prisma.service';
import { DEFAULT_ACCOUNT } from '../providers/account';

/**
 * Who changes a login on a team's runner (docs/team-design.md §6.2). Which one a session runs on is
 * providers/runner-logins.ts.
 *
 * A member signs in for themselves, to an account of their own on the runner. What they signed in is theirs to rename and
 * pause, and to sign out whatever their role is by then, and nobody else's, an admin included. It goes when they leave the
 * team: from then on it is nobody's, and its runner is told to sign it out (`nextOwedSignOut`). A login no member signed
 * in, made in a terminal on the machine, is an admin's to take away.
 *
 * On a person's own runner every login is theirs and none of this applies.
 */

type Tx = Prisma.TransactionClient;

/** What a runner is read with to say whose a login on it is. */
export const WHOSE_LOGINS = {
  owner: { select: { kind: true } },
  managedRunner: { select: { teamShared: true } },
  logins: { select: { engine: true, slot: true, userId: true, signedInAt: true } },
} as const satisfies Prisma.RunnerInclude;

type RunnerLogins = Prisma.RunnerGetPayload<{ select: typeof WHOSE_LOGINS }>;

export const isTeams = (runner: Pick<RunnerLogins, 'owner'>): boolean => runner.owner?.kind === 'TEAM';

export const LOGIN_NOT_YOURS = 'LOGIN_NOT_YOURS';
export const LOGIN_TAKEN = 'LOGIN_TAKEN';

/** The same whether there is such a login or not: whose is on a runner is an admin's to see. */
const notYours = () => new ForbiddenException({
  code: LOGIN_NOT_YOURS,
  message: 'Only the member who signed in can change this login. It is signed out when they leave the team.',
});

/** Refuses a change to an account on a team's runner that is not this person's to make. */
export async function assertTheirLogin(
  db: Pick<Tx, 'runner' | 'accountMember'>, ownerId: string, runnerId: string, actorId: string, engine: string, slot: string,
): Promise<void> {
  const runner = await db.runner.findFirst({ where: { id: runnerId, ownerId }, select: WHOSE_LOGINS });
  if (!runner) throw new NotFoundException('runner not found');
  if (!isTeams(runner)) return;
  const login = runner.logins.find((row) => row.engine === engine && row.slot === slot);
  if (login?.userId === actorId) return;
  if (!login?.userId && (await adminsOf(db, ownerId)).includes(actorId)) return;
  throw notYours();
}

/** How long after a sign-in the runner's next reports may still say the engine is signed out. */
const REPORTED_WITHIN_MS = 15 * 60_000;

/**
 * The account a member's sign-in on a team's runner goes to: one of theirs, or a new one, and never Default, which runs
 * nobody's work there. Where they name none it is the one they have, a signed-out one first, or else a new one with their
 * name. Grok keeps one login on a machine, so there it is one member's, and only while nobody is signed in to it.
 */
export async function teamSignIn(
  db: Pick<Tx, 'user'>, runner: RunnerLogins & { engines: unknown }, actorId: string, engine: LoginEngine,
  asked: { account?: string; accountName?: string },
): Promise<{ account?: string; accountName?: string }> {
  const logins = runner.logins.filter((login) => login.engine === engine);
  const entry = sanitizeRunnerEngines(runner.engines)?.find((reported) => reported.engine === engine);
  const theirs = (slot: string) => logins.some((login) => login.slot === slot && login.userId === actorId);
  if (!isAccountEngine(engine)) {
    // One started and never finished holds nothing.
    const held = logins.length === 0 ? entry?.auth === 'yes'
      : entry?.auth !== 'no' || logins.some(({ signedInAt }) => Date.now() - signedInAt.getTime() < REPORTED_WITHIN_MS);
    if (theirs(DEFAULT_ACCOUNT) || !held) return {};
    throw new ConflictException({
      code: LOGIN_TAKEN,
      message: `${ENGINE_CLI_NAMES[engine]} keeps one login on a machine, and somebody is already signed in to it on this runner.`,
    });
  }
  if (asked.accountName) return { accountName: asked.accountName };
  if (asked.account && asked.account !== DEFAULT_ACCOUNT) {
    if (!theirs(asked.account)) throw notYours();
    return { account: asked.account };
  }
  const accounts = entry?.accounts?.filter(({ id }) => theirs(id)) ?? [];
  const again = accounts.find(({ auth }) => auth === 'no') ?? accounts[0];
  if (again) return { account: again.id };
  const { name } = await db.user.findUniqueOrThrow({ where: { id: actorId }, select: { name: true } });
  return { accountName: name.slice(0, 60) };
}

/**
 * Applies what a team's runner reports of a sign-in (`report`) and records whose the account it names is: its starter's,
 * from the first report that names it, so that one given up or replaced half way leaves no login that is nobody's. Once
 * they are not in the team any more it is a sign-out owed instead. Their membership is read under a lock (rank 12,
 * common/lock-order.ts) that their leaving waits for, and theirs under one this waits for.
 */
export async function reportTeamSignIn(
  prisma: PrismaService, logger: Logger, runner: { id: string; ownerId: string; loginById: string },
  report: Prisma.RunnerUpdateManyArgs, login: { engine: string; slot: string; done: boolean } | null,
): Promise<number> {
  return withTransactionRetry(prisma, async (tx) => {
    const [member] = await tx.$queryRaw<Array<{ userId: string }>>`
      SELECT "user_id" AS "userId" FROM "account_member"
       WHERE "account_id" = ${runner.ownerId}::uuid AND "user_id" = ${runner.loginById}::uuid AND "removed_at" IS NULL
         FOR SHARE`;
    const { count } = await tx.runner.updateMany({ ...report, where: { ...report.where, loginById: runner.loginById } });
    if (count === 0 || !login) return count;
    const slot = { runnerId: runner.id, engine: login.engine, slot: login.slot };
    const userId = member?.userId ?? null;
    await tx.runnerLogin.upsert({
      where: { runnerId_engine_slot: slot },
      create: { ...slot, accountId: runner.ownerId, userId },
      update: { userId, ...(login.done ? { signedInAt: new Date() } : {}) },
    });
    return count;
  }, loggedRetry(logger, 'runners.reportTeamSignIn'));
}

/**
 * What somebody signed in on the runners of a team they leave, of every team without `accountId`: nobody's from here on,
 * and its runner's to sign out. After their `account_member` row is written. Answers the runners, to be woken for it.
 */
export async function signOutLeaver(tx: Tx, userId: string, accountId?: string): Promise<string[]> {
  const owed = await tx.runnerLogin.updateManyAndReturn({
    where: { userId, accountId }, data: { userId: null }, select: { runnerId: true },
  });
  return [...new Set(owed.map(({ runnerId }) => runnerId))];
}

/** What a runner declares when it signs out any login it is told to, an added account's and Grok's too (account_sign_out.go). */
export const ACCOUNT_SIGN_OUT_V1 = 'account-sign-out/v1';

/** How long a request that failed stays on the relay, for whoever asked to read, before a sign-out owed goes out on it. */
const AFTER_FAILURE_MS = 60 * 60_000;

/** Whether the runner in `r` can go on with a sign-out it owes: a beat of it in full, and a sleeping Cloud Machine woken. */
export const OWES_SIGN_OUT_SQL = Prisma.sql`(${ACCOUNT_SIGN_OUT_V1} = ANY (r."capabilities")
  AND r."codex_account_remove_status" IS DISTINCT FROM 'failed'
  AND EXISTS (SELECT 1 FROM "runner_login" l WHERE l."runner_id" = r."id" AND l."user_id" IS NULL))`;

/** The columns of the relay an account's removal and sign-out go out on. */
type Relay = Pick<Prisma.RunnerGetPayload<object>,
  'accountRemoveEngine' | 'codexAccountRemoveAccount' | 'codexAccountRemoveStatus' | 'codexAccountRemoveAt'>;

/**
 * The next login this runner still has to sign out for somebody who left, put on its relay as a sign-out nobody has to
 * confirm. For a relay that is free. The one after what it last carried, so one that fails does not hold up the rest.
 */
export async function nextOwedSignOut(prisma: PrismaService, runnerId: string, relay: Relay): Promise<AccountRemoveCommand | undefined> {
  if (relay.codexAccountRemoveStatus === 'failed' && Date.now() - (relay.codexAccountRemoveAt?.getTime() ?? 0) < AFTER_FAILURE_MS) return undefined;
  const owed = await prisma.runnerLogin.findMany({
    where: { runnerId, userId: null }, orderBy: [{ engine: 'asc' }, { slot: 'asc' }], select: { engine: true, slot: true },
  });
  if (owed.length === 0) return undefined;
  const last = owed.findIndex(({ engine, slot }) => engine === relay.accountRemoveEngine && slot === relay.codexAccountRemoveAccount);
  const { engine, slot } = owed[(last + 1) % owed.length];
  const at = new Date();
  const { count } = await prisma.runner.updateMany({
    where: { id: runnerId, codexAccountRemoveStatus: relay.codexAccountRemoveStatus, codexAccountRemoveAt: relay.codexAccountRemoveAt },
    data: {
      accountRemoveEngine: engine, codexAccountRemoveAccount: slot, codexAccountRemoveStatus: 'pending', codexAccountRemoveMessage: null,
      codexAccountRemoveSessions: [], codexAccountRemoveAt: at, accountRemoveAction: 'sign-out', accountRemoveForce: true,
    },
  });
  return count === 0 ? undefined
    : { engine: engine as LoginEngine, account: slot, action: 'sign-out', attempt: at.toISOString(), force: true };
}

/** The logins of a runner with who signed each in, as `memberLogins` lists them. */
export const MEMBER_LOGINS = {
  engine: true, slot: true, userId: true, signedInAt: true, member: { select: { user: { select: { id: true, name: true } } } },
} as const satisfies Prisma.RunnerLoginSelect;

/** What an admin sees of the logins on a team's runner: that each is there and whose. Nobody's is one still to be signed out. */
export function memberLogins(
  runner: { engines: unknown; logins: Array<Prisma.RunnerLoginGetPayload<{ select: typeof MEMBER_LOGINS }>> },
): RunnerMemberLogin[] {
  const engines = sanitizeRunnerEngines(runner.engines) ?? [];
  const signedIn = ({ engine, slot }: { engine: string; slot: string }) => {
    const entry = engines.find((reported) => reported.engine === engine);
    const login = isAccountEngine(engine) ? entry?.accounts?.find(({ id }) => id === slot) : entry;
    return !!login && login.auth !== 'no';
  };
  return runner.logins.filter(signedIn)
    .sort((a, b) => a.signedInAt.getTime() - b.signedInAt.getTime())
    .map(({ engine, member, signedInAt }) => ({ engine: engine as LoginEngine, member: member?.user ?? null, signedInAt: signedInAt.toISOString() }));
}
