import { ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PermissionMode, uuidToBase62 } from '@orbit/shared';
import {
  isWiderThanStarter,
  modeLimitsWhatItStarts,
  resolvePermissionMode,
  runningPermissionMode,
  widerSessionRefusal,
} from '../common/permission-mode';
import { preferencesHolderOf, WORK_PREFERENCES } from '../auth/work-people';
import { heldFilter } from '../common/session-release';

/**
 * What a session may do to another session that already exists: give it a turn, or end, complete,
 * delete, merge or move it (docs/session-request-reply-contract.md §2.5).
 *
 * A session runs a turn in its own mode, whoever asked for the turn. So a session that may do less than
 * another reaches it only as far as this says, by the comparison that holds a session to what it may
 * start (`isWiderThanStarter`): the caller by the mode it is actually running in (owner ruling R3,
 * `runningPermissionMode`), the target by its stored mode, a null one read as the account's default — the mode its
 * next turn is handed:
 *
 *   | The caller's running mode        | Target no wider | Target wider, directly related | Target wider, unrelated |
 *   |----------------------------------|-----------------|--------------------------------|-------------------------|
 *   | Auto, Bypass                     | allowed         | allowed                        | allowed                 |
 *   | Default, Accept Edits, Don't Ask | allowed         | allowed, the message says so   | refused                 |
 *   | Plan                             | allowed         | refused                        | refused                 |
 *
 * The check is here and not in a tool, so an MCP call, the CLI and a bare HTTP request meet the same one.
 * `session_reply` is not held to it: the wider session asked first. A session acting on itself is not
 * either, and neither is anything with no session behind it: the owner's own doors and the platform's
 * deliveries never come through here, and a credential with no session in it has no mode to compare.
 *
 * Direct relations are read from the server's own records when the call is made, and nothing a caller
 * sends says what they are (`directlyRelated`). Nor can a narrower session write them: the one record it
 * could reach is which project a task is in, and `assertMayMoveRuns` holds that door.
 *
 * A run also ends with its task, so what its task's doors would stop is asked the same question, with the
 * same answer: writing the task CANCELLED (`TasksService.update`), deleting it (`TasksService.remove`) and
 * deleting its list (`TaskListsService.remove`). Those doors ask of each live run they would end, and
 * of nothing else: a task with no live run, or one no wider than the caller, goes on as it did.
 *
 * So does what settles another task. Writing or deleting a task can make the plan that recomputes tasks from
 * each other (projects/task-aggregation.ts) move a different task to DONE, and the run working that one ends with it:
 * those doors ask of it with the plan itself (`tasksSettledBy`), a run writing its own task included.
 *
 * So does what answers a run's work. A CONFIRM (`TaskCompletionEvidenceService.decide`) or a verdict
 * (`TasksService.update`) that settles a task ends the run working it. A SEND_BACK and a confirmation return
 * (`OwnerConfirmationReviewService.returnToRun`) hand the run the caller's words as its next turn. Each asks last,
 * inside the transaction that writes it and past every refusal of its own, so a refused answer writes nothing and a
 * version already answered keeps the answer it had. An answer that ends nothing and gives no turn asks nothing.
 *
 * The run of a verification task is held to one rule more, whatever the sender's mode: only its project's
 * coordinator and the judgment sessions opened for that project may write to it, because what it finds is
 * worth only as much as nobody having told it what to find.
 */

/** What a caller is doing to the target. `words` finishes "may not ...". */
const ACTS = {
  message: { words: 'send it a message', carriesMessage: true },
  interruptWithMessage: { words: 'interrupt it with a message', carriesMessage: true },
  interrupt: { words: 'interrupt it', carriesMessage: false },
  end: { words: 'end it', carriesMessage: false },
  complete: { words: 'complete it', carriesMessage: false },
  delete: { words: 'delete it', carriesMessage: false },
  merge: { words: 'merge it', carriesMessage: false },
  move: { words: 'move it', carriesMessage: false },
  resumeRun: { words: 'hand it this task', carriesMessage: false },
  cancelTask: { words: 'end it by cancelling its task', carriesMessage: false },
  deleteTask: { words: 'end it by deleting its task', carriesMessage: false },
  deleteList: { words: 'end it by deleting the list its task is in', carriesMessage: false },
  confirmEvidence: { words: 'end it by confirming its evidence', carriesMessage: false },
  writeVerdict: { words: 'end it by writing its verdict', carriesMessage: false },
  settleTask: { words: 'end it by settling its task', carriesMessage: false },
  sendBackEvidence: { words: 'send its evidence back to it', carriesMessage: true },
  returnConfirmation: { words: 'return its confirmation request to it', carriesMessage: true },
} as const;

