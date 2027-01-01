import { AgentProvider } from './enums';
import { quotaLimitModel } from './events';
import { t as englishT } from './i18n/generated/en.js';
import type { createTranslator, MessageKey } from './i18n/generated/keys.js';
import type { PlainMessageKey } from './settingsIndex';
import type { SessionFailureClass, SessionFailureReason } from './sessionFailureReason';
import { SOURCE_FIX_ACTIONS, type SourceFixAction, type SourceRefusalCode } from './source';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * What every client says for each failure class: the card in the conversation, the mark in the session list and the
 * header, and the phone alert (the board the owner approved on 2026-12-18, docs/mocks/session-failure-cards, with its
 * two fixes). sessionFailureCopy.golden.json holds the same table as data; OrbitKit and the Android client assert it.
 */

export type SessionFailureMark =
  | 'ORBIT_ERROR'
  | 'LIMIT_REACHED'
  | 'PROVIDER_UNAVAILABLE'
  | 'SIGN_IN_NEEDED'
  | 'ACCOUNT_NEEDS_ACTION'
  | 'SETUP_NEEDED'
  | 'MESSAGE_REFUSED'
  | 'CHECK_FAILED'
  | 'WAITING_FOR_PREREQUISITE';

/** The glyph a mark draws: the x of Failed, the hand of Needs you, or a clock for a failure that is only a wait. */
export type SessionFailureMarkIcon = 'x' | 'hand' | 'clock';
export type SessionFailureTone = 'red' | 'amber' | 'grey';

export const SESSION_FAILURE_MARK_KEYS: Readonly<Record<SessionFailureMark, PlainMessageKey>> = {
  ORBIT_ERROR: 'sessions.failureMarkOrbitError',
  LIMIT_REACHED: 'sessions.failureMarkLimitReached',
  PROVIDER_UNAVAILABLE: 'sessions.failureMarkProviderUnavailable',
  SIGN_IN_NEEDED: 'sessions.failureMarkSignInNeeded',
  ACCOUNT_NEEDS_ACTION: 'sessions.failureMarkAccountNeedsAction',
  SETUP_NEEDED: 'sessions.failureMarkSetupNeeded',
  MESSAGE_REFUSED: 'sessions.failureMarkMessageRefused',
  CHECK_FAILED: 'sessions.failureMarkCheckFailed',
  WAITING_FOR_PREREQUISITE: 'sessions.failureMarkWaitingForPrerequisite',
};

export const SESSION_FAILURE_MARKS: Readonly<
  Record<SessionFailureMark, { word: string; tone: SessionFailureTone; icon: SessionFailureMarkIcon }>
> = {
  ORBIT_ERROR: { word: englishT(SESSION_FAILURE_MARK_KEYS.ORBIT_ERROR), tone: 'red', icon: 'x' },
  LIMIT_REACHED: { word: englishT(SESSION_FAILURE_MARK_KEYS.LIMIT_REACHED), tone: 'grey', icon: 'clock' },
  PROVIDER_UNAVAILABLE: { word: englishT(SESSION_FAILURE_MARK_KEYS.PROVIDER_UNAVAILABLE), tone: 'grey', icon: 'clock' },
  SIGN_IN_NEEDED: { word: englishT(SESSION_FAILURE_MARK_KEYS.SIGN_IN_NEEDED), tone: 'amber', icon: 'hand' },
  ACCOUNT_NEEDS_ACTION: { word: englishT(SESSION_FAILURE_MARK_KEYS.ACCOUNT_NEEDS_ACTION), tone: 'amber', icon: 'hand' },
  SETUP_NEEDED: { word: englishT(SESSION_FAILURE_MARK_KEYS.SETUP_NEEDED), tone: 'amber', icon: 'hand' },
  MESSAGE_REFUSED: { word: englishT(SESSION_FAILURE_MARK_KEYS.MESSAGE_REFUSED), tone: 'amber', icon: 'hand' },
  CHECK_FAILED: { word: englishT(SESSION_FAILURE_MARK_KEYS.CHECK_FAILED), tone: 'red', icon: 'x' },
  WAITING_FOR_PREREQUISITE: {
    word: englishT(SESSION_FAILURE_MARK_KEYS.WAITING_FOR_PREREQUISITE),
    tone: 'grey',
    icon: 'clock',
  },
};

