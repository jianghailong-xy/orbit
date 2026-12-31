import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ProjectStatus, TaskStatus } from '@prisma/client';
import {
  type ProjectStartRecord,
  type ProjectStartSettingKey,
  type ProjectStartSettings,
  type ProjectStartedCard,
  uuidToBase62,
} from '@orbit/shared';

import type { PrismaService } from '../prisma/prisma.service';
import type { SessionsService } from '../sessions/sessions.service';
import { branchName, PROJECT_FOLDER_SELECT, projectFolderNotGit } from './project-criterion-landing';
import { startCheckSummary } from './project-start-request';
import { SESSION_ENDING_SELECT, sessionHasEnded } from './project-open-item';

/**
 * The owner's project-motion presses, told to the conversation the project is coordinated from.
 *
 * §0 — WHY THE PLATFORM SAYS IT
 * =============================
 * A start (`ProjectAcceptanceService.startProject`, and "Start the project" on the older card,
 * which starts it with the default settings) writes the project's `started_at` and the settings it
 * runs with, and Resume project lifts the owner's pause. Either press lets Orbit start this
 * project's tasks — the ones opted into auto-run, and no others.
 * A coordinator that filed its tasks to be started by hand and then waited for the owner's go-ahead
 * was never told the go-ahead came: the press spoke to the dispatcher, and the one party holding
 * the work was a conversation it never reached. On 2026-09-23 a project was started with all eight
 * of its tasks held that way, its coordinator parked on a question, and nothing moved.
 *
 * §1 — WHAT IT SAYS, AND WHAT IT DOES NOT
 * =======================================
 * The fact, and the open tasks nothing will start except the coordinator. It is not a stand-in for
 * any other answer: the press authorized work on the project and answered no question the
 * coordinator put to the owner, and the message says so — a coordinator still waiting on the owner
 * puts its question back in front of them instead of waiting in silence.
 *
 * §2 — ONCE PER FACT, AND NEVER A REVIVAL
 * =======================================
 * Starts and resumes are keyed by what the press wrote, so a replay collapses onto the turn already
 * written. Pause uses the same prefix and fact rule through `projectPausedTurnId`, and so does an
 * owner's DONE that stopped standing (`projectReopenedTurnId`, keyed by the record and why). A
 * conversation that has ended is not revived to be told (`sessionHasEnded`), and a project with no
 * conversation has nobody to tell. A turn is a notification, not an interrupt: a coordinator in the
 * middle of a turn reads this when that turn ends.
 *
 * §3 — STARTS GET A CARD; PAUSE AND RESUME STAY MESSAGES
 * ======================================================
 * The words are for the agent. A client draws CONFIRMATION from `ProjectStartedCard`, recorded
 * beside the runner's echo and on the queued turn (`readProjectStartedCard`), and so is a SWITCH
 * turn stored while an older client's Automatic switch could still turn a project on: nothing
 * writes one since every project is Automatic (docs/all-projects-automatic-design.md §3.4), and
 * the stored ones are served as stored. Resume is
 * recognised from its key but deliberately returns no card, and Pause is not read as a start at
 * all, so old and new clients draw both as ordinary system messages rather than “Project started”.
 */

/** How many held tasks the message names before it counts the rest. */
export const PROJECT_STARTED_LISTED_TASKS = 20;

/** An open task nothing will start but the coordinator, as the message names it. */
export interface HeldTask {
  id: string;
  title: string;
}

/**
 * Which press made the project move: the owner starting it or resuming one pause episode — each
 * keyed by what that press wrote, so one fact is told once.
 *
 * A start that recorded the settings it left the project with carries them as `record` (the
 * confirmation's `started_with`), and `lineLocked` when its integration line had already started and
 * so stayed where it was.
 */
export type ProjectStart =
  | {
    by: 'CONFIRMATION';
    confirmationId: string;
    criteriaCount: number;
    at: Date;
    record?: ProjectStartRecord;
    lineLocked?: boolean;
  }
  | { by: 'RESUME'; pausedAt: Date; at: Date };

/** Every project-motion notification's client id starts here. */
export const PROJECT_STARTED_TURN_PREFIX = 'project-started:v1:';

