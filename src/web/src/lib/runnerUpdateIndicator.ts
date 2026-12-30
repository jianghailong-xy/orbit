import type { RunnerDrainWaiting, RunnerSelfUpdate, RunnerUpdateTurn } from '@orbit/shared';
import { t as englishT, type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * The update indicator (docs/mocks/runner-update-indicator): a quiet pill at the top right of the conversation
 * header while this runner drains for its update AND something of the reader's waits on it, opening a popover with
 * the whole story. The server sends `drainWaiting` on GET /runners only then, so its presence is the whole condition.
 */
export interface UpdateIndicatorRunner {
  id: string;
  online?: boolean;
  selfUpdate?: RunnerSelfUpdate | null;
  updateTurns?: RunnerUpdateTurn[];
  drainWaiting?: RunnerDrainWaiting | null;
}

export interface RunnerUpdateIndicator {
  /** `HPC updating · 5 turns left`, or `HPC restarting` once no turn is left. */
  pill: string;
  /** The narrow pill: the turns left, or nothing once the runner restarts. */
  short: string;
  /** `HPC is updating to 0.1.257` */
  title: string;
  body: string;
  /** `10 sessions and 19 messages of yours wait for it.` */
  waits: string;
  /** The runner is stopping, not updating (docs/mocks/runner-stopping): no Later, no Update Now. */
  stopping: boolean;
  /** The runner reports phase `restarting` (an Update Now, or a drain that ended): no turn is waited
   *  for any more, so the popover lists none and offers no Later. */
  restarting: boolean;
}

export const RUNNER_UPDATE_INDICATOR_BODY = englishT('projects.runnerIndicatorUpdateBody');
export const RUNNER_UPDATE_INDICATOR_BODY_RESTARTING = englishT('projects.runnerIndicatorRestartBody');
/** Restarting for the owner's Update Now, which interrupted turns: `… 5 interrupted turns continue once it is back, …` */
export function runnerUpdateIndicatorRestartingInterrupted(turns: number, t: TranslateFn = englishT): string {
  return t('projects.runnerRestartingInterrupted', { count: turns });
}
/** The body for a runner that is stopping rather than updating (docs/mocks/runner-stopping). */
export const RUNNER_STOPPING_INDICATOR_BODY = englishT('projects.runnerIndicatorStopBody');
export const RUNNER_STOPPING_INDICATOR_BODY_NOW = englishT('projects.runnerIndicatorStopNowBody');
/** How many of the reader's turns the popover names; the rest read `and 2 more`. */
export const RUNNER_UPDATE_INDICATOR_TURNS_SHOWN = 3;

export function runnerUpdateIndicatorMore(count: number, t: TranslateFn = englishT): string {
  return t('projects.runnerIndicatorMore', { count: String(count) });
}

export function runnerUpdateIndicatorOpen(machine: string, t: TranslateFn = englishT): string {
  return t('sessions.managedNoticeOpen', { runner: machine });
}

/** `10 sessions and 19 messages of yours wait for it.`, `1 message of yours waits for it.` */
export function runnerUpdateIndicatorWaits(waiting: RunnerDrainWaiting, t: TranslateFn = englishT): string {
  const { sessions, messages } = waiting;
  if (sessions > 0 && messages > 0) return t('projects.runnerWaitsBoth', { sessions, messages });
  return messages > 0 ? t('projects.runnerWaitsMessages', { count: messages }) : t('projects.runnerWaitsSessions', { count: sessions });
}

/** The indicator for this runner, or null when it is not draining or nothing of the reader's waits on it. */
export function runnerUpdateIndicator(runner: UpdateIndicatorRunner, machine: string, t: TranslateFn = englishT): RunnerUpdateIndicator | null {
  if (runner.online === false) return null;
  const waiting = runner.drainWaiting;
  if (!waiting || waiting.sessions + waiting.messages <= 0) return null;
  const report = runner.selfUpdate ?? null;
  // A runner restarting waits for no turn: Update Now interrupted them, and its report then carries no
  // turnsInFlight, so the reader's named turns must not stand in for it.
  const restarting = report?.phase === 'restarting';
  // The runner's own count covers every turn in flight; the reader's named turns are the nearest from one that sends none.
  const turns = restarting ? 0 : report?.turnsInFlight ?? runner.updateTurns?.length ?? 0;
  const version = report?.targetVersion ?? null;
  if (waiting.stopping === true) {
    return {
      pill: turns > 0 ? t('projects.runnerStoppingTurnsLeft', { count: turns, machine }) : t('projects.runnerIndicatorStoppingPill', { machine }),
      short: turns > 0 ? String(turns) : '',
      title: t('projects.runnerIndicatorStoppingTitle', { machine }),
      body: turns > 0 ? t('projects.runnerIndicatorStopBody') : t('projects.runnerIndicatorStopNowBody'),
      waits: runnerUpdateIndicatorWaits(waiting, t),
      stopping: true,
      restarting: false,
    };
  }
  return {
    pill: turns > 0 ? t('projects.runnerUpdatingTurnsLeft', { count: turns, machine }) : t('projects.runnerIndicatorRestartingPill', { machine }),
    short: turns > 0 ? String(turns) : '',
    // Restarting reads as the runner page's Update card does: `Restarting into 0.1.261…`.
    title: restarting
      ? version ? t('projects.runnerIndicatorRestartingInto', { machine, version }) : t('projects.runnerIndicatorRestarting', { machine })
      : version ? t('projects.runnerIndicatorUpdatingTo', { machine, version }) : t('projects.runnerIndicatorUpdating', { machine }),
    body: turns > 0
      ? t('projects.runnerIndicatorUpdateBody')
      : report?.interruptedTurns
        ? runnerUpdateIndicatorRestartingInterrupted(report.interruptedTurns, t)
        : t('projects.runnerIndicatorRestartBody'),
    waits: runnerUpdateIndicatorWaits(waiting, t),
    stopping: false,
    restarting,
  };
}
