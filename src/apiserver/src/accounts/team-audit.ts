import { isDeepStrictEqual } from 'node:util';

import type { LoginEngine, TeamAuditCategory, TeamAuditEntry, TeamAuditPage } from '@orbit/shared';
import { type AccountRole, type BillingCurrency, Prisma } from '@prisma/client';
import { sessionHosted } from '../auth/agent-viewer';
import { askerOf, SESSION_ASKER } from '../auth/work-people';
import { NOBODY, visibleSql, WORK_KINDS, type WorkKind } from '../auth/work-visibility';
import { ENGINE_LABELS } from '../sessions/engine-signin-preflight';
import type { AuthCredential, AuthUser } from '../common/current-user.decorator';
import { billingEnabled } from './billing-switch';

/**
 * A team's audit log (docs/team-design.md §8): its `team.*` rows of `activity`, each written in the transaction of the
 * change it records, and the words they are read in. A row names what changed by id and by the name it had then, and
 * holds no secret's value, no email address and nothing of anybody's work: a title is read when the log is, and only of
 * work the team shares.
 */

type Tx = Prisma.TransactionClient;
type Db = Pick<Tx, 'account' | 'activity'>;

/**
 * Who made a change, and the credential they made it with. `actorId` is null when no person is known to have. Where a
 * runner made it with its own token and nobody is known to have asked, `machine` is that runner's name and the person is
 * the one who answers for it.
 */
export interface AuditActor {
  actorId: string | null;
  machine?: string;
  credential?: AuthCredential;
}

/** Nobody known. */
export const NO_ONE: AuditActor = { actorId: null };

/** The person of a signed-in request, the id of one, or how to find out, which is asked only for a team. */
export type By = AuditActor | string | (() => Promise<AuditActor>);

export const auditActor = (user: AuthUser): AuditActor => ({ actorId: user.actorId, credential: user.credential });

type Payload = Record<string, Prisma.InputJsonValue | null | undefined>;

/** Records a change to a team, in the transaction that makes it. A change to a personal account is not recorded. */
export async function recordForTeam(
  tx: Db, accountId: string | null | undefined, by: By, type: AuditType, payload: Payload | (() => Promise<Payload>),
): Promise<void> {
  // A person's own account is the one whose id is theirs.
  if (!accountId || accountId === by || (typeof by === 'object' && accountId === by.actorId)) return;
  if ((await tx.account.findUnique({ where: { id: accountId }, select: { kind: true } }))?.kind !== 'TEAM') return;
  const { actorId, credential, machine }: AuditActor = typeof by === 'string' ? { actorId: by } : typeof by === 'function' ? await by() : by;
  await tx.activity.create({
    data: {
      actorId, type, payload: { accountId, ...(machine ? { machine } : {}), ...(typeof payload === 'function' ? await payload() : payload) },
      ...(credential?.kind === 'PAT' ? { credentialKind: 'PAT', credentialId: credential.tokenId }
        : { credentialKind: actorId === null || machine ? null : credential?.kind === 'FEISHU' ? 'FEISHU' : 'LOGIN' }),
    },
  });
}

/** Who made the enrollment token a machine registers a team's runner with: that is whose runner registration it is. */
export async function enrollmentTokenMaker(tx: Pick<Tx, '$queryRaw'>, accountId: string, tokenId: string): Promise<AuditActor> {
  const [made] = await tx.$queryRaw<Array<{ actorId: string }>>`
    SELECT "actor_id" AS "actorId" FROM "activity"
     WHERE "type" LIKE 'team.%' AND "payload" ->> 'accountId' = ${accountId}
       AND "type" = 'team.runner_token_created' AND "payload" ->> 'tokenId' = ${tokenId}
     ORDER BY "id" DESC LIMIT 1`;
  return { actorId: made?.actorId ?? null };
}

type RunnerDb = Pick<Tx, '$queryRaw' | 'accountMember'>;

/**
 * Who answers for what a team's runner does with its own token when nobody asked it to: the member who registered it, and
 * for one registered before the log the team's first owner.
 */
