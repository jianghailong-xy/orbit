/**
 * Every sentence of Add a machine outside the new account's welcome card: the two ways in (the agent's prompt
 * and today's command), the four steps, the code fallback and the trouble prompts. The words are the board's
 * (docs/mocks/add-runner-with-agent) unless a note says otherwise.
 */

export const ADD_RUNNER_TITLE = 'Add a machine';
export const ADD_RUNNER_LEAD =
  'Add the computer you want Claude Code, Codex, or Kimi to run tasks on. The agent already on it can set it up for you.';

// The apps' Add a machine sheet says the same (runnerCopy.ts, held to them by their parity tests).
export { RUNNER_ASK_AGENT as ASK_AGENT_TITLE, RUNNER_ASK_AGENT_HELP as ASK_AGENT_HELP } from './runnerCopy';
// The page sets the two ways in apart with an "or" between them, so its second title drops the apps' "Or …".
export const WAYS_OR = 'or';
export const RUN_YOURSELF_TITLE = 'Run the command yourself';
// The welcome card's prompt and words, so a new account and Settings hand the agent the same sentence.
export { welcomeAgentPrompt as agentSetupPrompt, WELCOME_COPY_PROMPT as COPY_PROMPT } from './welcomeCopy';

// Today's wording for the command, kept as it was.
export const RUN_YOURSELF_HELP =
  'Run this on the machine you want to add. It installs the orbit CLI, then opens your browser to confirm the machine belongs to you.';

export const STEP_SET_UP = 'Set up on the machine';
export const STEP_SET_UP_WAITING = 'Your agent, or the command, installs Orbit and asks to join your account.';
export const STEP_APPROVE = 'Approve it';
export const STEP_APPROVE_HELP = 'Confirm it in the browser tab that opens.';
export const STEP_APPROVED = 'Approved';
export const STEP_ONLINE = 'Online';
export const stepOnline = (machine: string) => `“${machine}” is online`;
export const STEP_ENGINES = 'Engines checked';
// Not on the board: a runner online a moment ago that has not reported its engines yet.
export const STEP_ENGINES_WAITING = 'Waiting for it to report its coding CLIs…';

export { WELCOME_NO_BROWSER as NO_BROWSER_LINK, WELCOME_HAVING_TROUBLE as HAVING_TROUBLE } from './welcomeCopy';
export const CODE_PLACEHOLDER = 'XXXXX-XXXXX';
export const CHECK_CODE = 'Check code';
// Not on the board: what the fallback says when the code finds nothing, or nothing it may decide.
export const CODE_NOT_FOUND = 'No request with this code. Codes last 10 minutes — run orbit register again for a new one.';
export const CODE_REQUEST_LEAD = 'Wants to join your account as a runner';
export const CODE_APPROVE = 'Approve this machine';
export const CODE_REREGISTER = 'Re-register';
export const CODE_DENY = 'Deny';
export const CODE_WARNING = 'Only approve a code you just got from your own agent or terminal.';
export const codeNameConflict = (machine: string) =>
  `“${machine}” is already on your account. Approving gives it a new credential and the old one stops working.`;
// Not on the board: after Deny, the fallback goes back to its box.
export const CODE_DENIED = 'Request denied. Nothing was added to your account.';

export const TROUBLE_HELP = 'Ask the agent on that machine to look:';
export const troubleSetupPrompt = (origin: string) =>
  `Adding this machine to my Orbit at ${origin} isn't working. Follow ${origin}/runner-setup.md#troubleshooting and fix it.`;
// Not on the board: the welcome card's first step once its code was approved there, while the machine connects.
export const approvedWaiting = (machine: string) => `Approved. Waiting for “${machine}” to come online…`;
export const notOnlineTitle = (machine: string) => `“${machine}” hasn't come online yet`;
export const NOT_ONLINE_HELP = 'Its background service may not have started. Ask the agent on that machine to look:';
export const troubleOnlinePrompt = (origin: string) =>
  `My Orbit runner on this machine was approved but isn't coming online. Follow ${origin}/runner-setup.md#troubleshooting and fix it.`;
/** How long an approved machine may stay offline before the step says so. */
export const NOT_ONLINE_AFTER_MS = 2 * 60_000;

export const ENGINE_SIGNED_IN = 'Signed in';
export const ENGINE_SIGNED_OUT = 'Signed out';
export const ENGINE_UNKNOWN = 'Unknown';
export const ENGINE_MISSING = 'Not installed · ask your agent to add it';
