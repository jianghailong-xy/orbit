/**
 * Every English sentence the Runners list and a runner's page say, in one place.
 *
 * The web and the native clients (OrbitKit's RunnerPageCopy, shared by iOS and macOS) have to say
 * the same words about the same machine — the list's third line, the Needs Attention card and the
 * web card are one sentence. Swift cannot import this file, so OrbitKit's parity test reads it as
 * text instead. That fixes its shape:
 *
 * - one named `export const X = '…'` per fixed sentence (a long one may wrap as `'…' + '…'`);
 * - one `export function` per sentence with values in it, whose body is a single template literal
 *   with nothing but `${parameter}` interpolations — the parity test compares the whole template.
 *
 * Wording comes from the owner-approved mocks (system.png, ios-list.png, ios-detail.png, web.png).
 * Times that must be formatted in the reader's time zone never appear pre-formatted here: they are
 * parameters, and each client formats them itself. Which item says what, and when, lives in
 * runnerAttention.ts.
 */

// MARK: status and the list

export const RUNNER_ONLINE = 'Online';
export const RUNNER_OFFLINE = 'Offline';
/** Joins the parts of one line: `vmi3129740 · v0.1.197`, `Claude weekly limit 98% · Disk 95% full`. */
export const RUNNER_LINE_SEPARATOR = ' · ';

/** `when` is `14d ago` in the list and a local date and time in the page header. */
export function runnerOfflineLastSeen(when: string): string {
  return `Offline · last seen ${when}`;
}

/** The country a machine's IP is in, first in the line under a machine page's title: `📍 Japan`. */
export function runnerLocation(place: string): string {
  return `📍 ${place}`;
}

/** The same, when the check went through a proxy: the country is the proxy's, not the machine's. */
export function runnerLocationViaProxy(place: string): string {
  return `📍 ${place} (via proxy)`;
}

export function runnerVersionTag(version: string): string {
  return `v${version}`;
}

/** The page header's second line: `Online · 4 of 12 running`. */
export function runnerRunningOf(active: number, max: number): string {
  return `${active} of ${max} running`;
}

/** The list row's slot count beside its bar. */
export function runnerSlots(active: number, max: number): string {
  return `${active}/${max}`;
}

export const RUNNER_ADD = 'Add a machine';
export const RUNNER_ADD_FOOTER =
  'Run one command on the new machine — it installs Orbit, then asks you to confirm it’s yours.';

// MARK: section titles

export const RUNNER_NEEDS_ATTENTION = 'Needs Attention';
export const RUNNER_CAPACITY = 'Capacity';
export const RUNNER_ENGINES = 'Engines';
export const RUNNER_WORKSPACES = 'Workspaces';
export const RUNNER_ABOUT = 'About This Runner';

// MARK: Teams. What a row and the card say comes with GET /runners/:id/teams (docs/mocks/team-accounts, board 8).

export const RUNNER_TEAMS = 'Teams';
/** The card's title while the runner is not added; after that it is the team's name. */
export function runnerTeamAddTitle(team: string): string {
  return `Add to ${team}`;
}
export const RUNNER_TEAM_ADD = 'Add';
export const RUNNER_TEAM_SAVE = 'Save';
export const RUNNER_TEAM_TAKE_BACK = 'Take back';

// MARK: Resources

export const RUNNER_RESOURCES = 'Resources';
/** A managed runner that has not reported yet (preparing, waiting): its Resources and Engines say only this. */
export const MANAGED_RUNNER_NOT_REPORTED = 'Available once the runner is ready.';
export const RUNNER_RESOURCES_CPU = 'CPU';
export const RUNNER_RESOURCES_MEMORY = 'Memory';
export const RUNNER_RESOURCES_LIVE = 'Live · every 30 s · last hour';
export const RUNNER_RESOURCES_OFFLINE = 'Offline';
export const RUNNER_RESOURCES_DISK_ONLY = 'Disk is read from your workspaces';
export const RUNNER_RESOURCES_UPDATE = 'Update runner';
export const RUNNER_RESOURCES_NO_READING = 'No reading yet';
export const RUNNER_RESOURCES_MEMORY_FULL = 'Nearly full — new sessions may be slow to start.';

/** The header of an offline machine's Resources: when its last reading came, as `ago` says it (`14m ago`). */
export function runnerResourcesLastReading(ago: string): string {
  return `Offline · last reading ${ago}`;
}

/** A runner too old to report CPU or memory; `what` is the tile's own name. */
export function runnerResourcesPredates(what: 'CPU' | 'memory'): string {
  return `This runner predates ${what} readings.`;
}

export const RUNNER_CPU_ONE_CORE = '1 core';

export function runnerCpuCores(count: string): string {
  return `${count} cores`;
}

/** The one-minute load average, already formatted (`3.0`). */
export function runnerCpuLoad(load: string): string {
  return `load ${load}`;
}

export function runnerDiskFree(free: string): string {
  return `${free} GB free`;
}

// MARK: Capacity