/** The `clientTurnId` of the one turn that tells a coordinator about one start or resume. §3. */
export function projectStartedTurnId(projectId: string, start: ProjectStart): string {
  if (start.by === 'CONFIRMATION') {
    return `${PROJECT_STARTED_TURN_PREFIX}confirmation:${start.confirmationId}`;
  }
  return `${PROJECT_STARTED_TURN_PREFIX}resume:${projectId}:${start.pausedAt.getTime()}`;
}

/** The one turn that says the owner paused this pause episode. It deliberately has no start card. */
export function projectPausedTurnId(projectId: string, pausedAt: Date): string {
  return `${PROJECT_STARTED_TURN_PREFIX}pause:${projectId}:${pausedAt.getTime()}`;
}

/** Why an owner's DONE stopped standing (`project-done-derived.ts`): the criteria it was recorded
 *  against changed, or a task serving one of them was reopened after it was recorded. */
export type ProjectReopenReason =
  | { kind: 'CRITERIA_CHANGED'; currentDigest: string }
  | { kind: 'SERVING_TASK_REOPENED'; taskId: string; taskTitle: string }
  /** The owner answered Reopen on a PROJECT_REOPEN card (docs/project-reopen-request-design.md §4.2). */
  | { kind: 'OWNER_REOPENED_ON_REQUEST'; requestId: string; plannedWork: string };

/** The one turn that says this owner's record was reopened, keyed by the record and the reason. It
 *  deliberately has no start card. */
function projectReopenedTurnId(
  projectId: string,
  doneAt: Date,
  reason: ProjectReopenReason,
): string {
  const fact = reason.kind === 'CRITERIA_CHANGED'
    ? `criteria:${reason.currentDigest}`
    : reason.kind === 'SERVING_TASK_REOPENED' ? `task:${reason.taskId}` : `request:${reason.requestId}`;
  return `${PROJECT_STARTED_TURN_PREFIX}reopened:${projectId}:${doneAt.getTime()}:${fact}`;
}

/** What the coordinator is told: the fact, why, and that recording it done again is the owner's. */
function projectReopenedMessage(input: {
  projectId: string;
  projectTitle: string;
  reason: ProjectReopenReason;
}): string {
  if (input.reason.kind === 'OWNER_REOPENED_ON_REQUEST') {
    return [
      'From Orbit · project reopened',
      `Project “${input.projectTitle}” (${uuidToBase62(input.projectId)}) is OPEN again: the owner reopened it `
        + `on a reopen request (${uuidToBase62(input.reason.requestId)}) another session filed with `
        + `project_request_reopen. The work it plans to add: “${input.reason.plannedWork}”`,
      'Read the criteria and the work as they are now; when the project is done again, ask the owner '
        + 'to record it — that is theirs to do.',
    ].join('\n\n');
  }
  const why = input.reason.kind === 'CRITERIA_CHANGED'
    ? 'its acceptance criteria changed after the owner recorded it done, so that record no longer '
      + 'covers the criteria that stand now'
    : `“${input.reason.taskTitle}” (${uuidToBase62(input.reason.taskId)}), a task serving one of `
      + 'its criteria, was reopened after the owner recorded it done';
  return [
    'From Orbit · project reopened',
    `Project “${input.projectTitle}” (${uuidToBase62(input.projectId)}) is OPEN again: ${why}.`,
    'The owner’s DONE record no longer stands. Read the criteria and the work as they are now; '
      + 'when the project is done again, ask the owner to record it — that is theirs to do.',
  ].join('\n\n');
}

/** The start or resume a turn tells of, as its key names it. Only a turn stored before every
 *  project was Automatic names a SWITCH. */
export type ProjectStartKey =
  | { by: 'CONFIRMATION'; confirmationId: string }
  | { by: 'SWITCH'; projectId: string; configRevision: string }
  | { by: 'RESUME'; projectId: string; pausedAt: Date };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The start or resume a turn tells of, read back off its own key — or null for any other turn.
 *
 * Every reader that is not one of these answers null, and a key that only looks like one does too:
 * this runs on the event-ingest path, where a throw costs a batch of somebody's transcript, and an
 * id that is not a uuid would be one — the database refuses to compare it.
 */