const CLASS_MARKS: Readonly<Record<SessionFailureClass, SessionFailureMark>> = {
  HARNESS: 'ORBIT_ERROR',
  PROVIDER_LIMIT: 'LIMIT_REACHED',
  PROVIDER_UNAVAILABLE: 'PROVIDER_UNAVAILABLE',
  AUTH: 'SIGN_IN_NEEDED',
  SETUP: 'SETUP_NEEDED',
  REQUEST: 'MESSAGE_REFUSED',
  TASK_CHECK: 'CHECK_FAILED',
  POLICY_GATE: 'WAITING_FOR_PREREQUISITE',
};

/** The class as one this build knows, else null: a class a newer server added draws the generic card and mark. */
export function knownFailureClass(value: unknown): SessionFailureClass | null {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CLASS_MARKS, value)
    ? (value as SessionFailureClass)
    : null;
}

/** The mark of a failure's class, or null when the plain red Failed stays: no class, an unknown one, an older server. */
export function sessionFailureMark(
  reason: { class?: string | null; code?: string | null } | null | undefined,
): SessionFailureMark | null {
  const cls = knownFailureClass(reason?.class);
  // Signed in, but the account itself needs something (a top-up, a payment method): signing in again fixes nothing.
  if (cls === 'AUTH' && reason?.code === 'ACCOUNT_ACTION_REQUIRED') return 'ACCOUNT_NEEDS_ACTION';
  return cls ? CLASS_MARKS[cls] : null;
}

export const SESSION_FAILURE_ACTION_KEYS = {
  TRY_NOW: 'sessions.failureActionTryNow',
  TURN_OFF_AUTO_RETRY: 'sessions.failureActionTurnOffAutoRetry',
  TRY_AGAIN: 'sessions.failureActionTryAgain',
  CONTINUE: 'sessions.failureActionContinue',
  CHAT_ABOUT_THIS: 'sessions.failureActionChatAboutThis',
  /** A switch, not a button. */
  AUTO_RETRY: 'sessions.failureActionAutoRetry',
  SWITCH_ACCOUNT_OR_MODEL: 'sessions.failureActionSwitchAccountOrModel',
  /** `{model}` is the composer's next model. */
  RETRY_ON_MODEL: 'sessions.failureActionRetryOnModel',
  OPEN_MACHINES_AND_MODELS: 'sessions.failureActionOpenMachinesAndModels',
  /** The key's own page, which shows its account's balance. */
  VIEW_KEY_AND_BALANCE: 'sessions.failureActionViewKeyAndBalance',
  OPEN_THE_RUNNER: 'sessions.failureActionOpenTheRunner',
  START_IT_AGAIN: 'sessions.failureActionStartItAgain',
  EDIT_MESSAGE: 'sessions.failureActionEditMessage',
  SHOW_DETAILS: 'sessions.failureActionShowDetails',
  VIEW_CHECK_OUTPUT: 'sessions.failureActionViewCheckOutput',
  OPEN_THE_PREREQUISITE: 'sessions.failureActionOpenThePrerequisite',
} as const satisfies Record<string, MessageKey>;

export type SessionFailureAction = keyof typeof SESSION_FAILURE_ACTION_KEYS;

export function sessionFailureActionLabel(
  action: SessionFailureAction,
  t: TranslateFn = englishT,
  model?: string,
): string {
  if (action === 'RETRY_ON_MODEL') {
    return t('sessions.failureActionRetryOnModel', { model: model ?? '{model}' });
  }
  return t(SESSION_FAILURE_ACTION_KEYS[action] as PlainMessageKey);
}

