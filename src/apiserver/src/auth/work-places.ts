import { Prisma } from '@prisma/client';
import { idsIn } from './work-redaction';
import { seesAll, viewerFrom, visibleSql, WORK_KINDS, workAmong, type WorkReader } from './work-visibility';

/** A watch says what became of its targets, to the session that asked for it, and so does whatever is its. */
const ofWatch = (watch: string): string => `SELECT w.observer_session_id FROM watch w WHERE w.id = ${watch}
    UNION ALL SELECT t.target_resource_id FROM watch_target t WHERE t.watch_id = ${watch} AND t.state <> 'GONE'`;

/** A sandbox is the session's it works for, or the project's whose landing step it runs, which only its purpose names. */
const ofSandbox = (sandbox: string): string => `COALESCE(${sandbox}.runs_for_session_id, ${sandbox}.created_by_session_id,
    (SELECT k.project_id FROM project_landing_plan_step p JOIN project_landing_candidate k ON k.id = p.candidate_id WHERE p.id =
      substring(${sandbox}.purpose FROM '\\[landingStep:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\]')::uuid))`;

/**
 * What is under a piece of work, table by table (docs/team-design.md §7.1: "Everything under a piece of work follows
 * it and stores nothing of its own"). A request that names a row of one of these by its id reaches the work the row is
 * under, so the door asks work-visibility.ts about that (work-visibility.interceptor.ts).
 *
 * Each value is SQL over the row `c`: the id of the work it is under, or a SELECT of several, all of which a reader has
 * to see. A row with a wider parent is under that one: a project's open item about a task is the project's. An id that
 * only says where something came from puts nothing under it: a comment is its task's, whichever session wrote it. Some
 * rows outlive the work they were under. Once it is deleted for good nothing says whose it was, so nobody sees them.
 *
 * work-places.spec.ts reads the schema and fails on a table that names work and is neither here nor below.
 */