export function projectStartOfTurn(clientTurnId: string | null | undefined): ProjectStartKey | null {
  if (typeof clientTurnId !== 'string' || !clientTurnId.startsWith(PROJECT_STARTED_TURN_PREFIX)) {
    return null;
  }
  const [by, id, fact, ...rest] = clientTurnId
    .slice(PROJECT_STARTED_TURN_PREFIX.length)
    .split(':');
  if (rest.length > 0 || !id || !UUID.test(id)) return null;
  if (by === 'confirmation' && fact === undefined) {
    return { by: 'CONFIRMATION', confirmationId: id };
  }
  if (by === 'switch' && fact !== undefined && /^\d+$/.test(fact)) {
    return { by: 'SWITCH', projectId: id, configRevision: fact };
  }
  if (by === 'resume' && fact !== undefined && /^\d+$/.test(fact)) {
    const epoch = Number(fact);
    if (!Number.isSafeInteger(epoch)) return null;
    const pausedAt = new Date(epoch);
    if (Number.isNaN(pausedAt.getTime())) return null;
    return { by: 'RESUME', projectId: id, pausedAt };
  }
  return null;
}

type StartReader = Pick<PrismaService, 'project' | 'task' | 'projectStandardSetConfirmation'>;

/** The open tasks nothing starts but the coordinator: the message's list and the card's. */
async function readHeldTasks(
  prisma: Pick<PrismaService, 'task'>,
  projectId: string,
): Promise<{ held: HeldTask[]; heldCount: number }> {
  const where = { projectId, status: TaskStatus.OPEN, autoRunWhenReady: false };
  const held = await prisma.task.findMany({
    where,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: PROJECT_STARTED_LISTED_TASKS,
    select: { id: true, title: true },
  });
  return { held, heldCount: await prisma.task.count({ where }) };
}

/**
 * The card an actual project-start turn is drawn as (§3), or null for Resume and when its key names
 * nothing of this owner's — a confirmation or a project that is gone, or somebody else's.
 */
export async function readProjectStartedCard(
  prisma: StartReader,
  ownerId: string | null | undefined,
  key: ProjectStartKey,
): Promise<ProjectStartedCard | null> {
  // Resume uses the same fact-keyed delivery path, but it is not a project start. Returning no
  // payload leaves web and both native clients drawing its prose as an ordinary system message.
  if (!ownerId || key.by === 'RESUME') return null;
  let projectId: string;
  let criteriaCount: number | null = null;
  let confirmedById: string | null = null;
  // What the start recorded beside its confirmation (`project-start.ts`): only a start's
  // confirmation has one, and a card carries it only then.
  let record: ProjectStartRecord | null = null;
  if (key.by === 'CONFIRMATION') {
    const confirmation = await prisma.projectStandardSetConfirmation.findFirst({
      where: { id: key.confirmationId, ownerId },
      select: { projectId: true, criteriaMaterial: true, startedWith: true, confirmedById: true },
    });
    if (!confirmation) return null;
    projectId = confirmation.projectId;
    confirmedById = confirmation.confirmedById;
    criteriaCount = Array.isArray(confirmation.criteriaMaterial)
      ? confirmation.criteriaMaterial.length
      : null;
    record = confirmation.startedWith as unknown as ProjectStartRecord | null;
  } else {
    projectId = key.projectId;
  }
  const project = await prisma.project.findFirst({
    where: { id: projectId, ownerId },
    select: { title: true },
  });
  if (!project) return null;
  return {
    by: key.by,
    projectId,
    projectTitle: project.title,
    criteriaCount,
    confirmedById,
    ...(await readHeldTasks(prisma, projectId)),
    ...(record ? { settings: record.settings, differsFromRequest: record.differsFromRequest } : {}),
  };
}

/** The words a setting goes by when the message names it as different. `automatic` is never one
 *  any more (`differingStartSettings` leaves it out); the type still lists it for stored records. */
const SETTING_NAMES: Record<ProjectStartSettingKey, string> = {
  line: 'the integration line',
  automatic: 'Automatic',
  maxConcurrentTasks: 'the concurrency limit',
  mergeCheckCommand: 'the merge check',
};

