import { t as englishT, type createTranslator, type UiLanguage } from '@orbit/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { pauseResumeTime } from '../lib/accountPause';
import type { TaskAccountHold } from '../lib/accountHealth';
import { useLocale } from '../lib/locale';
import { installedLogins } from '../lib/machineSetup';
import { useMachineName } from '../lib/managedRunner';
import { runnersQuery, workspacesQuery } from '../lib/queries';
import { ConnectModelDialog } from './ConnectModelDialog';
import { CONNECT_OWN_MODEL_HREF } from './ModelOptionName';
import { Badge } from './ui/Badge';
import { Tooltip } from './ui/Tooltip';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** Where an account's row, and its Check again, lives. */
export const ACCOUNTS_HREF = '/settings/machines';
/** The Model routing page, where "Run pinned tasks elsewhere" is. */
export const RELAX_PINS_HREF = '/settings/providers/routing#relaxBlockedPins';

const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

/**
 * A task whose next automatic start stands down because no account that could run it can run now
 * (docs/routing-account-health-design.md §7.5), or no model in its tier or one below can (MODEL_TIER_UNAVAILABLE):
 * Held, the server's sentence, and for an account hold a link to the account row, and for a pinned task the setting that
 * would let it run elsewhere. A task stopped by Orbit's free use offers to connect a model when that is what ends it.
 * `workspaceId` is the task's assignee: its machine is where a model is signed in.
 */
export function TaskAccountHoldNote({ hold, workspaceId }: { hold: TaskAccountHold; workspaceId?: string }) {
  const { t } = useLocale();
  return (
    <span className="task-sign-in-hold" data-testid="task-account-hold">
      <Badge tone="gold" title={hold.reason}>{t('projects.taskHeld')}</Badge>{' '}
      <span className="task-sign-in-hold-reason">{hold.reason}</span>
      {offersAccount(hold) ? (
        <>{' '}<Link className="task-sign-in-hold-action" to={ACCOUNTS_HREF} onClick={stop} onMouseDown={stop}>{t('projects.taskHoldOpenAccount')}</Link></>
      ) : null}
      {connectsModel(hold) ? <>{' '}<ConnectOwnModel className="task-sign-in-hold-action" workspaceId={workspaceId} /></> : null}
      {hold.setting ? (
        <>{' '}<Link className="task-sign-in-hold-action" to={RELAX_PINS_HREF} onClick={stop} onMouseDown={stop}>{t('projects.taskHoldRunElsewhere')}</Link></>
      ) : null}
    </span>
  );
}

/** A tier wait is answered by a model coming within reach, and Orbit's free use by a model of one's own or by
 *  waiting: neither on an account's page. */
const offersAccount = (hold: TaskAccountHold) => hold.kind !== 'MODEL_TIER_UNAVAILABLE' && hold.kind !== 'ORBIT_MODELS_STOPPED';

/** The stops of Orbit models a model of one's own ends; a held credit and the day's limit end by themselves. */
const connectsModel = (hold: TaskAccountHold) =>
  hold.code === 'ORBIT_MODELS_CREDIT_NONE' || hold.code === 'ORBIT_MODELS_CREDIT_USED_UP' || hold.code === 'ORBIT_MODELS_CREDIT_ENDED'
  || hold.code === 'ORBIT_MODELS_BALANCE_EMPTY' || hold.code === 'ORBIT_MODELS_MONTHLY_LIMIT';

/** The stop card's "Connect your own" (`OrbitModelsStopCard`), opening the same Connect a model dialog on the task's
 *  machine, else Orbit Cloud, else the first machine; with none, the page an API key is added on. */
function ConnectOwnModel({ className, workspaceId }: { className: string; workspaceId?: string }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const runners = useQuery(runnersQuery());
  const workspaces = useQuery(workspacesQuery());
  const machineName = useMachineName();
  const at = workspaces.data?.find((w) => w.id === workspaceId)?.runnerId;
  const runner = runners.data?.find((r) => r.id === at) ?? runners.data?.find((r) => r.managed) ?? runners.data?.[0];
  return (
    // The dialog's presses bubble through React to the row this sits on, so they stop here too.
    <span style={{ display: 'contents' }} onClick={stop} onMouseDown={stop}>
      {runners.data && !runner ? (
        <Link className={className} to={CONNECT_OWN_MODEL_HREF}>{t('sessions.freeTrialConnect')}</Link>
      ) : (
        <button type="button" className={className} onClick={() => setOpen(true)}>{t('sessions.freeTrialConnect')}</button>
      )}
      {runner ? (
        <ConnectModelDialog open={open} onClose={() => setOpen(false)} runnerId={runner.id} machine={machineName(runner)}
          signInEngines={installedLogins(runner.engines)} />
      ) : null}
    </span>
  );
}

/** A pinned task that ran elsewhere says which pin, where it ran and why (§7.5), in the server's sentence. */
export function RelaxedRunNote({ sentence }: { sentence: string }) {
  return <div className="tdp-relaxed-run" data-testid="relaxed-run">{sentence}</div>;
}

/** The hold's text for a row: `Held · Cursor said "…" · Next try 13:19`, the provider's words and the first next trial. */
export function accountHoldLineText(hold: TaskAccountHold, t: TranslateFn = englishT, language: UiLanguage = 'en'): string {
  const reason = hold.accounts[0]?.line ?? hold.reason;
  return hold.accounts[0] && hold.until
    ? t('projects.taskHoldLineNext', { reason, time: pauseResumeTime(hold.until, undefined, language) })
    : t('projects.taskHoldLine', { reason });
}

/**
 * The hold on a task list or project row: ONE quiet line under the title, in the row's secondary style, never a chip that
 * takes the title's room. `Held · <provider's words> · Next try <time>` truncates; the whole sentence is its hover title
 * and its accessible name, and an account hold's Open account, or Connect your own,
 * stays pressable at the end.
 */
export function TaskAccountHoldLine({ hold, workspaceId }: { hold: TaskAccountHold; workspaceId?: string }) {
  const { t, resolved } = useLocale();
  const text = accountHoldLineText(hold, t, resolved);
  const action = offersAccount(hold) ? t('projects.taskHoldOpenAccount') : connectsModel(hold) ? t('sessions.freeTrialConnect') : null;
  const full = action ? `${text} · ${action}` : text;
  return (
    <Tooltip content={full} truncatedOnly>
      <div className="task-hold-line" data-testid="task-account-hold-line">
        <span className="task-hold-line-text" aria-label={full}>{text}</span>
        {offersAccount(hold) ? (
          <Link className="task-hold-line-action" to={ACCOUNTS_HREF} onClick={stop} onMouseDown={stop}>{t('projects.taskHoldOpenAccount')}</Link>
        ) : null}
        {connectsModel(hold) ? <ConnectOwnModel className="task-hold-line-action" workspaceId={workspaceId} /> : null}
      </div>
    </Tooltip>
  );
}
