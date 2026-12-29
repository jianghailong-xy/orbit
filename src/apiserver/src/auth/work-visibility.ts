import { Prisma, type WorkVisibility } from '@prisma/client';
import { BadRequestException } from '@nestjs/common';
import type { AuthUser } from '../common/current-user.decorator';

/**
 * Who may see a piece of work in a team (docs/team-design.md §7.1). The one place the rule is written:
 *
 *   ownerId = account AND (visibility = TEAM OR requestedById = actor OR responsibleId = actor)
 *
 * It is asked of the four tables that hold a piece of work. Everything under one follows it and stores nothing of its
 * own: a task in a project follows the project, a session of a task follows the task, and a turn, a file or a card
 * follows its session (work-places.ts says what is under what). Work under two of them is seen by whoever sees both.
 *
 * The account filter stays where it is, in every query. What this file adds is the rest of the condition, in the two
 * forms a query is written in here, SQL and a Prisma `where`, and `hiddenWork`, which asks it of ids. That the two forms
 * agree is work-visibility.pg.spec.ts's.
 */

/** The four tables a piece of work is a row of. */
export type WorkKind = 'session' | 'task' | 'project' | 'schedule';

/** Who is reading. */
export interface WorkViewer {
  /** The account the read is made in. */
  readonly ownerId: string;
  /**
   * The person, who sees what the team shares and what is theirs. Several, when what is read is shown to all of them (an
   * agent's answer in a session more than one person reads): it is what each of them sees. The account's own id stands
   * for one who sees all of it, which is a person in their own account, and Orbit itself.
   */
  readonly people: readonly string[];
  readonly mine?: string;
  /** The member’s Mine view for counts when displaying the Team list. */
  readonly listMine?: WorkViewer;
}

/** Nobody in particular, who sees what the team shares and nothing else: a VIEWER, and a caller with no person. */
export const NOBODY = '00000000-0000-0000-0000-000000000000';

/** A signed-in person's view of the account their request acts in. A VIEWER sees shared work only (§4). */
export function viewerOf(user: Pick<AuthUser, 'ownerId' | 'actorId' | 'role'>): WorkViewer {
  return { ownerId: user.ownerId, people: [user.role === 'VIEWER' ? NOBODY : user.actorId] };
}

/** List scope is independent of the permission to open a particular item. */
export function listViewerOf(user: Pick<AuthUser, 'ownerId' | 'actorId' | 'role'>, scope?: string): WorkViewer {
  if (scope !== undefined && scope !== 'mine' && scope !== 'team') {
    throw new BadRequestException('scope must be mine or team');
  }
  if (user.ownerId === user.actorId) return viewerOf(user);
  const mine = { ...viewerOf(user), mine: user.actorId };
  return scope === 'team' ? { ownerId: user.ownerId, people: [NOBODY], listMine: mine } : mine;
}

/** The member who reads, whichever list it is: the Team list is read as nobody in particular. */
export const readerOf = (viewer: WorkViewer): string => (viewer.listMine ?? viewer).people[0];

/**
 * What a person chose as they started a piece of work (the composer's own words, "Only me" or the team). Read in a team
 * only: in a person's own account there is nobody to choose between, and a client that sends one there means nothing by it.
 */
export function chosenVisibility(visibility: unknown, ownerId: string, actorId: string): WorkVisibility | undefined {
  if (visibility === undefined || visibility === null) return undefined;
  if (visibility !== 'PRIVATE' && visibility !== 'TEAM') throw new BadRequestException('visibility must be PRIVATE or TEAM');
  return ownerId === actorId ? undefined : visibility;
}