export type SessionAct = keyof typeof ACTS;

export const VERIFIER_MESSAGE_REFUSED_CODE = 'VERIFIER_MESSAGE_REFUSED';

type ReachDb = Pick<
  Prisma.TransactionClient,
  'session' | 'project' | 'projectCoordinatorWake' | 'sessionRequest' | 'conversationTurn'
>;

const REACH_SELECT = {
  id: true,
  permissionMode: true,
  actualPermissionMode: true,
  engine: true,
  parentSessionId: true,
  ...WORK_PREFERENCES,
  task: { select: { projectId: true, verifiesTaskId: true, creatorSessionId: true } },
} as const;

interface ReachRow {
  id: string;
  permissionMode: string | null;
  actualPermissionMode: string | null;
  engine: string | null;
  parentSessionId: string | null;
  responsible: { preferences: unknown } | null;
  owner: { user: { preferences: unknown } | null };
  task: { projectId: string | null; verifiesTaskId: string | null; creatorSessionId: string | null } | null;
}

/** Whether this session coordinates that project: its coordinator, or a judgment session a wake opened for it. */
async function coordinatesProject(
  db: ReachDb,
  ownerId: string,
  sessionId: string,
  projectId: string,
): Promise<boolean> {
  const standing = await db.project.findFirst({
    where: { id: projectId, ownerId, coordinatorSessionId: sessionId },
    select: { id: true },
  });
  if (standing) return true;
  const opened = await db.projectCoordinatorWake.findFirst({
    where: { projectId, sessionId, status: 'SESSION_OPENED' },
    select: { id: true },
  });
  return opened != null;
}

/**
 * Direct, and read from nothing a caller wrote: a run and its project's coordinator or a judgment session
 * opened for that project; a parent and its child; the session that filed a task and that task's run; and
 * a target with an open request waiting on the caller. The first three go both ways. The last goes one
 * way, because only the session waiting is waiting.
 */
async function directlyRelated(db: ReachDb, ownerId: string, caller: ReachRow, target: ReachRow): Promise<boolean> {
  if (caller.parentSessionId === target.id || target.parentSessionId === caller.id) return true;
  if (caller.task?.creatorSessionId === target.id || target.task?.creatorSessionId === caller.id) return true;
  if (caller.task?.projectId && await coordinatesProject(db, ownerId, target.id, caller.task.projectId)) return true;
  if (target.task?.projectId && await coordinatesProject(db, ownerId, caller.id, target.task.projectId)) return true;
  const waiting = await db.sessionRequest.findFirst({
    where: { ownerId, fromSessionId: target.id, toSessionId: caller.id, state: 'OPEN' },
    select: { id: true },
  });
  return waiting != null;
}

function verifierMessageRefusal(target: ReachRow): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    error: 'Forbidden',
    code: VERIFIER_MESSAGE_REFUSED_CODE,
    message: target.task?.projectId
      ? `Session ${uuidToBase62(target.id)} is the run of a verification task, which takes messages only from its `
        + "project's coordinator and the judgment sessions opened for that project. Nothing was sent. Tell the coordinator "
        + 'what it should know with project_send, or ask the account owner.'
      : `Session ${uuidToBase62(target.id)} is the run of a verification task in no project, which takes no session's `
        + 'messages. Nothing was sent. Ask the account owner.',
  });
}

/** What a caller of this mode can do instead of this act, for the refusal. */
function nextStep(callerMode: string, act: SessionAct): string {
  if (act === 'returnConfirmation') {
    return 'Record what must change with task_confirmation_review instead, under needsYou or notChecked: that gives the '
      + 'run no turn, and the account owner reads it on their card. Or ask the account owner to switch this session\'s mode.';
  }
  return callerMode === PermissionMode.PLAN
    ? 'Write what you want done into your plan, or ask the account owner to switch this session\'s mode. If that '
      + 'session is waiting on your answer, session_reply still reaches it.'
    : 'The two are not directly related. Ask your own coordinator to do this, with project_send if this session runs '
      + 'a task in a project, or ask the account owner to switch this session\'s mode.';
}

/**
 * Refuse what the rule above refuses. Answers whether the caller is the narrower of the two, which is what
 * makes a paused run's brief say so (session-message.ts `readBriefSender`): a brief is no session's message, so
 * nothing else would.
 *
 * `clientTurnId` is the key of a message sent by `createTurn` or `resume`. A retry of one already filed from this
 * session is answered with the turn it filed, whatever has changed since: a committed operation owns its key, so
 * only a new one is held to this, and both of those verbs write nothing for a key they already hold. Read only when
 * about to refuse, so it costs an ordinary send nothing. An interrupt passes none: its verb acts on any key it has
 * no interrupt under, so a message filed under that key says nothing about whether this call is a retry.
 *
 * A caller or a target this account does not have is left to the door, whose own answer that is.
 */