export async function answersForRunner(db: RunnerDb, runner: { id: string; ownerId: string; name: string }): Promise<AuditActor> {
  const [registered] = await db.$queryRaw<Array<{ actorId: string }>>`
    SELECT "actor_id" AS "actorId" FROM "activity"
     WHERE "type" LIKE 'team.%' AND "payload" ->> 'accountId' = ${runner.ownerId}
       AND "type" = 'team.runner_registered' AND "payload" ->> 'runnerId' = ${runner.id} AND "actor_id" IS NOT NULL
     ORDER BY "id" DESC LIMIT 1`;
  const actorId = registered?.actorId ?? (await db.accountMember.findFirst({
    where: { accountId: runner.ownerId, role: 'OWNER', removedAt: null }, orderBy: [{ addedAt: 'asc' }, { userId: 'asc' }], select: { userId: true },
  }))?.userId ?? null;
  return { actorId, machine: runner.name };
}

/** Which of the fields named a change sets to something else than `before` has, by the words the log calls them. */
export function changedFields<T extends object, K extends keyof T>(change: T, words: Record<K, string>, before: Record<K, unknown>): string[] {
  // As JSON, whose keys PostgreSQL gives back in an order of its own.
  const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null));
  const changed = (Object.keys(words) as K[]).filter((key) => change[key] !== undefined && !isDeepStrictEqual(plain(before[key]), plain(change[key])));
  return [...new Set(changed.map((key) => words[key]))];
}

/** What of a leaver's work passed to whom, as the log keeps it: how much of it, and nothing of what it is. */
export const passedOn = (received: ReadonlyMap<string, number>) => [...received].map(([to, count]) => ({ to, count }));

type AgentDb = RunnerDb & Pick<Tx, 'approval' | 'session'>;

/**
 * Whose change an agent's is: the one who allowed it on the card `toolName` puts up in its session, and where nobody was
 * asked the one the agent is working for. A call from no session on this runner is the runner's own (`answersForRunner`).
 */
export async function personBehindAgent(
  db: AgentDb, runner: { id: string; ownerId: string; name: string }, callerSession: unknown, toolName?: string,
): Promise<AuditActor> {
  const hosted = sessionHosted(runner.id, callerSession);
  const session = hosted && await db.session.findFirst({
    where: { ...hosted, ownerId: runner.ownerId }, select: { id: true, ...SESSION_ASKER },
  });
  if (!session) return answersForRunner(db, runner);
  const card = toolName ? await db.approval.findFirst({
    where: { sessionId: session.id, toolName, status: 'ALLOWED', decidedById: { not: null } },
    orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }], select: { decidedById: true },
  }) : null;
  const actorId = card?.decidedById ?? askerOf(session);
  return actorId ? { actorId } : answersForRunner(db, runner);
}

/** What a card asked about is called on it. Only names: a card's other fields can hold a key or a prompt. */
export function cardSubject(input: unknown): string | undefined {
  const fields = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  return ['displayName', 'label', 'name', 'runnerName', 'slug'].map((key) => fields[key])
    .find((value): value is string => typeof value === 'string' && value.trim() !== '');
}

// ── reading it ──────────────────────────────────────────────────────────────────────────────────

/** What a row's payload holds, each written by the type that says it below. */
interface Said {
  name?: string; pool?: string; from?: string; to?: string; role?: string; userId?: string; personId?: string; requestedById?: string;
  inviteId?: string; kind?: string; id?: string; state?: string; opened?: boolean; closed?: boolean; replaced?: boolean;
  machine?: string; engine?: string; action?: string; account?: string;
  card?: string; projectId?: string; runner?: string; keys?: string[]; fields?: string[];
  passedOn?: Array<{ to: string; count: number }>;
  seats?: number | null; previousSeats?: number | null; spendCapCents?: number | null; sandboxCoreHoursCap?: number | null;
  // With billing on: seats that count from the next period, and a cap in the account's own currency.
  fromNextPeriod?: boolean; spendCap?: number | null; currency?: BillingCurrency;
  paying?: boolean; monthlyLimit?: number | null; continueOnQuota?: boolean;
}

