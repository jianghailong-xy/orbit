import { t as englishT, type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];
/**
 * Every sentence of Add a machine outside the new account's welcome card: the two ways in (the agent's prompt
 * and today's command), the four steps, the code fallback and the trouble prompts. The words are the board's
 * (docs/mocks/add-runner-with-agent) unless a note says otherwise.
 */

export const ADD_RUNNER_TITLE = englishT('settings.runnerAdd');
export const ADD_RUNNER_LEAD =
  englishT('projects.machineAddLead');

// The apps' Add a machine sheet says the same (runnerCopy.ts, held to them by their parity tests).
export { RUNNER_ASK_AGENT as ASK_AGENT_TITLE, RUNNER_ASK_AGENT_HELP as ASK_AGENT_HELP } from './runnerCopy';
// The page sets the two ways in apart with an "or" between them, so its second title drops the apps' "Or …".
export const WAYS_OR = englishT('settings.machineSetupOr');
export const RUN_YOURSELF_TITLE = englishT('projects.machineRunYourself');
// The welcome card's prompt and words, so a new account and Settings hand the agent the same sentence.
export { welcomeAgentPrompt as agentSetupPrompt, WELCOME_COPY_PROMPT as COPY_PROMPT } from './welcomeCopy';

// Today's wording for the command, kept as it was.
export const RUN_YOURSELF_HELP =
  englishT('projects.machineRunYourselfHelp');

export const STEP_SET_UP = englishT('projects.machineStepSetUp');
export const STEP_SET_UP_WAITING = englishT('projects.machineStepSetUpWaiting');
export const STEP_APPROVE = englishT('projects.machineStepApprove');
export const STEP_APPROVE_HELP = englishT('projects.machineStepApproveHelp');
export const STEP_APPROVED = englishT('projects.machineStepApproved');
export const STEP_ONLINE = englishT('common.online');
export const stepOnline = (machine: string, t: TranslateFn = englishT) => t('projects.machineStepOnline', { machine });
export const STEP_ENGINES = englishT('projects.machineStepEngines');
// Not on the board: a runner online a moment ago that has not reported its engines yet.
export const STEP_ENGINES_WAITING = englishT('projects.machineStepEnginesWaiting');

export { WELCOME_NO_BROWSER as NO_BROWSER_LINK, WELCOME_HAVING_TROUBLE as HAVING_TROUBLE } from './welcomeCopy';
export const CODE_PLACEHOLDER = 'XXXXX-XXXXX';
export const CHECK_CODE = englishT('projects.machineCheckCode');
// Not on the board: what the fallback says when the code finds nothing, or nothing it may decide.
export const CODE_NOT_FOUND = englishT('projects.machineCodeNotFound');
export const CODE_REQUEST_LEAD = englishT('projects.machineCodeRequestLead');
export const CODE_APPROVE = englishT('projects.machineCodeApprove');
export const CODE_REREGISTER = englishT('settings.runnerReregister');
export const CODE_DENY = englishT('settings.runnerDeny');
export const CODE_WARNING = englishT('projects.machineCodeWarning');
export const codeNameConflict = (machine: string, t: TranslateFn = englishT) =>
  t('projects.machineCodeNameConflict', { machine });
// Not on the board: after Deny, the fallback goes back to its box.
export const CODE_DENIED = englishT('projects.machineCodeDenied');

export const TROUBLE_HELP = englishT('projects.machineTroubleHelp');
// Sent to the agent, so it stays English whatever language the page is in.
export const troubleSetupPrompt = (origin: string) =>
  `Adding this machine to my Orbit at ${origin} isn't working. Follow ${origin}/runner-setup.md#troubleshooting and fix it.`;
// Not on the board: the welcome card's first step once its code was approved there, while the machine connects.
export const approvedWaiting = (machine: string, t: TranslateFn = englishT) => t('projects.machineApprovedWaiting', { machine });
export const notOnlineTitle = (machine: string, t: TranslateFn = englishT) => t('projects.machineNotOnlineTitle', { machine });
export const NOT_ONLINE_HELP = englishT('projects.machineNotOnlineHelp');
export const troubleOnlinePrompt = (origin: string) =>
  `My Orbit runner on this machine was approved but isn't coming online. Follow ${origin}/runner-setup.md#troubleshooting and fix it.`;
/** How long an approved machine may stay offline before the step says so. */
export const NOT_ONLINE_AFTER_MS = 2 * 60_000;

export const ENGINE_SIGNED_IN = englishT('settings.runnerEngineSignedIn');
export const ENGINE_SIGNED_OUT = englishT('settings.runnerEngineSignedOut');
export const ENGINE_UNKNOWN = englishT('settings.deepseekUnknown');
export const ENGINE_MISSING = englishT('projects.machineEngineMissing');