/** The settings a start left the project with, in one line, as the message says them. "main" is
 *  the project's main branch by its name when the start recorded one. */
function projectStartSettingsLine(settings: ProjectStartSettings, folderNotGit: boolean): string {
  const line = settings.line === 'PROJECT_BRANCH'
    ? `tasks land on the project branch ${
      settings.projectBranchName ? branchName(settings.projectBranchName) : 'of its own'} first`
    : `tasks land directly into ${settings.upstreamRef ? branchName(settings.upstreamRef) : 'main'}`;
  const tasks = settings.maxConcurrentTasks === 1 ? 'task' : 'tasks';
  const atMost = `at most ${settings.maxConcurrentTasks} ${tasks} at a time`;
  if (folderNotGit) return `Orbit merges nothing, since the folder is not a git repository · ${atMost}`;
  return [
    line,
    atMost,
    settings.landingPolicy
      ? startCheckSummary(settings)
      : settings.mergeCheckCommand ? `merge check \`${settings.mergeCheckCommand}\`` : 'no merge check',
  ].join(' · ');
}

/** The message's words. `held` is at most `PROJECT_STARTED_LISTED_TASKS` of `heldCount`. */
export function projectStartedMessage(input: {
  projectId: string;
  projectTitle: string;
  start: ProjectStart;
  held: readonly HeldTask[];
  heldCount: number;
  /** Orbit lands nothing for this project (`projectFolderNotGit`). */
  folderNotGit?: boolean;
}): string {
  const { start } = input;
  const project = `project “${input.projectTitle}” (${uuidToBase62(input.projectId)})`;
  const at = start.at.toISOString();
  const what = start.by === 'CONFIRMATION'
    ? `The account owner confirmed the ${start.criteriaCount} acceptance `
      + `${start.criteriaCount === 1 ? 'criterion' : 'criteria'} of ${project} and started it at ${at}.`
    : `The account owner resumed ${project} at ${at}.`;
  const paragraphs = [
    start.by === 'CONFIRMATION' ? 'From Orbit · project started' : 'From Orbit · project resumed',
    `${what} From now on Orbit starts this project’s tasks that are set to run on their own `
      + '(autoRunWhenReady), within its concurrency limit.',
  ];
  // What the start set, and what of it is not what the start was asked for — the part a
  // coordinator that suggested settings needs in order to know what the owner changed.
  if (start.by === 'CONFIRMATION' && start.record) {
    const { settings, differsFromRequest } = start.record;
    let told = `It runs with: ${projectStartSettingsLine(settings, input.folderNotGit === true)}.`;
    if (differsFromRequest.length > 0) {
      told += ` Different from what the start asked for: ${
        differsFromRequest.map((key) => SETTING_NAMES[key]).join(', ')}.`;
      if (start.lineLocked && differsFromRequest.includes('line')) {
        told += ' Its integration line had already started, so it stays where it was.';
      }
    }
    paragraphs.push(told);
  }
  if (input.heldCount === 0) {
    paragraphs.push(
      'None of its open tasks is set to be started by hand, so none of them is waiting on you.',
    );
  } else {
    const one = input.heldCount === 1;
    const lines = input.held.map((task) => `- ${task.title} (${uuidToBase62(task.id)})`);
    const rest = input.heldCount - input.held.length;
    if (rest > 0) {
      lines.push(`- …and ${rest} more (task_list with projectId: ${uuidToBase62(input.projectId)})`);
    }
    paragraphs.push(
      `${input.heldCount} of its open tasks ${one ? 'is' : 'are'} set to be started by hand `
        + `(autoRunWhenReady=false), so nothing starts ${one ? 'it' : 'them'} unless you do:\n`
        + lines.join('\n'),
      'If you were holding them for this go-ahead, start them with task_start, or set '
        + 'autoRunWhenReady with task_update on the ones that may start by themselves.',
    );
  }
  paragraphs.push(
    `${start.by === 'CONFIRMATION' ? 'Starting the project' : 'Resuming the project'} answered nothing `
      + 'else: if you are still waiting on the owner for something, ask it again.',
  );
  return paragraphs.join('\n\n');
}