interface Names {
  person(id: string | undefined): string;
  invite(id: string | undefined): string;
  work(kind: string | undefined, id: string | undefined): string;
}

const CURRENCY: Record<BillingCurrency, { name: string; sign: string }> = { USD: { name: 'US dollars', sign: '$' }, CNY: { name: 'Chinese yuan', sign: '¥' } };
const ROLE: Record<string, string> = { OWNER: 'an owner', ADMIN: 'an admin', MEMBER: 'a member', VIEWER: 'a viewer' };
const role = (value: string | undefined) => ROLE[value ?? ''] ?? 'a member';
const named = (noun: string, name: string | undefined) => (name ? `${noun} “${name}”` : noun);
const runner = ({ name }: Said) => named('runner', name);
const provider = ({ name }: Said) => named('the provider', name);
const pool = ({ pool: name }: Said) => named('the pool', name);
const account = ({ name }: Said) => (name ? `“${name}”` : 'an account');
const secret = ({ name }: Said) => named('the secret', name);
const list = (words: readonly string[] | undefined) => (words?.length ? `: ${words.join(', ')}` : '');
const passed = ({ passedOn }: Said, { person }: Names) => (passedOn?.length
  ? `. Their work passed on: ${passedOn.map(({ to, count }) => `${count} to ${person(to)}`).join(', ')}` : '');

/** What each card let an agent do, by what it is called where it was answered. */
const CARDS: Record<string, string> = {
  orbit_agent_create: 'let an agent create the agent',
  orbit_agent_update: 'let an agent change the agent',
  orbit_agent_delete: 'let an agent delete the agent',
  orbit_runner_delete: 'let an agent delete the runner',
  orbit_provider_create: 'let an agent add the provider',
  orbit_provider_update: 'let an agent change the provider',
  orbit_provider_delete: 'let an agent delete the provider',
  ALWAYS_ALLOW: 'chose Always allow, so agents no longer ask before using these tools in the agent',
  SECRET: 'gave an agent the keys it asked for on the runner',
  CHANGE: 'allowed a change to the settings of the runner',
  GIT_IDENTITY: 'set the git identity commits are made with on the runner',
  SETTINGS_CHANGE: "allowed a change to the team's settings",
  SCHEDULE_LAND: 'allowed a scheduled task to land changes in the agent',
  FEISHU_CHAT: "connected a Feishu group to the agent",
  FEISHU_SETUP: 'connected the Feishu app',
};

/** What was done with an engine or its accounts on a runner. What the runner is asked to do is said as asked. */
const ENGINE_ACTIONS: Record<string, (engine: string, account: string) => string> = {
  SIGN_IN: (engine) => `started signing in to ${engine} on`,
  SIGN_OUT: (_, account) => `asked for ${account} to be signed out on`,
  REMOVE: (_, account) => `asked for ${account} to be removed from`,
  REMOVE_DEFAULT: (_, account) => `took ${account} out of use on`,
  RESTORE: (_, account) => `put ${account} back in use on`,
  RENAME: (_, account) => `renamed ${account} on`,
  PAUSE: (_, account) => `paused ${account} on`,
  RESUME: (_, account) => `resumed ${account} on`,
  INSTALL: (engine) => `asked for ${engine} to be installed on`,
};
const engineChange = (said: Said): string => {
  const engine = ENGINE_LABELS[said.engine as LoginEngine] ?? said.engine ?? 'an engine';
  return `${ENGINE_ACTIONS[said.action ?? '']?.(engine, said.account === 'default' ? `the default ${engine} account` : `a ${engine} account`)
    ?? `changed ${engine} on`} the ${runner(said)}`;
};

/**
 * A row's category and its words. A type whose words hold an amount of money has a third part, which is all that anybody
 * but an OWNER reads of it while billing is on (docs/account-balance-design.md §6.5): the same whatever the amount is.
 */
type Told = readonly [TeamAuditCategory, (said: Said, names: Names) => string, withoutAmount?: string];

