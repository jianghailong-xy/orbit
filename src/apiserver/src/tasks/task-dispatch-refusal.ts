import { createHash, randomUUID } from 'node:crypto';

import { CreatorType, Prisma } from '@prisma/client';
import {
  CHECKOUT_REFUSAL_CODES,
  dispatchRefusalNextStep,
  SOURCE_FIX_ACTIONS,
  SOURCE_REFUSAL_CODES,
  SourceRefusalCode,
  TaskDispatchRefusal,
  TaskForkRefusalPlacement,
  uuidToBase62,
} from '@orbit/shared';

import { Logger } from '@nestjs/common';

import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { hiddenFromReaders } from '../auth/work-visibility';
import type { PrismaService } from '../prisma/prisma.service';
import { branchName, LANDED_RESULTS } from '../projects/project-criterion-landing';
import { hasResolvedSource } from '../projects/session-source';

/**
 * A start that never became a run, recorded where somebody will see it.
 *
 * WHAT THIS IS ABOUT
 * ==================
 * A run whose SOURCE is resolved is pinned first and checked out second, and the checkout is where
 * the runner applies the admission gate's last three levels (`setupSourceWorktree`,
 * src/runner-go/worktree.go): the pinned commit must exist (G4), must contain every commit
 * `requiredContains` names (G5), and must take an isolated worktree (G6). A refusal there spawns no
 * engine; the run ends FAILED with `<code>: <reason>` as its error, and that is all the runner says.
 *
 * Until this module, that error was also all there was. The task was never moved — a start does not
 * set IN_PROGRESS, so `reclaimStalledTask` had nothing to reclaim — no exception item was opened,
 * and no wake was written: on 2026-09-23 a project stood still on one of these with nothing in the
 * system saying so except one session's error line, and a generic comment beneath it that said to
 * run the task again, which is the one thing that cannot help (a new start pins the same tip and
 * requires the same commits).
 *
 * So the finalize that ends such a run records the refusal on the TASK — `task.dispatch_refusal`,
 * the shape `TaskDispatchRefusal` gives it — writes the refusal and its next step on the task's
 * timeline instead of the generic failure note, and, once committed, delivers it to the project's
 * standing coordinator conversation (`projects/task-dispatch-refusal.producer.ts`).
 *
 * THE OTHER GATE, WHICH SAID NOTHING FOR LONGER
 * =============================================
 * Resolution is the gate BEFORE the checkout, and it can refuse the same way and just as quietly: a
 * ref that does not exist stops the start at `git fetch` (BASE_REF_NOT_FOUND), before any pin, and
 * the runner reports that refusal through the pin door rather than through a finalized run. Until
 * this record covered it, such a start left the session at REFUSED and NOTHING ELSE — on
 * 2026-09-23 (project 34TsjwkAMVVkeEUwi2IAJ) one kept a session idle for 5.5 hours with the task
 * row untouched, no exception item and no wake row, and was found by a person who happened to look.
 * `freezeSessionSourcePin` records it here now, in the same transaction that refuses the session.
 *
 * WHY THE CHECKOUT'S SESSION CANNOT SAY IT ITSELF
 * ===============================================
 * The refusal is decided after the pin froze, and migration 0231's freeze guard lets a session's
 * `source_state` leave SELECTED only: a PINNED run does not become REFUSED. That is deliberate — the
 * pin is the fact every recovery path reads — and it means the one structured place a checkout
 * refusal could live on the session is closed to it. The error line is where the runner puts it, and
 * this is where it is read. A RESOLUTION refusal has no such problem (its session IS REFUSED, and
 * carries the code), and it is recorded here anyway: the reader who has to see that a task could not
 * start is a reader of the task, and two shapes of the same fact is one shape more than anybody
 * needs.
 *
 * THE PROJECT'S OWN ITEM
 * ======================
 * A task record and a coordinator message still leave the PROJECT silent about a line that cannot
 * be resolved — nothing on it says work has stopped until somebody reads a task. So each door, in
 * the transaction that records the refusal, also opens the project's `SOURCE_UNRESOLVED` exception
 * item (`raiseSourceUnresolvedBlocker`), one row per ref and code: SR50's kind, at the single
 * landing place migration 0231 declared for it. Both of them, because §10.3's claim is about the
 * CODE and not about the gate that produced it: a checkout refusal names a line a person has to
 * change exactly as a resolution refusal does, and a project page that counted only one of the two
 * would go on saying nothing about half the ways a start stops.
 *
 * WHAT THIS DOES NOT DO
 * =====================
 * It does not relax the gate. Nothing here decides whether a run may start: the runner does, on a
 * checkout, with git. This only makes the answer it already gave visible, and names what would
 * change it.
 */