export const RUNNER_MAX_CONCURRENT = 'Max Concurrent';
/** After the dialog's field: what the number counts. */
export const RUNNER_MAX_CONCURRENT_UNIT = 'sessions at once';
/** The dialog's − and + beside its field. */
export const RUNNER_MAX_CONCURRENT_DECREASE = 'Decrease Max Concurrent';
export const RUNNER_MAX_CONCURRENT_INCREASE = 'Increase Max Concurrent';
/** At the dialog's end of the field's line, while the machine is online: its sessions running now. */
export function runnerRunningNow(active: number): string {
  return `${active} running`;
}
/** Under the field when the new limit is below what runs now: a lower limit stops nothing (session_pool.go setMax). */
export function runnerMaxBelowRunning(active: number, max: number): string {
  return `The ${active} running now carry on; new ones wait until fewer than ${max} are running.`;
}
/** Beside Max Concurrent's reading: opens its dialog. */
export const RUNNER_EDIT = 'Edit';
export const RUNNER_LANDING_JOBS = 'Landing Jobs';
export function runnerQueuedCount(queued: number): string {
  return `${queued} queued`;
}
export const RUNNER_HOLD_MEMORY_LOW = 'Waiting for memory — low free RAM on this runner.';
export const RUNNER_HOLD_DISK_LOW = 'Waiting for disk space — below Keep Free.';
export const RUNNER_HOLD_UPDATING = 'Waiting — runner is draining for an update.';
export const RUNNER_HOLD_STOPPING = 'Waiting — runner is stopping.';
export const RUNNER_HOLD_CHECKOUT_BUSY = 'Waiting — a checkout operation is in progress.';
export const RUNNER_HOLD_LIMIT_HELD = 'Waiting — run or batch concurrency limit reached.';
export const RUNNER_HOLD_AT_CAPACITY = 'Waiting for a free slot.';
export const RUNNER_DISK = 'Disk';
export const RUNNER_KEEP_FREE = 'Keep Free';
export const RUNNER_KEEP_FREE_OFF = 'Off';
export const RUNNER_KEEP_FREE_10_GB = '10 GB';
export const RUNNER_KEEP_FREE_20_GB = '20 GB';
export const RUNNER_KEEP_FREE_50_GB = '50 GB';
export const RUNNER_CAPACITY_FOOTER =
  'Below Keep Free, new sessions and ' +
  'task runs wait until space frees up, and finished worktrees are cleaned up sooner.';

/** An amount of disk, already formatted by runnerAttention's formatDiskGb (`9.4`, `197`). */
export function runnerGb(amount: string): string {
  return `${amount} GB`;
}

export function runnerDiskUsed(used: string, total: string): string {
  return `${used} of ${total} GB used`;
}

// MARK: Engines

export const RUNNER_ENGINE_SIGNED_IN = 'Signed in';
export const RUNNER_ENGINE_SIGNED_OUT = 'Signed out';
export const RUNNER_ENGINE_NOT_INSTALLED = 'Not installed';
export const RUNNER_ENGINE_UP_TO_DATE = 'up to date';
export const RUNNER_ENGINE_NO_QUOTA = 'No quota reported';
/** A Kimi login whose plan carries no quota limit: its quota was read and held no window at all —
 *  not a read that failed or never ran (RUNNER_ENGINE_NO_QUOTA). */
export const RUNNER_ENGINE_NO_QUOTA_LIMIT = 'No quota limit';
/** The sign-in check got no answer: a failed check, not a sign-out, and never drawn as signed in
 *  (the probe has three states for exactly this). */
export const RUNNER_ENGINE_COULDNT_CHECK = 'Couldn’t check';
/** The quota column when the sign-in check gave no answer — no reading at all, rather than a zero. */
export const RUNNER_ENGINE_NO_READING = 'No reading';
/** An Antigravity account whose quota read ended without an answer (board 08), in place of its
 *  buckets; RUNNER_ENGINE_QUOTA_NO_ANSWER when agy's error reads as the network. */
export const RUNNER_ENGINE_QUOTA_UNREAD = 'Couldn’t read quota';
export const RUNNER_ENGINE_QUOTA_NO_ANSWER = 'Couldn’t read quota — Google didn’t answer';
/** Under agy's own error when it reads as the network, before when the read was tried. */
export const RUNNER_ENGINE_QUOTA_CHECK_NETWORK = 'Check this machine’s network or proxy for googleapis.com';
/** An engine running on configured Orbit API keys rather than a runner sign-in (DeepSeek Harness, OpenCode). */
export const RUNNER_ENGINE_USES_API_KEYS = 'Uses API keys';
/** OpenCode's status when neither its CLI nor Orbit has a provider key configured. */
export const RUNNER_ENGINE_NO_PROVIDER_KEY = 'No provider key';
export const RUNNER_SIGN_IN = 'Sign In';
export const RUNNER_UPDATE_ENGINES_NOW = 'Update Engines Now';
export const RUNNER_REFRESH_MODEL_LISTS = 'Refresh Model Lists';
export const RUNNER_ENGINES_FOOTER =
  'Orbit keeps these CLIs updated every 30 min. Sign-ins live on this machine — a session spends ' +
  'that subscription, nothing to paste.';
/** The foot of a machine's Engines card (EngineKeysFooter, docs/mocks/engine-api-key board 10): with no
 *  key on the account, the other way to run the engines above. */
export const ENGINE_KEYS_OR = 'Or';
export const ENGINE_KEYS_LEAD = 'Run any engine above on an API key';
export const ENGINE_KEYS_REST =
  'instead of a sign-in: keys are on your account, work on every machine, and are billed per token.';
export const ENGINE_KEYS_CONNECT = 'Connect a provider';
/** With keys on the account: how many, whose, and which engines installed here they run. */
export const ENGINE_KEYS_TAG = 'Keys';
export const ENGINE_KEYS_MANAGE = 'Manage';
/** A hosted runner's: its CLIs are fixed in Orbit's image, which moves with each Orbit release, not every 30 min. */
export const RUNNER_ENGINES_MANAGED_FOOTER =
  'Orbit updates these CLIs with each Orbit release. Sign-ins live on this runner — a session spends ' +
  'that subscription, nothing to paste.';
export const RUNNER_ENGINES_OFFLINE_FOOTER = 'Signing in and updating need the runner online.';

