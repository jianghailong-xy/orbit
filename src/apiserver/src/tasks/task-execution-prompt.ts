import type { Prisma } from '@prisma/client';
import { uuidToBase62 } from '@orbit/shared';
import { branchName, LIVE_BINDING_WHERE } from '../projects/project-criterion-landing';
import { offProjectCodebase } from '../projects/session-source';
import { pinsRevision } from '../projects/source-selector';
import type { TaskCompletionCriterionValue } from './task-completion-criterion';

/**
 * What the brief reads of the task's project: its standing instructions, and its binding, for how
 * finished work reaches the upstream (§10.5 O-L3). Selected beside the task by every reader that builds or rebuilds the brief,
 * so the three cannot disagree about it.
 */
export const TASK_DELIVERY_SELECT = {
  instructions: true,
  codebases: {
    where: LIVE_BINDING_WHERE,
    select: {
      deliveryMode: true,
      integrationStartedAt: true,
      integrationRef: true,
      remoteName: true,
      canonicalRepoUrl: true,
    },
  },
} satisfies Prisma.ProjectSelect;

/**
 * What the brief reads to name the standard this task is held to: the project criterion it declares
 * (its live text), and the revision that still says it declared one after that criterion is deleted.
 * Selected beside `id`, `projectId` and `acceptanceCriteria` by every reader that builds the brief.
 */
export const TASK_STANDARD_SELECT = {
  criterionRevision: true,
  criterionDefinition: { select: { id: true, text: true } },
} satisfies Prisma.TaskSelect;

/**
 * The standard a submission for this task is judged against, as `liveCriterionText`
 * (task-evidence-envelope.ts) reads it: the declared project criterion's live text, else the task's
 * own acceptanceCriteria. The server binds it to each revision itself
 * (docs/evidence-always-has-an-addressee-design.md §2), so the brief states it and asks for no quote.
 */
type TaskStandard =
  | { kind: 'DECLARED'; key: string; text: string }
  | { kind: 'OWN' | 'NONE' | 'VERIFIER' | 'DECLARED_GONE' };

function taskStandard(task: {
  id: string;
  verifiesTaskId?: string | null;
  projectId?: string | null;
  acceptanceCriteria?: string | null;
  criterionRevision?: number | null;
  criterionDefinition?: { id: string; text: string } | null;
}): TaskStandard {
  if (task.criterionDefinition) {
    return { kind: 'DECLARED', key: publicIdOf(task.criterionDefinition.id), text: task.criterionDefinition.text.trim() };
  }
  // Deleting the criterion nulls only the id; the revision still says the task declared one
  // (`heldToProjectCriterion`), and neither its own column nor another criterion stands in for it.
  if (task.projectId != null && task.criterionRevision != null) return { kind: 'DECLARED_GONE' };
  if (task.acceptanceCriteria?.trim()) return { kind: 'OWN' };
  // A verifier is settled by its verdict on the task it checks, and the submit path does not hold
  // it to a standard of its own.
  return { kind: task.verifiesTaskId != null ? 'VERIFIER' : 'NONE' };
}

/** A row's public id, as project_get and task_get spell it; anything not a UUID as it is. */
function publicIdOf(id: string): string {
  try {
    return uuidToBase62(id);
  } catch {
    return id;
  }
}

/** Step 3's sentence on the standard, for a task that submits evidence. The envelope carries no
 * `criterion`: the server binds this standard to the revision itself (`taskStandard` in
 * task-evidence-envelope.ts). */
function evidenceStandardSentence(standard: TaskStandard): string {
  switch (standard.kind) {
    case 'DECLARED':
      return `This task is held to its project's acceptance criterion ${standard.key}, which reads:\n\n`
        + `${standard.text}\n\nYour evidence has to show that this holds. `;
    case 'OWN':
      return `This task is held to its own acceptance criteria, quoted above, and to nothing else: your evidence `
        + `has to show that they hold. `;
    case 'DECLARED_GONE':
      return `The project criterion this task declared has been deleted, so it has no standard and no evidence `
        + `for it can be decided. Before you submit, say so with task_comment and ask for the task to declare `
        + `another criterionKey or to clear it. `;
    case 'VERIFIER':
      return `This task checks another task and is settled by its verdict, not by a standard of its own. `;
    case 'NONE':
      return `This task states no standard: it declares no project criterion (criterionKey) and its `
        + `acceptanceCriteria are empty, so a submission is refused. Before you submit, write what would settle `
        + `the work into its acceptanceCriteria with task_update, or declare a criterionKey. `;
  }
}