export const SESSION_FAILURE_ACTION_LABELS: Readonly<Record<SessionFailureAction, string>> = {
  TRY_NOW: sessionFailureActionLabel('TRY_NOW'),
  TURN_OFF_AUTO_RETRY: sessionFailureActionLabel('TURN_OFF_AUTO_RETRY'),
  TRY_AGAIN: sessionFailureActionLabel('TRY_AGAIN'),
  CONTINUE: sessionFailureActionLabel('CONTINUE'),
  CHAT_ABOUT_THIS: sessionFailureActionLabel('CHAT_ABOUT_THIS'),
  AUTO_RETRY: sessionFailureActionLabel('AUTO_RETRY'),
  SWITCH_ACCOUNT_OR_MODEL: sessionFailureActionLabel('SWITCH_ACCOUNT_OR_MODEL'),
  RETRY_ON_MODEL: sessionFailureActionLabel('RETRY_ON_MODEL'),
  OPEN_MACHINES_AND_MODELS: sessionFailureActionLabel('OPEN_MACHINES_AND_MODELS'),
  VIEW_KEY_AND_BALANCE: sessionFailureActionLabel('VIEW_KEY_AND_BALANCE'),
  OPEN_THE_RUNNER: sessionFailureActionLabel('OPEN_THE_RUNNER'),
  START_IT_AGAIN: sessionFailureActionLabel('START_IT_AGAIN'),
  EDIT_MESSAGE: sessionFailureActionLabel('EDIT_MESSAGE'),
  SHOW_DETAILS: sessionFailureActionLabel('SHOW_DETAILS'),
  VIEW_CHECK_OUTPUT: sessionFailureActionLabel('VIEW_CHECK_OUTPUT'),
  OPEN_THE_PREREQUISITE: sessionFailureActionLabel('OPEN_THE_PREREQUISITE'),
};

/** The rows under Show details, on every card. */
export const sessionFailureDetails = (t: TranslateFn = englishT) => ({
  summary: t('sessions.failureActionShowDetails'),
  code: t('sessions.failureDetailsCode'),
  sessionId: t('sessions.failureDetailsSessionId'),
  copy: t('sessions.failureDetailsCopy'),
});

export const SESSION_FAILURE_DETAILS = {
  summary: englishT('sessions.failureActionShowDetails'),
  code: englishT('sessions.failureDetailsCode'),
  sessionId: englishT('sessions.failureDetailsSessionId'),
  copy: englishT('sessions.failureDetailsCopy'),
} as const;

export const SOURCE_FIX_ACTION_WHY_KEYS: Readonly<Record<SourceFixAction, PlainMessageKey>> = {
  BIND_CODEBASE: 'projects.projectRefusedBindCodebase',
  FIX_WORKSPACE_REPO: 'projects.projectRefusedWorkspaceRepo',
  RETRY_OR_FIX_CREDENTIALS: 'projects.projectRefusedCredentials',
  CLONE_WORKSPACE_REPO: 'projects.projectRefusedNoCheckout',
  FIX_WORKSPACE_REMOTE: 'projects.projectRefusedRemote',
  FIX_REF: 'projects.projectRefusedRef',
  RESTORE_COMMIT: 'projects.projectRefusedCommit',
  SYNC_INTEGRATION_LINE: 'projects.projectRefusedSync',
  ENABLE_ISOLATION: 'projects.projectRefusedIsolation',
  FIX_RUNNER_CHECKOUT: 'projects.projectRefusedRunnerCheckout',
  UPGRADE_RUNNER: 'projects.projectRefusedOldRunner',
  START_NEW_RUN: 'projects.projectRefusedClosedBaseline',
  FIX_CODEBASE_CONFIG: 'projects.projectRefusedCodebaseConfig',
  ASSIGN_ON_FORK_RUNNER: 'projects.projectRefusedForkRunner',
  FORK_OUTSIDE_PROJECT: 'projects.projectRefusedForkOutside',
};

/**
 * A refused start's one-line diagnosis, per fixAction: which of the contract's situations this is, before the next
 * step says what to do about it. The server pairs the code with the fixAction (`SOURCE_FIX_ACTIONS`).
 */
export const SOURCE_FIX_ACTION_WHY: Readonly<Record<SourceFixAction, string>> = Object.fromEntries(
  (Object.keys(SOURCE_FIX_ACTION_WHY_KEYS) as SourceFixAction[]).map((action) => [
    action,
    englishT(SOURCE_FIX_ACTION_WHY_KEYS[action]),
  ]),
) as Record<SourceFixAction, string>;

const PROVIDER_NAMES: Readonly<Record<AgentProvider, string>> = {
  [AgentProvider.CLAUDE]: 'Claude',
  [AgentProvider.CODEX]: 'Codex',
  [AgentProvider.KIMI]: 'Kimi',
  [AgentProvider.ANTIGRAVITY]: 'Antigravity',
  [AgentProvider.OPENCODE]: 'OpenCode',
  [AgentProvider.DSH]: 'DeepSeek',
  [AgentProvider.CURSOR]: 'Cursor',
  [AgentProvider.GROK]: 'Grok',
  [AgentProvider.PI]: 'Pi',
};