/** The marker the refusal's comment opens with, so a reader of the raw timeline can find them. */
export const DISPATCH_REFUSED_SIGNAL_CODE = 'TASK_DISPATCH_REFUSED';

/** A run whose start was refused, in the columns reading its refusal needs. */
export interface RefusedRunSource {
  id: string;
  sourceState: string;
  sourceRef: string | null;
  sourceBaseSha: string | null;
  sourceRequiredContains: string[];
}

/**
 * The refusal in a failed run's last words, or null when they are anything else.
 *
 * The runner writes a checkout refusal as `<code>: <reason>` (`runSessionProcess`,
 * src/runner-go/session.go). A resolved SOURCE is required for every code but the checkout
 * gate's two: a Legacy (UNBOUND) session's worktree setup refuses with those as well, and since
 * it never reaches resolution they are the only codes its error line can carry. Both halves are
 * required, so an engine whose own error happens to begin with an upper-case word is not mistaken
 * for one, and any §10.1 code counts: the table is the one list of what a SOURCE refusal can be
 * called, and a second, narrower list here would be a copy of it free to fall behind.
 *
 * The checkout is the second of the two gates that can refuse and say nothing: the first is
 * resolution, which stops BEFORE a pin exists and reaches this record through the pin door instead
 * — see `recordDispatchRefusal`.
 */
export function readDispatchRefusal(
  error: string | null | undefined,
  run: Pick<RefusedRunSource, 'sourceState'>,
): { code: SourceRefusalCode; reason: string } | null {
  if (!error) return null;
  const said = /^([A-Z][A-Z_]+): ([\s\S]+)$/.exec(error.trim());
  if (!said || !(SOURCE_REFUSAL_CODES as readonly string[]).includes(said[1]!)) return null;
  const code = said[1] as SourceRefusalCode;
  const reason = said[2]!.trim();
  if (hasResolvedSource(run.sourceState)) return { code, reason };
  // A Legacy (UNBOUND) session never reaches resolution, so the only refusal its error line can
  // carry is the checkout gate's — anything else that merely looks like a code is an engine's
  // words. And there, WORKTREE_REQUIRED can only be an older runner spelling what a current one
  // calls CHECKOUT_FAILED: the Legacy path has no isolation gate to trip (a configuration that
  // cannot isolate DEGRADES to shared rather than refusing), so every checkout refusal it reports
  // is environmental. Classify it as what it is, so the task's record, its comment and the
  // coordinator's message all give the checkout fix rather than "enable isolation".
  if (!(CHECKOUT_REFUSAL_CODES as readonly string[]).includes(code)) return null;
  return { code: code === 'WORKTREE_REQUIRED' ? 'CHECKOUT_FAILED' : code, reason };
}