/** Every type of row the log lists, and how it reads after the name of who did it. */
const TYPES = {
  'team.created': ['MEMBERS', () => 'created the team'],
  'team.renamed': ['MEMBERS', (said) => `renamed the team from “${said.from}” to “${said.to}”`],
  'team.invited': ['MEMBERS', (said, { invite }) => `invited ${invite(said.inviteId)} as ${role(said.role)}`],
  'team.invite_revoked': ['MEMBERS', (said, { invite }) => `withdrew the invitation to ${invite(said.inviteId)}`],
  'team.joined': ['MEMBERS', (said) => `joined the team as ${role(said.role)}`],
  'team.join_link_made': ['MEMBERS', (said) => (said.replaced ? "replaced the team's link" : 'made a link by which people ask to join')],
  'team.join_link_ended': ['MEMBERS', () => "turned off the team's link"],
  'team.join_decided': ['MEMBERS', (said, { person }) => (said.state === 'APPROVED'
    ? `let ${person(said.requestedById)} in as ${role(said.role)}` : `declined ${person(said.requestedById)}, who asked to join`)],
  'team.role_changed': ['MEMBERS', (said, { person }) => `made ${person(said.userId)} ${role(said.to)}, who was ${role(said.from)}`],
  'team.member_removed': ['MEMBERS', (said, names) => `removed ${names.person(said.userId)} from the team${passed(said, names)}`],
  'team.left': ['MEMBERS', (said, names) => `${said.closed ? 'closed their Orbit account and left' : 'left'} the team${passed(said, names)}`],
  'team.plan_started': ['MEMBERS', (said) => `started the Team plan with ${said.seats} seat${said.seats === 1 ? '' : 's'}, in ${CURRENCY[said.currency ?? 'USD'].name}`],
  'team.plan_ended': ['MEMBERS', () => "ended the team's plan"],
  'team.seats_changed': ['MEMBERS', (said) => (said.seats == null
    ? 'cleared the seat limit'
    : `set the team's seats to ${said.seats}${said.fromNextPeriod ? ' from the next billing period' : ''}${said.previousSeats != null ? ` (was ${said.previousSeats})` : ''}`)],
  'team.spend_cap_changed': ['MEMBERS', (said) => {
    const cap = said.spendCap ?? (said.spendCapCents == null ? null : said.spendCapCents / 100);
    return cap === null ? 'turned off the spend cap' : `set the spend cap to ${CURRENCY[said.currency ?? 'USD'].sign}${cap.toFixed(2)}`;
  }, 'changed the spend cap'],
  // The amount is the balance's, which only the owners see (docs/account-balance-design.md §6.5), and admins read this log.
  'team.balance_granted': ['MEMBERS', () => "added a free amount to the team's balance"],
  'team.balance_adjusted': ['MEMBERS', () => "corrected the team's balance"],
  'team.orbit_models_changed': ['MEMBERS', (said) => `${said.paying
    ? `set Orbit models to be paid from the balance, up to ${CURRENCY[said.currency ?? 'USD'].sign}${(said.monthlyLimit ?? 0).toFixed(2)} a month`
    : 'set Orbit models not to be paid from the balance'}, and ${said.continueOnQuota ? 'to' : 'not to'} be used when the team's own quota runs out`,
  'changed how Orbit models are used and paid for'],
  'team.member_cap_changed': ['MEMBERS', (said, { person }) => (said.sandboxCoreHoursCap == null
    ? `cleared the sandbox core-hours cap for ${person(said.userId)}`
    : `set the sandbox core-hours cap for ${person(said.userId)} to ${said.sandboxCoreHoursCap} core-hours`)],
  'team.runner_token_created': ['RUNNERS', (said) => `made an enrollment token${said.name ? ` called “${said.name}”` : ''}, which registers a runner`],
  'team.runner_registered': ['RUNNERS', (said) => `registered the ${runner(said)}${said.replaced ? ' again' : ''}`],
  'team.runner_updated': ['RUNNERS', (said) => `changed the ${runner(said)}${list(said.fields)}`],
  'team.runner_token_rotated': ['RUNNERS', (said) => `gave the ${runner(said)} a new token`],
  'team.runner_removed': ['RUNNERS', (said) => `deleted the ${runner(said)}`],
  'team.runner_engine_changed': ['RUNNERS', engineChange],
  'team.machine_assigned': ['RUNNERS', (said, { person }) => (said.userId
    ? `assigned the ${runner(said)} to ${person(said.userId)}${said.personId ? `, in place of ${person(said.personId)}` : ''}`
    : `took the ${runner(said)} from ${person(said.personId)}`)],
  'team.runner_added': ['RUNNERS', (said) => `added their own ${runner(said)}${said.opened ? ', open to the whole team' : ' for the work they ask for'}`],
  'team.runner_opened': ['RUNNERS', (said) => `opened their own ${runner(said)} to the whole team`],
  'team.runner_closed': ['RUNNERS', (said) => `closed their own ${runner(said)} to the rest of the team`],
  'team.runner_taken_back': ['RUNNERS', (said, { person }) => `took the ${runner(said)} of ${person(said.personId)} out of the team`],
  'team.provider_added': ['PROVIDERS', (said) => `added ${provider(said)}`],
  'team.provider_updated': ['PROVIDERS', (said) => `changed ${provider(said)}${list(said.fields)}`],
  'team.provider_removed': ['PROVIDERS', (said) => `deleted ${provider(said)}`],
  'team.pool_added': ['PROVIDERS', (said) => `created ${pool(said)}`],
  'team.pool_updated': ['PROVIDERS', (said) => `changed ${pool(said)}${list(said.fields)}`],
  'team.pool_removed': ['PROVIDERS', (said) => `deleted ${pool(said)}`],
  'team.pool_moved_in': ['PROVIDERS', (said) => `moved ${pool(said)} into the team`],
  'team.pool_member_added': ['PROVIDERS', (said) => `put ${account(said)} in ${pool(said)}`],
  'team.pool_member_updated': ['PROVIDERS', (said) => `changed ${account(said)} in ${pool(said)}${list(said.fields)}`],
  'team.pool_member_removed': ['PROVIDERS', (said) => `took ${account(said)} out of ${pool(said)}`],
  'team.secret_saved': ['SECRETS', (said) => `saved ${secret(said)}`],
  'team.secret_replaced': ['SECRETS', (said) => `replaced the value of ${secret(said)}`],
  'team.secret_deleted': ['SECRETS', (said) => `deleted ${secret(said)}`],
  'team.secret_revoked': ['SECRETS', (said) => `took back a key given to an agent${said.runner ? ` on the runner “${said.runner}”` : ''}${list(said.keys)}`],
  'team.landing_rules_changed': ['LANDING', (said, { work }) => `changed the landing rules of ${
    said.projectId ? work('project', said.projectId) : named('the agent', said.name)}${list(said.fields)}`],
  'team.work_moved_in': ['WORK', (said, { work }) => `moved ${work(said.kind, said.id)} into the team`],
  'team.work_move_decided': ['WORK', (said, { person }) => (said.state === 'APPROVED'
    ? `let ${person(said.requestedById)} move a task out of the team` : `declined to let ${person(said.requestedById)} move a task out of the team`)],
  'team.work_handed_over': ['WORK', (said, { person, work }) => `put ${person(said.to)} in charge of ${work(said.kind, said.id)}${
    said.from ? ` in place of ${person(said.from)}` : ''}`],
  'team.card_allowed': ['CARDS', (said) => `${named(CARDS[said.card ?? ''] ?? 'allowed a card', said.name)}${list(said.keys)}`],
} as const satisfies Record<string, Told>;