export async function newWorkVisibility(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  ownerId: string,
  personId?: string,
  sessionId?: string | null,
): Promise<WorkVisibility> {
  if (!personId || ownerId === personId) return 'PRIVATE';
  if (sessionId) {
    const [row] = await db.$queryRaw<Array<{ shared: boolean }>>(Prisma.sql`
      SELECT ${visibleSql({ ownerId, people: [NOBODY] }, 'session', 's')} AS shared
      FROM session s WHERE s.id = ${sessionId}::uuid AND s.owner_id = ${ownerId}::uuid`);
    return row?.shared ? 'TEAM' : 'PRIVATE';
  }
  const [member] = await db.$queryRaw<Array<{ visibility: WorkVisibility }>>(Prisma.sql`
    SELECT new_work_visibility AS visibility FROM account_member
    WHERE account_id = ${ownerId}::uuid AND user_id = ${personId}::uuid AND removed_at IS NULL`);
  return member?.visibility ?? 'PRIVATE';
}

/** A viewer, or the account itself for a caller that names only the account. */
export type WorkReader = string | WorkViewer;

export const viewerFrom = (reader: WorkReader): WorkViewer =>
  typeof reader === 'string' ? { ownerId: reader, people: [reader] } : reader;

/**
 * Everybody in the account at once: who reads what Orbit gathers by itself and keeps where they all look, as its wiki is.
 * In a team that is made of what the team shares, and in a person's own account of all of it.
 */
export async function everybodyIn(db: Pick<Prisma.TransactionClient, '$queryRaw'>, ownerId: string): Promise<WorkViewer> {
  const [account] = await db.$queryRaw<Array<{ team: boolean }>>(Prisma.sql`SELECT kind = 'TEAM' AS team FROM account WHERE id = ${ownerId}::uuid`);
  return account?.team ? { ownerId, people: [NOBODY] } : viewerFrom(ownerId);
}

/** Whether every row of the account is this viewer's to see, so a query needs nothing added. */
export const seesAll = (viewer: WorkViewer): boolean => !viewer.mine && viewer.people.every((person) => person === viewer.ownerId);

/** The viewer as a key: two with the same key see the same work. */
export const viewerKey = (viewer: WorkViewer): string => `${viewer.ownerId}:${[...viewer.people].sort().join(',')}${viewer.mine ? ':mine:' + viewer.mine : ''}${viewer.listMine ? ':' + viewerKey(viewer.listMine) : ''}`;

// ── the rule in SQL ─────────────────────────────────────────────────────────────────────────────

/** The people it is asked of, each an id or a column holding one. */
interface Asked {
  readonly people: readonly (string | Prisma.Sql)[];
}

/** The remaining owners share responsibility for work handed over on a member's departure. */
function theirWorkSql(alias: string, person: string | Prisma.Sql): Prisma.Sql {
  const row = Prisma.raw(alias);
  return Prisma.sql`(${row}.requested_by_id = ${person}::uuid OR ${row}.responsible_id = ${person}::uuid
    OR (${row}.handed_over_to_owners AND EXISTS (
      SELECT 1 FROM account_member wv_owner WHERE wv_owner.account_id = ${row}.owner_id
        AND wv_owner.user_id = ${person}::uuid AND wv_owner.removed_at IS NULL AND wv_owner.role = 'OWNER'
    )))`;
}

/** The row's own columns. IS TRUE, because a row that names nobody compares null, and `bool_and` skips a null. */
function ownSql(viewer: Asked, alias: string): Prisma.Sql {
  const row = Prisma.raw(alias);
  const theirs = viewer.people.map((person) => theirWorkSql(alias, person));
  return Prisma.sql`((${row}.visibility = 'TEAM' OR (${Prisma.join(theirs, ' AND ')})) IS TRUE)`;
}

function taskSql(viewer: Asked, alias: string): Prisma.Sql {
  const task = Prisma.raw(alias);
  return Prisma.sql`(CASE WHEN ${task}.project_id IS NULL THEN ${ownSql(viewer, alias)}
    ELSE (SELECT ${ownSql(viewer, 'wv_tp')} FROM project wv_tp WHERE wv_tp.id = ${task}.project_id) END)`;
}