/** Under a signed-in account whose login lapses within three days — when Claude Code itself starts
 *  warning ("Your login expires in 3 days · run /login to renew") — with the button that signs it in
 *  again before it does. */
export const RUNNER_ENGINE_RENEW = 'Renew';
export function runnerEngineLoginExpires(count: number, unit: string): string {
  return `Login expires in ${count} ${unit}`;
}
/** Under a signed-out account: what its being signed out costs. */
export const RUNNER_ENGINE_ACCOUNT_SIGNED_OUT_NOTE = 'Sessions can’t use this account until you sign in again.';
/** The same, for an engine's only account on that machine. */
export function runnerEngineSignedOutAlone(engine: string): string {
  return `Sessions on this runner can’t use ${engine} until you sign in again.`;
}

export function runnerEnginesChecked(when: string): string {
  return `Checked ${when}`;
}

/** The Engines header of an offline runner: what it said last, and when. */
export function runnerEnginesReported(when: string): string {
  return `Reported ${when}`;
}

export function runnerEngineAccountsSignedIn(count: number): string {
  return `${count} accounts signed in`;
}

/** A group head's count when the sign-in check answered for none of its accounts — said instead of
 *  "0 of N accounts available", which reads as "nothing is logged in". */
export function runnerEngineCouldntCheckAccounts(count: number): string {
  return `couldn’t check ${count} accounts`;
}

export function runnerEngineQuotaTried(when: string): string {
  return `Tried ${when}`;
}

/** The tail of that count when the check answered for some of the accounts only. */
export function runnerEngineAccountsUnchecked(count: number): string {
  return `${count} couldn’t be checked`;
}

/** Under a row whose accounts' sign-in check got no answer: what happened, that it retries, and that
 *  nothing is blocked in the meantime. */
export function runnerEngineCouldntCheckNote(): string {
  return `The runner didn’t answer the sign-in check this time. It tries again every 5 minutes; sessions can still start.`;
}

/** Under an account whose check came back unknown because the Mac's login Keychain would not open
 *  (RunnerEngineAccount.keychainUnreadable): what happened, the fix, and that it retries. No Sign in
 *  beside it: a new sign-in would go into the same Keychain. */
export const RUNNER_ENGINE_KEYCHAIN_UNREADABLE_NOTE =
  'The runner couldn’t open this Mac’s login Keychain, where Claude Code keeps this sign-in. Log in at the Mac’s screen to unlock it. The runner checks again every 5 minutes.';

/** Above an engine's quota while it has several accounts: the one a new session starts on. */
export function runnerEngineNext(account: string): string {
  return `Next: ${account}`;
}

export function runnerEngineUpdateFailed(version: string, when: string): string {
  return `Update to ${version} failed ${when}`;
}

// MARK: Workspaces

export const RUNNER_WORKSPACE_WORKTREES = 'Worktrees';

export function runnerWorkspaceRunning(count: number): string {
  return `${count} running`;
}

// MARK: About This Runner

export const RUNNER_ABOUT_NAME = 'Name';
export const RUNNER_ABOUT_HOSTNAME = 'Hostname';
export const RUNNER_ABOUT_VERSION = 'Version';
export const RUNNER_ABOUT_RUNS_AS = 'Runs As';
export const RUNNER_ABOUT_REPOS_FOLDER = 'Repos Folder';
export const RUNNER_ABOUT_LAST_CHECK_IN = 'Last Check-in';
export const RUNNER_ABOUT_REGISTERED = 'Registered';
/** The last update the runner installed into itself: when, and from which version to which. */
export const RUNNER_ABOUT_LAST_UPDATE = 'Last Update';
export const RUNNER_VERSION_LATEST = 'Latest';
/** Behind the latest release on a runner that replaces itself: it waits for an idle moment. */
export const RUNNER_VERSION_INSTALLS_WHEN_IDLE = 'installs when no turn is running';
/** The same, from a runner that reports its quiet window (selfUpdate.quietWindowSeconds, in whole
 *  minutes here): it waits until no turn has ended and nothing was claimed for that long. */
export function runnerVersionInstallsWhenQuiet(minutes: number): string {
  return `installs when the runner has been idle for ${minutes} min`;
}
/** Behind the latest release because its staged rollout hasn't reached this runner. */
export const RUNNER_VERSION_NOT_ROLLED_OUT = 'not rolled out to it yet';
/** About's Version note while the runner drains or restarts for a release: `updating to 0.1.254`. */
export function runnerVersionUpdatingTo(version: string): string {
  return `updating to ${version}`;
}
/** A managed runner — the machine Orbit runs for the account — wherever its name is shown, unless the owner
 *  renamed it. Its stored name (`orbit-managed` on a server before migration 1250) is the server's, not a word for anyone to read. */
export const MANAGED_RUNNER_LABEL = 'Orbit Cloud';
/** A managed runner's version, when it reports none that is a release (its image is `managed-<sha>`). */
export const MANAGED_RUNNER_KEPT_UP_TO_DATE = 'Kept up to date by Orbit';
/** About's Version note on a managed runner: Orbit rolls its image, so it neither updates itself nor needs to. */
export const MANAGED_RUNNER_UPDATED_BY_ORBIT = 'Orbit moves it to each new build.';

// MARK: Orbit Cloud's Update card (docs/managed-runner-update-now-design.md, board 2 to 4)