export type AuditType = keyof typeof TYPES;

const PAGE = 50;
const WORK_NOUN: Record<WorkKind, string> = { session: 'conversation', task: 'task', project: 'project', schedule: 'scheduled task' };

type ReadDb = Pick<Tx, '$queryRaw' | 'user' | 'accountInvite'>;

/** What a runner did with its own token, after the name of who answers for it. */
const ofMachine = (machine: string, type: AuditType, told: string) =>
  `answers for the runner “${machine}”, which ${type === 'team.runner_removed' || type === 'team.runner_taken_back' ? 'removed itself' : told} with its own token`;

/** A page of the team's log as `reader`, their role in the team, reads it: newest first, from the row after `before`. */
export async function readTeamAudit(db: ReadDb, accountId: string, reader: AccountRole | undefined, before?: string): Promise<TeamAuditPage> {
  const rows = await db.$queryRaw<Array<{ id: string; type: AuditType; actorId: string | null; payload: Said; at: Date }>>`
    SELECT "id", "type", "actor_id" AS "actorId", "payload", "created_at" AS "at" FROM "activity"
     WHERE "type" LIKE 'team.%' AND "payload" ->> 'accountId' = ${accountId} AND "type" = ANY(${Object.keys(TYPES)})
       ${before ? Prisma.sql`AND "id" < ${before}::uuid` : Prisma.empty}
     ORDER BY "id" DESC LIMIT ${PAGE + 1}`;
  const page = rows.slice(0, PAGE);
  const names = await namesIn(db, accountId, page);
  const amounts = reader === 'OWNER' || !billingEnabled();
  return {
    entries: page.map(({ id, type, actorId, payload, at }): TeamAuditEntry => {
      const [category, tell, withoutAmount] = TYPES[type] as Told;
      const told = withoutAmount && !amounts ? withoutAmount : tell(payload, names);
      const name = actorId ? names.person(actorId).replace(/^a former member$/, 'A former member') : type.startsWith('team.runner_') ? 'The machine itself' : 'An agent';
      return { id, actor: { id: actorId, name }, category, text: payload.machine ? ofMachine(payload.machine, type, told) : told, at: at.toISOString() };
    }),
    nextBefore: rows.length > PAGE ? page[PAGE - 1].id : null,
  };
}