/**
 * A session follows what it was opened for: the project it coordinates or judges for, or whose landing it runs; the task
 * it executes or is about; the schedule it is a run of or changes. A merge repair follows the conversation it repairs.
 * Any other session stands alone, one another session started included (as sessions/session-project-membership.ts says
 * of its project), and goes by its own columns.
 */
function sessionParentSql(viewer: Asked, alias: string, repairs = true): Prisma.Sql {
  const s = Prisma.raw(alias);
  return Prisma.sql`(SELECT bool_and(wv_parent.visible) FROM (
      SELECT ${ownSql(viewer, 'wv_p')} FROM project wv_p WHERE wv_p.coordinator_session_id = ${s}.id
      UNION ALL
      SELECT ${ownSql(viewer, 'wv_wp')} FROM project_coordinator_wake wv_w JOIN project wv_wp ON wv_wp.id = wv_w.project_id
        WHERE wv_w.session_id = ${s}.id AND wv_w.status = 'SESSION_OPENED'
      UNION ALL
      SELECT ${ownSql(viewer, 'wv_lp')} FROM project_landing wv_l JOIN project wv_lp ON wv_lp.id = wv_l.project_id
        WHERE wv_l.session_id = ${s}.id AND ${s}.kind = 'LANDING'
      UNION ALL
      SELECT ${ownSql(viewer, 'wv_cp')} FROM project_landing_candidate wv_c JOIN project wv_cp ON wv_cp.id = wv_c.project_id
        WHERE wv_c.policy_session_id = ${s}.id AND ${s}.opened_by = 'POLICY_GATE'
      UNION ALL
      SELECT ${ownSql(viewer, 'wv_vp')} FROM project_landing_plan_step wv_st
        JOIN project_landing_candidate wv_vc ON wv_vc.id = wv_st.candidate_id
        JOIN project wv_vp ON wv_vp.id = wv_vc.project_id
        WHERE wv_st.verifier_session_id = ${s}.id AND ${s}.opened_by = 'LANDING_VERIFIER'
      UNION ALL
      SELECT ${taskSql(viewer, 'wv_t')} FROM task wv_t WHERE wv_t.id IN (${s}.task_id, ${s}.context_task_id)
      UNION ALL
      SELECT ${ownSql(viewer, 'wv_rs')} FROM schedule_run wv_r JOIN schedule wv_rs ON wv_rs.id = wv_r.schedule_id
        WHERE wv_r.id = ${s}.schedule_run_id
      UNION ALL
      SELECT ${ownSql(viewer, 'wv_cs')} FROM schedule wv_cs WHERE wv_cs.id = ${s}.change_schedule_id
      ${repairs
        ? Prisma.sql`UNION ALL
      SELECT ${sessionSql(viewer, 'wv_ps', false)} FROM session wv_ps
        WHERE wv_ps.id = ${s}.parent_session_id AND ${s}.source = 'merge-repair'`
        : Prisma.empty}
    ) wv_parent(visible))`;
}

function sessionSql(viewer: Asked, alias: string, repairs = true): Prisma.Sql {
  return Prisma.sql`COALESCE(${sessionParentSql(viewer, alias, repairs)}, ${ownSql(viewer, alias)})`;
}

/** Whether an item follows another item and therefore cannot set its own visibility. */
export function followsWorkSql(kind: WorkKind, alias: string): Prisma.Sql {
  if (kind === 'session') return Prisma.sql`${sessionParentSql({ people: [NOBODY] }, alias)} IS NOT NULL`;
  if (kind === 'task') return Prisma.sql`${Prisma.raw(alias)}.project_id IS NOT NULL`;
  return Prisma.sql`FALSE`;
}

const SQL_RULE: Readonly<Record<WorkKind, (viewer: Asked, alias: string) => Prisma.Sql>> = {
  session: sessionSql,
  task: taskSql,
  project: ownSql,
  schedule: ownSql,
};