export async function assertSessionMayReach(
  db: ReachDb,
  ownerId: string,
  callerSessionId: string,
  targetSessionId: string,
  act: SessionAct,
  clientTurnId?: string,
): Promise<{ narrower: boolean }> {
  if (callerSessionId === targetSessionId) return { narrower: false };
  const rows: ReachRow[] = await db.session.findMany({
    where: { id: { in: [callerSessionId, targetSessionId] }, ownerId },
    select: REACH_SELECT,
  });
  const caller = rows.find((row) => row.id === callerSessionId);
  const target = rows.find((row) => row.id === targetSessionId);
  if (!caller || !target) return { narrower: false };

  const refuse = async (refusal: ForbiddenException): Promise<{ narrower: boolean }> => {
    if (clientTurnId) {
      const filed = await db.conversationTurn.findFirst({
        where: { sessionId: target.id, clientTurnId, senderSessionId: caller.id },
        select: { id: true },
      });
      if (filed) return { narrower: false };
    }
    throw refusal;
  };

  if (
    ACTS[act].carriesMessage
    && target.task?.verifiesTaskId
    && !(target.task.projectId && await coordinatesProject(db, ownerId, caller.id, target.task.projectId))
  ) {
    return refuse(verifierMessageRefusal(target));
  }

  const callerMode = runningPermissionMode(caller, preferencesHolderOf(caller));
  const targetMode = resolvePermissionMode(target.permissionMode, preferencesHolderOf(target));
  if (!isWiderThanStarter({ mode: callerMode, engine: caller.engine }, targetMode, target.engine)) {
    return { narrower: false };
  }
  if (callerMode !== PermissionMode.PLAN && await directlyRelated(db, ownerId, caller, target)) {
    return { narrower: true };
  }
  return refuse(widerSessionRefusal(
    callerMode,
    uuidToBase62(target.id),
    targetMode,
    target.engine,
    ACTS[act].words,
    nextStep(callerMode, act),
  ));
}

/**
 * Whether this session may end what a task reaching DONE ends: each live run doing its work, by the reaper's rule, which
 * leaves a session only reading the task alone. Asked in the transaction of the write that would settle it.
 */
export async function assertMayEndWorkingRuns(
  db: ReachDb,
  ownerId: string,
  callerSessionId: string,
  taskId: string,
  act: 'confirmEvidence' | 'writeVerdict' | 'settleTask',
): Promise<void> {
  const runs = await db.session.findMany({
    where: { ownerId, taskId, startsTaskWork: true, ...heldFilter() },
    select: { id: true },
  });
  for (const run of runs) await assertSessionMayReach(db, ownerId, callerSessionId, run.id, act);
}

/**
 * Moving a task into a project makes that project's coordinator and judgment sessions directly related to every
 * session of the task, ended ones included, since `resume` brings those back. So a session narrower than one of them
 * may not do it, whatever it is to them already: it would be making the relation that lets it reach them. A task with
 * no session is not held here: what its run may be is the ceiling on starting one.
 */
export async function assertMayMoveRuns(
  db: Pick<Prisma.TransactionClient, 'session'>,
  ownerId: string,
  callerSessionId: string,
  taskId: string,
): Promise<void> {
  const caller = await db.session.findFirst({
    where: { id: callerSessionId, ownerId },
    select: { permissionMode: true, actualPermissionMode: true, engine: true, ...WORK_PREFERENCES },
  });
  if (!caller) return;
  const callerMode = runningPermissionMode(caller, preferencesHolderOf(caller));
  if (!modeLimitsWhatItStarts(callerMode)) return;
  const runs = await db.session.findMany({
    where: { ownerId, taskId, id: { not: callerSessionId } },
    select: { id: true, permissionMode: true, engine: true, ...WORK_PREFERENCES },
    orderBy: { createdAt: 'desc' },
  });
  for (const run of runs) {
    const runMode = resolvePermissionMode(run.permissionMode, preferencesHolderOf(run));
    if (isWiderThanStarter({ mode: callerMode, engine: caller.engine }, runMode, run.engine)) {
      throw widerSessionRefusal(
        callerMode,
        uuidToBase62(run.id),
        runMode,
        run.engine,
        'move its task into a project',
        "A task's project decides who is directly related to its run, so a narrower session does not choose it. Ask "
          + "the account owner to move the task, or to switch this session's mode.",
      );
    }
  }
}
