import { withEnginePlanUsage, type LoginEngine, type RunnerEngineAccount } from '@orbit/shared';
import { accountDir, accountNameOf, accountPlanUsage, runsOnEnvKey } from '../lib/engineAccounts';
import { bindingPlanUsageRow, currentPlanUsageRows, cursorUsageLimit } from '../lib/planUsage';
import { ACCOUNT_SELECT_DEFAULT_REMOVED, ACCOUNT_SELECT_GONE_AUTOMATIC } from '../lib/runnerAccountCopy';
import { tildePath } from './RunnerEngines';
import type { Runner } from './TasksSidePanel';
import { Select } from './ui/Select';

/** The account every runner has: the directory its own environment selects. */
const DEFAULT = 'default';

/** The field's value for Automatic, which the workspace stores as null: the Select needs a string. */
const AUTOMATIC = '';

/** The accounts a runner reported for `engine`, Default first. None from a runner too old to list
 *  them, or from an engine whose CLI keeps a single login for the machine. */
export function accountsOf(
  runner: Runner | null | undefined,
  engine: LoginEngine,
): RunnerEngineAccount[] {
  return runner?.engines?.find((entry) => entry.engine === engine)?.accounts ?? [];
}

/**
 * Whether a workspace form on this runner asks which account of `engine` to run on: only once the
 * machine has more than one, so a single-account runner's form is what it always was — or when the
 * workspace already names one, so a choice the runner no longer reports can still be seen and
 * undone.
 */
export function offersAccount(
  runner: Runner | null | undefined,
  engine: LoginEngine,
  value: string | null,
): boolean {
  return accountsOf(runner, engine).length >= 2 || value !== null;
}

/** An account's own line under its name: its quota where one is reported, and its sign-in. */
function accountStatus(
  runner: Runner,
  engine: LoginEngine,
  account: Pick<RunnerEngineAccount, 'id' | 'auth'>,
): string {
  // Antigravity's Default on a machine that runs it on its Gemini key: no Google sign-in to speak of.
  if (runsOnEnvKey(runner.engines?.find((entry) => entry.engine === engine), account)) {
    return 'env key · runs on your Gemini key';
  }
  const signIn =
    account.auth === 'yes' ? 'signed in' : account.auth === 'no' ? 'signed out' : 'sign-in unknown';
  // Each account's quota is its own: the runner reads every account in that account's own
  // directory, and an account it has not read shows none rather than borrowing another's.
  const snapshot = accountPlanUsage(withEnginePlanUsage(runner.planUsage, runner.engines), engine, account.id);
  // The window that stops it, not the first one: a 5-hour window at 6% says nothing of a spent week.
  // Antigravity's is the bucket closest to its limit, by agy's own name for it.
  const quota = account.auth === 'yes' && snapshot ? bindingPlanUsageRow(currentPlanUsageRows(snapshot)) : undefined;
  // A Cursor CLI account is spent when a turn on it met Cursor's limit; its 0% is no reading (§11).
  if (engine === 'cursor' && account.auth === 'yes') {
    if (cursorUsageLimit(snapshot)) return `spent · ${signIn}`;
    if (!quota) return `${snapshot?.planName ? `${snapshot.planName} plan · ` : ''}usage unavailable · ${signIn}`;
  }
  if (!quota) return signIn;
  // An Antigravity bucket goes by agy's own name for it (gemini-5h), which says the window too.
  return quota.remaining
    ? `${quota.groupLabel ?? quota.label} ${quota.percent}% left · ${signIn}`
    : `${engine === 'antigravity' ? (quota.groupLabel ?? quota.label) : quota.label} ${quota.percent}% · ${signIn}`;
}

interface AccountOption {
  value: string;
  label: string;
  status: string;
}

/** What one engine's account field calls itself and the variable it replaces. */
const ENGINE_COPY: Record<string, { label: string; envVar: string; sessions: string; staysPut?: boolean }> = {
  codex: { label: 'Codex account', envVar: 'CODEX_HOME', sessions: 'Codex' },
  claude: { label: 'Claude account', envVar: 'CLAUDE_CONFIG_DIR', sessions: 'Claude' },
  // agy takes no variable for it: the runner's own, which picks the sign-in a session runs on.
  antigravity: { label: 'Antigravity account', envVar: 'ORBIT_ANTIGRAVITY_GOOGLE_DIR', sessions: 'Antigravity' },
  kimi: { label: 'Kimi account', envVar: 'KIMI_CODE_HOME', sessions: 'Kimi' },
  // The runner's own dispatch variable: Cursor CLI reads no config-directory variable of its own here.
  // A Cursor conversation that has started stays on its account (D5): Automatic only picks where one starts.
  cursor: { label: 'Cursor CLI account', envVar: 'ORBIT_CURSOR_ACCOUNT_DIR', sessions: 'Cursor CLI', staysPut: true },
};