/** About's Version on Orbit Cloud: the build it runs, with the day it was built when known. */
export function managedBuildLine(sha: string): string {
  return `Build ${sha}`;
}
export function managedBuildLineBuilt(sha: string, built: string): string {
  return `Build ${sha} · ${built}`;
}
/** A build named by the day it was built: `the Nov 18 build`. */
export function managedBuildNamed(name: string): string {
  return `the ${name} build`;
}
/** `build` is the build's name with its first letter capital: `The Nov 18 build`. */
export function managedUpdateAvailableTitle(build: string): string {
  return `${build} is available`;
}
/** A runner the account's Beta updates holds back from a newer beta (`betaHeld`, docs/runner-beta-updates-design.md): the line
 *  in its Update card's place, and the button that opens the Beta updates row. */
export function runnerBetaHeldTitle(latest: string): string {
  return `Beta ${latest} available · Beta updates are off`;
}
export const RUNNER_BETA_HELD_ACTION = 'Beta updates…';
/** Orbit Cloud's machine row while a newer build waits: the update dot's word and its tooltip. */
export const MANAGED_UPDATE_ROW_LABEL = 'Update';
export const MANAGED_UPDATE_ROW_TITLE = 'A new build is available';
export const MANAGED_UPDATE_AVAILABLE_BODY =
  'It moves the next time this runner is idle. Update Now restarts it on the new build now — usually under a minute. Your files, sign-ins and sessions stay.';
export function managedUpdateRestartingTitle(build: string): string {
  return `Restarting on ${build}…`;
}
export function managedUpdateUpdatedTitle(build: string): string {
  return `Updated to ${build}`;
}
export const MANAGED_UPDATE_TAG_UPDATED = 'Updated';
export function managedUpdateNowBodyNone(build: string): string {
  return `No turn is running. It restarts on ${build} — usually under a minute. Your files, sign-ins and sessions stay.`;
}
export function managedUpdateNowBodyOne(build: string): string {
  return `It stops this turn and restarts on ${build} — usually under a minute. It then continues where it stopped, with a note that the update interrupted it.`;
}
export function managedUpdateNowBodyMany(build: string): string {
  return `It stops these turns and restarts on ${build} — usually under a minute. Each one then continues where it stopped, with a note that the update interrupted it.`;
}
/** Below the turns: a new container ends background jobs and the services they started. */
export function managedUpdateNowJobs(jobs: number, noun: string): string {
  return `${jobs} ${noun} in these sessions stop, and so do the services they started. Waiting work starts once it is back.`;
}
export const MANAGED_UPDATE_NOW_SERVICES =
  'Services started in these sessions stop. Waiting work starts once it is back.';

export const RUNNER_RUNS_AS_ROOT = 'root';
export const RUNNER_RUNS_AS_REGULAR_USER = 'regular user';
export const RUNNER_ROOT_NO_BYPASS = 'Runs as root, so sessions here can’t use Bypass permissions.';

/** Last Update's versions: `0.1.217 → 0.1.218`. */
export function runnerUpdatedFromTo(from: string, to: string): string {
  return `${from} → ${to}`;
}

// MARK: Rotate Token / Remove Runner

export const RUNNER_ROTATE_TOKEN = 'Rotate Token…';
export const RUNNER_ROTATE_TOKEN_FOOTER =
  'Replaces this runner’s credential. It stays offline until the new token is in its ' +
  '~/.orbit/config.json and it restarts.';
export const RUNNER_REMOVE = 'Remove Runner';
export const RUNNER_REMOVE_FOOTER =
  'Removes it and its workspaces from your account. Register the machine again to add it back.';

// MARK: the Add Runner sheet

// The agent already on that machine does the setup (docs/mocks/add-runner-with-agent): the sheet's first section, and
// the web's Add a machine page. Its prompt and Copy prompt are welcomeCopy.ts's.
export const RUNNER_ASK_AGENT = 'Ask the agent on that machine';
export const RUNNER_ASK_AGENT_HELP =
  'Paste this into Claude Code, Codex, or Kimi on the computer you want to add. It installs Orbit, starts it in the ' +
  'background, and opens your browser to confirm the machine belongs to you.';
export const RUNNER_RUN_YOURSELF = 'Or run the command yourself';
export const RUNNER_ADD_LEAD =
  'Run this on the machine you want to add. It installs Orbit, then asks you to confirm the ' +
  'machine is yours.';
export const RUNNER_PLATFORM_MACOS = 'macOS';
export const RUNNER_PLATFORM_LINUX = 'Linux';
export const RUNNER_PLATFORM_WINDOWS = 'Windows';
export const RUNNER_COPY = 'Copy';
export const RUNNER_SHARE = 'Share';
export const RUNNER_WAITING_FOR_NEW = 'Waiting for a new runner to check in…';
export const RUNNER_NO_BROWSER = 'No browser on that machine?';
export const RUNNER_DEVICE_CODE = 'Code';
export const RUNNER_DEVICE_CODE_PLACEHOLDER = 'ABCD-1234';
export const RUNNER_DEVICE_CODE_FOOTER =
  'orbit register prints a code there. Enter it to approve the machine from this phone — its ' +
  'name and hostname show before you confirm.';
export const RUNNER_APPROVE = 'Approve';
/** Approve, for a request whose name a runner of this account already has. */
export const RUNNER_REREGISTER = 'Re-register';
export const RUNNER_DENY = 'Deny';

// What became of a request looked up by its code, and a runner already of its name: the /enroll
// page's words, which EnrollPage.test.tsx holds it to.

export const RUNNER_DEVICE_APPROVED = 'Machine registered';

export function runnerDeviceApprovedDetail(name: string): string {
  return `${name} is on your account. Go back to the terminal — it finishes setting up by itself.`;
}

export const RUNNER_DEVICE_DENIED = 'Request denied';
export const RUNNER_DEVICE_DENIED_DETAIL =
  'Nothing was added to your account. orbit register in that terminal stops and says the request ' +
  'was denied.';