/**
 * Record the refusal on the task, and on its timeline, inside the transaction that decided it — so
 * one refused start leaves exactly one of each, and a transaction that lost its race leaves neither.
 *
 * TWO DOORS, ONE RECORD
 * =====================
 * `runnerApi.finalize` calls this for a run the runner refused at its CHECKOUT, inside the
 * transaction that settles that run (`readDispatchRefusal` read the code out of the run's last
 * words). `runnerApi.pinSessionSource` calls it for a run the runner refused at RESOLUTION, inside
 * the transaction that moves the session to REFUSED, with what that freeze reported — there the
 * code arrives structured, in the refusal the runner posted, and the session's own column carries it
 * too (SELECTED becomes REFUSED freely; it is the PINNED half of that transition migration 0231
 * freezes).
 *
 * Both gates are the runner's, both end the start with no engine, and a reader of the task should
 * not have to know which of them stopped it to see that it stopped: one column, one shape, one
 * wake, whether the answer came from a checkout or from the fetch that precedes one.
 *
 * The missing commits are the required ones the runner NAMED, less the commit it stood on: a commit
 * is its own ancestor, so the pin is never missing, and it is named in every one of these messages.
 * Reading the list off `requiredContains` rather than parsing the sentence is what keeps this from
 * depending on how the runner phrases it — the only thing taken from the words is which of the
 * commits the session was frozen with they mention. A resolution refusal has no pin at all, so
 * `run.sourceBaseSha` is null and its message names none: the list is empty, not unread.
 */
export async function recordDispatchRefusal(
  tx: Prisma.TransactionClient,
  taskId: string,
  run: RefusedRunSource,
  refused: { code: SourceRefusalCode; reason: string },
  at: Date,
): Promise<TaskDispatchRefusal> {
  const missing = run.sourceRequiredContains.filter(
    (sha) => sha !== run.sourceBaseSha && refused.reason.includes(sha),
  );
  const landedBy = await prerequisitesThatLanded(tx, taskId, missing);
  const refusal: TaskDispatchRefusal = {
    code: refused.code,
    fixAction: SOURCE_FIX_ACTIONS[refused.code],
    refusedAt: at.toISOString(),
    sessionId: run.id,
    baseSha: run.sourceBaseSha,
    ref: run.sourceRef,
    missing: missing.map((sha) => ({ sha, taskId: landedBy.get(sha)?.id ?? null })),
    reason: refused.reason,
  };
  const task = await tx.task.update({
    where: { id: taskId },
    data: { dispatchRefusal: refusal as unknown as Prisma.InputJsonValue },
    select: { assigneeId: true, creatorType: true, creatorId: true },
  });
  await tx.taskComment.create({
    data: {
      taskId,
      authorType: task.assigneeId ? CreatorType.AGENT : task.creatorType,
      authorId: task.assigneeId ?? task.creatorId,
      body: dispatchRefusalComment(refusal, landedBy),
    },
  });
  return refusal;
}

/**
 * §10.3 / SR50's one kind: every SOURCE refusal routes a person to one conclusion — the code line
 * this run was told to start from cannot be resolved, and no retry will change that.
 *
 * The precise code and its executable next step live in the row's `detail`, because the kind is
 * routing vocabulary (which surface, which button) and a kind per code would mean a database CHECK
 * rewrite per error code (SR50).
 */
export const SOURCE_UNRESOLVED_BLOCKER_KIND = 'SOURCE_UNRESOLVED';

/** How long a HUMAN-recovery blocker waits before it reads as overdue (BL5's escalation alarm). */
const HUMAN_BLOCKER_ALARM_MS = 30 * 60 * 1_000;

/**
 * The project's exception item for a refusal this module just recorded on the task.
 *
 * WHY A PROJECT NEEDS IT, WHEN THE TASK ALREADY SAYS IT
 * ====================================================
 * `task.dispatch_refusal` is the task's own record, and the coordinator wake delivers it to the
 * conversation that exists. Neither puts the project itself on the needs-human surface: a project
 * whose integration line does not exist has a task that cannot start, and until this write the
 * project page's blocker count said nothing about it. SR50 named the landing place; this is the
 * write.
 *
 * ONE ROW PER LINE, NOT ONE PER RUN
 * =================================
 * The dedupe key is the project's ref and the refusal code — the two facts a person has to change —
 * under 0125's partial unique index on open rows. Two tasks dispatched from the same missing branch
 * are one thing to fix and one row; a second refusal finds the row already open and writes nothing,
 * so a retried request and a repeated attempt both leave exactly one. `taskIds` names the task this
 * row was opened for: the per-run truth is on each task's own column, which is where a reader of a
 * run looks for it.
 *
 * `subject_type` is PROJECT and not TASK for the same reason: what is unresolved is the project's
 * code binding or the branch it names, and the tasks are what it stops. The readers that ask for a
 * task's blockers by `subjectType = 'TASK'` (integration retries, task attribution) are asking about
 * a task's own problem, which this is not.
 *
 * A task that is in no project has no row to hang this on, and gets none: the refusal is still on
 * the task, which is the only place it can legally be recorded (the column is the same one).
 */