/**
 * Whether `viewer` sees the row `alias` of the `kind` table, for a WHERE that already names the account. TRUE, and
 * nothing read, for one who sees all of it. `alias` is the caller's own SQL, never request input.
 */
export function visibleSql(reader: WorkReader, kind: WorkKind, alias: string): Prisma.Sql {
  const viewer = viewerFrom(reader);
  if (seesAll(viewer)) return Prisma.sql`TRUE`;
  const visible = SQL_RULE[kind](viewer, alias);
  if (!viewer.mine) return visible;
  return Prisma.sql`(${visible} AND ${theirWorkSql(alias, viewer.mine)})`;
}

/** The whole rule, the account included: `WHERE ${seenSql(viewer, 'session', 's')} AND …`. */
export function seenSql(reader: WorkReader, kind: WorkKind, alias: string): Prisma.Sql {
  const viewer = viewerFrom(reader);
  const owned = Prisma.sql`${Prisma.raw(alias)}.owner_id = ${viewer.ownerId}::uuid`;
  return seesAll(viewer) ? owned : Prisma.sql`${owned} AND ${visibleSql(viewer, kind, alias)}`;
}

/**
 * Whether everybody in the account sees the row `alias`: what may be named in a sentence whose reader is not known. In a
 * person's own account that is every row.
 */
export function everybodySeesSql(kind: WorkKind, alias: string): Prisma.Sql {
  return Prisma.sql`(${SQL_RULE[kind]({ people: [NOBODY] }, alias)}
    OR EXISTS (SELECT 1 FROM account wv_a WHERE wv_a.id = ${Prisma.raw(alias)}.owner_id AND wv_a.kind = 'PERSONAL'))`;
}

// ── the same rule as a Prisma `where` ───────────────────────────────────────────────────────────

function handedOverWhere(person: string) {
  return { handedOverToOwners: true, owner: { members: { some: { userId: person, role: 'OWNER' as const, removedAt: null } } } };
}

function theirWorkWhere(person: string) {
  return { OR: [{ requestedById: person }, { responsibleId: person }, handedOverWhere(person)] };
}

function ownWhere(viewer: WorkViewer) {
  return {
    OR: [
      { visibility: 'TEAM' as const },
      { AND: viewer.people.map(theirWorkWhere) },
    ],
  };
}

/** `ownWhere` negated. Written out, because NOT of a comparison with nobody is null, which counts as no row. */
function notOwnWhere(viewer: WorkViewer) {
  return {
    visibility: 'PRIVATE' as const,
    OR: viewer.people.map((person) => ({
      AND: [
        { OR: [{ requestedById: null }, { requestedById: { not: person } }] },
        { OR: [{ responsibleId: null }, { responsibleId: { not: person } }] },
        { NOT: handedOverWhere(person) },
      ],
    })),
  };
}

const taskWhere = (viewer: WorkViewer): Prisma.TaskWhereInput => ({
  OR: [{ projectId: null, AND: [ownWhere(viewer)] }, { project: { is: ownWhere(viewer) } }],
});

/**
 * As `sessionSql`, less the sessions a landing runs in, which no relation reaches: none of them is this viewer's here.
 * The lists read with a `where` leave them out for everybody.
 */
