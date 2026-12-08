import { Prisma } from '@prisma/client';
import type { SessionProjectMembership } from '@orbit/shared';
import type { PrismaService } from '../prisma/prisma.service';

/** Direct membership, in the precedence order in session-list-projects-design.md §2. */
function directProjectMembershipSql(sessionAlias: string): Prisma.Sql {
  const s = Prisma.raw(sessionAlias);
  return Prisma.sql`(
    SELECT jsonb_build_object(
      'projectId', pm_proj.id, 'projectTitle', pm_proj.title, 'projectStatus', pm_proj.status,
      'role', candidate.role
    )
    FROM (
      SELECT pm_p.id, 'COORDINATOR', 1
        FROM project pm_p WHERE pm_p.coordinator_session_id = ${s}.id
      UNION ALL
      -- The platform-driven container a landing subject opens (contract §2.9 LS1/LS6): it belongs
      -- to the project of the subject it represents. The kind is required beside the link because
      -- project_landing.session_id is pre-generated — the row may not exist yet, and a session of
      -- any other kind is never that container.
      SELECT pm_l.project_id, 'LANDING', 2
        FROM project_landing pm_l
        WHERE pm_l.session_id = ${s}.id AND ${s}.kind = 'LANDING'
      UNION ALL
      -- Agent-First Landing §10.2: POLICY_GATE and LANDING_VERIFIER conversations attach to the
      -- project's landing record (kind = 'CONVERSATION', opened_by = 'POLICY_GATE' | 'LANDING_VERIFIER').
      SELECT pm_c.project_id, 'LANDING', 2
        FROM project_landing_candidate pm_c
        WHERE pm_c.policy_session_id = ${s}.id AND ${s}.opened_by = 'POLICY_GATE'
      UNION ALL
      SELECT pm_vc.project_id, 'LANDING', 2
        FROM project_landing_plan_step pm_st
        JOIN project_landing_candidate pm_vc ON pm_vc.id = pm_st.candidate_id
        WHERE pm_st.verifier_session_id = ${s}.id AND ${s}.opened_by = 'LANDING_VERIFIER'
      UNION ALL
      SELECT pm_t.project_id, 'TASK', 3
        FROM task pm_t WHERE pm_t.id = ${s}.task_id
      UNION ALL
      SELECT pm_ct.project_id, 'CONTEXT', 4
        FROM task pm_ct WHERE pm_ct.id = ${s}.context_task_id
      UNION ALL
      SELECT pm_w.project_id, 'JUDGMENT', 5
        FROM project_coordinator_wake pm_w
        WHERE pm_w.session_id = ${s}.id AND pm_w.status = 'SESSION_OPENED'
    ) candidate(project_id, role, priority)
    JOIN project pm_proj ON pm_proj.id = candidate.project_id
    ORDER BY candidate.priority, pm_proj.id
    LIMIT 1
  )`;
}

/** A JSON object or SQL NULL, shared by list, detail and realtime summaries.
 *  Only sessions without direct membership inherit their root's project, as CHILD.
 *  Aliases are caller-owned SQL identifiers, never request input. */
export function sessionProjectMembershipSql(sessionAlias: string): Prisma.Sql {
  const s = Prisma.raw(sessionAlias);
  return Prisma.sql`COALESCE(
    ${directProjectMembershipSql(sessionAlias)},
    (
      SELECT ${directProjectMembershipSql('membership_root')}
             || jsonb_build_object('role', 'CHILD')
      FROM session membership_root
      WHERE membership_root.id = ${s}.root_session_id AND membership_root.id <> ${s}.id
    )
  )`;
}

/** Every session that can be a member of `projectId`, read from that project's own rows through their
 *  indexes: its coordinator, the sessions executing or about its tasks, its open judgment sessions, and
 *  every session whose root is one of those. A superset — precedence can still put one of them in
 *  another project, or keep a child with its own membership out — so it is only ever narrowed by
 *  sessionProjectMembershipSql. Each source of directProjectMembershipSql needs a branch here, and in
 *  projectsMembershipCandidatesSql.
 *
 *  The task branches are joins so the planner can start from either side: from the project's tasks
 *  when it has few, from the sessions that have a task when it has most of them (one production
 *  project holds 98% of all tasks; an array of its task ids took 0.4 s). The `IS NOT NULL` the join
 *  already implies is spelled out because it is what tells the planner how few those sessions are. */