export async function raiseSourceUnresolvedBlocker(
  tx: Prisma.TransactionClient,
  refusal: { taskId: string; code: SourceRefusalCode; run: { sourceRef: string | null } },
  at: Date,
): Promise<string | null> {
  // SR50's one exception: CHECKOUT_FAILED is a machine's own problem — a full disk, a stale
  // path, a checkout that would not come back — and nothing about the project's line. There is
  // no configuration for a person to change and a retry succeeds once the machine has room, so
  // the refusal is recorded on the task and stops there; opening the project's CRITICAL
  // "this line is unresolved" item for it would tell every reader the project stopped when one
  // runner's disk did.
  if (refusal.code === 'CHECKOUT_FAILED') return null;
  const task = await tx.task.findUnique({
    where: { id: refusal.taskId },
    select: { projectId: true },
  });
  if (!task?.projectId) return null;
  const projectId = task.projectId;
  const fixAction = SOURCE_FIX_ACTIONS[refusal.code];
  const ref = refusal.run.sourceRef;
  const detail = { code: refusal.code, fixAction, ref, taskIds: [refusal.taskId] };
  // §11.3: one open episode per key. The project is the index's other half, and the key is the two
  // facts the fix changes — `${kind}:<code>:<ref>`, the spelling `<kind>:<subject>:<id>` variants in
  // this tree use, with the code in the subject's place because a missing ref and an unreachable
  // authority are different fixes on the same line.
  const dedupeKey = `${SOURCE_UNRESOLVED_BLOCKER_KIND}:${refusal.code}:${ref ?? ''}`;
  const conditionVersion = createHash('sha256').update(JSON.stringify(detail)).digest('hex');
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    INSERT INTO "project_blocker" (
      "id", "project_id", "kind", "owner", "recovery", "severity", "required_action",
      "next_check_at", "subject_type", "subject_id", "detail", "dedupe_key",
      "lifecycle_generation", "condition_version", "first_seen_at", "last_seen_at", "updated_at"
    )
    SELECT ${randomUUID()}::uuid, ${projectId}::uuid, ${SOURCE_UNRESOLVED_BLOCKER_KIND},
           'USER'::"project_blocker_owner", 'HUMAN'::"project_blocker_recovery",
           'CRITICAL'::"project_blocker_severity",
           -- The same sentence the task's own comment carries: the blocker, the comment and the
           -- coordinator's message are read by different people and must not disagree about what
           -- to do. It is a fixAction's executable step, not a restatement of the error (BL0).
           ${dispatchRefusalNextStep({ fixAction, ref })},
           ${new Date(at.getTime() + HUMAN_BLOCKER_ALARM_MS)}, 'PROJECT', ${projectId},
           ${JSON.stringify(detail)}::jsonb, ${dedupeKey},
           coalesce(max(blocker."lifecycle_generation"), 0) + 1,
           ${conditionVersion}, ${at}, ${at}, ${at}
      FROM "project_blocker" blocker
     WHERE blocker."project_id" = ${projectId}::uuid
       AND blocker."dedupe_key" = ${dedupeKey}
    ON CONFLICT ("project_id", "dedupe_key") WHERE "resolved_at" IS NULL DO NOTHING
    RETURNING "id"
  `);
  return rows[0]?.id ?? null;
}

/**
 * Which prerequisite landed each of these commits, by the receipts the closure was built from.
 *
 * The receipts `prerequisiteLandingCommits` reads (projects/session-source.ts): a MERGED receipt's
 * commit is where it moved the target, an ALREADY_MERGED one's is the source it found there, and a
 * promotion of the line names the line's commit as its source — so both columns are matched, and
 * the answer does not depend on which of them the closure took.
 */
async function prerequisitesThatLanded(
  tx: Prisma.TransactionClient,
  taskId: string,
  shas: readonly string[],
): Promise<Map<string, { id: string; title: string | null }>> {
  if (shas.length === 0) return new Map();
  const edges = await tx.taskDependency.findMany({
    where: { taskId },
    select: { dependsOnTask: { select: { id: true, title: true, ownerId: true } } },
  });
  if (edges.length === 0) return new Map();
  // One that somebody who reads the task does not see is named there by its id alone.
  const ids = edges.map((edge) => edge.dependsOnTask.id);
  const hidden = await hiddenFromReaders(tx, edges[0]!.dependsOnTask.ownerId, taskId, ids, 'task');
  const prerequisites = new Map(edges.map(({ dependsOnTask: { id, title } }) => [id, { id, title: hidden.has(id) ? null : title }]));
  const receipts = await tx.sessionMergeReceipt.findMany({
    where: {
      taskId: { in: [...prerequisites.keys()] },
      result: { in: [...LANDED_RESULTS] },
      OR: [{ targetShaAfter: { in: [...shas] } }, { sourceSha: { in: [...shas] } }],
    },
    select: { taskId: true, sourceSha: true, targetShaAfter: true },
    orderBy: { createdAt: 'asc' },
  });
  const landedBy = new Map<string, { id: string; title: string | null }>();
  for (const receipt of receipts) {
    const prerequisite = receipt.taskId ? prerequisites.get(receipt.taskId) : undefined;
    if (!prerequisite) continue;
    for (const sha of [receipt.targetShaAfter, receipt.sourceSha]) {
      if (sha && shas.includes(sha) && !landedBy.has(sha)) landedBy.set(sha, prerequisite);
    }
  }
  return landedBy;
}

/**
 * What to do about a refusal, in the words a person or a coordinator acts on.
 *
 * The sentence itself lives in `@orbit/shared` (`source-refusal.ts`) because it now has THREE
 * readers, not two: the task's comment and the coordinator's message below, and the clients' card
 * over the conversation whose run never started. One refusal, one piece of advice — a second copy
 * on either side of this file would be free to drift from the other. Re-exported from here so the
 * callers that already read it from this module keep working.
 */
export { dispatchRefusalNextStep };

/** The note the refusal leaves on the task's own timeline, in place of the generic failure note. */
function dispatchRefusalComment(
  refusal: TaskDispatchRefusal,
  landedBy: ReadonlyMap<string, { id: string; title: string | null }>,
): string {
  const base = refusal.baseSha
    ? `${refusal.ref ? `${branchName(refusal.ref)} @ ` : ''}\`${refusal.baseSha}\``
    : null;
  const missing = refusal.missing.map(({ sha }) => {
    const prerequisite = landedBy.get(sha);
    return prerequisite
      ? `- \`${sha}\`, the landed commit of prerequisite ${prerequisite.title === null ? '' : `“${prerequisite.title}” `}(${uuidToBase62(prerequisite.id)})`
      : `- \`${sha}\``;
  });
  return (
    `<!-- orbit:${DISPATCH_REFUSED_SIGNAL_CODE} -->\n`
    + '**Start refused (recorded by Orbit)**\n\n'
    + `This start did not become a run: the runner refused it before starting an engine, so no engine was started and the task's status was not changed. `
    + 'The refusal code says which gate refused it — resolving the ref this run starts from failed, or the checkout was refused after resolution passed.\n'
    + `The refusal is recorded on the task's dispatchRefusal and delivered to the project's coordinator session (with the coordinator switched off the delivery is refused, but the refusal itself stays).\n\n`
    + `Refusal code: ${refusal.code} (fix: ${refusal.fixAction})\n`
    + (base ? `Pinned commit: ${base}\n` : '')
    + (missing.length > 0 ? `Landed prerequisite commits it does not contain:\n${missing.join('\n')}\n` : '')
    + `\nNext step: ${dispatchRefusalNextStep(refusal)}\n\n`
    + `The runner's own words:\n${refusal.code}: ${refusal.reason}\n\n`
    + `Signal source: ${DISPATCH_REFUSED_SIGNAL_CODE}`
  );
}