/** Who answers the session, as the card names it: the built-in provider's name, or a configured one's own label. */
export function failureProviderName(
  provider: string | null | undefined,
  label?: string | null,
  t: TranslateFn = englishT,
): string {
  if (provider && Object.prototype.hasOwnProperty.call(PROVIDER_NAMES, provider)) return PROVIDER_NAMES[provider as AgentProvider];
  return label || t('sessions.failureDefaultProvider');
}

/** Which limit a usage-limit failure says ran out, as its title names it, or null when it names none. Keyed on the whole
 *  phrase the runtime uses: naming the wrong window tells the reader to wait days for hours. */
export function failureLimitName(error: string | null | undefined, t: TranslateFn = englishT): string | null {
  const model = quotaLimitModel(error);
  if (model) return model;
  const said = (error ?? '').toLowerCase();
  if (said.includes('hit your session limit') || said.includes('hit your 5-hour limit')) return t('sessions.failureLimit5Hour');
  return said.includes('hit your weekly limit') ? t('sessions.failureLimitWeekly') : null;
}

/** The facts beside the reason that the card's sentences name. Anything absent drops its clause, never guesses it. */
export interface SessionFailureCopyInput {
  /** The server's `failureReason`; null or undefined from an older server. */
  reason: Pick<SessionFailureReason, 'code' | 'said'> & { class: string | null } | null | undefined;
  /** The stored error, whole. */
  error?: string | null;
  /** `failureProviderName`. */
  provider?: string | null;
  /** The engine's product name (`ENGINE_CLI_NAMES`). */
  engine?: string | null;
  machine?: string | null;
  /** The account whose limit it is. */
  account?: string | null;
  /** An armed retry: `in 28 sec`, or `now` once it is due. */
  retrying?: string | null;
  /** HARNESS: whether anything had run before it broke. */
  workRan?: boolean;
  /** PROVIDER_LIMIT: which limit (`failureLimitName`) and when it resets (`at 6:20 PM`). */
  limit?: string | null;
  resets?: string | null;
  /** AUTH: it runs on a configured key, which is fixed in the provider's account rather than by signing in. */
  apiKey?: boolean;
  /** AUTH: that key's page shows its account's balance (a DeepSeek key of the reader's own). */
  keyBalance?: boolean;
  /** POLICY_GATE: the line the run starts from. */
  branch?: string | null;
}

export interface SessionFailureCard {
  title: string;
  body: string;
  /** The card's colour and icon: red x, amber warning, grey clock. */
  tone: SessionFailureTone;
  /** The filled press first. AUTO_RETRY is a switch; SHOW_DETAILS opens the details from the action's place. */
  actions: readonly [SessionFailureAction, SessionFailureAction];
  /** Under the Auto-retry switch while a retry is armed. */
  autoRetryNote?: string;
}

const firstLine = (text: string | null | undefined): string | null =>
  text?.split('\n').map((line) => line.trim()).find((line) => line !== '') ?? null;

/** The provider's words as a sentence quotes them: without the request id, which Show details keeps, or the full stop. */
const quotedSaid = (said: string | null | undefined): string | null =>
  firstLine(said)?.replace(/\s*\(request_id: [^()]*\)\.?$/, '').replace(/\.$/, '') || null;

const CHECK_EXITED = /^acceptance command exited (-?\d+); expected (-?\d+)$/;