export function runnerDeviceNameTaken(name: string): string {
  return `"${name}" is already on your account`;
}

/** When the runner already of that name last checked in: `3d ago`. */
export function runnerDeviceLastOnline(when: string): string {
  return `Last online ${when}.`;
}

export const RUNNER_DEVICE_NAME_TAKEN_DETAIL =
  'Approving gives it a new credential and the old one stops working; its workspaces and history ' +
  'stay. A different computer with the same name? Deny, then run orbit register --name <new-name> on it.';

// The request a register link opened, drawn as the /enroll page draws it: its title, the lines under
// it, and the page a link past its ten minutes opens on.

export const RUNNER_ENROLL_TITLE = 'Approve this machine?';
export const RUNNER_ENROLL_REREGISTER_TITLE = 'Re-register this machine?';
export const RUNNER_ENROLL_LEAD =
  'A terminal ran orbit register and is waiting. Approve only if that was you, just now.';
export const RUNNER_ENROLL_CODE_HINT = 'It should match the code in your terminal.';
export const RUNNER_ENROLL_NOTE =
  'Once approved, it runs agents for your workspaces with the coding CLIs signed in on it. Remove it any ' +
  'time in Settings → Machines & models.';
export const RUNNER_ENROLL_EXPIRED = 'This link has expired';
export const RUNNER_ENROLL_EXPIRED_DETAIL =
  'A register link works once, for 10 minutes. Run orbit register on the machine again — it prints a new one.';

/** macOS and Linux: the same command as the web's RunnerRegisterGuide. */
export function runnerInstallCommandUnix(origin: string): string {
  return `curl -fsSL ${origin}/install.sh | bash`;
}

export function runnerInstallCommandWindows(origin: string): string {
  return `irm ${origin}/install.ps1 | iex`;
}

/** Under the Windows tab, outside the command box: where to run it, and the Git for Windows requirement. */
export const RUNNER_WINDOWS_NOTE = 'Run this in PowerShell. It needs Git for Windows, and offers to install it if it is missing.';

// MARK: Needs Attention — words shared by several items

/** The login a built-in engine runs on, as a sign-in or a quota sentence names it. Update items
 *  name the CLI instead (runnerEngines' ENGINE_CLI_NAME: `Claude Code update failed`). */
export const RUNNER_LOGIN_CLAUDE = 'Claude';
export const RUNNER_LOGIN_CODEX = 'Codex';
export const RUNNER_LOGIN_KIMI = 'Kimi';

/** Two workspace names in one sentence. */
export function runnerNamesTwo(first: string, second: string): string {
  return `${first} and ${second}`;
}

/** Three or more: the first by name, the rest counted. */
export function runnerNamesMore(first: string, others: number): string {
  return `${first} and ${others} more`;
}

/** Between names that are all listed, but before the last: `Claude Code, Codex and Kimi Code`. */
export const RUNNER_NAMES_COMMA = ', ';

// MARK: Needs Attention — offline

export const RUNNER_UNIT_MINUTE = 'minute';
export const RUNNER_UNIT_MINUTES = 'minutes';
export const RUNNER_UNIT_HOUR = 'hour';
export const RUNNER_UNIT_HOURS = 'hours';
export const RUNNER_UNIT_DAY = 'day';
export const RUNNER_UNIT_DAYS = 'days';
export const ATTENTION_NEVER_CHECKED_IN = 'Never checked in';
export const ATTENTION_OFFLINE_ONE_SESSION_WAITS = 'Its 1 session waits until it checks in again.';
export const ATTENTION_OFFLINE_WAKE =
  'Start the runner on that machine — it reconnects within 30 seconds.';

/** `Offline for 14 days`; `unit` is one of the RUNNER_UNIT_* words. */
export function attentionOfflineFor(count: number, unit: string): string {
  return `Offline for ${count} ${unit}`;
}

export function attentionOfflineSessionsWait(count: number): string {
  return `Its ${count} sessions wait until it checks in again.`;
}

// MARK: Needs Attention — no coding CLI on this machine is signed in

export const ATTENTION_NO_CLI_SIGNED_IN_SHORT = 'No coding CLI signed in';
export const ATTENTION_NO_CLI_SIGNED_IN = 'No coding CLI is signed in';

/** `cli` is the one login CLI installed there, by its own name: `Claude Code`. */
export function attentionNoCliSignedInDetail(cli: string): string {
  return `Nothing can run on this machine until one is. ${cli} is installed here.`;
}

/** `clis` names every login CLI installed there: `Claude Code and Codex`. */
export function attentionNoCliSignedInDetailMany(clis: string): string {
  return `Nothing can run on this machine until one is. ${clis} are installed here.`;
}

// MARK: Needs Attention — an engine this machine's workspaces use is signed out

export function attentionSignedOutShort(engine: string): string {
  return `${engine} signed out`;
}

export function attentionSignedOutTitle(engine: string): string {
  return `${engine} is signed out`;
}

export function attentionSignedOutDetail(workspace: string, engine: string): string {
  return `${workspace} runs on this machine’s ${engine} login — its sessions fail until you sign in again.`;
}

export function attentionSignedOutDetailMany(workspaces: string, engine: string): string {
  return `${workspaces} run on this machine’s ${engine} login — their sessions fail until you sign in again.`;
}

// MARK: Needs Attention — a shared checkout is stuck mid-operation