function sessionWhere(viewer: WorkViewer, repairs = true): Prisma.SessionWhereInput {
  const follows: Prisma.SessionWhereInput[] = [
    { coordinatorForProject: { isNot: null } },
    { coordinatorWakes: { some: { status: 'SESSION_OPENED' } } },
    { taskId: { not: null } },
    { contextTaskId: { not: null } },
    { scheduleRunId: { not: null } },
    { changeScheduleId: { not: null } },
    ...(repairs ? [{ source: 'merge-repair', parentSessionId: { not: null } }] : []),
  ];
  return {
    sessionKind: { not: 'LANDING' },
    openedBy: { notIn: ['POLICY_GATE', 'LANDING_VERIFIER'] },
    AND: [
      { OR: [{ coordinatorForProject: { is: null } }, { coordinatorForProject: { is: ownWhere(viewer) } }] },
      { coordinatorWakes: { none: { status: 'SESSION_OPENED', project: { is: notOwnWhere(viewer) } } } },
      { OR: [{ taskId: null }, { task: { is: taskWhere(viewer) } }] },
      { OR: [{ contextTaskId: null }, { contextTask: { is: taskWhere(viewer) } }] },
      { OR: [{ scheduleRunId: null }, { scheduleRun: { is: { schedule: { is: ownWhere(viewer) } } } }] },
      { OR: [{ changeScheduleId: null }, { changeSchedule: { is: ownWhere(viewer) } }] },
      ...(repairs
        ? [{ OR: [{ source: { not: 'merge-repair' } }, { parentSessionId: null }, { parent: { is: sessionWhere(viewer, false) } }] }]
        : []),
      { OR: [ownWhere(viewer), ...follows] },
    ],
  };
}

interface WorkWhere {
  session: Prisma.SessionWhereInput;
  task: Prisma.TaskWhereInput;
  project: Prisma.ProjectWhereInput;
  schedule: Prisma.ScheduleWhereInput;
}

const WHERE_RULE: { readonly [Kind in WorkKind]: (viewer: WorkViewer) => WorkWhere[Kind] } = {
  session: (viewer) => sessionWhere(viewer),
  task: taskWhere,
  project: ownWhere,
  schedule: ownWhere,
};

/** `visibleSql` as a Prisma `where`. Empty for one who sees all of it. */
export function visibleWhere<Kind extends WorkKind>(reader: WorkReader, kind: Kind): WorkWhere[Kind] {
  const viewer = viewerFrom(reader);
  if (seesAll(viewer)) return {};
  const visible = WHERE_RULE[kind](viewer);
  return viewer.mine ? { AND: [visible, theirWorkWhere(viewer.mine)] } as WorkWhere[Kind] : visible;
}

/** `seenSql` as a Prisma `where`, to spread into one that has no AND of its own: `{ ...seenWhere(viewer, 'task'), status }`. */
export function seenWhere<Kind extends WorkKind>(reader: WorkReader, kind: Kind): { ownerId: string; AND?: Array<WorkWhere[Kind]> } {
  const viewer = viewerFrom(reader);
  return seesAll(viewer) ? { ownerId: viewer.ownerId } : { ownerId: viewer.ownerId, AND: [visibleWhere(viewer, kind)] };
}

// ── the rule asked of ids ───────────────────────────────────────────────────────────────────────

type RawDb = Pick<Prisma.TransactionClient, '$queryRaw'>;

export const WORK_KINDS: readonly WorkKind[] = ['session', 'task', 'project', 'schedule'];

/** One piece of the account's work, and whether a viewer sees it. */
export interface WorkSeen {
  kind: WorkKind;
  visible: boolean;
  details?: { visibility: WorkVisibility; requestedById: string | null; responsibleId: string | null; handedOverToOwners: boolean };
}

/** Of `ids`, those of the account's work, each with whether this viewer sees it. An id that is nothing of its is left out. */
export async function workAmong(db: RawDb, viewer: WorkViewer, ids: readonly string[], details = false): Promise<Map<string, WorkSeen>> {
  if (ids.length === 0) return new Map();
  const asked = Prisma.sql`${[...ids]}::uuid[]`;
  const rows = await db.$queryRaw<Array<WorkSeen & { id: string }>>(Prisma.join(
    WORK_KINDS.map((kind) => Prisma.sql`SELECT wv.id, ${kind} AS kind, ${visibleSql(viewer, kind, 'wv')} AS visible
      ${details ? Prisma.sql`, jsonb_build_object(
        'visibility', CASE WHEN ${SQL_RULE[kind]({ people: [NOBODY] }, 'wv')} THEN 'TEAM' ELSE 'PRIVATE' END,
        'requestedById', wv.requested_by_id, 'responsibleId', wv.responsible_id,
        'handedOverToOwners', wv.handed_over_to_owners) AS details` : Prisma.empty}
      FROM ${Prisma.raw(kind)} wv WHERE wv.id = ANY(${asked}) AND wv.owner_id = ${viewer.ownerId}::uuid`),
    ' UNION ALL ',
  ));
  return new Map(rows.map(({ id, ...row }) => [id, row]));
}