/**
 * Another run is away on this task, so the refusal its previous start met is history.
 *
 * Called where every start door puts a run on a task (`TasksService.applyWorkspaceRun`). The
 * condition is what keeps it from racing the run it was called for: a refusal recorded for THIS run
 * — its finalize can in principle commit before this statement does — names this run's session and
 * is left standing. The refused run's own session, comment and wake row stay as they were; only the
 * task stops saying its latest start was refused.
 */
export async function clearDispatchRefusal(
  prisma: PrismaService,
  taskId: string,
  runSessionId: string,
): Promise<boolean> {
  const cleared = await prisma.$executeRaw(Prisma.sql`
    UPDATE "task"
       SET "dispatch_refusal" = NULL, "updated_at" = ${new Date()}
     WHERE "id" = ${taskId}::uuid
       AND "dispatch_refusal" IS NOT NULL
       AND ("dispatch_refusal" ->> 'sessionId') IS DISTINCT FROM ${runSessionId}
  `);
  return cleared > 0;
}

/**
 * A forked task's automatic start refused before any run existed, recorded where somebody will see it.
 *
 * A forked task is pinned to the forking session's machine and may not live in a project with a code
 * binding. The task's own writes refuse both (`assertForkPlacement`), but two changes made elsewhere
 * still reach it: a code binding added to its project, and its fork runner detached from the workspace.
 * Then the session create door refuses (409 FORK_IN_BOUND_PROJECT / FORK_RUNNER_NOT_ATTACHED),
 * and the automatic starters used to log that and offer the task again on every sweep, with nothing on
 * the task saying so.
 *
 * So an automatic start that meets one of those two refusals records it on the task's dispatchRefusal,
 * with the facts it was decided on (`placement`), and writes it on the task's timeline once. The
 * candidate scans leave the task alone while those facts still hold (`FORK_REFUSAL_STANDS_SQL`), and
 * offer it again as soon as any of them changes; a run that is then put on it clears the refusal
 * (`clearDispatchRefusal`), and one refused again records the new facts.
 *
 * Returns the refusal written, or null when the same refusal on the same facts was already recorded.
 */
