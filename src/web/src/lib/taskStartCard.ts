import { t as englishT, type createTranslator, type TaskStartCard, type TaskStartCriterion } from '@orbit/shared';
import { currentAccount } from './accounts';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * The turn that starts a task's run, as the control plane recorded it beside the echo — the reading
 * `TaskStartCard` is drawn from.
 *
 * That turn is the brief written for the AGENT: the task's description and acceptance criteria, then
 * four steps of protocol about which tools to call and which statuses never to write. Drawn as a
 * message it was the account owner's own bubble, several screens long, in front of the run's first
 * action. The payload names the task it was built from (`taskStart`, apiserver
 * tasks/task-start-card.ts), and a payload that is not a card parses as NOTHING rather than as half
 * a card — so a turn stored before the payload existed keeps its old reading. Nothing here is read
 * out of the brief's text.
 */
export function parseTaskStartCard(payload: unknown): TaskStartCard | null {
  const raw = (payload as { taskStart?: unknown } | null)?.taskStart;
  if (!raw || typeof raw !== 'object') return null;
  const card = raw as Record<string, unknown>;
  // A card names its task and what it is called; a payload missing either is not a card.
  if (typeof card.taskId !== 'string' || card.taskId === '' || typeof card.title !== 'string' || card.title === '') {
    return null;
  }
  const project = card.project as Record<string, unknown> | null | undefined;
  return {
    taskId: card.taskId,
    title: card.title,
    description: stringOrNull(card.description),
    acceptanceCriteria: stringOrNull(card.acceptanceCriteria),
    completionCriterion: criterionOf(card.completionCriterion),
    acceptanceCommand: stringOrNull(card.acceptanceCommand),
    acceptanceExpectedExitCode: typeof card.acceptanceExpectedExitCode === 'number'
      ? card.acceptanceExpectedExitCode
      : null,
    projectInstructions: stringOrNull(card.projectInstructions),
    listInstructions: stringOrNull(card.listInstructions),
    project: project && typeof project === 'object' && typeof project.id === 'string'
      && typeof project.title === 'string'
      ? { id: project.id, title: project.title }
      : null,
    auto: card.auto === true,
  };
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

const CRITERIA: readonly TaskStartCriterion[] = ['EXECUTABLE', 'VERIFICATION', 'EVIDENCE_JUDGMENT', 'OWNER_CONFIRMED'];

function criterionOf(value: unknown): TaskStartCriterion | null {
  return CRITERIA.includes(value as TaskStartCriterion) ? (value as TaskStartCriterion) : null;
}

/** The card's name, on its head. */
export const TASK_START_LABEL = englishT('projects.taskStartLabel');
export const TASK_START_OPEN_TASK = englishT('projects.taskStartOpenTask');

/**
 * The judgment each criterion declares, in the words the task panel's chip already uses
 * (`COMPLETION_CRITERION_CHIP`, TaskDetailPanel.tsx — a test holds the two to each other; the panel
 * is not imported here because it imports the transcript this card is drawn in). As catalog keys.
 */
export const TASK_START_JUDGED_BY = {
  EXECUTABLE: 'sessions.approvalBatchJudgedCommand',
  VERIFICATION: 'sessions.approvalBatchJudgedCheck',
  EVIDENCE_JUDGMENT: 'sessions.approvalBatchJudgedEvidence',
  OWNER_CONFIRMED: 'sessions.approvalBatchJudgedOwner',
} as const satisfies Record<TaskStartCriterion, string>;

const inTeam = () => currentAccount()?.kind === 'TEAM';

/** The same for the account on screen: in a team it is the person in charge who confirms, whoever owns the team. */
export const taskJudgedBy = (criterion: string | null | undefined, t: TranslateFn = englishT): string | undefined => {
  if (criterion === 'OWNER_CONFIRMED' && inTeam()) return 'Judged by · the person in charge';
  const key = TASK_START_JUDGED_BY[criterion as TaskStartCriterion];
  return key ? t(key) : undefined;
};

/** What the declared judgment means for this run, in one line. */
export function taskStartJudgedHow(card: TaskStartCard, t: TranslateFn = englishT): string | null {
  switch (card.completionCriterion) {
    case 'EXECUTABLE':
      return t('projects.taskStartHowCommand', { code: String(card.acceptanceExpectedExitCode ?? 0) });
    case 'OWNER_CONFIRMED':
      return inTeam()
        ? 'The person in charge confirms it in Orbit once the run says it is done, or sends it back.'
        : t('projects.taskStartHowOwner');
    case 'EVIDENCE_JUDGMENT':
      return t('projects.taskStartHowEvidence');
    case 'VERIFICATION':
      return t('projects.taskStartHowVerification');
    default:
      return null;
  }
}

/**
 * Whether the description is folded to three lines while the card is shut. One that fits is drawn
 * whole — fading out a sentence that ends there would promise more that is not there.
 */
export function taskStartFoldsDescription(card: TaskStartCard): boolean {
  const description = card.description ?? '';
  return description.includes('\n') || description.length > DESCRIPTION_FOLD_CHARS;
}

/**
 * Whether there is anything behind "Show details": the criteria and the instructions are
 * only ever drawn open, a command is clamped until then, and a long description is folded.
 */
export function taskStartHasDetails(card: TaskStartCard): boolean {
  return card.acceptanceCriteria != null
    || card.projectInstructions != null
    || card.listInstructions != null
    || (card.completionCriterion === 'EXECUTABLE' && card.acceptanceCommand != null)
    || taskStartFoldsDescription(card);
}

/** Past about this many characters a description no longer fits the three lines it is folded to. */
const DESCRIPTION_FOLD_CHARS = 140;