export const UNDER_WORK: Readonly<Record<string, string>> = {
  // A project's.
  coordinator_handoff: 'c.project_id',
  landing_hold: 'c.project_id',
  project_acceptance_criterion_definition: 'c.project_id',
  project_blocker: 'c.project_id',
  project_codebase: 'c.project_id',
  project_convergence_decision: 'c.project_id',
  project_coordinator_wake: 'c.project_id',
  project_criterion_confirmation: 'c.project_id',
  project_fuse_episode: 'c.project_id',
  project_fuse_held_action: 'c.project_id',
  project_handoff_approval: 'SELECT c.from_project_id UNION ALL SELECT c.to_project_id',
  project_integration_job: 'c.project_id',
  project_integration_job_event: '(SELECT j.project_id FROM project_integration_job j WHERE j.id = c.job_id)',
  project_integration_job_log: '(SELECT j.project_id FROM project_integration_job j WHERE j.id = c.job_id)',
  project_landing: 'c.project_id',
  project_landing_candidate: 'c.project_id',
  project_landing_plan: '(SELECT k.project_id FROM project_landing_candidate k WHERE k.id = c.candidate_id)',
  project_landing_plan_step: '(SELECT k.project_id FROM project_landing_candidate k WHERE k.id = c.candidate_id)',
  project_landing_policy: 'c.project_id',
  project_member: 'c.project_id',
  project_merge_evidence: 'c.project_id',
  project_open_item: 'c.project_id',
  project_open_item_delivery: 'c.project_id',
  project_orphan_notice: 'c.project_id',
  project_promotion: 'c.project_id',
  project_promotion_request: 'c.project_id',
  project_ratified_action_intent: 'c.project_id',
  project_ruling: 'c.project_id',
  project_setting_change: 'c.project_id',
  project_standard_set_confirmation: 'c.project_id',
  task_verification_failure: 'c.project_id',

  // A task's.
  task_acceptance_round: 'c.task_id',
  task_attempt: 'c.task_id',
  task_checkpoint: 'c.task_id',
  task_comment: 'c.task_id',
  task_comment_mention_delivery: 'c.task_id',
  task_completion_evidence: 'c.task_id',
  task_completion_evidence_idempotency: 'c.task_id',
  task_convergence_decision: 'c.task_id',
  task_dependency: 'SELECT c.task_id UNION ALL SELECT c.depends_on_task_id',
  task_evidence_decision: 'c.task_id',
  task_legacy_evidence_import: 'c.task_id',
  task_owner_confirmation_claim: 'c.task_id',
  task_owner_confirmation_request: 'c.task_id',
  task_owner_confirmation_review: 'c.task_id',
  task_owner_confirmation_review_record: 'c.task_id',
  task_owner_decision: 'c.task_id',
  task_route_decision: 'COALESCE(c.task_id, c.session_id)',
  task_scope_revision: 'c.task_id',
  task_verification_finding: 'c.task_id',

  // A schedule's.
  schedule_change_request: 'COALESCE(c.schedule_id, c.asked_by_session_id)',
  schedule_finding: 'c.schedule_id',
  schedule_revision: 'c.schedule_id',
  schedule_run: 'c.schedule_id',

  // A task's or a schedule's.
  condition: 'COALESCE(c.task_id, c.schedule_id, c.created_from_session_id)',
  condition_event: '(SELECT COALESCE(k.task_id, k.schedule_id, k.created_from_session_id) FROM condition k WHERE k.id = c.condition_id)',
  condition_sample: '(SELECT COALESCE(k.task_id, k.schedule_id, k.created_from_session_id) FROM condition k WHERE k.id = c.condition_id)',

  // A session's.
  approval: 'c.session_id',
  background_job_wake: 'c.session_id',
  conversation_turn: 'c.session_id',
  // The session a group follows, and who may write to it there. A group that follows none is the team's.
  dingtalk_chat_route: 'c.session_id',
  dingtalk_inbound_event: 'c.session_id',
  dingtalk_message: 'c.session_id',
  dingtalk_outbox: 'c.session_id',
  drive_chat_change: '(SELECT g.session_id FROM drive_chat_change_group g WHERE g.id = c.group_id)',
  drive_chat_change_group: 'c.session_id',
  drive_chat_held_change: '(SELECT g.session_id FROM drive_chat_change_group g WHERE g.id = c.group_id)',
  drive_chat_question: 'c.session_id',
  email_outbox: 'c.session_id',
  feishu_message: 'c.session_id',
  feishu_outbox: 'c.session_id',
  // As dingtalk_chat_route: the session a group follows.
  feishu_chat_route: 'c.session_id',
  feishu_thread: 'c.session_id',
  github_pull_request: 'COALESCE(c.session_id, (SELECT l.project_id FROM project_landing l WHERE l.id = c.landing_id))',
  key_gateway_token: 'c.session_id',
  key_gateway_usage: 'c.session_id',
  owner_card_push: 'c.session_id',
  owner_request: 'c.asked_by_session_id',
  owner_request_secret: 'c.session_id',
  pool_gateway_token: 'c.session_id',
  pool_login_token: 'c.session_id',
  run_event: 'c.session_id',
  session_guest: 'c.session_id',
  session_merge_receipt: 'c.session_id',
  session_message_charge: 'SELECT c.from_session_id UNION ALL SELECT c.to_session_id',
  session_permission_mode_change: 'c.session_id',
  session_request: 'SELECT c.from_session_id UNION ALL SELECT c.to_session_id',
  session_scheduled_wakeup: 'c.session_id',
  session_tag_link: 'c.session_id',
  session_wakeup_loop: 'c.session_id',
  subagent_relay_event: '(SELECT r.session_id FROM subagent_run r WHERE r.id = c.run_id)',
  subagent_run: 'c.session_id',
  subagent_workflow_run: 'c.session_id',
  usage: 'c.session_id',
  wiki_changeset: 'c.session_id',
  wiki_changeset_op: '(SELECT k.session_id FROM wiki_changeset k WHERE k.id = c.changeset_id)',
  wiki_chat_draft: 'c.session_id',
  wiki_dossier: 'c.session_id',
  // The wiki is the team's (below), and what a session proposed becomes the wiki's once it is accepted. `trust` is
  // `proposed` until then, and stays so when it is rejected.
  wiki_entry: `SELECT k.session_id FROM wiki_changeset_op o JOIN wiki_changeset k ON k.id = o.changeset_id
    WHERE o.result_entry_id = c.id AND c.trust = 'proposed'`,
  wiki_note: 'c.session_id',
  // The sandbox a session works in, and what it ran there.
  billing_limit_record: `(SELECT ${ofSandbox('b')} FROM managed_sandbox b WHERE b.id = c.sandbox_id)`,
  managed_sandbox: ofSandbox('c'),
  managed_sandbox_event: `(SELECT ${ofSandbox('b')} FROM managed_sandbox b WHERE b.id = c.sandbox_id)`,
  managed_sandbox_exec: `(SELECT ${ofSandbox('b')} FROM managed_sandbox b WHERE b.id = c.sandbox_id)`,
  // A preview of a sandbox's port. A hosted service's own route names no sandbox, and is the team's (below).
  managed_sandbox_route: `(SELECT ${ofSandbox('b')} FROM managed_sandbox b WHERE b.id = c.sandbox_id)`,
  managed_sandbox_route_auth_code: `(SELECT ${ofSandbox('b')} FROM managed_sandbox_route r JOIN managed_sandbox b ON b.id = r.sandbox_id WHERE r.id = c.route_id)`,
  managed_sandbox_run: `(SELECT ${ofSandbox('b')} FROM managed_sandbox b WHERE b.id = c.sandbox_id)`,

  // A file is the task's it was put on, or the session's it was sent in. One in neither yet is nobody's to find: its id
  // is only in the hands of who uploaded it.
  attachment: 'COALESCE(c.task_id, c.session_id)',
  // Whichever of the three it shows. A link to a wiki, a Drive file or an assistant conversation shows no work.
  share_link: 'COALESCE(c.session_id, c.task_id, c.project_id)',
  watch: ofWatch('c.id'),
  watch_match: ofWatch('c.watch_id'),
  watch_target: ofWatch('c.watch_id'),
  // A Match's delivery names the Match, any other of a watch the watch, and an owner request's ending the request.
  watch_delivery: `${ofWatch('COALESCE(c.watch_id, (SELECT m.watch_id FROM watch_match m WHERE m.id = c.match_id))')}
    UNION ALL SELECT r.asked_by_session_id FROM owner_request r WHERE r.id = c.owner_request_id`,
};

