import {
  AgentProvider,
  ENGINE_CLI_NAMES,
  type ReportedEngine,
  type RunnerEngineUpdate,
  type RunnerEngineUpdateDismissals,
} from '@orbit/shared';
import { runnerKnowsCursor, type CursorRunnerFacts } from './cursorRuntime';
import { t as englishT, type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * Facts about a runner's engine CLIs that more than one place needs, owned by none of them.
 *
 * A machine's engine rows (RunnerEngines, on Infrastructure and on the runner's own page) say what
 * is installed there and whether it is current; Needs Attention (runnerAttention) says when one has
 * stopped being. Both read the same update records of the same CLIs, so the rule for reading one
 * lives here rather than in whichever of them happened to render it first.
 */

/** The CLIs' own product names. Keyed by ReportedEngine so a page that shows every engine on a
 *  machine can't quietly omit one, and so the sign-in table stays a narrowing of this. */
export const ENGINE_CLI_NAME: Record<ReportedEngine, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  kimi: 'Kimi Code',
  opencode: 'OpenCode',
  antigravity: 'Antigravity CLI',
  dsh: 'DeepSeek Harness',
  cursor: ENGINE_CLI_NAMES[AgentProvider.CURSOR],
  grok: ENGINE_CLI_NAMES[AgentProvider.GROK],
  pi: ENGINE_CLI_NAMES[AgentProvider.PI],
};

/**
 * Whether the web draws this engine at all, given the runners in view — the account's, wherever a page
 * has them, else the one it is about. Every engine but Cursor CLI always; Cursor CLI once one of those
 * runners knows it (runnerKnowsCursor: it declares `provider:cursor` or reports the engine), which is
 * the order its rollout keeps: the runners and what they declare first, then the entrances (project
 * P9). Until then every list of engines these pages offer leaves it out — the pickers, the
 * Infrastructure cards, a runner's rows, the vendor gallery and the attention list — and the web looks
 * as it did before Cursor CLI; from then on a machine that predates it says so on its row.
 */
