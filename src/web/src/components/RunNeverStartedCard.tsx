import { HelpForError } from './help/HelpLearnMore';
import { WarningFilled } from '@ant-design/icons';
import {
  CHECKOUT_REFUSAL_CODES,
  dispatchRefusalNextStep,
  isConnectionFailureText,
  isRetryableApiErrorText,
  isUsageLimitErrorText,
  SOURCE_FIX_ACTIONS,
  SOURCE_REFUSAL_CODES,
  type RunnerRegionView,
  type SourceFixAction,
  type SourceRefusalCode,
} from '@orbit/shared';
import { isClaudeRegionError } from '../lib/claudeRegion';
import {
  CLAUDE_REGION_SUPPORTED_REGIONS_URL,
  claudeRegionCantUseAnthropicOn,
  claudeRegionChecked,
  claudeRegionConnectionIsIn,
  claudeRegionSubject,
} from '../lib/claudeRegionCopy';
import { dshRepair } from '../lib/dshRuntime';
import { formatResetTime } from '../lib/providerPools';
import { ENGINE_CLI_NAME } from '../lib/runnerEngines';
import { sessionHoldReasonOf, sessionRetryPending, sessionRunStateOf, type SessionStateSource } from '../lib/sessionState';
import { sourceRefusalWhy } from '../lib/sourceRefusal';
import { isMe } from '../lib/teamAccount';
import { noLoginHold } from '../lib/teamMachines';
import { FailureCardFrame, type FailureCardFacts, type FailureCardPresses } from './FailureCardFrame';
import { antigravityRepair } from './Transcript';
import { t as englishT, type createTranslator, type UiLanguage, type PlainMessageKey } from '@orbit/shared';
import { useLocale } from '../lib/locale';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * A run that never became one, as the card both kinds of session draw for it.
 *
 * THE FACT THIS COVERS. A session can hold a slot with nothing behind it: the runner refused the
 * start before any engine existed (its SOURCE would not resolve, or the machine cannot run the
 * engine at all, or would not on this checkout), or the engine died before it read the message. On
 * screen that used to be the ordinary waiting notice — "Getting the session ready … usually
 * seconds" — which is a promise the wait will end. It does not: nothing is coming, and the reader is
 * the only one who can change that. So the transcript that will stay empty says why instead.
 *
 * ONE CARD, TWO CAUSE SETS. The chrome — the ⚠ head, "This run never started", FROM ORBIT, the two
 * buttons' shapes — is the same everywhere, because it is the same fact. What differs is where the
 * cause comes from. A session with a SOURCE reads the code, the ref and the runner's own words off
 * its own columns (`sourceState` REFUSED) and gets its next step from the SAME sentence the task's
 * timeline and the coordinator's message carry (`dispatchRefusalNextStep` in @orbit/shared). An
 * ordinary session has no such column, so its cause is read out of `session.error` — the vocabulary
 * the repair cards in the transcript already speak (runner-provider-support.ts's upgrade sentences,
 * `dshRepair` / `antigravityRepair`, the reaper's offline sentence). Not one of those sentences is
 * rewritten here: the card shows the server's words and only decides which of them apply.
 *
 * WHY THE DERIVATION IS NOT JSX. Which cause applies, and what the card should say about it, is a
 * decision about a session row — testable without a DOM, and it is the half a reviewer has to be
 * able to check against the contract (project-source-contract §6.1/§10.1 for the SOURCE half). The
 * component below only lays out what `runNeverStarted` returns.
 */

/** What the card is about, in the closed set the two cause sets give. */
export type NeverStartedCause =
  | 'SOURCE_REFUSED'
  | 'RUNNER_UPGRADE'
  | 'ENGINE_NOT_INSTALLED'
  | 'ENGINE_UNSUPPORTED'
  | 'ENGINE_SIGNED_OUT'
  | 'NO_LOGIN_HERE'
  | 'RUNNER_OFFLINE'
  | 'WORK_DIR'
  | 'PROJECT_CONFIG_REFUSED'
  | 'ENGINE_DIED'
  | 'REGION_UNSUPPORTED'
  | 'WORKSPACE_CLONE_FAILED';

/** The presses a card can offer. The host supplies the handler; an id it cannot perform is not drawn. */
export type NeverStartedActionId =
  | 'start-again'
  | 'send-again'
  | 'install'
  | 'open-providers'
  | 'open-runner'
  | 'chat-about'
  | 'other-provider'
  | 'move-session'
  | 'check-again'
  | 'retry-clone';

/** The label each press wears — the repo's existing words, never a second spelling. */
export const NEVER_STARTED_ACTION_LABEL: Readonly<Record<NeverStartedActionId, PlainMessageKey>> = {
  // SR34's recovery for a refused SOURCE is a NEW run of the task, which is what the task panel's
  // Run now does; on an ordinary session the conversation itself is resumable, so its message goes
  // again (the transcript's own retry, whose button this is).
  'start-again': 'projects.runnerNeverStartAgain',
  'send-again': 'projects.runnerNeverSendAgain',
  install: 'sessions.transcriptInstall',
  'open-providers': 'sessions.consoleManagedOpenMachines',
  'open-runner': 'projects.runnerNeverOpenRunner',
  'chat-about': 'sessions.ownerRequestChat',
  // The region check's three ways out (claudeRegionCopy, board 02 B).
  'other-provider': 'settings.claudeRegionUseAnotherProvider',
  'move-session': 'settings.claudeRegionMoveToAnotherMachine',
  'check-again': 'settings.claudeRegionCheckAgain',
  // The conversation's first line says Retry for the same press (board 01, P5).
  'retry-clone': 'projects.runnerNeverRetryClone',
};

export const NEVER_STARTED_TITLE = englishT('projects.runnerNeverTitle');

/**
 * The gate: this card is about a run whose ENGINE NEVER SPOKE.
 *
 * `engineStartedAt` is exactly that fact ("when the engine first spoke for the current run"), so a
 * failure the engine itself reported — a spent quota, a rejected key mid-turn — keeps the card it
 * already has (the transcript's, or the auto-retry one) and never this one. A session the runner
 * has not claimed at all (QUEUED) has not started either, and is in scope for the causes that stop
 * a claim happening at all (an engine this runner cannot run) — whatever an EARLIER run's engine
 * said: only a claim clears the column, so on a queued row it is still the last run's, and a
 * conversation that has talked waits on those causes exactly as a new one does (P9 §8.1).
 */
function applies(
  session: NeverStartedSession & { engineStartedAt?: string | null },
): boolean {
  const state = sessionRunStateOf(session);
  if (state !== 'QUEUED' && state !== 'RUNNING' && state !== 'FAILED') return false;
  if (state !== 'QUEUED' && session.engineStartedAt != null) return false;
  return !sessionRetryPending(session);
}

/** A session row as this card reads it. Only what the two cause sets need. */
export interface NeverStartedSession extends SessionStateSource {
  taskId?: string | null;
  /** Who asked for it, in a team. */
  requestedById?: string | null;
  /** Turns this run completed — the "0 turns" in the card's foot, and the gate on the one cause
   *  that is read off nothing but silence. */
  numTurns?: number | null;
  /** The run's SOURCE, as the session detail carries it (`GET /sessions/:id` spreads the columns). */
  sourceState?: string | null;
  sourceRef?: string | null;
  sourceRefusalCode?: string | null;
  /** The gate the server found holding it, as the session list names it (QueuedGate.queuedReason). */
  queuedReason?: string | null;
  sourceRefusalDetail?: {
    /** §10.1's pairing, written by the control plane when it froze the refusal. */
    fixAction?: string;
    ref?: string;
    stderr?: string;
    reason?: string;
    [key: string]: unknown;
  } | null;
}

export interface NeverStartedFacts {
  cause: NeverStartedCause;
  providerKey?: boolean;
  /** The engine is signed back in, so nothing is left to explain: the card offers no help for it. */
  signedIn?: boolean;
  /** What the run was pinned to, as `<code> · <ref>` — null when the refusal named neither. */
  subject: string | null;
  /** The machine's own words (git's stderr, the engine's startup line), when there are any. */
  detail: string | null;
  why: string;
  body: string | null;
  /** The one step that changes the answer, when a SOURCE refusal named one. */
  next: string | null;
  /** The presses this cause wants, best first. The host draws the ones it can perform. */
  actions: NeverStartedActionId[];
  foot: string;
  /** A link after the body, where the body cites a page (the region check's Supported regions). */
  bodyLink?: { label: string; href: string };
}

export interface NeverStartedInput {
  session: NeverStartedSession & { engineStartedAt?: string | null };
  /** The engine that would execute this session — its own, recorded at its creation — for the
   *  engine-named sentences below. */
  runtime: string;
  /** The key the session runs on, as a sentence names it (`the DeepSeek key “DeepSeek 2”`,
   *  sessionProviderChoices' keyName), for the sentence about a key its vendor rejected. */
  keyName?: string | null;
  /** The machine, as the user named it — the repair cards' `runnerName`. */
  runnerName?: string | null;
  /** Where that machine's Claude connection last came out (`runner.region`): the place a region
   *  refusal names, read here and never out of the sentence (docs/claude-region-check-contract.md §9). */
  region?: RunnerRegionView | null;
  /** The GitHub repository its workspace clones, `owner/name`, and why the clone failed, for WORKSPACE_CLONE_FAILED. */
  clone?: { repository: string | null; error: string | null } | null;
  /** Whether the engine/account a signed-out run failed on is now signed in and ready to retry. */
  signedIn?: boolean;
}

/** The engine's product name, from the one table that keeps them (lib/runnerEngines). */
function engineName(runtime: string, t: TranslateFn): string {
  return ENGINE_CLI_NAME[runtime as keyof typeof ENGINE_CLI_NAME] ?? t('projects.runnerNeverThisEngine');
}

/** `refs/heads/x` as the second half of the subject line, whole: it is an address, not prose. */
const subjectLine = (code: string | null, ref: string | null): string | null => {
  const parts = [code, ref].filter((part): part is string => !!part);
  return parts.length > 0 ? parts.join(' · ') : null;
};

/** The machine's own words out of the runner's refusal detail — git's stderr first, its own
 *  sentence second, exactly as the apiserver's `refusalReason` reads them. */
function refusalDetailText(detail: NeverStartedSession['sourceRefusalDetail']): string | null {
  for (const value of [detail?.stderr, detail?.reason]) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return null;
}

/** How the machine's causes read. Every sentence is one the repo or the design mock already
 *  carries — the repair card it comes from, or the mock whose wording it keeps, is named beside
 *  it; nothing here is copy written for this card alone. */
const machineCopy = (t: TranslateFn) => ({
  upgradeWhy: t('sessions.transcriptWaitingNewerRunner'), // DshRepairCard / AntigravityRepairCard, updateRunner
  /** AntigravityRepairCard's updateRunner body's second sentence, with this card's one subject. */
  upgradeClause: t('projects.runnerNeverUpgradeClause'),
  notInstalledBody: t('sessions.transcriptInstallFromMachines'), // both repair cards
  /** The same install, for a run still in the queue: it is claimed once the engine is there, so a
   *  second send would only be a second turn. The queue notice's own promise (runnerSlots). */
  notInstalledWaitingBody: t('projects.runnerNeverInstallWaiting'),
  unsupportedWhy: (machine: string) => t('projects.runnerNeverDshCantRun', { machine }), // DshRepairCard
  unsupportedBody:
    t('sessions.transcriptDshUnsupportedDesc'),
  dshKeyWhy: t('sessions.transcriptDshNeedsKeyTitle'), // DshRepairCard
  dshKeyBody: t('sessions.transcriptDshNeedsKeyDesc'),
  dshBadKeyWhy: t('sessions.transcriptDshInvalidKeyTitle'), // DshRepairCard
  /** DshRepairCard's, naming the key when the session's is known. */
  dshBadKeyBody: (keyName: string | null | undefined) =>
    t('sessions.transcriptDshInvalidKeyDesc', { key: keyName ?? t('sessions.transcriptDshTheKey') }),
  antigravityAuthWhy: t('sessions.transcriptAgyNeedsAuthTitle'), // AntigravityRepairCard
  antigravityAuthBody:
    t('sessions.transcriptAgyNeedsKeyDesc'),
  offlineWhy: t('projects.runnerNeverOffline'),
  offlineBody: (machine: string) =>
    t('projects.runnerNeverOfflineBody', { machine }),
  offlineFoot: t('sessions.consoleDisconnectedTip'), // WorkspaceView.tsx, failedTitle's words
  /** The one sentence here no repair card carries: the machine's own words sit under it. */
  workDirWhy: (machine: string) => t('projects.runnerNeverWorkDir', { machine }),
  /** Over the runner's own refusal, which says what the file defines and the two ways on. */
  projectConfigWhy: (named: string) => t('projects.runnerNeverProjectConfig', { name: named }),
  diedWhy: t('projects.runnerNeverDied'),
  diedBody:
    t('projects.runnerNeverDiedBody'),
  waitingFoot: t('projects.runnerNeverWaitingFoot'),
  endedFoot: t('projects.runnerNeverEndedFoot'),
});

/** Sentences the machine writes when an engine cannot run at all, read BY PATTERN and never by
 *  copying the server's constants: the sentence the card shows is the server's own. */
const UPGRADE_SENTENCE = /requires (?:a newer |an? )?Orbit runner|update this runner first/i;
const NOT_INSTALLED_SENTENCE = /isn’t installed|isn't installed|not installed/i;
const SIGNED_OUT_SENTENCE = /needs authentication|failed to authenticate|signed out|not signed in/i;
const OFFLINE_SENTENCE = /offline/i;
/** What the runner says when the folder is why a process would not start (runner-go explainSpawnError),
 *  whichever engine's start it follows. Its own clause, so `detail` can show it without the prefix. */
const WORK_DIR_SENTENCE = /\bworking directory .+ (?:does not exist|is not a directory|is not usable: .+)$/;
/** The runner's refusal to start Antigravity on a checkout's own `.agents` configuration, and what it names:
 *  runner-go inspectAntigravityProjectConfig's three sentences. */
const PROJECT_CONFIG_SENTENCES = [
  /^Antigravity didn't start\. (.+) defines .+ that run outside this session's permission checks\./,
  /^cannot safely inspect (the checkout's \.agents configuration): /,
  /^cannot safely inspect (.+[\\/]\.agents[\\/](?:hooks\.json|mcp_config\.json|plugins\.json|plugins)): /,
];

/** What an Antigravity `.agents` refusal names — the file, or the configuration as a whole — or null for any other error. */
function projectConfigRefused(error: string): string | null {
  for (const sentence of PROJECT_CONFIG_SENTENCES) {
    const named = sentence.exec(error)?.[1];
    if (named) return named;
  }
  return null;
}

/** §6.1's three resolved states — the ones a SOURCE refusal can be about (SR45's Legacy split). */
const RESOLVED_SOURCE_STATES = new Set(['SELECTED', 'PINNED', 'REFUSED']);

/**
 * The cause a run's own SOURCE gives, or null when this session's baseline was never refused.
 *
 * TWO SHAPES, ONE READING. A refusal at RESOLUTION leaves the session at REFUSED and carries the
 * code, the ref and the runner's words in its own columns. A refusal at the CHECKOUT arrives after
 * the pin froze, so the session's SOURCE state cannot hold it (§6.1's freeze guard) and the only
 * place it exists is the run's last words, written as `<CODE>: <reason>` (`readDispatchRefusal` in
 * tasks/task-dispatch-refusal.ts reads the same string off the same row). Both are the same fact to
 * this card, and the code decides which gate it stopped at — exactly as the task's own timeline
 * says it. The Legacy gate is the server's: a session with no resolved SOURCE never had one to
 * refuse AT RESOLUTION, so an error that merely looks like a resolution code is not read as one —
 * but the checkout gate's two codes CAN be its, because its worktree setup refuses with exactly
 * those. There WORKTREE_REQUIRED is only ever an older runner spelling CHECKOUT_FAILED (the
 * Legacy path degrades rather than refusing when isolation is off), so its next step is the
 * checkout fix, never "enable isolation".
 */
function sourceRefused(
  session: NeverStartedSession,
  error: string,
  runnerName: string | null | undefined,
  t: TranslateFn,
): NeverStartedFacts | null {
  const said = /^([A-Z][A-Z_]+): ([\s\S]+)$/.exec(error);
  const resolved = RESOLVED_SOURCE_STATES.has(session.sourceState ?? '');
  const byCode =
    said
    && SOURCE_REFUSAL_CODES.includes(said[1] as SourceRefusalCode)
    && (resolved || (CHECKOUT_REFUSAL_CODES as readonly string[]).includes(said[1]!))
      ? { code: said[1] as SourceRefusalCode, reason: said[2]!.trim() }
      : null;
  if (session.sourceState !== 'REFUSED' && !byCode) return null;
  const detail = session.sourceRefusalDetail;
  const code = (session.sourceRefusalCode as SourceRefusalCode | null) ?? byCode?.code ?? null;
  const ref =
    session.sourceRef ?? (typeof detail?.ref === 'string' ? detail.ref : null);
  // The server's own pairing wins (it is the one that froze the refusal); the table it wrote that
  // from is the shared one, so the checkout shape — whose pairing only the task's record carries —
  // gets the same advice rather than a second, narrower mapping invented on this side. One
  // re-pairing, for the compat case the comment above names: on a Legacy session WORKTREE_REQUIRED
  // is an old runner's CHECKOUT_FAILED, so the table's ENABLE_ISOLATION would point at a
  // configuration this session never had.
  const fixAction: SourceFixAction | string | null =
    detail?.fixAction
    ?? (code === 'WORKTREE_REQUIRED' && !resolved ? 'FIX_RUNNER_CHECKOUT' : code ? SOURCE_FIX_ACTIONS[code] : null);
  return {
    cause: 'SOURCE_REFUSED',
    subject: subjectLine(code, ref),
    detail: refusalDetailText(detail) ?? byCode?.reason ?? null,
    why: fixAction === 'CLONE_WORKSPACE_REPO'
      ? t('projects.runnerNeverNotCheckout', { machine: runnerName || t('sessions.transcriptThisRunner') })
      : sourceRefusalWhy(fixAction, t),
    body: null,
    next: fixAction ? dispatchRefusalNextStep({ fixAction, ref }, t) : null,
    actions: fixAction === 'CLONE_WORKSPACE_REPO' ? ['chat-about']
      : session.taskId ? ['start-again', 'chat-about'] : ['send-again', 'chat-about'],
    foot: sessionRunStateOf(session) === 'FAILED' ? machineCopy(t).endedFoot : machineCopy(t).waitingFoot,
  };
}

/**
 * An Anthropic-bound Claude turn this machine's runner refused because its connection to Anthropic is
 * in a region Anthropic doesn't offer Claude in (docs/claude-region-check-contract.md §9–§11): the
 * control plane holds the session in the queue, with the refusal in `session.error`.
 *
 * The code says which cause this is; the place comes from `runner.region`, never from the sentence.
 * Its ways out are the three the board gives: another provider for the same Claude Code (a key
 * Anthropic isn't behind), another machine, or a check now. A runner whose region no longer reads
 * blocked — a check passed, the hold is about to release — keeps the server's own words, without its
 * code, rather than a place it no longer reports.
 */
function regionUnsupported(input: NeverStartedInput, error: string, machine: string, t: TranslateFn, locale?: UiLanguage): NeverStartedFacts {
  const region = input.region?.verdict === 'blocked' ? input.region : null;
  const failed = sessionRunStateOf(input.session) === 'FAILED';
  return {
    cause: 'REGION_UNSUPPORTED',
    // Ukraine's excluded regions carry their own code (UA-43): the country alone is a listed one.
    subject: claudeRegionSubject(region ? (region.regionCode ?? region.country) : null),
    detail: region ? claudeRegionChecked(formatResetTime(region.checkedAt, undefined, locale, t), region.name, region.viaProxy, t) : null,
    why: claudeRegionCantUseAnthropicOn(machine, t),
    body: region ? claudeRegionConnectionIsIn(machine, region.name, t) : error.slice(error.indexOf(':') + 1).trim(),
    bodyLink: { label: t('settings.claudeRegionSupportedRegions'), href: CLAUDE_REGION_SUPPORTED_REGIONS_URL },
    next: null,
    actions: ['other-provider', 'move-session', 'check-again'],
    // Held, the message is still queued; a control plane that predates the hold failed the run.
    foot: failed ? machineCopy(t).endedFoot : machineCopy(t).waitingFoot,
  };
}

/** A session whose workspace's clone from GitHub failed: it stays queued, and starts once a Retry's clone is done. */
function cloneFailed(input: NeverStartedInput, t: TranslateFn): NeverStartedFacts {
  const machine = input.runnerName || t('sessions.transcriptThisRunner');
  const repository = input.clone?.repository ?? null;
  return {
    cause: 'WORKSPACE_CLONE_FAILED',
    subject: null,
    detail: input.clone?.error?.trim() || null,
    why: repository ? t('projects.runnerNeverCloneFailed', { machine, repository }) : t('projects.runnerNeverCloneFailedUnnamed', { machine }),
    body: t('projects.runnerNeverCloneBody'),
    next: null,
    actions: ['retry-clone', 'open-runner'],
    foot: machineCopy(t).waitingFoot,
  };
}

/**
 * The cause a session with no SOURCE refusal can still have, from `session.error`.
 *
 * The two engine-specific vocabularies are read by their own classifiers (`dshRepair`,
 * `antigravityRepair`) so nothing here re-decides which DSH code means what; the generic sentences
 * are recognised by pattern, because a runtime this build has never heard of can still report one.
 */
function machineCause(input: NeverStartedInput, error: string, t: TranslateFn, locale?: UiLanguage): NeverStartedFacts | null {
  const { session, runtime } = input;
  const machine = input.runnerName || t('sessions.transcriptThisRunner');
  const task = !!session.taskId;
  const dsh = runtime === 'dsh' ? dshRepair(error) : null;
  const antigravity = runtime === 'antigravity' ? antigravityRepair(error) : null;

  // Before anything read by pattern: the region refusal is the only cause here with a code of its
  // own, and the machine's name in its sentence could hold any of the words the tests below look for.
  if (isClaudeRegionError(error)) return regionUnsupported(input, error, machine, t, locale);
  // A team's session that waits for a sign-in of the one who asked for it: the server's words, and for them alone the way there.
  const noLogin = noLoginHold(error, t);
  if (noLogin) {
    return {
      cause: 'NO_LOGIN_HERE',
      subject: null,
      detail: null,
      why: t('sessions.noLoginHereTitle'),
      body: noLogin.text,
      next: null,
      actions: noLogin.signInHelps && isMe(session.requestedById) ? ['open-runner'] : [],
      foot: machineCopy(t).waitingFoot,
    };
  }
  // Also before the patterns, for the path it quotes. Orbit refused on purpose: no engine died, and the same message
  // is refused the same way until the checkout or the mode changes, so sending it again is not offered.
  const refusedConfig = projectConfigRefused(error);
  if (refusedConfig) {
    // Not a refusal: a checkout the runner could not read ("cannot safely inspect …") is re-sent, on Transcript's AutoRetryCard.
    if (isUsageLimitErrorText(error) || isRetryableApiErrorText(error)) return null;
    // A queued or running row can still carry the last run's refusal; it is this run's only once it ended on it.
    if (sessionRunStateOf(session) !== 'FAILED') return null;
    return {
      cause: 'PROJECT_CONFIG_REFUSED',
      subject: null,
      detail: null,
      why: machineCopy(t).projectConfigWhy(refusedConfig),
      body: error,
      next: null,
      actions: ['open-runner'],
      foot: machineCopy(t).waitingFoot,
    };
  }
  // Next: the sentence quotes a path, and the words the tests below look for can be in a folder's name.
  const workDir = WORK_DIR_SENTENCE.exec(error);
  if (workDir) {
    return {
      cause: 'WORK_DIR',
      subject: null,
      detail: workDir[0],
      why: machineCopy(t).workDirWhy(machine),
      body: null,
      next: null,
      actions: task ? ['start-again', 'open-runner'] : ['send-again', 'open-runner'],
      foot: machineCopy(t).endedFoot,
    };
  }
  if (dsh === 'updateRunner' || antigravity === 'updateRunner' || UPGRADE_SENTENCE.test(error)) {
    return {
      cause: 'RUNNER_UPGRADE',
      subject: null,
      detail: null,
      why: machineCopy(t).upgradeWhy,
      // The waiting half says nothing is wrong with the work and nothing is being asked of the
      // reader — the one cause here whose recovery is a machine's own, on its own schedule.
      body: `${error} ${machineCopy(t).upgradeClause}`,
      next: null,
      actions: ['open-runner'],
      foot: machineCopy(t).waitingFoot,
    };
  }
  if (dsh === 'unsupportedPlatform') {
    return {
      cause: 'ENGINE_UNSUPPORTED',
      subject: null,
      detail: null,
      why: machineCopy(t).unsupportedWhy(machine),
      body: machineCopy(t).unsupportedBody,
      next: null,
      actions: ['open-runner'],
      foot: machineCopy(t).waitingFoot,
    };
  }
  if (dsh === 'needsKey' || dsh === 'invalidKey') {
    const bad = dsh === 'invalidKey';
    return {
      cause: 'ENGINE_SIGNED_OUT',
      providerKey: true,
      subject: null,
      detail: null,
      why: bad ? machineCopy(t).dshBadKeyWhy : machineCopy(t).dshKeyWhy,
      body: bad ? machineCopy(t).dshBadKeyBody(input.keyName) : machineCopy(t).dshKeyBody,
      next: null,
      actions: ['open-providers', task ? 'start-again' : 'send-again'],
      foot: machineCopy(t).waitingFoot,
    };
  }
  // A dropped or blocked connection can open with the same "Failed to authenticate"; the credentials are fine there.
  if (antigravity === 'needsKey' || (SIGNED_OUT_SENTENCE.test(error) && !isConnectionFailureText(error))) {
    const ready = !!input.signedIn && sessionRunStateOf(session) !== 'QUEUED';
    return {
      cause: 'ENGINE_SIGNED_OUT',
      signedIn: ready,
      subject: null,
      detail: null,
      why: ready
        ? input.runnerName
          ? t('projects.runnerNeverSignedInOn', { engine: engineName(runtime, t), machine: input.runnerName })
          : t('projects.runnerNeverSignedIn', { engine: engineName(runtime, t) })
        : antigravity === 'needsKey'
          ? machineCopy(t).antigravityAuthWhy
          : t('projects.runnerNeverNeedsAuth', { engine: engineName(runtime, t) }),
      body: ready
        ? task
          ? t('projects.runnerNeverReadyStart')
          : t('projects.runnerNeverReadySend')
        : antigravity === 'needsKey'
          ? machineCopy(t).antigravityAuthBody
          : error,
      next: null,
      actions: ready
        ? [task ? 'start-again' : 'send-again', 'open-providers']
        : ['open-providers', task ? 'start-again' : 'send-again'],
      foot: machineCopy(t).waitingFoot,
    };
  }
  if (dsh === 'notInstalled' || antigravity === 'notInstalled' || NOT_INSTALLED_SENTENCE.test(error)) {
    return {
      cause: 'ENGINE_NOT_INSTALLED',
      subject: null,
      detail: null,
      // Both repair cards name the machine this way; "on this runner" is the fallback for a
      // session whose runner the caller could not name.
      why: t('projects.runnerNeverNotInstalled', { engine: engineName(runtime, t), machine }),
      body:
        sessionRunStateOf(session) === 'QUEUED'
          ? machineCopy(t).notInstalledWaitingBody
          : machineCopy(t).notInstalledBody,
      next: null,
      // The install is a machine's engine-row press, and only the host knows whether it can make
      // one for this engine — an id it cannot perform draws no button at all.
      actions: ['install', 'open-runner'],
      foot: machineCopy(t).waitingFoot,
    };
  }
  if (OFFLINE_SENTENCE.test(error)) {
    return {
      cause: 'RUNNER_OFFLINE',
      subject: null,
      detail: null,
      why: machineCopy(t).offlineWhy,
      body: machineCopy(t).offlineBody(machine),
      next: null,
      actions: task ? ['start-again', 'open-runner'] : ['send-again', 'open-runner'],
      foot: machineCopy(t).offlineFoot,
    };
  }
  // A failure that Transcript already renders as an AutoRetryCard (a spent quota or a retryable
  // engine/startup error) owns its own card even on a 0-turn run whose auto-retry is off or spent.
  if (isUsageLimitErrorText(error) || isRetryableApiErrorText(error)) return null;
  // Nothing named a cause and the run is over: the engine was started and never said anything.
  // Claimed only for a run that produced no turn at all, which is what makes "died before it could
  // read your message" a fact rather than a reading of the silence.
  if (sessionRunStateOf(session) === 'FAILED' && (session.numTurns ?? 0) === 0) {
    return {
      cause: 'ENGINE_DIED',
      subject: null,
      detail: error || null,
      why: machineCopy(t).diedWhy,
      body: error ? null : machineCopy(t).diedBody,
      next: null,
      actions: task ? ['start-again', 'open-runner'] : ['send-again', 'open-runner'],
      foot: machineCopy(t).endedFoot,
    };
  }
  return null;
}

/**
 * The card for a session whose run never became one, or null when this session is not that.
 *
 * Order is the whole of the discrimination: a refused SOURCE is a fact about THIS run and outranks
 * anything the error line says; with no refusal, the cause has to come from the machine, and only
 * for a run whose engine never spoke (see `applies`).
 */
export function runNeverStarted(
  input: NeverStartedInput,
  t: TranslateFn = englishT,
  locale?: UiLanguage,
): NeverStartedFacts | null {
  const error = typeof input.session.error === 'string' ? input.session.error.trim() : '';
  const refused = sourceRefused(input.session, error, input.runnerName, t);
  if (refused) return refused;
  if (!applies(input.session) || sessionHoldReasonOf(input.session) === 'NO_TEAM_KEY') return null;
  // Held by its workspace's clone (docs/github-workspace-design.md §6). Still cloning is a wait that ends by itself, which
  // the queued notice says, and no `error` line from an earlier run is this run's cause. A failed clone is this run's
  // cause, and its way out is the clone's Retry; the conversation's first line says why it failed.
  if (input.session.queuedReason === 'WORKSPACE_CLONING') return null;
  // Held by Keep Free or disk pressure: a wait that ends once the runner recovers, which the queued notice says.
  if (input.session.queuedReason === 'disk_below_floor') return null;
  if (input.session.queuedReason === 'runner_disk_busy') return null;
  // Held by its Cloud Runner's memory: the same kind of wait, said by the same notice.
  if (input.session.queuedReason === 'runner_memory_low') return null;
  if (input.session.queuedReason === 'WORKSPACE_CLONE_FAILED') return cloneFailed(input, t);
  // Nothing failed and nothing said why: a session merely waiting to be claimed is not a story, and
  // this card would be inventing one. Failed with no words at all IS the story (the engine exited
  // before it said anything), and only that case is read below.
  if (error === '' && sessionRunStateOf(input.session) !== 'FAILED') return null;
  return machineCause(input, error, t, locale);
}

export interface NeverStartedActions {
  startAgain?: () => void;
  sendAgain?: () => void;
  install?: () => void;
  openProviders?: () => void;
  openRunner?: () => void;
  chatAbout?: () => void;
  /** Opens the composer's Provider menu: the same Claude Code on a credential Anthropic isn't behind. */
  otherProvider?: () => void;
  /** Opens Move, for a workspace on another machine. */
  moveSession?: () => void;
  /** Has the machine check its region again (POST /runners/:id/region-check). */
  checkAgain?: () => void;
  /** Retries the workspace's failed clone (POST /workspaces/:id/clone/retry). */
  retryClone?: () => void;
  /** A press is already in flight, so none of them is offered twice. */
  busy?: boolean;
}

function CardButton({
  id,
  onClick,
  disabled,
  primary,
}: {
  id: NeverStartedActionId;
  onClick: () => void;
  disabled: boolean;
  primary: boolean;
}) {
  const { t } = useLocale();
  return (
    <button
      type="button"
      className={primary ? 'chat-authfix-go' : 'chat-authfix-retry'}
      data-action={id}
      onClick={onClick}
      disabled={disabled}
    >
      {t(NEVER_STARTED_ACTION_LABEL[id])}
    </button>
  );
}

/**
 * The card itself. The host hands it the handlers it can perform; an action with no handler is not
 * drawn, because a press that goes nowhere is worse than no press. The first action it can draw is
 * the filled one — the press this cause actually wants — and the rest are the ways out beside it.
 */
export function RunNeverStartedCard(
  props:
    | { never: NeverStartedFacts; actions: NeverStartedActions }
    /** The session failed before it started, for its set-up or a project rule: the class's card. */
    | { failure: { facts: FailureCardFacts; presses: FailureCardPresses } },
) {
  return 'failure' in props ? <FailureCardFrame neverStarted {...props.failure} /> : <NeverStartedCard {...props} />;
}

function NeverStartedCard({ never, actions }: { never: NeverStartedFacts; actions: NeverStartedActions }) {
  const { t } = useLocale();
  const handlers: Record<NeverStartedActionId, (() => void) | undefined> = {
    'start-again': actions.startAgain,
    'send-again': actions.sendAgain,
    install: actions.install,
    'open-providers': actions.openProviders,
    'open-runner': actions.openRunner,
    'chat-about': actions.chatAbout,
    'other-provider': actions.otherProvider,
    'move-session': actions.moveSession,
    'check-again': actions.checkAgain,
    'retry-clone': actions.retryClone,
  };
  const drawable = never.actions.filter((id) => handlers[id]);
  const titled = never.cause === 'NO_LOGIN_HERE';
  const primary = drawable[0];
  const helpError = never.cause === 'RUNNER_UPGRADE' ? 'runner.outdated'
    : never.cause === 'RUNNER_OFFLINE' ? 'runner.offline'
    : never.cause === 'ENGINE_NOT_INSTALLED' ? 'engine.not-installed'
    : never.providerKey ? 'provider.key-invalid'
    : never.cause === 'ENGINE_SIGNED_OUT' && !never.signedIn ? 'engine.signed-out' : undefined;
  return (
    <div className="chat-authfix" data-run-never-started={never.cause} data-help-error={helpError}>
      <div className="chat-authfix-head">
        <WarningFilled className="chat-authfix-icon" />
        <div className="chat-authfix-title">{titled ? never.why : t('projects.runnerNeverTitle')}</div>
        <span className="criteria-provenance prov-neutral">{t('projects.projectFromOrbit')}</span>
      </div>
      {!titled && <div className="chat-authfix-desc run-never-started-why">{never.why}</div>}
      {never.body ? (
        <div className="chat-authfix-desc">
          {never.body}
          {never.bodyLink ? (
            <>
              {' '}
              <a href={never.bodyLink.href} target="_blank" rel="noreferrer">
                {never.bodyLink.label}
              </a>
            </>
          ) : null}
        </div>
      ) : null}
      {never.subject ? (
        <div className="chat-authfix-msg run-never-started-subject">{never.subject}</div>
      ) : null}
      {never.detail ? <div className="chat-authfix-last">{never.detail}</div> : null}
      {never.next ? (
        <div className="chat-authfix-desc run-never-started-next">{never.next}</div>
      ) : null}
      {drawable.length > 0 ? (
        <div className="chat-authfix-actions">
          {drawable.map((id) => (
            <CardButton
              key={id}
              id={id}
              onClick={handlers[id]!}
              disabled={!!actions.busy}
              primary={id === primary}
            />
          ))}
        </div>
      ) : null}
      <div className="chat-authfix-msg run-never-started-foot">{never.foot}</div>
      <HelpForError error={helpError} />
    </div>
  );
}