async function namesIn(db: ReadDb, accountId: string, rows: ReadonlyArray<{ actorId: string | null; payload: Said }>): Promise<Names> {
  const said = rows.map(({ payload }) => payload);
  const people = rows.flatMap(({ actorId, payload: { userId, personId, requestedById, from, to, kind, passedOn } }) =>
    [actorId, userId, personId, requestedById, ...(kind ? [from, to] : []), ...(passedOn ?? []).map((each) => each.to)])
    .filter((id): id is string => !!id);
  const works = said.flatMap(({ kind, id, projectId }) => (projectId ? [projectId] : kind && id ? [id] : []));
  const [users, invites, shared] = await Promise.all([
    db.user.findMany({ where: { id: { in: [...new Set(people)] } }, select: { id: true, name: true } }),
    db.accountInvite.findMany({
      where: { accountId, id: { in: said.flatMap(({ inviteId }) => inviteId ?? []) } }, select: { id: true, email: true },
    }),
    // Of the work named, what the whole team reads: whoever reads the log learns no other title from it.
    works.length === 0 ? [] : db.$queryRaw<Array<{ id: string; title: string | null }>>(Prisma.join(
      WORK_KINDS.map((kind) => Prisma.sql`SELECT w.id, w.title FROM ${Prisma.raw(`"${kind}"`)} w
        WHERE w.id = ANY(${works}::uuid[]) AND w.owner_id = ${accountId}::uuid AND ${visibleSql({ ownerId: accountId, people: [NOBODY] }, kind, 'w')}`),
      ' UNION ALL ',
    )),
  ]);
  const name = new Map(users.map((user) => [user.id, user.name]));
  const email = new Map(invites.map((invite) => [invite.id, invite.email]));
  const title = new Map(shared.map((work) => [work.id, work.title]));
  return {
    person: (id) => (id && name.get(id)) || 'a former member',
    invite: (id) => (id && email.get(id)) || 'somebody',
    work: (kind, id) => {
      const noun = WORK_NOUN[kind as WorkKind] ?? 'work';
      const known = id && title.get(id);
      return known ? `the ${noun} “${known}”` : `a ${noun}`;
    },
  };
}