function projectMembershipCandidatesSql(projectId: string): Prisma.Sql {
  return Prisma.sql`
    WITH direct(id) AS (
      SELECT p.coordinator_session_id FROM project p
        WHERE p.id = ${projectId}::uuid AND p.coordinator_session_id IS NOT NULL
      UNION ALL
      SELECT l.session_id FROM project_landing l
        WHERE l.project_id = ${projectId}::uuid
      UNION ALL
      SELECT c.policy_session_id FROM project_landing_candidate c
        WHERE c.project_id = ${projectId}::uuid AND c.policy_session_id IS NOT NULL
      UNION ALL
      SELECT st.verifier_session_id FROM project_landing_plan_step st
        JOIN project_landing_candidate c ON c.id = st.candidate_id
        WHERE c.project_id = ${projectId}::uuid AND st.verifier_session_id IS NOT NULL
      UNION ALL
      SELECT ts.id FROM session ts JOIN task t ON t.id = ts.task_id
        WHERE ts.task_id IS NOT NULL AND t.project_id = ${projectId}::uuid
      UNION ALL
      SELECT cs.id FROM session cs JOIN task t ON t.id = cs.context_task_id
        WHERE cs.context_task_id IS NOT NULL AND t.project_id = ${projectId}::uuid
      UNION ALL
      SELECT w.session_id FROM project_coordinator_wake w
        WHERE w.project_id = ${projectId}::uuid AND w.status = 'SESSION_OPENED' AND w.session_id IS NOT NULL
    )
    SELECT id FROM direct
    UNION
    SELECT child.id FROM session child WHERE child.root_session_id = ANY(ARRAY(SELECT id FROM direct))`;
}

/** projectMembershipCandidatesSql for several projects at once, in one statement however many there are:
 *  the read that places a workspace list's project rows (SessionsService.projectPlacement) asks for all
 *  of them together rather than once a project. The same branches as the one-project form, each over
 *  `= ANY` of the ids; a source added there needs its branch here too. */
export function projectsMembershipCandidatesSql(projectIds: readonly string[]): Prisma.Sql {
  const ids = Prisma.sql`${[...projectIds]}::uuid[]`;
  return Prisma.sql`
    WITH direct(id) AS (
      SELECT p.coordinator_session_id FROM project p
        WHERE p.id = ANY(${ids}) AND p.coordinator_session_id IS NOT NULL
      UNION ALL
      SELECT l.session_id FROM project_landing l
        WHERE l.project_id = ANY(${ids})
      UNION ALL
      SELECT c.policy_session_id FROM project_landing_candidate c
        WHERE c.project_id = ANY(${ids}) AND c.policy_session_id IS NOT NULL
      UNION ALL
      SELECT st.verifier_session_id FROM project_landing_plan_step st
        JOIN project_landing_candidate c ON c.id = st.candidate_id
        WHERE c.project_id = ANY(${ids}) AND st.verifier_session_id IS NOT NULL
      UNION ALL
      SELECT ts.id FROM session ts JOIN task t ON t.id = ts.task_id
        WHERE ts.task_id IS NOT NULL AND t.project_id = ANY(${ids})
      UNION ALL
      SELECT cs.id FROM session cs JOIN task t ON t.id = cs.context_task_id
        WHERE cs.context_task_id IS NOT NULL AND t.project_id = ANY(${ids})
      UNION ALL
      SELECT w.session_id FROM project_coordinator_wake w
        WHERE w.project_id = ANY(${ids}) AND w.status = 'SESSION_OPENED' AND w.session_id IS NOT NULL
    )
    SELECT id FROM direct
    UNION
    SELECT child.id FROM session child WHERE child.root_session_id = ANY(ARRAY(SELECT id FROM direct))`;
}

/** `(sessionProjectMembershipSql(alias) ->> 'projectId')::uuid = projectId`, with the same answer for
 *  every session, but membership is computed only for the candidates above: as a filter, the bare
 *  comparison runs the membership subqueries for every row the rest of the WHERE leaves — every
 *  completed session of the owner, in the Completed view. The candidates, and their children, are
 *  matched with `= ANY` of an array, which stays an index lookup however its size is misestimated;
 *  `IN` lets a misestimate turn it into a scan of the whole table. */
export function sessionInProjectSql(sessionAlias: string, projectId: string): Prisma.Sql {
  const s = Prisma.raw(sessionAlias);
  return Prisma.sql`(
    ${s}.id = ANY(ARRAY(${projectMembershipCandidatesSql(projectId)}))
    AND (${sessionProjectMembershipSql(sessionAlias)} ->> 'projectId')::uuid = ${projectId}::uuid
  )`;
}

export async function readSessionProjectMembership(
  prisma: Pick<PrismaService, '$queryRaw'>,
  sessionId: string,
): Promise<SessionProjectMembership | null> {
  const [row] = await prisma.$queryRaw<Array<{ projectMembership: SessionProjectMembership | null }>>(Prisma.sql`
    SELECT ${sessionProjectMembershipSql('s')} AS "projectMembership"
    FROM session s WHERE s.id = ${sessionId}::uuid
  `);
  return row?.projectMembership ?? null;
}