/** The tables that name a session or a task and are under neither, and why. */
export const NOT_UNDER_WORK: Readonly<Record<string, string>> = {
  refresh_token: 'login_session_id is a sign-in of the person, not a session of the account',
  device_token: 'login_session_id is a sign-in of the person, not a session of the account',
  account_health: "the state of one of the team's accounts with a provider (§7.3); the sessions are where it last failed",
  workspace_permission_rule: "a rule of a team workspace; the approval is the card it was saved from",
  agy_hook_trust: "a trust of a runner's hook files, owned by the account; the approval is the card it was saved from",
  help_ask_conversation: 'a question a person put to the help center; the task is the one it was handed to an administrator as',
  help_ask_feedback: 'a report a person sent an administrator from the help center; the task is the one it became',
  help_ask_feedback_update: 'what an administrator, or their agent, told the person who sent the report, or that person\'s reply; the session is where it was written',
  main_checkout_request: "an update of a team workspace's main checkout; the session is who asked",
  managed_service: "a hosted service of the team's, which runs on without the session that asked for it",
  managed_service_release: "a release of a hosted service of the team's",
  managed_service_domain: "a custom domain attached to a hosted service of the team's, which outlives the session that added it",
  // §7.3: Files, the wiki and task lists belong to the team and have no private part. The session is who wrote it.
  drive_entry: 'a file of the team',
  drive_move: 'a file of the team',
  drive_sync: 'a file of the team',
  drive_trash_group: 'a file of the team',
  drive_version: 'a file of the team',
  task_list: "a list of the team's, whose console is the session",
  task_list_revision: "a list of the team's",
  wiki_doc: "the team's wiki",
  wiki_doc_section_version: "the team's wiki",
  wiki_entry_revision: "the team's wiki",
  wiki_exposure: "the team's wiki",
  wiki_maintenance_run: "the team's wiki",
  wiki_plan: "the team's wiki",
  wiki_plan_job: "the team's wiki",
  wiki_plan_proposal: "the team's wiki",
};