/** One binding, as `TASK_DELIVERY_SELECT` reads it. */
interface TaskDeliveryBinding {
  deliveryMode: string;
  integrationStartedAt: Date | null;
  integrationRef: string;
  remoteName: string;
  canonicalRepoUrl: string;
}

/**
 * The binding whose line this task's run delivers to, or null when its brief says nothing about one: no
 * project or binding, a PLATFORM line not started yet, a foreman's, a verifier's or an Agent check's run,
 * none of which delivers the work, and a run off the project's codebase, whose commits the line never takes
 * (`offProjectCodebase`; a task that names a commit there is on it, as `decideSessionSource` reads it).
 */
export async function taskRunDelivery(
  db: Pick<Prisma.TransactionClient, 'workspace' | 'projectCriterionConfirmation'>,
  task: {
    id: string;
    assigneeId: string | null;
    isForeman?: boolean;
    verifiesTaskId?: string | null;
    pinnedRevision: string | null;
    project: { codebases: readonly TaskDeliveryBinding[] } | null;
  },
): Promise<TaskDeliveryBinding | null> {
  const binding = task.project?.codebases[0];
  if (!binding || (binding.deliveryMode !== 'AGENT_PUSH' && !binding.integrationStartedAt)
    || task.isForeman === true || task.verifiesTaskId != null) return null;
  const [offCodebase, check] = await Promise.all([
    pinsRevision(task.pinnedRevision) ? null : offProjectCodebase(db, task.assigneeId, binding),
    db.projectCriterionConfirmation.findFirst({ where: { checkTaskId: task.id }, select: { id: true } }),
  ]);
  return offCodebase || check ? null : binding;
}

/**
 * O-L3 (§10.5): the sentence that tells a run how this project's work reaches its line — on an AGENT_PUSH
 * project (a MAIN line, so the line's branch is the upstream), and on a PLATFORM one once it has started
 * integrating. It speaks of commits the run may not make: what a task produces is measured, never declared.
 */
function taskDeliverySentence(binding: TaskDeliveryBinding): string {
  const branch = branchName(binding.integrationRef);
  return binding.deliveryMode === 'AGENT_PUSH'
    ? `This project delivers by pushing to ${branch}. If you make commits, push them to `
      + `${binding.remoteName}/${branch} before you finish — Orbit checks that they are there.`
    : `Do not push to ${branch}. If you make commits, Orbit lands your branch after your work is accepted.`;
}

/**
 * The brief a task's run is handed as its opening turn — and what `task-start-card.ts` rebuilds to
 * prove a card says what the run was handed. In a module of its own so that rebuilding it does not
 * import `TasksService`: the turn cards are read inside `SessionsService` (sessions/turn-cards.ts),
 * and a TasksService loaded while SessionsService is still being defined would record an undefined
 * constructor dependency. `delivery` is `taskRunDelivery`'s answer for the same task.
 */