/** Of these sessions of a team's, the private ones: what one of them writes into something shared, everybody then reads. None in a personal account. */
export async function privateSessions(db: RawDb, ownerId: string, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT wv.id FROM session wv WHERE wv.id = ANY(${[...new Set(ids)]}::uuid[]) AND wv.owner_id = ${ownerId}::uuid
      AND NOT ${everybodySeesSql('session', 'wv')}`;
  return new Set(rows.map((row) => row.id));
}

/** Of `ids`, the account's work this viewer does not see. */
export async function hiddenWork(db: RawDb, reader: WorkReader, ids: Iterable<string>): Promise<Set<string>> {
  const viewer = viewerFrom(reader);
  if (seesAll(viewer)) return new Set();
  const found = await workAmong(db, viewer, [...new Set(ids)]);
  return new Set([...found].filter(([, { visible }]) => !visible).map(([id]) => id));
}

/** Of `ids`, the account's work that none of `people` sees: what the session that is theirs is no longer told about. */
export async function hiddenFromAll(db: RawDb, ownerId: string, people: ReadonlyArray<string | null>, ids: readonly string[]): Promise<Set<string>> {
  const each: Array<Set<string>> = [];
  for (const person of new Set(people)) each.push(await hiddenWork(db, { ownerId, people: [person ?? NOBODY] }, ids));
  return new Set(ids.filter((id) => each.length > 0 && each.every((hidden) => hidden.has(id))));
}

/**
 * The people who read a session of the account's, or another piece of its work, each of whom sees what is said in it. In
 * a team that is NOBODY, who sees shared work only, when the team reads it, since whoever joins later reads it too, and
 * when it is no work of the team's or no member is left who can.
 */
export async function readersOf(db: RawDb, ownerId: string, id: string | null, kind: WorkKind = 'session'): Promise<string[]> {
  const [read] = await db.$queryRaw<Array<{ team: boolean; shared: boolean | null; people: string[] }>>(Prisma.sql`
    SELECT wv_a.kind = 'TEAM' AS team, ${SQL_RULE[kind]({ people: [NOBODY] }, 's')} AS shared,
           ARRAY(SELECT wv_m.user_id FROM account_member wv_m
                  WHERE wv_m.account_id = s.owner_id AND wv_m.removed_at IS NULL AND wv_m.role <> 'VIEWER'
                    AND ${SQL_RULE[kind]({ people: [Prisma.raw('wv_m.user_id')] }, 's')}) AS people
      FROM account wv_a LEFT JOIN ${Prisma.raw(kind)} s ON s.id = ${id}::uuid AND s.owner_id = wv_a.id
     WHERE wv_a.id = ${ownerId}::uuid`);
  if (!read?.team) return [ownerId];
  return read.shared || read.people.length === 0 ? [NOBODY] : read.people;
}

/** Of `ids`, the work that somebody who reads the piece `id` does not see, which Orbit does not name in what it writes there. */
export async function hiddenFromReaders(db: RawDb, ownerId: string, id: string | null, ids: Iterable<string>, kind?: WorkKind): Promise<Set<string>> {
  return hiddenWork(db, { ownerId, people: await readersOf(db, ownerId, id, kind) }, ids);
}
