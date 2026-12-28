/**
 * Every sentence of a new account's welcome card (docs/mocks/new-user-onboarding, board 02): the card a
 * first sign-in lands on, on a bare machine's setup card and on the
 * registration guide. A file of its own, like machineSetupCopy, so the native clients can read one place
 * when they draw the same card. The words live in the shared catalog (`sessions.welcome*`): a component draws a
 * key with its own `t`; the constants are the same keys in English.
 */
import { t as englishT, type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** The first word of the account's name: "Welcome to Orbit, Mia". Without a name, no comma. */
export const welcomeTitle = (name: string | null | undefined, t: TranslateFn = englishT): string => {
  const first = (name ?? '').trim().split(/\s+/)[0];
  return first ? t('sessions.welcomeTitleNamed', { name: first }) : t('sessions.welcomeTitle');
};
export const WELCOME_LEAD = englishT('sessions.welcomeLead');

export const WELCOME_COMPUTER = englishT('sessions.welcomeComputer');
// Step 1's two ways in (docs/mocks/add-runner-with-agent, welcome-card): the agent on that computer first, the command
// under it. The prompt is the one Add a machine gives (addRunnerCopy.ts reads it from here).
export const WELCOME_COMPUTER_OWN = englishT('sessions.welcomeComputerOwn');
// Sent to the agent, so it stays English whatever language the card is in.
export const welcomeAgentPrompt = (origin: string): string =>
  `Add this machine to my Orbit at ${origin}. Follow ${origin}/runner-setup.md and tell me when it needs my approval.`;
export const WELCOME_COPY_PROMPT = englishT('sessions.welcomeCopyPrompt');
export const WELCOME_RUN_YOURSELF = englishT('sessions.welcomeRunYourself');
export const WELCOME_WAITING_CONNECT = englishT('sessions.welcomeWaitingConnect');
export const WELCOME_NO_BROWSER = englishT('sessions.welcomeNoBrowser');
export const WELCOME_HAVING_TROUBLE = englishT('sessions.welcomeHavingTrouble');

export const WELCOME_MODEL = englishT('sessions.welcomeModel');
export const WELCOME_MODEL_HELP = englishT('sessions.welcomeModelHelp');
export const WELCOME_AFTER_STEP_ONE = englishT('sessions.welcomeAfterStepOne');

export const WELCOME_FIRST = englishT('sessions.welcomeFirst');
// The native setup cards' first-message step and composer (they make the workspace with the first message); the web
// card has no composer. Kept here so the three clients read one set of words.
export const WELCOME_FIRST_HELP = englishT('sessions.welcomeFirstHelp');
/** Each one finishes in an empty folder within minutes. Picking one only fills the composer. */
export const WELCOME_EXAMPLES = [
  englishT('sessions.welcomeExampleWeather'),
  englishT('sessions.welcomeExampleRepo'),
  englishT('sessions.welcomeExamplePhotos'),
] as const;
export const WELCOME_PLACEHOLDER = englishT('sessions.welcomePlaceholder');