export async function recordForkDispatchRefusal(
  prisma: PrismaService,
  taskId: string,
  refused: { code: 'FORK_SOURCE_NOT_REACHABLE' | 'FORK_IN_BOUND_PROJECT'; message: string; detached?: boolean },
  at: Date,
): Promise<TaskDispatchRefusal | null> {
  return withTransactionRetry(prisma, async (tx) => {
    // Locked so two automatic doors refused at once leave one record and one comment.
    await tx.$queryRaw`SELECT 1 FROM "task" WHERE "id" = ${taskId}::uuid FOR UPDATE`;
    const task = await tx.task.findUnique({
      where: { id: taskId },
      select: {
        assigneeId: true, projectId: true, creatorType: true, creatorId: true, dispatchRefusal: true,
        forkRunnerId: true,
      },
    });
    if (!task) return null;
    const codebase = task.projectId
      ? await tx.projectCodebase.findFirst({
          where: { projectId: task.projectId, slot: 'primary' },
          select: { id: true },
        })
      : null;
    const machine = task.assigneeId && task.forkRunnerId
      ? await tx.workspaceMachine.findFirst({
          where: { workspaceId: task.assigneeId, runnerId: task.forkRunnerId, deletedAt: null },
          select: { runnerId: true },
        })
      : null;
    if (refused.detached && machine) return null; // Reattached since placement refused.
    const placement: TaskForkRefusalPlacement = {
      assigneeId: task.assigneeId,
      runnerId: machine?.runnerId ?? null,
      projectId: task.projectId,
      codebaseId: codebase?.id ?? null,
    };
    const previous = task.dispatchRefusal as unknown as TaskDispatchRefusal | null;
    if (
      previous?.code === refused.code
      && JSON.stringify(previous.placement ?? null) === JSON.stringify(placement)
    ) {
      return null;
    }
    const refusal: TaskDispatchRefusal = {
      code: refused.code,
      fixAction: SOURCE_FIX_ACTIONS[refused.code],
      refusedAt: at.toISOString(),
      sessionId: null,
      baseSha: null,
      ref: null,
      missing: [],
      reason: refused.message,
      placement,
    };
    await tx.task.update({
      where: { id: taskId },
      data: { dispatchRefusal: refusal as unknown as Prisma.InputJsonValue },
    });
    await tx.taskComment.create({
      data: {
        taskId,
        authorType: task.assigneeId ? CreatorType.AGENT : task.creatorType,
        authorId: task.assigneeId ?? task.creatorId,
        body: forkDispatchRefusalComment(refusal),
      },
    });
    return refusal;
  }, loggedRetry(logger, 'tasks.recordForkDispatchRefusal'));
}