/**
 * Which account of `engine` this workspace's sessions run on (the workspace form's Advanced part).
 * The choice is stored as the account's id and resolved on the runner that runs the session, so an id
 * this runner does not report runs on Default — which its option says.
 *
 * On a runner with more than one account of the engine `null` is Automatic: each new session starts on
 * the account whose quota resets soonest, and moves when that account's usage limit stops it
 * (automaticAccount on the server), so Default is saved as `default` there, a choice of its own. With
 * one account `null` is Default.
 *
 * While Default is removed from Orbit (`removedDefault`) it is no choice: its sessions, and those on an
 * account the runner no longer reports, run on Automatic's pick among the accounts that remain, however
 * many there are, so `null` is Automatic. A workspace already set to Default says so.
 *
 * `envDir` is the engine's own config-directory variable typed into the same form's environment:
 * until an account is picked here that is where the sessions run, and a picked account replaces it.
 * Either way the field says so, rather than naming an account the sessions are not on.
 */
export function AccountSelect({
  engine,
  runner,
  value,
  onChange,
  envDir,
}: {
  engine: LoginEngine;
  runner: Runner;
  value: string | null;
  onChange: (next: string | null) => void;
  envDir?: string;
}) {
  const copy = ENGINE_COPY[engine] ?? { label: 'Account', envVar: '', sessions: engine };
  const health = runner.engines?.find((entry) => entry.engine === engine);
  const accounts = accountsOf(runner, engine);
  const removed = health?.removedDefault;
  const automatic = accounts.length >= 2 || !!removed;
  // Default renamed in Orbit goes by its name, with what it is — the machine's own login — under it.
  const options: AccountOption[] = accounts.map((account) => ({
    value: account.id,
    label:
      account.id === DEFAULT && !account.name
        ? `Default (${tildePath(accountDir(account))})`
        : accountNameOf(account),
    status:
      account.id === DEFAULT && account.name
        ? `Default · ${tildePath(accountDir(account))} · ${accountStatus(runner, engine, account)}`
        : accountStatus(runner, engine, account),
  }));
  // A runner that lists no accounts still has Default: the engine's own sign-in is its.
  if (!removed && !accounts.some((account) => account.id === DEFAULT)) {
    const auth = health?.installed ? health.auth : 'unknown';
    options.unshift({
      value: DEFAULT,
      label: 'Default',
      status: accountStatus(runner, engine, { id: DEFAULT, auth }),
    });
  }
  if (value !== null && !accounts.some((account) => account.id === value) && (value !== DEFAULT || removed)) {
    options.push(
      value === DEFAULT
        ? { value, label: accountNameOf({ id: DEFAULT, name: removed?.name }), status: ACCOUNT_SELECT_DEFAULT_REMOVED }
        : {
            value,
            label: `Account ${value}`,
            status: removed ? ACCOUNT_SELECT_GONE_AUTOMATIC : 'not on this runner — sessions run on Default',
          },
    );
  }
  if (automatic) {
    options.unshift({
      value: AUTOMATIC,
      label: 'Automatic',
      status: 'each new session starts on the account whose quota resets soonest',
    });
  }
  const typedDir = envDir?.trim();
  // A pick this runner does not report injects nothing, and neither does Default, so a typed directory
  // still applies to them.
  const replacesTyped = value !== null && value !== DEFAULT && accounts.some((account) => account.id === value);
  return (
    <div className="rd-form-field">
      <div className="rd-form-label">{copy.label}</div>
      <Select
        className="rd-codex-account"
        value={value ?? (automatic ? AUTOMATIC : DEFAULT)}
        onValueChange={(next) => {
          if (next !== null) onChange(next === AUTOMATIC || (!automatic && next === DEFAULT) ? null : next);
        }}
        options={options}
        renderOption={(option) => (
          <div>
            <div>{option.label}</div>
            <div className="rd-codex-account-status">{options.find((row) => row.value === option.value)?.status}</div>
          </div>
        )}
      />
      <div className="rd-path-hint rd-path-muted">
        {automatic
          ? `Only applies to sessions that run ${copy.sessions} on this machine. Automatic starts each new ` +
            (copy.staysPut
              ? 'session on the account whose quota resets soonest, so none of it goes unused.'
              : 'session on the account whose quota resets soonest, so none of it goes unused, and moves it ' +
                'when that account hits its limit.')
          : `Only applies to sessions that run ${copy.sessions} on this machine. Leave it on Default unless ` +
            'this repo needs the other account.'}
      </div>
      {typedDir && copy.envVar && (
        <div className="rd-path-hint rd-path-warn">
          {replacesTyped
            ? `The account picked here replaces ${copy.envVar}=${tildePath(typedDir)} from ` +
              'Environment variables.'
            : `${copy.envVar} is set under Environment variables, so sessions run in ` +
              `${tildePath(typedDir)}, not ${value === null && automatic ? 'on an automatic pick' : 'Default'}.`}
        </div>
      )}
    </div>
  );
}
