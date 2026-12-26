/**
 * What a runner's accounts say about removing Default from Orbit and bringing it back: the Providers
 * page and a runner's own page (RunnerEngines), and the workspace form's account field (AccountSelect).
 *
 * Backed by shared `settings.runnerAccount*` / `settings.runnerDefault*` / `settings.accountSelect*`
 * catalog keys across Web, macOS/iOS, and Android.
 */

import { createTranslator, englishMessages } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];
const enT = createTranslator('en', englishMessages).t;
const pickT = (t?: TranslateFn): TranslateFn => (typeof t === 'function' ? t : enT);

/** The question in front of an account's Remove account: Default's, and an added account's. */
export function runnerAccountRemoveTitle(name: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerAccountRemoveTitle', { name });
}

/** Removing an added account while Default is in use. */
export const RUNNER_ACCOUNT_REMOVE_DETAIL = enT('settings.runnerAccountRemoveDetail');

/** Removing Default, which only Orbit stops using; `cli` is the CLI's own name (Codex, Claude Code). */
export function runnerDefaultRemoveDetail(runner: string, cli: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerDefaultRemoveDetail', { runner, cli });
}

/** Removing an added account while Default is removed from Orbit, with another account left. */
export function runnerAccountRemoveDetailAutomatic(runner: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerAccountRemoveDetailAutomatic', { runner });
}

/** Removing the last account Orbit uses while Default is removed: the removal holds only while
 *  another account is there, so Default (`name`) comes back into use. */
export function runnerAccountRemoveDetailLast(runner: string, name: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerAccountRemoveDetailLast', { runner, name });
}

/** The line that ends an engine's accounts while its Default is removed: its name, and its directory
 *  the way a terminal spells it (`~/.codex`). */
export function runnerDefaultRemovedLine(name: string, dir: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerDefaultRemovedLine', { name, dir });
}

/** That line's button, which brings Default back. */
export const RUNNER_DEFAULT_USE_AGAIN = enT('settings.runnerDefaultUseAgain');

export function runnerDefaultUseAgainFailed(name: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerDefaultUseAgainFailed', { name });
}

/** The workspace form's account field, for a workspace set to a Default removed from Orbit. */
export const ACCOUNT_SELECT_DEFAULT_REMOVED = enT('settings.accountSelectDefaultRemoved');
/** And for one set to an account the runner no longer reports, while its Default is removed. */
export const ACCOUNT_SELECT_GONE_AUTOMATIC = enT('settings.accountSelectGoneAutomatic');

/** Over the sessions a refused removal lists, when one session in the account can't move to another —
 *  no other account is signed in, or its runner can't carry the conversation; `engine` is the CLI's own
 *  name (Codex, Claude Code). Sessions that can move are moved, and don't refuse it. */
export function runnerAccountInUseOne(engine: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerAccountInUseOne', { engine });
}

/** The same, when several sessions in it can't move. */
export function runnerAccountInUseMany(engine: string, count: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerAccountInUseMany', { engine, count: String(count) });
}

/** Under an account whose removal is waiting on the one session it moved to another account to leave. */
export function runnerAccountMovingOne(engine: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerAccountMovingOne', { engine });
}

/** The same, when it moved several. */
export function runnerAccountMovingMany(engine: string, count: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerAccountMovingMany', { engine, count: String(count) });
}

/** Each listed session's way to it. */
export const RUNNER_ACCOUNT_IN_USE_OPEN = enT('settings.runnerAccountInUseOpen');
/** A listed session in a turn (RUNNING, or PENDING on its way to one). */
export const RUNNER_ACCOUNT_IN_USE_RUNNING = enT('settings.runnerAccountInUseRunning');
/** A listed session between turns (AWAITING_INPUT): its process still holds the account. */
export const RUNNER_ACCOUNT_IN_USE_WAITING = enT('settings.runnerAccountInUseWaiting');
/** A listed session with no title yet. */
export const RUNNER_ACCOUNT_IN_USE_UNTITLED = enT('settings.runnerAccountInUseUntitled');