export const RUNNER_REPAIR = 'Repair';
/** What the checkout is stuck in, by RunnerRepoHealth.state. */
export const RUNNER_GIT_MERGE = 'a merge';
export const RUNNER_GIT_REBASE = 'a rebase';
export const RUNNER_GIT_CHERRY_PICK = 'a cherry-pick';
export const RUNNER_GIT_REVERT = 'a revert';
/** `unmerged`: conflicted files with no operation in progress. */
export const RUNNER_GIT_CONFLICT = 'a conflict';
export const ATTENTION_CHECKOUT_DETAIL =
  'Nothing can merge into it until it’s cleaned up. Repair saves everything it holds to an ' +
  'orbit/rescue-… branch, then returns it to its last commit.';

/** Both the list's short line and the card's title. */
export function attentionCheckoutStuck(workspace: string, operation: string): string {
  return `${workspace} checkout stuck in ${operation}`;
}

// MARK: Needs Attention — a quota window a workspace here spends is nearly used up

/** The window, as the short line and title name it. */
export const RUNNER_QUOTA_FIVE_HOUR = '5-hour limit';
export const RUNNER_QUOTA_DAILY = 'daily limit';
export const RUNNER_QUOTA_WEEKLY = 'weekly limit';
export const RUNNER_QUOTA_WEEKLY_OPUS = 'weekly Opus limit';
export const RUNNER_QUOTA_WEEKLY_SONNET = 'weekly Sonnet limit';
export const RUNNER_QUOTA_MONTHLY = 'monthly limit';
export const RUNNER_QUOTA_ANNUAL = 'annual limit';
/** A window whose length nobody reported. */
export const RUNNER_QUOTA_OTHER = 'usage limit';

export function attentionQuotaShort(engine: string, window: string, percent: number): string {
  return `${engine} ${window} ${percent}%`;
}

export function attentionQuotaTitle(engine: string, window: string, percent: number): string {
  return `${engine} ${window} at ${percent}%`;
}

/** Put in front of the detail by the client, with the reset time formatted in its time zone. */
export function attentionQuotaResets(when: string): string {
  return `Resets ${when}.`;
}

export function attentionQuotaDetail(workspace: string, engine: string): string {
  return `${workspace} runs on this machine’s ${engine} login — its sessions pause if the limit runs out.`;
}

export function attentionQuotaDetailMany(workspaces: string, engine: string): string {
  return `${workspaces} run on this machine’s ${engine} login — their sessions pause if the limit runs out.`;
}

// MARK: Needs Attention — the disk is running out

export const RUNNER_SET_A_RESERVE = 'Set a Reserve…';

/** Both the list's short line and the card's title. */
export function attentionDiskFull(percent: number): string {
  return `Disk ${percent}% full`;
}

export function attentionDiskNoReserve(free: string, total: string): string {
  return `${free} GB free of ${total} GB. No reserve is set, so task runs keep landing here until the disk fills.`;
}

export function attentionDiskBelowReserve(free: string, total: string, reserve: string): string {
  return `${free} GB free of ${total} GB, under the ${reserve} GB it keeps free — new sessions and task runs wait until space frees up.`;
}

// MARK: Needs Attention — the runner can't replace its own binary

export const ATTENTION_CANT_UPDATE_ITSELF = 'Can’t update itself';
export const RUNNER_COPY_COMMAND = 'Copy Command';
/** The upgrade command when the runner doesn't say where it is installed: one too old to report it. */
export const RUNNER_UPGRADE_COMMAND = 'sudo orbit upgrade';

/** The upgrade command for a runner that reports its install folder (`selfUpdate.installDir`). sudo runs
 *  the binary by its path: it looks a bare `orbit` up only on its secure_path, which an account's own
 *  ~/.orbit/bin is never on. */
export function runnerUpgradeCommandIn(folder: string): string {
  return `sudo ${folder}/orbit upgrade`;
}

export function attentionCantUpdateItselfDetail(version: string, latest: string, command: string): string {
  return `It runs as a regular user, so it can’t replace its own binary — still on ${version}, latest is ${latest}. On that machine, run ${command}.`;
}

// MARK: Needs Attention — the runner reports why it isn't updating itself

/** dirNotWritable: both the list's short line and the card's title. */
export const ATTENTION_INSTALL_FOLDER_NOT_WRITABLE = 'Install folder isn’t writable';
/** The folder, when the runner didn't say which. */
export const RUNNER_INSTALL_FOLDER = 'its install folder';
/** disabledByEnv: both the list's short line and the card's title. */
export const ATTENTION_UPDATES_TURNED_OFF = 'Updates are turned off';
/** disabledByEnv with no reason given. */
export const ATTENTION_UPDATER_OFF = 'Its updater is switched off';
/** After a disabledByEnv reason that names ORBIT_NO_SELFUPDATE, the one reason that is a switch. */
export const ATTENTION_UPDATES_TURN_ON =
  'To turn them back on, remove ORBIT_NO_SELFUPDATE from the runner’s environment and restart it — ' +
  'on a Mac, opening the latest Orbit app does this.';
/** failed: both the list's short line and the card's title. */
export const ATTENTION_RUNNER_UPDATE_FAILED = 'Runner update failed';
/** failed with no reason given. */
export const ATTENTION_UPDATE_DIDNT_GO_THROUGH = 'Its last update didn’t go through';
export const RUNNER_UPDATE_RUNNER_NOW = 'Update Runner Now';
export const RUNNER_UPDATE_RUNNER_REQUESTED =
  'Checking for a runner release now — a new one installs once no turn is running.';

export function attentionInstallFolderNotWritableDetail(
  folder: string,
  version: string,
  latest: string,
  command: string,
): string {
  return `It can’t write to ${folder}, so it can’t replace its own binary — still on ${version}, latest is ${latest}. On that machine, run ${command} once; after that it updates itself.`;
}