/** The Pause notification's complete prose. It asks the coordinator to do nothing. */
export function projectPausedMessage(input: {
  projectId: string;
  projectTitle: string;
}): string {
  return [
    'From Orbit · project paused',
    `The account owner paused project “${input.projectTitle}” (${uuidToBase62(input.projectId)}).`,
    'While the project is paused, task_start is refused with 409 PROJECT_PAUSED. Orbit does not '
      + 'start any of this project’s tasks automatically and does not merge anything into main '
      + 'automatically. Sessions already running are not affected.',
    'This is a notification, not a request to start work. The project stays paused until the '
      + 'account owner presses Resume project.',
  ].join('\n\n');
}

interface LiveCoordinatorProject {
  title: string;
  sessionId: string;
  folderNotGit: boolean;
}

/** The existing conversation that may receive a notification; an ended one is never revived. */
async function liveCoordinatorProject(
  prisma: Pick<PrismaService, 'project'>,
  ownerId: string,
  projectId: string,
): Promise<LiveCoordinatorProject | null> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, ownerId },
    select: {
      title: true,
      coordinatorSessionId: true,
      coordinatorSession: { select: SESSION_ENDING_SELECT },
      ...PROJECT_FOLDER_SELECT,
    },
  });
  const sessionId = project?.coordinatorSessionId;
  if (!project || !sessionId || !project.coordinatorSession) return null;
  if (sessionHasEnded(project.coordinatorSession)) return null;
  return { title: project.title, sessionId, folderNotGit: projectFolderNotGit(project) };
}

/** Queue one fact-keyed notification, translating only ordinary conversation-state refusals. */
async function createCoordinatorNotification(
  sessions: SessionsService,
  ownerId: string,
  sessionId: string,
  clientTurnId: string,
  content: string,
): Promise<{ sessionId: string; clientTurnId: string } | null> {
  try {
    await sessions.createTurn(ownerId, sessionId, {
      clientTurnId,
      content,
      intent: 'NEXT_TURN',
    });
  } catch (e) {
    // The refusals `createTurn` gives for an ordinary state of the world: the conversation is
    // gone, it ended or is being written right now, its workspace will not run it, or the key is
    // already spent. Anything else is a fault and is left to the caller.
    if (
      e instanceof NotFoundException
      || e instanceof ConflictException
      || e instanceof ForbiddenException
      || e instanceof BadRequestException
    ) {
      return null;
    }
    throw e;
  }
  return { sessionId, clientTurnId };
}

/**
 * Tell the project's coordinator conversation that `start` made the project move. §2.
 *
 * Null when nobody was told: the project has no conversation, it has ended, or `createTurn`
 * refused for a state of the world rather than a fault. A fault is thrown.
 */
export async function tellCoordinatorProjectStarted(
  prisma: PrismaService,
  sessions: SessionsService,
  input: { ownerId: string; projectId: string; start: ProjectStart },
): Promise<{ sessionId: string; clientTurnId: string } | null> {
  const project = await liveCoordinatorProject(prisma, input.ownerId, input.projectId);
  if (!project) return null;

  const { held, heldCount } = await readHeldTasks(prisma, input.projectId);

  const clientTurnId = projectStartedTurnId(input.projectId, input.start);
  return createCoordinatorNotification(
    sessions,
    input.ownerId,
    project.sessionId,
    clientTurnId,
    projectStartedMessage({
      projectId: input.projectId,
      projectTitle: project.title,
      start: input.start,
      held,
      heldCount,
      folderNotGit: project.folderNotGit,
    }),
  );
}

/** Tell the coordinator that the owner paused one pause episode, without making it a start card. */
export async function tellCoordinatorProjectPaused(
  prisma: PrismaService,
  sessions: SessionsService,
  input: { ownerId: string; projectId: string; pausedAt: Date },
): Promise<{ sessionId: string; clientTurnId: string } | null> {
  const project = await liveCoordinatorProject(prisma, input.ownerId, input.projectId);
  if (!project) return null;
  const clientTurnId = projectPausedTurnId(input.projectId, input.pausedAt);
  return createCoordinatorNotification(
    sessions,
    input.ownerId,
    project.sessionId,
    clientTurnId,
    projectPausedMessage({ projectId: input.projectId, projectTitle: project.title }),
  );
}

