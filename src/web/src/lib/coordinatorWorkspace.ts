import type { SessionMoveTargets } from '@orbit/shared';
import { machineName } from './machineSetup';
import { t as englishT, type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * Change: where a project is coordinated from (docs/mocks/coordinator-move-workspace/04-change).
 * One door for both ways of getting there — the coordinator conversation moves along when it can
 * (`POST /sessions/:id/move`), or a new, empty one opens there (`POST /projects/:id/coordinator/replace`
 * with `{ workspaceId }`). Which way each workspace allows is the server's answer: `move-targets`
 * for a conversation that exists, and for one that does not (in Trash, never opened) the two refusals
 * `sessions.create` gives a workspace — disabled, or on no runner — read off the workspace list.
 */

export const changeCopy = (t: TranslateFn) => ({
  link: t('projects.projectChangeLink'),
  /** The Unavailable card's button and the phone menus' item. */
  button: t('projects.projectChangeButton'),
  title: t('projects.projectChangeTitle'),
  sub: (project: string, from: string | null) => (from ? t('projects.projectChangeSub', { project, from }) : project),
  current: t('projects.projectChangeCurrent'),
  runnerOffline: t('projects.projectRunnerOffline'),
  comesAlong: t('projects.projectChangeComesAlong'),
  newConversation: t('projects.projectChangeNewConversation'),
  foot: t('projects.projectChangeFoot'),
  disabled: t('projects.projectWorkspaceDisabled'),
  noRunner: t('projects.projectWorkspaceNoRunner'),
  cancel: t('common.cancel'),
  move: t('projects.projectChangeMove'),
  startThere: t('projects.projectChangeStartThere'),
}) as const;

/** {@link changeCopy} in English. */
export const CHANGE_COPY = changeCopy(englishT);

/** The one fix a broken coordinator workspace has, by what is wrong with it: the project page's
 *  coordinator card (`ProjectCoordinatorCard`) and the owner exception card's coordinator row
 *  (`ProjectProgressStatus`, board owner-exception-who-fixes part 6) wear the same words. */
export const coordinatorFixLabel = (t: TranslateFn) => ({
  WORKSPACE_DISABLED: (workspace: string) => t('projects.projectFixEnable', { workspace }),
  WORKSPACE_TRASHED: (workspace: string) => t('projects.projectFixRestore', { workspace }),
  WORKSPACE_UNBOUND: (workspace: string) => t('projects.projectFixBind', { workspace }),
}) as const;

/** A workspace as `GET /workspaces` lists it — only what the list reads. */
export interface PickerWorkspace {
  id: string;
  name: string;
  enabled?: boolean;
  runnerId?: string | null;
  runner?: { name?: string | null; displayName?: string | null } | null;
  lastProvider?: string | null;
}

/** How a picked workspace can take the project: the conversation moves along, or a new one opens there. */
export type ChangeWay = 'move' | 'new';

export interface ChangeRow {
  workspaceId: string;
  name: string;
  provider: string;
  /** `<Provider> · <runner>` (empty for the current workspace when its runner is not known), or
   *  why nothing can open there. The Current pill says which one it is. */
  detail: string;
  /** Null for the current workspace and for one nothing can open in (greyed). */
  way: ChangeWay | null;
  /** Why the conversation cannot come along, for a `new` row (the server's sentence); why nothing
   *  can open there, for a greyed one. */
  reason: string | null;
  current: boolean;
  runnerOffline: boolean;
}

const currentRow = (id: string, name: string, provider: string, detail: string): ChangeRow => ({
  workspaceId: id, name, provider, detail, way: null, reason: null, current: true, runnerOffline: false,
});

/** The rows for a coordinator conversation that exists: its own workspace first, then the server's targets. */
export function changeRowsFromTargets(
  answer: SessionMoveTargets,
  current: { id: string; name: string; provider?: string },
  providerName: (slug: string) => string,
): ChangeRow[] {
  const rows = answer.targets.map((t): ChangeRow => {
    const comesAlong = answer.reason == null && t.reason == null;
    const way: ChangeWay | null = comesAlong ? 'move' : t.startsCoordinator ? 'new' : null;
    return {
      workspaceId: t.workspaceId,
      name: t.name,
      provider: t.provider,
      detail: way ? [providerName(t.provider), t.runnerName].filter(Boolean).join(' · ') : (t.reason ?? ''),
      way,
      reason: comesAlong ? null : (answer.reason ?? t.reason),
      current: false,
      runnerOffline: way != null && t.runnerId != null && !t.runnerOnline,
    };
  });
  return [currentRow(current.id, current.name, current.provider ?? 'claude', ''), ...rows];
}

/** The rows when there is no conversation to bring (in Trash, or never opened): every usable workspace
 *  takes a new one. */
export function changeRowsFromWorkspaces(
  workspaces: readonly PickerWorkspace[],
  currentWorkspaceId: string | null,
  onlineRunnerIds: ReadonlySet<string> | null,
  providerName: (slug: string) => string,
  managedRunnerId: string | null = null, t: TranslateFn = englishT,
): ChangeRow[] {
  const rows = workspaces.map((w): ChangeRow => {
    const provider = w.lastProvider || 'claude';
    // Orbit Cloud for the account's managed runner (machineName).
    const runnerName = w.runner
      ? machineName({ ...w.runner, id: w.runnerId ?? undefined, name: w.runner.name ?? undefined }, managedRunnerId, t) || null
      : null;
    const usual = [providerName(provider), runnerName].filter(Boolean).join(' · ');
    if (w.id === currentWorkspaceId) return currentRow(w.id, w.name, provider, usual);
    const reason = w.enabled === false ? t('projects.projectWorkspaceDisabled') : !w.runnerId ? t('projects.projectWorkspaceNoRunner') : null;
    return {
      workspaceId: w.id,
      name: w.name,
      provider,
      detail: reason ?? usual,
      way: reason ? null : 'new',
      reason,
      current: false,
      // Unknown liveness (the runner list not read yet) is no pill rather than a wrong one.
      runnerOffline: reason == null && !!w.runnerId && onlineRunnerIds != null && !onlineRunnerIds.has(w.runnerId),
    };
  });
  // The current workspace leads, as it does when the server lists the targets.
  return [...rows.filter((r) => r.current), ...rows.filter((r) => !r.current)];
}

/** What the conversation being left behind is. */
export type OutgoingCoordinator = 'open' | 'completed' | 'none';

export const changeTitle = (project: string, to: string, t: TranslateFn = englishT): string => t('projects.projectChangeConfirmTitle', { project, to });

const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

/** The confirmation when the conversation can come along: both ways, the move first. `files` is the
 *  sentence about changes left on the branch (Move's own, moveConfirmParagraphs), when there are any. */
export function changeMoveParagraphs(args: {
  to: string;
  from: string;
  files: string | null;
}, t: TranslateFn = englishT): string[] {
  const { to, from, files } = args;
  const move = t('projects.projectChangeMoveLine', { to });
  return [
    files ? `${move} ${files}` : move,
    t('projects.projectChangeStartLine', { from, to }),
    t('projects.projectChangeEitherWay'),
  ];
}

/** The confirmation when only a new conversation can open there: why, first, when there is one. */
export function changeNewParagraphs(args: {
  to: string;
  from: string | null;
  outgoing: OutgoingCoordinator;
  reason: string | null;
}, t: TranslateFn = englishT): string[] {
  const { to, from, outgoing, reason } = args;
  const paragraphs: string[] = [];
  if (reason && outgoing !== 'none') paragraphs.push(t('projects.projectChangeCannotCome', { reason: sentence(reason) }));
  if (outgoing === 'open') {
    paragraphs.push(from
      ? t('projects.projectChangeCompletesIn', { from, to })
      : t('projects.projectChangeCompletes', { to }));
  } else if (outgoing === 'completed') {
    paragraphs.push(from
      ? t('projects.projectChangeStaysIn', { from, to })
      : t('projects.projectChangeStays', { to }));
  } else {
    paragraphs.push(t('projects.projectChangeOpensEmpty', { to }));
  }
  paragraphs.push(t('projects.projectChangeTasksKeep'));
  return paragraphs;
}

export const changeNewAction = (to: string, outgoing: OutgoingCoordinator, t: TranslateFn = englishT): string =>
  outgoing === 'open' ? t('projects.projectChangeCompleteAndStart', { to }) : t('projects.projectChangeStartIn', { to });