const branchName = (ref: string | null | undefined): string | null => ref?.replace(/^refs\/heads\//, '') || null;

function setupBody(code: string | null, machine: string, engine: string, error: string | null, t: TranslateFn): string {
  switch (code) {
    case 'ENGINE_NOT_INSTALLED':
      return t('sessions.failureSetupEngineNotInstalled', { engine, machine });
    case 'RUNNER_TOO_OLD':
      return t('sessions.failureSetupRunnerTooOld');
    case 'WORK_DIR_UNUSABLE':
      return t('sessions.failureSetupWorkDirUnusable', { machine });
    case 'CHECK_TOOL_MISSING':
      return t('sessions.failureSetupCheckToolMissing', { machine });
    default: {
      const fix = SOURCE_FIX_ACTIONS[code as SourceRefusalCode] as SourceFixAction | undefined;
      return fix ? t(SOURCE_FIX_ACTION_WHY_KEYS[fix]) : error ?? t('sessions.failureSetupDefault', { machine });
    }
  }
}

// Localize known provider summaries without changing the stored error, class or retry policy.
function genericBody(error: string | null, t: TranslateFn): string {
  if (!error) return t('sessions.failureGenericNoReason');
  const message = error.replace(/^(?:AI_APICallError|AI\.Error|Upstream request failed): /, '');
  if (/^Free usage limit reached(?:\.|$)/.test(message)) {
    return t(message.includes('OpenCode Go') ? 'sessions.failureOpenCodeFreeLimit' : 'sessions.failureFreeLimit');
  }
  if (/^Model \S+ has been deprecated(?:\.|$)/.test(message)) return t('sessions.failureModelDeprecated');
  if (/^Model is unavailable(?:\.|$)/.test(message)) return t('sessions.failureModelUnavailable');
  if (/^Unexpected server error(?:\.|$)/.test(message)) return t('sessions.failureUnexpectedServer');
  return error;
}

export function sessionFailureCard(input: SessionFailureCopyInput, t: TranslateFn = englishT): SessionFailureCard {
  const cls = knownFailureClass(input.reason?.class);
  const code = input.reason?.code ?? null;
  const error = firstLine(input.error);
  const defaultProvider = t('sessions.failureDefaultProvider');
  const isDefaultProvider = !input.provider || input.provider === 'The provider' || input.provider === defaultProvider;
  const provider: string = isDefaultProvider ? defaultProvider : input.provider!;
  const providerLower = isDefaultProvider ? t('sessions.failureDefaultProviderLower') : provider;
  const providerShort = isDefaultProvider ? t('sessions.failureDefaultProviderShort') : provider;
  const engine = input.engine || t('sessions.failureDefaultEngine');
  const machine = input.machine || t('sessions.failureDefaultMachine');
  const armed = !!input.retrying;
  // A retry the server has armed is said, and offered, the same way on every class whose card has no switch of its own.
  const retrySentence = armed ? t('sessions.failureTryingAgain', { retrying: input.retrying! }) : '';
  const retry = armed ? ` ${retrySentence}` : '';
  const or = (
    main: SessionFailureAction,
    second: SessionFailureAction,
  ): readonly [SessionFailureAction, SessionFailureAction] => (armed ? ['TRY_NOW', 'TURN_OFF_AUTO_RETRY'] : [main, second]);

  switch (cls) {
    case 'HARNESS': {
      const ran = armed
        ? ''
        : ` ${t(input.workRan ? 'sessions.failureHarnessWorkRan' : 'sessions.failureHarnessNothingRan')}`;
      return {
        title: t('sessions.failureHarnessTitle'),
        body: `${t('sessions.failureHarnessBodyBase')}${retry}${ran}`,
        tone: armed ? 'grey' : 'red',
        actions: or(input.workRan ? 'CONTINUE' : 'TRY_AGAIN', 'CHAT_ABOUT_THIS'),
      };
    }
    case 'PROVIDER_LIMIT': {
      const limit = input.limit || t('sessions.failureDefaultLimit');
      const usedUp = input.account
        ? t('sessions.failureLimitBodyAccount', { account: input.account, provider: providerLower })
        : t('sessions.failureLimitBodyGeneric', { provider: providerLower });
      const resets = input.resets ? ` ${t('sessions.failureLimitResets', { resets: input.resets })}` : '';
      return {
        title: t('sessions.failureLimitTitle', { limit }),
        body: `${usedUp}${resets}`,
        tone: 'grey',
        actions: ['AUTO_RETRY', 'SWITCH_ACCOUNT_OR_MODEL'],
        ...(armed ? { autoRetryNote: retrySentence } : {}),
      };
    }
    case 'PROVIDER_UNAVAILABLE':
      return {
        title: t('sessions.failureUnavailableTitle'),
        body: t('sessions.failureUnavailableBody', { provider }),
        tone: 'grey',
        actions: ['AUTO_RETRY', 'RETRY_ON_MODEL'],
        ...(armed ? { autoRetryNote: retrySentence } : {}),
      };
    case 'AUTH': {
      const actions = or(
        code === 'ACCOUNT_ACTION_REQUIRED' && input.keyBalance ? 'VIEW_KEY_AND_BALANCE' : 'OPEN_MACHINES_AND_MODELS',
        'TRY_AGAIN',
      );
      if (code === 'CREDENTIAL_REFUSED' && !input.apiKey) {
        return {
          title: t('sessions.failureAuthSignInTitle', { engine: input.engine || t('sessions.failureDefaultEngineLower') }),
          body: `${t('sessions.failureAuthSignInBody', {
            machine,
            engine: input.engine || t('sessions.failureDefaultEngineShort'),
          })}${retry}`,
          tone: 'amber',
          actions,
        };
      }
      const said = quotedSaid(input.reason?.said);
      const saidPart = said ? `${t('sessions.failureAuthAccountSaid', { provider, said })} ` : '';
      return {
        title: t('sessions.failureAuthAccountTitle', { provider }),
        body: `${saidPart}${t('sessions.failureAuthAccountFix', { provider: providerShort })}${retry}`,
        tone: 'amber',
        actions,
      };
    }
    case 'SETUP': {
      const bodyBase = setupBody(code, input.machine || t('sessions.failureDefaultMachineLower'), engine, error, t);
      return {
        title: t('sessions.failureSetupTitle', { machine }),
        body: `${bodyBase}${retry ? `.${retry}` : ''}`,
        tone: 'amber',
        actions: or('OPEN_THE_RUNNER', 'START_IT_AGAIN'),
      };
    }
    case 'REQUEST':
      return {
        title: t('sessions.failureRequestTitle', { provider }),
        body: t('sessions.failureRequestBody'),
        tone: 'amber',
        actions: ['EDIT_MESSAGE', 'SHOW_DETAILS'],
      };
    case 'TASK_CHECK': {
      const exited = CHECK_EXITED.exec(input.error?.trim() ?? '');
      const bodyBase = exited
        ? t('sessions.failureTaskCheckBodyExited', { actual: exited[1], expected: exited[2] })
        : t('sessions.failureTaskCheckBodyDefault');
      return {
        title: t('sessions.failureTaskCheckTitle'),
        body: `${bodyBase}${retry}`,
        tone: 'red',
        actions: or('VIEW_CHECK_OUTPUT', 'START_IT_AGAIN'),
      };
    }
    case 'POLICY_GATE':
      return {
        title: t('sessions.failurePolicyGateTitle'),
        body:
          code === 'FORK_IN_BOUND_PROJECT'
            ? t(SOURCE_FIX_ACTION_WHY_KEYS.FORK_OUTSIDE_PROJECT)
            : t('sessions.failurePolicyGateBody', { branch: branchName(input.branch) ?? t('sessions.failureDefaultBranch') }),
        tone: 'grey',
        actions: ['OPEN_THE_PREREQUISITE', 'CHAT_ABOUT_THIS'],
      };
    default:
      return {
        title: t('sessions.failureGenericTitle'),
        body: `${genericBody(error, t)}${retry}`,
        tone: armed ? 'grey' : 'red',
        actions: or('TRY_AGAIN', 'CHAT_ABOUT_THIS'),
      };
  }
}

/**
 * The phone alert's line for a failure: its card's title, never the raw error, which an engine may have filled with
 * the agent's own sentence. Null for a project rule that stopped the run on purpose: that is a wait, not a failure.
 */
export function sessionFailureAlert(input: SessionFailureCopyInput, t: TranslateFn = englishT): string | null {
  const cls = knownFailureClass(input.reason?.class);
  if (cls === 'POLICY_GATE') return null;
  const { title } = sessionFailureCard(input, t);
  return cls ? t('sessions.failureAlertPrefix', { title }) : title;
}

/**
 * What the runner writes when Codex's app-server does not start (src/runner-go/codex_appserver.go,
 * startReadyCodexAppServer), and the code it records. The timeout, reached after its one longer retry, the process's
 * exit and a process that could not be started are known to be Orbit's; anything else the handshake failed with is the
 * process's own words and stays unclassified. `{reason}` is those words.
 */
export const CODEX_STARTUP_FAILURES: ReadonlyArray<{
  error: string;
  code: 'ENGINE_START_TIMEOUT' | 'ENGINE_EXITED' | 'ENGINE_START_FAILED' | null;
}> = [
  { error: 'failed to initialize codex app-server: context deadline exceeded', code: 'ENGINE_START_TIMEOUT' },
  { error: 'failed to initialize codex app-server: codex app-server closed', code: 'ENGINE_EXITED' },
  { error: 'failed to initialize codex app-server: {reason}', code: null },
  { error: 'failed to spawn codex app-server: {reason}', code: 'ENGINE_START_FAILED' },
];
