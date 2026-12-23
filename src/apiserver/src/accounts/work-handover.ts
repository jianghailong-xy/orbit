import { Prisma } from '@prisma/client';
import { followsWorkSql, type WorkKind } from '../auth/work-visibility';

/**
 * Putting someone else in charge of a piece of team work (docs/team-design.md §5): the work itself, and what is under it
 * that answered to the same person. Who may is AccountsService.handOver's to ask. It holds the team's `account` row, as
 * every change of a team's members does.
 */

/** A piece of a team's work, as a handover asks about it. */
export interface WorkInCharge {
  /** The one it answers to now; null once nobody does. */
  personId: string | null;
  /** Whether it is shared with the team (§7.1). */
  shared: boolean;
  /** Whether it is part of something else, and answers with that. */
  follows: boolean;
  /** Whether it passed to the owners when its person left (§7.4). */
  handedOver: boolean;
}

/**
 * The ids of what the session `alias` follows (auth/work-visibility.ts, sessionSql), and of the project a task among them
 * is in. accounts/work-handover.pg.spec.ts holds the two to each other.
 */
export function followedBy(alias: string, repairs = true): Prisma.Sql {
  const s = Prisma.raw(alias);
  return Prisma.sql`
      SELECT wh_p.id FROM project wh_p WHERE wh_p.coordinator_session_id = ${s}.id
      UNION ALL SELECT wh_w.project_id FROM project_coordinator_wake wh_w WHERE wh_w.session_id = ${s}.id AND wh_w.status = 'SESSION_OPENED'
      UNION ALL SELECT wh_l.project_id FROM project_landing wh_l WHERE wh_l.session_id = ${s}.id AND ${s}.kind = 'LANDING'
      UNION ALL SELECT wh_c.project_id FROM project_landing_candidate wh_c WHERE wh_c.policy_session_id = ${s}.id AND ${s}.opened_by = 'POLICY_GATE'
      UNION ALL SELECT wh_vc.project_id FROM project_landing_plan_step wh_st JOIN project_landing_candidate wh_vc ON wh_vc.id = wh_st.candidate_id
        WHERE wh_st.verifier_session_id = ${s}.id AND ${s}.opened_by = 'LANDING_VERIFIER'
      UNION ALL SELECT unnest(ARRAY[wh_t.id, wh_t.project_id]) FROM task wh_t WHERE wh_t.id IN (${s}.task_id, ${s}.context_task_id)
      UNION ALL SELECT wh_r.schedule_id FROM schedule_run wh_r WHERE wh_r.id = ${s}.schedule_run_id
      UNION ALL SELECT ${s}.change_schedule_id
      ${repairs
        ? Prisma.sql`UNION ALL SELECT unnest(wh_ps.id || ARRAY(${followedBy('wh_ps', false)})) FROM session wh_ps
        WHERE wh_ps.id = ${s}.parent_session_id AND ${s}.source = 'merge-repair'`
        : Prisma.empty}`;
}

/** This piece of the team's work, or undefined when the team has none by that id. */
export async function workInCharge(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>, accountId: string, kind: WorkKind, id: string,
): Promise<WorkInCharge | undefined> {
  const [work] = await db.$queryRaw<WorkInCharge[]>(Prisma.sql`
    SELECT COALESCE(w.responsible_id, w.requested_by_id) AS "personId", w.visibility = 'TEAM' AS shared,
           ${followsWorkSql(kind, 'w')} AS follows, w.handed_over_to_owners AS "handedOver"
      FROM ${Prisma.raw(kind)} w WHERE w.id = ${id}::uuid AND w.owner_id = ${accountId}::uuid`);
  return work;
}

/**
 * `to` in charge of the work and of what is under it that answered to `from`: a task of the project another member answers
 * for stays theirs. What passed to the owners stays theirs together while one of them is in charge of it. Sessions first,
 * then the project, then its tasks (common/lock-order.ts).
 */
export async function putInCharge(
  tx: Prisma.TransactionClient, accountId: string, kind: WorkKind, id: string, from: string | null, to: string, toAnOwner: boolean,
): Promise<void> {
  const hand = (table: WorkKind, which: Prisma.Sql) => tx.$executeRaw(Prisma.sql`
    UPDATE ${Prisma.raw(table)} w SET responsible_id = ${to}::uuid, handed_over_to_owners = w.handed_over_to_owners AND ${toAnOwner}
     WHERE w.owner_id = ${accountId}::uuid AND COALESCE(w.responsible_id, w.requested_by_id) IS NOT DISTINCT FROM ${from}::uuid AND ${which}`);
  const itself = Prisma.sql`w.id = ${id}::uuid`;
  const under = Prisma.sql`${id}::uuid IN (${followedBy('w')})`;
  await hand('session', kind === 'session' ? Prisma.sql`(${itself} OR ${under})` : under);
  if (kind !== 'session') await hand(kind, itself);
  if (kind === 'project') await hand('task', Prisma.sql`w.project_id = ${id}::uuid`);
}