const logger = new Logger('TaskDispatchRefusal');

/** The note a refused forked start leaves on the task's timeline. */
function forkDispatchRefusalComment(refusal: TaskDispatchRefusal): string {
  const fix = refusal.code === 'FORK_IN_BOUND_PROJECT'
    ? 'Move the task to a project without a code binding (or out of any project), or remove the binding.'
    : "Assign the task to a workspace on the forking session's machine, or reattach that machine to its workspace.";
  return (
    `<!-- orbit:${DISPATCH_REFUSED_SIGNAL_CODE} -->\n`
    + '**Start refused (recorded by Orbit)**\n\n'
    + "This task was forked from a session's snapshot, and its automatic start was refused before a run was "
    + "created, so the task's status was not changed. The refusal is recorded on the task's dispatchRefusal.\n\n"
    + `Refusal code: ${refusal.code} (fix: ${refusal.fixAction})\n\n`
    + `Next step: ${fix} Orbit does not start this task automatically again until its assignee, its project, `
    + "its project's code binding or its workspace's machine changes.\n\n"
    + `Why: ${refusal.reason}\n\n`
    + `Signal source: ${DISPATCH_REFUSED_SIGNAL_CODE}`
  );
}

/**
 * A forked task's recorded refusal still stands: every fact it was decided on is as it was. Correlated
 * to an outer `task t`; the automatic candidate scans leave such a task out (`recordForkDispatchRefusal`).
 * COALESCE because a task with no refusal must read as "does not stand", never as NULL.
 */
export const FORK_REFUSAL_STANDS_SQL = Prisma.sql`COALESCE(
  t.dispatch_refusal ->> 'code' IN ('FORK_SOURCE_NOT_REACHABLE', 'FORK_IN_BOUND_PROJECT')
  AND (t.dispatch_refusal -> 'placement' ->> 'assigneeId') IS NOT DISTINCT FROM t.assignee_id::text
  AND (t.dispatch_refusal -> 'placement' ->> 'projectId') IS NOT DISTINCT FROM t.project_id::text
  AND (t.dispatch_refusal -> 'placement' ->> 'runnerId') IS NOT DISTINCT FROM
      (SELECT wm.runner_id::text FROM workspace_machine wm
       WHERE wm.workspace_id = t.assignee_id AND wm.runner_id = t.fork_runner_id AND wm.deleted_at IS NULL)
  AND (t.dispatch_refusal -> 'placement' ->> 'codebaseId') IS NOT DISTINCT FROM
      (SELECT fc.id::text FROM project_codebase fc WHERE fc.project_id = t.project_id AND fc.slot = 'primary'),
  false)`;