export function webShowsEngine(engine: string, runners: readonly CursorRunnerFacts[] | null | undefined): boolean {
  return engine !== AgentProvider.CURSOR || !!runners?.some(runnerKnowsCursor);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** How long an engine may go without a successful update before that becomes the row's problem.
 *  Orbit tries every 30 min, so a week is hundreds of missed passes — well past a bad night on
 *  the network. */
const STALE_UPDATE_MS = 7 * DAY;

/** The version number in what a CLI reports as its version — `2.1.284 (Claude Code)` and
 *  `codex-cli 0.158.0` are 2.1.284 and 0.158.0. A report with no number in it is shown as it is. */
export function engineVersionNumber(reported: string): string {
  return /\d+(?:\.\d+)+(?:-[0-9A-Za-z.]+)?/.exec(reported)?.[0] ?? reported.trim();
}

export function ago(iso: string, now: number, t: TranslateFn = englishT): string {
  const diff = now - Date.parse(iso);
  if (!Number.isFinite(diff) || diff < 0) return t('settings.deepseekAgoJustNow');
  if (diff < MINUTE) return t('settings.deepseekAgoJustNow');
  if (diff < HOUR) return t('projects.runnerMinutesAgoShort', { count: String(Math.floor(diff / MINUTE)) });
  if (diff < DAY) return t('projects.runnerHoursAgoShort', { count: String(Math.floor(diff / HOUR)) });
  return t('projects.runnerDaysAgoShort', { count: String(Math.floor(diff / DAY)) });
}

/**
 * What a row says about being kept current — the answer to a question a version number can't
 * settle on its own ("is 2.1.220 the new one?" is unanswerable; "9d behind 2.1.228" isn't).
 *
 * `quiet` is a footnote in the meta line. `warn` means this machine has actually drifted and only
 * a person can say why, so it earns colour and a panel. Everything routine stays quiet — a job
 * that reports success loudly is a job people learn to stop reading.
 *
 * `pinned` is an engine Orbit keeps on one build rather than the newest (Cursor CLI, whose version a
 * runner release moves): its routine note says so, since "checked" alone would read as "and it is the
 * latest".
 */
export function updateNoteOf(
  update: RunnerEngineUpdate | undefined,
  now: number = Date.now(),
  pinned = false,
  dismissed?: string | null,
  t: TranslateFn = englishT,
): { tone: 'quiet' | 'warn'; text: string } | null {
  const note = undismissedUpdateNoteOf(update, now, pinned, t);
  // Dismissed until the next release (engineUpdateDismissedFor): while the release it was dismissed
  // against is still the latest, the warning goes quiet — no card, no panel, out of Needs Attention —
  // but the drift stays on the version line, in grey. A newer latest no longer matches, and warns again.
  if (note?.tone === 'warn' && dismissed && update?.latest === dismissed) {
    return { tone: 'quiet', text: `${note.text}${t('settings.runnerEngineUpdateWarningDismissed')}` };
  }
  return note;
}

/** The update note of an engine its last update left unable to start (RunnerEngineUpdate.broken). */
export const ENGINE_BROKEN_BY_UPDATE = englishT('projects.runnerEngineBroken');

/** What the version line adds after the drift once its warning is dismissed: `13d behind 0.169.0 · warning dismissed`. */
export const ENGINE_UPDATE_WARNING_DISMISSED = englishT('settings.runnerEngineUpdateWarningDismissed');

/**
 * The release this engine's update warning was dismissed against on this runner
 * (runner.engineUpdateDismissals, POST /runners/:id/engines/:engine/update-warning/dismiss), or null.
 * updateNoteOf's `dismissed`: the warning stays hidden only while this equals the engine's update.latest.
 */
export function engineUpdateDismissedFor(
  runner: { engineUpdateDismissals?: RunnerEngineUpdateDismissals | null },
  engine: ReportedEngine,
): string | null {
  return runner.engineUpdateDismissals?.[engine] ?? null;
}

function undismissedUpdateNoteOf(
  update: RunnerEngineUpdate | undefined,
  now: number,
  pinned: boolean,
  t: TranslateFn = englishT,
): { tone: 'quiet' | 'warn'; text: string } | null {
  if (!update) return null;
  // Not a lag but an outage: the update left the CLI unable to start and the runner's own repair
  // (reinstall, then the previous version) did not bring it back. Ahead of every other reading.
  if (update.broken) return { tone: 'warn', text: t('projects.runnerEngineBroken') };
  // Orbit deliberately isn't updating this one. There is more than one reason it might not be
  // — a package manager owns the install, or it belongs to a user this runner isn't — and this
  // line is too short to hold either. So it states only the part that is true of all of them,
  // and the runner's own sentence (which names the path and the owner) rides along as a tooltip.
  // Naming one reason here was worse than naming none: a Kimi skipped for permissions still read
  // "updated by its package manager", promising an updater that did not exist.
  if (update.status === 'skipped') return { tone: 'quiet', text: t('projects.runnerEngineNotAutoUpdated') };
  // Drift decides first, because it is the reading taken on the binary. The rule underneath used
  // to be "a clean run in the last week means updating works here", and it was wrong in the one
  // case that matters: a machine that can't download anything still runs clean every pass nothing
  // is published, so its week never expired and the row stayed quiet for as long as the release
  // schedule was quiet. Being behind is true regardless of what the last command returned.
  const behindSince = update.behindSince ? Date.parse(update.behindSince) : NaN;
  if (!Number.isNaN(behindSince)) {
    const days = Math.max(1, Math.floor((now - behindSince) / DAY));
    if (now - behindSince > STALE_UPDATE_MS) {
      return { tone: 'warn', text: update.latest ? t('projects.runnerEngineDaysBehindVersion', { days: String(days), version: update.latest }) : t('projects.runnerEngineDaysBehind', { days: String(days) }) };
    }
    // Behind, but only just — which is the normal state of an engine that ships most days. Worth
    // a footnote naming what's coming, not an alarm.
    return {
      tone: 'quiet',
      text:
        update.status === 'failed'
          ? t('projects.runnerEngineUpdateRetrying')
          : update.latest
            ? t('settings.runnerVersionUpdatingTo', { version: update.latest })
            : t('projects.runnerEngineUpdatePending'),
    };
  }
  const parsed = update.okAt ? Date.parse(update.okAt) : NaN;
  const lastOk = Number.isNaN(parsed) ? null : parsed;
  if (lastOk !== null && now - lastOk <= STALE_UPDATE_MS) {
    // Current, or nothing to compare against. A failure since the last clean run is worth a word
    // but not an alarm: the pass retries on its own, and most of these are a network blip.
    if (update.status === 'failed') return { tone: 'quiet', text: t('projects.runnerEngineUpdateRetrying') };
    // "checked" and "updated" are different claims and are worth different words — the whole
    // point of splitting them is that a row can no longer say "updated 5m ago" about a pass that
    // did nothing but ask.
    return {
      tone: 'quiet',
      text: t(
        update.status === 'checked'
          ? pinned ? 'projects.runnerEnginePinnedCheckedAgo' : 'projects.runnerEngineCheckedAgo'
          : pinned ? 'projects.runnerEnginePinnedUpdatedAgo' : 'projects.runnerEngineUpdatedAgo',
        { ago: ago(update.at, now, t) },
      ),
    };
  }
  // Nothing has landed in a week and no drift is being measured — an old runner, or one whose
  // release feed it can't reach. Erroring every night and never running at all look the same from
  // here and have the same consequence: a CLI drifting behind the models it's handed.
  return {
    tone: 'warn',
    text:
      lastOk === null
        ? t('projects.runnerEngineNeverUpdated')
        : t('projects.runnerEngineNotUpdatedIn', { days: String(Math.max(1, Math.floor((now - lastOk) / DAY))) }),
  };
}