/**
 * Tell the project's coordinator conversation that the owner's DONE was reopened, and why.
 *
 * Null when nobody was told: the project has no conversation, it has ended, or `createTurn`
 * refused for a state of the world rather than a fault. A fault is thrown.
 */
export async function tellCoordinatorProjectReopened(
  prisma: Pick<PrismaService, 'project'>,
  sessions: SessionsService,
  input: { ownerId: string; projectId: string; doneAt: Date; reason: ProjectReopenReason },
): Promise<{ sessionId: string; clientTurnId: string } | null> {
  const project = await liveCoordinatorProject(prisma, input.ownerId, input.projectId);
  if (!project) return null;
  return createCoordinatorNotification(
    sessions,
    input.ownerId,
    project.sessionId,
    projectReopenedTurnId(input.projectId, input.doneAt, input.reason),
    projectReopenedMessage({
      projectId: input.projectId,
      projectTitle: project.title,
      reason: input.reason,
    }),
  );
}

/** Tell the coordinator once per stale request, using the existing fact-keyed notification door. */
export async function tellCoordinatorDoneRequestSuperseded(
  prisma: Pick<PrismaService, 'project'>,
  sessions: SessionsService,
  input: { ownerId: string; projectId: string; itemId: string; reason: string },
): Promise<{ sessionId: string; clientTurnId: string } | null> {
  const project = await liveCoordinatorProject(prisma, input.ownerId, input.projectId);
  if (!project) return null;
  return createCoordinatorNotification(
    sessions,
    input.ownerId,
    project.sessionId,
    `${PROJECT_STARTED_TURN_PREFIX}done-request-superseded:${input.itemId}`,
    [
      'From Orbit · done request went stale',
      `Your request to record “${project.title}” (${uuidToBase62(input.projectId)}) done was superseded: ${input.reason}.`,
      'Ask again with project_request_done when the work settles.',
    ].join('\n\n'),
  );
}

/**
 * A project its owner has not started yet, as `task_start` is refused over it.
 *
 * "Start the project" is the owner's go-ahead, and until it is pressed an agent does not start the
 * project's tasks by hand either. On 2026-09-25 a coordinator filed nine tasks and started two of
 * them itself sixteen seconds later, while the owner was still being asked whether to start — the
 * card said the project had not begun, and the project page showed two runs.
 *
 * Not started is `started_at` still null on an OPEN project that states criteria: nothing has
 * started it — neither the start card nor the older confirmation card, and none of the ways a
 * project could start before the column existed, which migration 0331 backfilled. A project
 * without criteria has no card to press, so it is not held here.
 */
export interface ProjectAwaitingStart {
  projectId: string;
  title: string;
}

export async function projectAwaitingStart(
  prisma: Pick<PrismaService, 'project' | 'projectAcceptanceCriterionDefinition'>,
  ownerId: string,
  projectId: string,
): Promise<ProjectAwaitingStart | null> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, ownerId, status: ProjectStatus.OPEN, startedAt: null },
    select: { title: true },
  });
  if (!project) return null;
  const criterion = await prisma.projectAcceptanceCriterionDefinition.findFirst({
    where: { projectId },
    select: { id: true },
  });
  return criterion ? { projectId, title: project.title } : null;
}

/** The 409 an agent's `task_start` gets for a task in a project nobody has started. */
export function projectNotStartedRefusal(
  taskId: string,
  project: ProjectAwaitingStart,
): { code: 'PROJECT_NOT_STARTED'; message: string } {
  return {
    code: 'PROJECT_NOT_STARTED',
    message:
      `task ${uuidToBase62(taskId)}: its project “${project.title}” `
      + `(${uuidToBase62(project.projectId)}) has not been started, and until its owner starts it, `
      + 'task_start starts none of its tasks. Do not work around this: the project’s coordinator '
      + 'asks for the start with project_request_start once the plan is written and every '
      + 'acceptance criterion has a task serving it — Orbit checks the plan, says what is missing if '
      + 'anything is, and puts the start in front of the owner. The coordinator is told when it '
      + 'starts (“From Orbit · project started”); from then on its auto-run tasks start by '
      + 'themselves, and task_start starts the rest.',
  };
}