/** `reason` is the runner's own, capitalized: `ORBIT_NO_SELFUPDATE is set`, `Development build`. */
export function attentionUpdatesTurnedOffDetail(reason: string, version: string, latest: string): string {
  return `${reason}, so it doesn’t update itself — still on ${version}, latest is ${latest}.`;
}

/** `reason` is the runner's own words, capitalized. */
export function attentionRunnerUpdateFailedDetail(reason: string, version: string, latest: string): string {
  return `${reason}. Still on ${version}, latest is ${latest}. It retries every 10 min — Update Runner Now tries again right away.`;
}

// MARK: Needs Attention — an engine CLI has stopped being kept current

/** Both the list's short line and the card's title; `engine` is the CLI's own name. */
export function attentionEngineUpdateFailed(engine: string): string {
  return `${engine} update failed`;
}

/** `note` is runnerEngines' updateNoteOf text, capitalized: `18d behind 2.1.270`. */
export function attentionEngineUpdateDetail(note: string): string {
  return `${note}. Orbit retries every 30 min — Update Engines Now tries again right away.`;
}

/** Fix with an agent: one press starts a session on that machine (docs/mocks/install-failed-fix-with-agent). */
export const AGENT_FIX_BUTTON = 'Fix with an agent';
/** In place of the button while that session is open; the link opens it. */
export function agentFixFixing(workspace: string): string {
  return `An agent is fixing this in ${workspace} · `;
}
export const AGENT_FIX_OPEN_SESSION = 'Open session';
/** A transcript's history row, after the agent it was handed to finished; the link opens it. */
export function agentFixFixed(workspace: string): string {
  return `Fixed by an agent in ${workspace} · `;
}
/** Under the button on an Install failed panel: where the session would run. */
export function agentFixStartsIn(workspace: string, engine: string): string {
  return `Starts a session in ${workspace} on this machine, with ${engine}.`;
}
/** After a signed-out reason on an Install failed panel, whose engine rows (and their Sign in) are above it. */
export function agentFixSignInAbove(engine: string): string {
  return ` Sign in to ${engine} above to use this.`;
}
/** The same, after a signed-out reason on the Update engines report, which sits above the engine rows. */
export function agentFixSignInBelow(engine: string): string {
  return ` Sign in to ${engine} below to use this.`;
}
/** The same, after a signed-out reason in a transcript, which has no engine list of its own. */
export function agentFixSignInOnMachinePage(engine: string): string {
  return ` Sign in to ${engine} on the machine page to use this.`;
}
export const AGENT_FIX_FAILED = 'Couldn’t start the agent';

/** The card's second action, beside Update Engines Now; `engine` is the CLI's own name. */
export function attentionDismissUntilNextRelease(engine: string): string {
  return `Dismiss until next ${engine} release`;
}

/** The engine row's warning panel: the same dismissal, after its retry hint. */
export const RUNNER_ENGINE_UPDATE_DISMISS = 'Dismiss';

// MARK: the Update card (docs/runner-update-drain-design.md, board 4)

export const RUNNER_UPDATE_TAG_AVAILABLE = 'Available';
export const RUNNER_UPDATE_TAG_DRAINING = 'Not taking new work';
export const RUNNER_UPDATE_TAG_RESTARTING = 'Restarting';
export const RUNNER_UPDATE_TAG_POSTPONED = 'Postponed';

export function runnerUpdateAvailableTitle(version: string): string {
  return `${version} is available`;
}
export const RUNNER_UPDATE_AVAILABLE_BODY =
  'It installs when no turn is running. If turns keep running for an hour, it stops taking new ' +
  'work so they can finish.';
/** The Available card's body for a runner that reports its quiet window; unit is RUNNER_UNIT_MINUTE(S). */
export function runnerUpdateAvailableBodyQuiet(minutes: number, unit: string): string {
  return `It installs once the runner has been idle for ${minutes} ${unit}. If it stays busy for an hour, it stops taking new work so its turns can finish.`;
}

export function runnerUpdateDrainingTitle(version: string): string {
  return `Updating to ${version}`;
}
/** `since`: the clock time the release was first found waiting. */
export function runnerUpdateDrainingBody(version: string, since: string): string {
  return `${version} has been waiting since ${since}. After an hour it stopped taking new work so the turns in flight can finish; then it installs and restarts.`;
}
/** The same, from a runner that didn't say since when. */
export const RUNNER_UPDATE_DRAINING_BODY_NO_SINCE =
  'It stopped taking new work so the turns in flight can finish; then it installs and restarts.';
export const RUNNER_UPDATE_TURN = 'turn';
export const RUNNER_UPDATE_TURNS = 'turns';
/** The progress line's count: `Waiting for 2 of 8 turns`. */
export function runnerUpdateWaitingForOf(left: number, of: number, unit: string): string {
  return `Waiting for ${left} of ${of} ${unit}`;
}
/** From a runner that didn't say how many there were at the start: `Waiting for 2 turns`. */
export function runnerUpdateWaitingFor(left: number, unit: string): string {
  return `Waiting for ${left} ${unit}`;
}
/** How long it has waited, after the count and RUNNER_LINE_SEPARATOR: `38 min`, `1 h 52 min`, `2 h`. */
export function runnerUpdateWaitedMinutes(minutes: number): string {
  return `${minutes} min`;
}
export function runnerUpdateWaitedHoursMinutes(hours: number, minutes: number): string {
  return `${hours} h ${minutes} min`;
}
export function runnerUpdateWaitedHours(hours: number): string {
  return `${hours} h`;
}

/** A turn the drain waits for, on its row: how long it has run. */
export function runnerUpdateTurnRunning(duration: string): string {
  return `running ${duration}`;
}
export const RUNNER_UPDATE_UNTITLED_TURN = 'Untitled session';