/** An added Claude Code account's way to become the Default: the item in its ⋯ menu, and what it does. */
export const RUNNER_ACCOUNT_SET_DEFAULT = enT('settings.runnerAccountSetDefault');
export const RUNNER_ACCOUNT_SET_DEFAULT_HINT = enT('settings.runnerAccountSetDefaultHint');
/** Why that item can't be chosen: the runner is offline, too old to swap logins, or swapping already. */
export const RUNNER_ACCOUNT_SET_DEFAULT_OFFLINE = enT('settings.runnerAccountSetDefaultOffline');
export const RUNNER_ACCOUNT_SET_DEFAULT_UPDATE = enT('settings.runnerAccountSetDefaultUpdate');
export const RUNNER_ACCOUNT_SET_DEFAULT_BUSY = enT('settings.runnerAccountSetDefaultBusy');

/** The question in front of Set as default. */
export function runnerAccountSetDefaultTitle(name: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerAccountSetDefaultTitle', { name });
}

/** What Set as default comes to: `name` is the added account and `dir` its folder, `defaultName` and
 *  `defaultDir` the Default's, each the way a terminal spells it. */
export function runnerAccountSetDefaultDetail(
  name: string,
  defaultDir: string,
  defaultName: string,
  dir: string,
  runner: string,
  t?: TranslateFn,
): string {
  return pickT(t)('settings.runnerAccountSetDefaultDetail', { name, defaultDir, defaultName, dir, runner });
}

/** The confirmation's own button. */
export const RUNNER_ACCOUNT_SET_DEFAULT_CONFIRM = enT('settings.runnerAccountSetDefaultConfirm');

/** Under the account while it is being made the Default, with no turn left to wait for. */
export function runnerAccountSettingDefault(name: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerAccountSettingDefault', { name });
}

/** The same, while one session on either account finishes its turn. */
export function runnerAccountSettingDefaultOne(name: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerAccountSettingDefaultOne', { name });
}

/** The same, while several do. */
export function runnerAccountSettingDefaultMany(name: string, count: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerAccountSettingDefaultMany', { name, count: String(count) });
}

/** Beside it, while Claude Code runs in a terminal on either folder: the swap waits for it to exit. */
export const RUNNER_ACCOUNT_SETTING_DEFAULT_TERMINAL = enT('settings.runnerAccountSettingDefaultTerminal');

/** A swap that failed, or that the control plane refused: over the reason. */
export function runnerAccountSetDefaultFailed(name: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerAccountSetDefaultFailed', { name });
}

/** Under that reason: a failed swap puts both logins back. */
export const RUNNER_ACCOUNT_SET_DEFAULT_UNCHANGED = enT('settings.runnerAccountSetDefaultUnchanged');

/** What a former Default is called — the account a Set as default moved out of ~/.claude into an added
 *  folder — while the owner has not named it and no email is known for it. */
export const RUNNER_ACCOUNT_FORMER_DEFAULT = enT('settings.runnerAccountFormerDefault');

/** The question in front of Default's Sign out…, which deletes its login from the machine. */
export function runnerDefaultSignOutTitle(name: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerDefaultSignOutTitle', { name });
}

/** What Sign out of Default does to the machine: the login goes, the history and settings stay. */
export function runnerDefaultSignOutDetail(runner: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerDefaultSignOutDetail', { runner });
}

/** Added for Claude Code and Codex, whose CLI shares Default's login; `command` is `claude` or `codex`. */
export function runnerDefaultSignOutTerminal(runner: string, command: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerDefaultSignOutTerminal', { runner, command });
}

export const RUNNER_DEFAULT_SIGN_OUT_CONFIRM = enT('settings.runnerDefaultSignOutConfirm');

/** The menu item, and the row's state while the runner takes the login off the machine. */
export const RUNNER_DEFAULT_SIGN_OUT = enT('settings.runnerDefaultSignOut');
export const RUNNER_DEFAULT_SIGNING_OUT = enT('settings.runnerDefaultSigningOut');

/** The second question, after the runner refused because sessions are running on Default. */
export function runnerDefaultSignOutRunningOne(name: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerDefaultSignOutRunningOne', { name });
}

export function runnerDefaultSignOutRunningMany(count: number, name: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerDefaultSignOutRunningMany', { count: String(count), name });
}

export const RUNNER_DEFAULT_SIGN_OUT_RUNNING_DETAIL = enT('settings.runnerDefaultSignOutRunningDetail');

export function runnerDefaultSignOutFailed(name: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerDefaultSignOutFailed', { name });
}