const PLACES = Prisma.raw(Object.entries(UNDER_WORK).map(([table, under]) => `SELECT w.id FROM asked
  JOIN "${table}" c ON c.id = asked.id CROSS JOIN LATERAL (${under.startsWith('SELECT') ? under : `SELECT ${under}`}) w(id)`).join(' UNION '));

/**
 * The work that the rows `ids` name are under, whatever table each is a row of: the account's, and what is deleted for
 * good, which `workAmong` then does not find. An id of none of them, or of another account's row, adds nothing.
 */
export async function workOver(db: Pick<Prisma.TransactionClient, '$queryRaw'>, ownerId: string, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const elsewhere = WORK_KINDS.map((kind) => Prisma.sql`EXISTS (SELECT 1 FROM ${Prisma.raw(kind)} w WHERE w.id = over.id AND w.owner_id <> ${ownerId}::uuid)`);
  const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    WITH asked AS MATERIALIZED (SELECT unnest(${[...ids]}::uuid[]) AS id)
    SELECT over.id FROM (${PLACES}) over(id) WHERE over.id IS NOT NULL AND NOT (${Prisma.join(elsewhere, ' OR ')})`);
  return rows.map((row) => row.id);
}

/** Whether a row that `ids` name is hidden work, or under it: what the door asks, for work Orbit does by itself. */
export async function reachesHidden(db: Pick<Prisma.TransactionClient, '$queryRaw'>, reader: WorkReader, ids: ReadonlyArray<string | null>): Promise<boolean> {
  const viewer = viewerFrom(reader);
  if (seesAll(viewer)) return false;
  const named = idsIn(ids);
  const over = await workOver(db, viewer.ownerId, named);
  const work = await workAmong(db, viewer, [...named, ...over]);
  return over.some((id) => !work.has(id)) || [...work.values()].some(({ visible }) => !visible);
}

/**
 * Whether the reader sees all the work the row `alias` of `table` is under, for a WHERE that already names the account:
 * `visibleSql` for a row of a table above. `alias` is the caller's own SQL, never request input.
 */
export function visibleUnderSql(reader: WorkReader, table: string, alias: string): Prisma.Sql {
  const viewer = viewerFrom(reader);
  if (seesAll(viewer)) return Prisma.sql`TRUE`;
  const under = UNDER_WORK[table];
  const seen = WORK_KINDS.map((kind) => Prisma.sql`EXISTS (SELECT 1 FROM ${Prisma.raw(kind)} wv_work
    WHERE wv_work.id = wv_over.id AND ${visibleSql(viewer, kind, 'wv_work')})`);
  // The row is given the name `c` the table above calls it by, whatever its name is out there: one of the caller's could
  // be one the SQL above uses for a row of its own.
  return Prisma.sql`NOT EXISTS (SELECT 1 FROM (SELECT ${Prisma.raw(alias)}.*) c
    CROSS JOIN LATERAL (${Prisma.raw(under.startsWith('SELECT') ? under : `SELECT ${under}`)}) wv_over(id)
    WHERE wv_over.id IS NOT NULL AND NOT (${Prisma.join(seen, ' OR ')}))`;
}

/**
 * What to add to the `where` of a list of a table above so that it holds only what the reader sees: the ids, read first,
 * because some of what a row is under has no relation a `where` could follow. `among` is the rest of that read's WHERE
 * over the row `c`, in the list's order and to its limit. Empty, and nothing is read, for one who sees all of it.
 */
export async function seenAmong(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>, reader: WorkReader, table: string, among: Prisma.Sql,
): Promise<{ id?: { in: string[] } }> {
  if (seesAll(viewerFrom(reader))) return {};
  const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT c.id FROM ${Prisma.raw(`"${table}"`)} c WHERE ${visibleUnderSql(reader, table, 'c')} AND ${among}`);
  return { id: { in: rows.map(({ id }) => id) } };
}