export function runnerUpdateRestartingTitle(version: string): string {
  return `Restarting into ${version}…`;
}
export const RUNNER_UPDATE_RESTARTING_BODY = 'Usually under a minute.';
/** Restarting for the owner's Update Now, which interrupted one turn. */
export const RUNNER_UPDATE_RESTARTING_BODY_ONE = '1 interrupted turn continues once it is back. Usually under a minute.';
/** ...or several: `2 interrupted turns continue once it is back. Usually under a minute.` */
export function runnerUpdateRestartingBodyMany(turns: number): string {
  return `${turns} interrupted turns continue once it is back. Usually under a minute.`;
}

// The Updated card (board 4): shown for a day after the update (runnerUpdateCard), then About's Last Update says it.
export function runnerUpdateUpdatedTitle(version: string): string {
  return `Updated to ${version}`;
}
/** How long the restart took: `34 s`, `1 min 12 s`, `2 min`. */
export function runnerUpdateTookSeconds(seconds: number): string {
  return `${seconds} s`;
}
export function runnerUpdateTookMinutesSeconds(minutes: number, seconds: number): string {
  return `${minutes} min ${seconds} s`;
}
export function runnerUpdateTookMinutes(minutes: number): string {
  return `${minutes} min`;
}
/** The Updated card's body: `Took 34 s.`, then what became of the turns Update Now interrupted. */
export function runnerUpdateUpdatedTook(took: string): string {
  return `Took ${took}.`;
}
export const RUNNER_UPDATE_RESUMED_ONE = '1 interrupted turn resumed.';
export function runnerUpdateResumedMany(turns: number): string {
  return `${turns} interrupted turns resumed.`;
}

// Update Now… (board 3 ⑧ on the web; board 5's confirmation on iOS and Android): install the waiting
// release now, interrupting the turns in flight, which continue once the runner is back.
export function runnerUpdateNowTitle(runner: string): string {
  return `Update ${runner} now?`;
}
/** The confirmation's first paragraph, by how many turns it interrupts: none, one, several. */
export function runnerUpdateNowBodyNone(version: string): string {
  return `No turn is running. It installs ${version} and restarts — usually under a minute.`;
}
export function runnerUpdateNowBodyOne(version: string): string {
  return `It stops this turn, installs ${version} and restarts — usually under a minute. It then continues where it stopped, with a note that the update interrupted it.`;
}
export function runnerUpdateNowBodyMany(version: string): string {
  return `It stops these turns, installs ${version} and restarts — usually under a minute. Each one then continues where it stopped, with a note that the update interrupted it.`;
}
/** Below the turns. A self-update re-execs the runner, which hands background jobs on; services stop. */
export const RUNNER_UPDATE_NOW_JOBS_NOTE =
  'Background jobs in those sessions keep running; services they started are stopped. Waiting work starts once it is back.';
/** The red button: `Interrupt 1 Turn and Update`, `Interrupt 2 Turns and Update`; with nothing running, RUNNER_UPDATE_NOW_CONFIRM. */
export const RUNNER_UPDATE_NOW_CONFIRM_ONE = 'Interrupt 1 Turn and Update';
export function runnerUpdateNowConfirmMany(turns: number): string {
  return `Interrupt ${turns} Turns and Update`;
}
export const RUNNER_UPDATE_NOW_FAILED = 'Couldn’t update the runner';
/** The toast once the server took it. */
export function runnerUpdateNowToast(version: string): string {
  return `Restarting into ${version}…`;
}

// The transcript (D4): the interrupt the update made.
export function runnerUpdateInterruptedTo(version: string): string {
  return `⊘ interrupted — the runner updated to ${version}`;
}
/** From a runner that did not name the release. */
export const RUNNER_UPDATE_INTERRUPTED = '⊘ interrupted — the runner updated';

export function runnerUpdatePostponedTitle(version: string, until: string): string {
  return `${version} postponed until ${until}`;
}
// Later ▾ (board 3 ⑦ on the web; board 5's action sheet on iOS and Android)
export const RUNNER_UPDATE_LATER = 'Later';
/** The postponed card's Later, which picks a new time. */
export const RUNNER_UPDATE_CHANGE = 'Change';
export const RUNNER_UPDATE_LATER_HOUR = 'Postpone 1 hour';
export const RUNNER_UPDATE_LATER_TONIGHT = 'Postpone until tonight';
export const RUNNER_UPDATE_LATER_TOMORROW = 'Postpone until tomorrow';
/** Beside Postpone 1 hour: `until 12:57`. */
export function runnerUpdateLaterUntil(clock: string): string {
  return `until ${clock}`;
}
/** The toast once the server took it: `Update postponed until 02:00 — the runner takes work again.` */
export function runnerUpdatePostponedToast(clock: string): string {
  return `Update postponed until ${clock} — the runner takes work again.`;
}
export const RUNNER_UPDATE_POSTPONE_FAILED = 'Couldn’t postpone the update';
/** The postponed card's Update Now…: ends the postponement through Update Runner Now. */
export const RUNNER_UPDATE_NOW = 'Update Now…';
export function runnerUpdateNowConfirmTitle(version: string): string {
  return `Update to ${version} now?`;
}
export const RUNNER_UPDATE_NOW_CONFIRM_BODY =
  'The postponement ends. It installs as soon as no turn is running; if turns keep running for an hour, it stops taking new work so they can finish.';
export const RUNNER_UPDATE_NOW_CONFIRM = 'Update Now';

export function runnerUpdatePostponedBody(until: string): string {
  return `Taking work as usual. At ${until} it waits for the turns in flight again, for up to an hour.`;
}