export function buildTaskExecutionPrompt(task: {
  id: string;
  projectId?: string | null;
  criterionRevision?: number | null;
  criterionDefinition?: { id: string; text: string } | null;
  title: string;
  description?: string | null;
  acceptanceCriteria?: string | null;
  acceptanceCommand?: string | null;
  acceptanceExpectedExitCode?: number | null;
  completionCriterion?: TaskCompletionCriterionValue | null;
  isForeman?: boolean;
  verifiesTaskId?: string | null;
  list?: { instructions?: string | null } | null;
  project?: { instructions?: string | null } | null;
}, delivery: TaskDeliveryBinding | null = null): string {
  const systemRun = task.isForeman === true || task.verifiesTaskId != null;
  const instructions = systemRun ? undefined : task.list?.instructions?.trim();
  const projectInstructions = systemRun ? undefined : task.project?.instructions?.trim();
  // What would PROVE this task done, handed to the run that has to argue it is. It used to be
  // left out, which asked every run to answer "am I finished?" against criteria it had to go and
  // fetch with `task_get` — so a run that did not fetch them answered against the description
  // instead, and the description says what to DO and never what would settle it. Not suppressed
  // for a foreman or a verifier the way the list's instructions are: those describe how the
  // LIST's work is done and neither of those runs is doing it, whereas a task's own acceptance
  // criteria are about that task whoever is running it.
  const acceptance = task.acceptanceCriteria?.trim();
  const executableAcceptance =
    task.acceptanceCommand != null && task.acceptanceExpectedExitCode != null;
  // OWNER_CONFIRMED is settled only by the account owner pressing Confirm done in the app, so a run
  // of such a task has nothing to submit. Handed the evidence envelope like every other task, its
  // runs did as told and filed evidence that criterion never reads — often for a task in no
  // project, with no project_get criterion to copy.
  const ownerConfirmed = task.completionCriterion === 'OWNER_CONFIRMED';
  // The standard the evidence is judged against, stated in the brief rather than left for the run
  // to look up: told to copy a criterion from project_get, two runs of a project task that declared
  // none quoted another criterion of the project and sat undecidable for hours (2026-11-12,
  // docs/evidence-always-has-an-addressee-design.md §1–§2).
  const standard = taskStandard(task);
  const said = evidenceStandardSentence(standard);
  return (
    `Start the task “${task.title}”.\n\n` +
    (task.description ? `Task description:\n${task.description}\n\n` : '') +
    (acceptance
      ? (standard.kind === 'OWN' || executableAcceptance || ownerConfirmed
        ? `Acceptance criteria (what decides whether this task is done):\n${acceptance}\n\n`
        : `Acceptance criteria (the task's own notes; the standard it is judged against is in step 3):\n`
          + `${acceptance}\n\n`)
      : '') +
    (instructions ? `List instructions (the same for every task in this list):\n${instructions}\n\n` : '') +
    (projectInstructions
      ? `Project instructions (the same for every task in this project):\n${projectInstructions}\n\n`
      : '') +
    // Where the work goes once it is done; a project's instructions that say otherwise give way to it.
    (delivery ? `${taskDeliverySentence(delivery)}\n\n` : '') +
    // The wiki's dossier cuts the brief at this heading (`TASK_BOILERPLATE` in wiki/wiki-dossier.ts):
    // reworded here, it has to be reworded there too.
    `Follow these steps:\n` +
    `1. First use task_get to read the task in full with its comment history.\n` +
    `2. Do the task.\n` +
    // Where the result goes is said as the platform writes it: the comparison writes task.status and
    // nothing else (runner-api.controller.ts turnComplete, held there by
    // executable-exit-code-judgment.spec.ts at the account owner's direction), so the brief must not
    // promise a comment carrying the output.
    (executableAcceptance
      ? `3. Once this reply ends, Orbit automatically runs the task's one declared EXECUTABLE acceptance command ` +
        `in this run session's workspace (expected exit code ${task.acceptanceExpectedExitCode}): a matching ` +
        `exit code derives DONE and only a real mismatch derives FAILED. Orbit retries kills and failed starts after ` +
        `30 seconds, 2 minutes and 5 minutes. Exhausted retries, a missing tool or an expired budget leave the task pending. ` +
        // Orbit holds the command back while a wait it can see is pending (runner-api.controller.ts turnComplete,
        // `hasPendingWakeSource`); a background shell the engine runs itself is not one it can see.
        `While a bg_run job, watch or wake-up of this run is still pending, Orbit waits, and runs the command once ` +
        `the last one ends. It cannot see a background shell your engine runs itself (such as a shell started in ` +
        `the background with your own Bash tool): do not end a reply while you are waiting on one; wait for it to ` +
        `finish within the reply, or run it with bg_run instead. ` +
        `The raw output and the actual exit code are not written to a task comment; the result is recorded in these ` +
        `places: the derived status is on the task (task_get shows it); the command and its raw output are in this ` +
        `session's record, as one of its Bash calls (to see the output again, rerun the same command in the ` +
        `workspace); on FAILED this session ends failed, its error reading \`acceptance command exited ` +
        `<actual exit code>; expected ${task.acceptanceExpectedExitCode}\` (read this session with session_get; its ` +
        `id is in the environment variable ORBIT_SESSION_ID), and if the task belongs to a project, the project ` +
        `also gets a TASK_FAILED exception recording both exit codes. The acceptance itself writes a task comment ` +
        `only when the command could not return a result to compare (EXECUTABLE_ACCEPTANCE_UNAVAILABLE), and the ` +
        `task's status then stays as it was. ` +
        `Do not write status yourself, and do not ask the coordinator to approve this mechanical verdict.\n`
      : ownerConfirmed
        ? `3. When you are done, first declare with task_request_confirmation (MCP; the CLI is `
          + `\`orbit task request-confirmation\`) that this run has finished the work, then say in a sentence or two `
          + `in this session what you did, and end the turn. `
          + `Only that declaration puts a confirmation card in front of the account owner; without it there is no `
          + `card at all — the task stays OPEN, and only the owner can confirm it, from the task panel. The card `
          + `reaches the owner only when the turn in which this run has really stopped ends (an empty queue, no `
          + `background job in flight, no wake you scheduled yourself). This task's completion criterion is `
          + `OWNER_CONFIRMED: the account owner confirms it in the Orbit app (Confirm done) or sends it back `
          + `(Send back…), and no agent session (the coordinator included) can confirm it for them; the reason for `
          + `a send-back arrives in this session as the next message — when it does, carry on as it says, and `
          + `declare again once you are done again. Do not call task_evidence_submit, and do not write status.\n`
        : `3. When you are done, submit the completion evidence envelope with task_evidence_submit. `
          + said
          + `Orbit records that standard with the evidence itself, so the envelope does not name one. `
          + `All three fields are required: claim (what you claim to have completed), `
          + `checks (each {kind, ref}, kind one of `
          + `TOOL_CALL / COMMIT / ARTIFACT, ref pointing at a row already recorded under this task's sessions; at `
          + `least one must resolve, or the whole submission is refused), and gaps (what this evidence could not `
          + `establish; an empty array if nothing). `
          + `Write both for the task's owner, who sees only the start of each on the task page. Open the claim with one `
          + `paragraph of at most two sentences: what now works or what changed, in plain words, with no ids and no `
          + `mention of earlier revisions; put the detail after a blank line. Give each gap one plain sentence of at `
          + `most 160 characters, the one that matters most to the owner first, with its supporting numbers in the `
          + `claim; a gap that needs more is two gaps, never one left out. `
          + `Run the checks you will cite with bg_run and cite the job id it `
          + `returns (bgj_...) as a TOOL_CALL ref: a commit sha resolves only once Orbit has recorded it for this task, `
          + `and a repository path does not resolve at all. A TOOL_CALL may also carry command/succeeded, which the server `
          + `checks byte for byte against the cited tool_call. Do not copy a command's raw output into the evidence `
          + `— Orbit has stored it already; work answered by an exit code alone belongs to EXECUTABLE acceptance, `
          + `not here. Do not use task_comment in place of submitting evidence, and do not write status — DONE is `
          + `the authorization that unlocks downstream tasks, and only evaluating the completionCriterion the task `
          + `declares can produce it; the server refuses a direct DONE from anyone.\n`) +
    `4. If the work failed or could not be finished, first explain why with task_comment, then use task_update ` +
    `to set the status to FAILED. Do not set it to DONE, and do not set it to IN_PROGRESS — downstream treats ` +
    `IN_PROGRESS as an ordinary wait and keeps waiting forever, while only FAILED marks downstream as needing ` +
    `a person to step in.`
  );
}
