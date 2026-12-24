import { AgentProvider } from './enums';
import { quotaLimitModel } from './events';
import type { SessionFailureClass, SessionFailureReason } from './sessionFailureReason';
import { SOURCE_FIX_ACTIONS, type SourceFixAction, type SourceRefusalCode } from './source';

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
  | 'SETUP_NEEDED'
  | 'MESSAGE_REFUSED'
  | 'CHECK_FAILED'
  | 'WAITING_FOR_PREREQUISITE';

/** The glyph a mark draws: the x of Failed, the hand of Needs you, or a clock for a failure that is only a wait. */
export type SessionFailureMarkIcon = 'x' | 'hand' | 'clock';
export type SessionFailureTone = 'red' | 'amber' | 'grey';

export const SESSION_FAILURE_MARKS: Readonly<
  Record<SessionFailureMark, { word: string; tone: SessionFailureTone; icon: SessionFailureMarkIcon }>
> = {
  ORBIT_ERROR: { word: 'Orbit error', tone: 'red', icon: 'x' },
  LIMIT_REACHED: { word: 'Limit reached', tone: 'grey', icon: 'clock' },
  PROVIDER_UNAVAILABLE: { word: 'Provider unavailable', tone: 'grey', icon: 'clock' },
  SIGN_IN_NEEDED: { word: 'Sign-in needed', tone: 'amber', icon: 'hand' },
  SETUP_NEEDED: { word: 'Setup needed', tone: 'amber', icon: 'hand' },
  MESSAGE_REFUSED: { word: 'Message refused', tone: 'amber', icon: 'hand' },
  CHECK_FAILED: { word: 'Check failed', tone: 'red', icon: 'x' },
  WAITING_FOR_PREREQUISITE: { word: 'Waiting for prerequisite', tone: 'grey', icon: 'clock' },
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
export function sessionFailureMark(reason: { class?: string | null } | null | undefined): SessionFailureMark | null {
  const cls = knownFailureClass(reason?.class);
  return cls ? CLASS_MARKS[cls] : null;
}

export const SESSION_FAILURE_ACTION_LABELS = {
  TRY_NOW: 'Try now',
  TURN_OFF_AUTO_RETRY: 'Turn off auto-retry',
  TRY_AGAIN: 'Try again',
  CONTINUE: 'Continue',
  CHAT_ABOUT_THIS: 'Chat about this',
  /** A switch, not a button. */
  AUTO_RETRY: 'Auto-retry',
  SWITCH_ACCOUNT_OR_MODEL: 'Switch account or model',
  /** `{model}` is the composer's next model. */
  RETRY_ON_MODEL: 'Retry on {model}',
  OPEN_MACHINES_AND_MODELS: 'Open Machines & models',
  OPEN_THE_RUNNER: 'Open the runner',
  START_IT_AGAIN: 'Start it again',
  EDIT_MESSAGE: 'Edit message',
  SHOW_DETAILS: 'Show details',
  VIEW_CHECK_OUTPUT: 'View check output',
  OPEN_THE_PREREQUISITE: 'Open the prerequisite',
} as const;
export type SessionFailureAction = keyof typeof SESSION_FAILURE_ACTION_LABELS;

/** The rows under Show details, on every card. */
export const SESSION_FAILURE_DETAILS = {
  summary: 'Show details',
  code: 'Code:',
  sessionId: 'Session id:',
  copy: 'Copy',
} as const;

/**
 * A refused start's one-line diagnosis, per fixAction: which of the contract's situations this is, before the next
 * step says what to do about it. The server pairs the code with the fixAction (`SOURCE_FIX_ACTIONS`).
 */
export const SOURCE_FIX_ACTION_WHY: Readonly<Record<SourceFixAction, string>> = {
  BIND_CODEBASE: 'This project has no repository bound to it, so there is nothing to start from.',
  FIX_WORKSPACE_REPO:
    'The workspace this run belongs to is not the repository this project starts from.',
  RETRY_OR_FIX_CREDENTIALS: 'The runner could not reach the repository this ref lives in.',
  CLONE_WORKSPACE_REPO: 'The work folder is not a git checkout of the project’s repository.',
  FIX_WORKSPACE_REMOTE:
    'The checkout on this machine does not have the git remote this project reads from.',
  FIX_REF:
    'Its baseline is a branch that doesn’t exist yet — this project’s integration line has not been created.',
  RESTORE_COMMIT: 'The commit this run was pinned to is missing from the runner’s repository.',
  SYNC_INTEGRATION_LINE:
    'A prerequisite has landed, but the line this run starts from has not absorbed it yet.',
  ENABLE_ISOLATION: 'The runner could not create an isolated worktree on the pinned commit.',
  FIX_RUNNER_CHECKOUT:
    'The runner could not create or restore this run’s checkout — a full disk or a stale path on that machine, not this run’s baseline.',
  UPGRADE_RUNNER: 'This runner is too old to start from a pinned project commit.',
  START_NEW_RUN: 'That baseline is closed to a second resolution, so this run cannot be restarted.',
  FIX_CODEBASE_CONFIG: 'This project’s repository binding is not valid.',
  ASSIGN_ON_FORK_RUNNER:
    'This task starts from a session’s snapshot, which exists only on that session’s machine.',
  FORK_OUTSIDE_PROJECT:
    'This project starts every task from its own line, so a task cannot start from a session’s snapshot here.',
};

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
export function failureProviderName(provider: string | null | undefined, label?: string | null): string {
  if (provider && Object.prototype.hasOwnProperty.call(PROVIDER_NAMES, provider)) return PROVIDER_NAMES[provider as AgentProvider];
  return label || 'The provider';
}

/** Which limit a usage-limit failure says ran out, as its title names it, or null when it names none. Keyed on the whole
 *  phrase the runtime uses: naming the wrong window tells the reader to wait days for hours. */
export function failureLimitName(error: string | null | undefined): string | null {
  const model = quotaLimitModel(error);
  if (model) return model;
  const said = (error ?? '').toLowerCase();
  if (said.includes('hit your session limit') || said.includes('hit your 5-hour limit')) return '5-hour';
  return said.includes('hit your weekly limit') ? 'Weekly' : null;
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

const CHECK_EXITED = /^acceptance command exited (-?\d+); expected (-?\d+)$/;

const branchName = (ref: string | null | undefined): string | null => ref?.replace(/^refs\/heads\//, '') || null;

function setupBody(code: string | null, machine: string, engine: string, error: string | null): string {
  switch (code) {
    case 'ENGINE_NOT_INSTALLED':
      return `${engine} isn’t installed on ${machine}`;
    case 'RUNNER_TOO_OLD':
      return 'Waiting for a newer runner';
    case 'WORK_DIR_UNUSABLE':
      return `The working directory on ${machine} can’t be used`;
    case 'CHECK_TOOL_MISSING':
      return `The task’s check needs a tool that isn’t installed on ${machine}`;
    default: {
      const fix = SOURCE_FIX_ACTIONS[code as SourceRefusalCode] as SourceFixAction | undefined;
      return fix ? SOURCE_FIX_ACTION_WHY[fix] : error ?? `${machine} couldn’t start this run`;
    }
  }
}

/** The card for one failure. An unknown class, or none, draws "This run failed" with the engine's or runner's words. */
export function sessionFailureCard(input: SessionFailureCopyInput): SessionFailureCard {
  const cls = knownFailureClass(input.reason?.class);
  const code = input.reason?.code ?? null;
  const error = firstLine(input.error);
  const provider = input.provider || 'The provider';
  const engine = input.engine || 'The engine';
  const machine = input.machine || 'This runner';
  const armed = !!input.retrying;
  // A retry the server has armed is said, and offered, the same way on every class whose card has no switch of its own.
  const retry = armed ? ` Trying again ${input.retrying}.` : '';
  const or = (
    main: SessionFailureAction,
    second: SessionFailureAction,
  ): readonly [SessionFailureAction, SessionFailureAction] => (armed ? ['TRY_NOW', 'TURN_OFF_AUTO_RETRY'] : [main, second]);

  switch (cls) {
    case 'HARNESS': {
      const ran = armed
        ? ''
        : input.workRan
          ? ' Some steps had already run. Continue picks up from there.'
          : " Nothing had run yet, so it's safe to try again.";
      return {
        title: 'Orbit hit a problem',
        body: `This wasn't caused by your message or your task.${retry}${ran}`,
        tone: armed ? 'grey' : 'red',
        actions: or(input.workRan ? 'CONTINUE' : 'TRY_AGAIN', 'CHAT_ABOUT_THIS'),
      };
    }
    case 'PROVIDER_LIMIT':
      return {
        title: `${input.limit || 'Usage'} limit reached`,
        body: `${input.account ? `${input.account}'s` : 'The'} limit on ${provider === 'The provider' ? 'the provider' : provider} is used up.${
          input.resets ? ` It resets ${input.resets}.` : ''
        }`,
        tone: 'grey',
        actions: ['AUTO_RETRY', 'SWITCH_ACCOUNT_OR_MODEL'],
        ...(armed ? { autoRetryNote: retry.trim() } : {}),
      };
    case 'PROVIDER_UNAVAILABLE':
      return {
        title: 'Provider unavailable',
        body: `${provider} couldn't answer. Your message didn't cause this.`,
        tone: 'grey',
        actions: ['AUTO_RETRY', 'RETRY_ON_MODEL'],
        ...(armed ? { autoRetryNote: retry.trim() } : {}),
      };
    case 'AUTH': {
      const actions = or('OPEN_MACHINES_AND_MODELS', 'TRY_AGAIN');
      if (code === 'CREDENTIAL_REFUSED' && !input.apiKey) {
        return {
          title: `Sign in to ${input.engine || 'the engine'}`,
          body: `${machine}'s ${input.engine || 'engine'} sign-in was refused. Sign in again, then retry.${retry}`,
          tone: 'amber',
          actions,
        };
      }
      const said = firstLine(input.reason?.said)?.replace(/\.$/, '');
      return {
        title: `${provider} account needs attention`,
        body: `${said ? `${provider} said: "${said}". ` : ''}Fix it in your ${
          provider === 'The provider' ? 'provider' : provider
        } account, then retry.${retry}`,
        tone: 'amber',
        actions,
      };
    }
    case 'SETUP':
      return {
        title: `${machine} isn't ready for this run`,
        body: `${setupBody(code, input.machine || 'this runner', engine, error)}${retry ? `.${retry}` : ''}`,
        tone: 'amber',
        actions: or('OPEN_THE_RUNNER', 'START_IT_AGAIN'),
      };
    case 'REQUEST':
      return {
        title: `${provider} refused this message`,
        body: 'Sending it again will get the same answer. Change the message and send it.',
        tone: 'amber',
        actions: ['EDIT_MESSAGE', 'SHOW_DETAILS'],
      };
    case 'TASK_CHECK': {
      const exited = CHECK_EXITED.exec(input.error?.trim() ?? '');
      return {
        title: "The task's check failed",
        body: `${
          exited ? `The command exited with ${exited[1]}. The task expects ${exited[2]}.` : "The command didn't exit the way the task expects."
        }${retry}`,
        tone: 'red',
        actions: or('VIEW_CHECK_OUTPUT', 'START_IT_AGAIN'),
      };
    }
    case 'POLICY_GATE':
      return {
        title: 'Waiting for a prerequisite',
        body:
          code === 'FORK_IN_BOUND_PROJECT'
            ? SOURCE_FIX_ACTION_WHY.FORK_OUTSIDE_PROJECT
            : `${branchName(input.branch) ?? "The project's branch"} doesn't have the work this task depends on yet. Orbit stopped the run before it started.`,
        tone: 'grey',
        actions: ['OPEN_THE_PREREQUISITE', 'CHAT_ABOUT_THIS'],
      };
    default:
      return {
        title: 'This run failed',
        body: `${error ?? 'No reason was recorded.'}${retry}`,
        tone: armed ? 'grey' : 'red',
        actions: or('TRY_AGAIN', 'CHAT_ABOUT_THIS'),
      };
  }
}

/**
 * The phone alert's line for a failure: its card's title, never the raw error, which an engine may have filled with
 * the agent's own sentence. Null for a project rule that stopped the run on purpose: that is a wait, not a failure.
 */
export function sessionFailureAlert(input: SessionFailureCopyInput): string | null {
  const cls = knownFailureClass(input.reason?.class);
  if (cls === 'POLICY_GATE') return null;
  const { title } = sessionFailureCard(input);
  return cls ? `Failed · ${title}` : title;
}

/**
 * What the runner writes when Codex's app-server does not start (src/runner-go/codex_appserver.go,
 * startReadyCodexAppServer), and the code it records. Only the timeout, reached after its one longer retry, is known to
 * be Orbit's; the other two carry the process's own words and stay unclassified. `{reason}` is those words.
 */
export const CODEX_STARTUP_FAILURES: ReadonlyArray<{ error: string; code: 'ENGINE_START_TIMEOUT' | null }> = [
  { error: 'failed to initialize codex app-server: context deadline exceeded', code: 'ENGINE_START_TIMEOUT' },
  { error: 'failed to initialize codex app-server: {reason}', code: null },
  { error: 'failed to spawn codex app-server: {reason}', code: null },
];
