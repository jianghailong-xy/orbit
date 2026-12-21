import { useCallback, useRef, useState, type KeyboardEvent } from 'react';
import { CODEX_DEFAULT_ACCOUNT_SLOT, type createTranslator, type PlanUsageSnapshot, type UiLanguage } from '@orbit/shared';
import { accountNameOf } from '../lib/engineAccounts';
import { useLocale } from '../lib/locale';
import { windowName } from '../lib/modelPickerCopy';
import { formatResetTime } from '../lib/providerPools';
import {
  bindingPlanUsageRow,
  CLAUDE_USAGE_PAGE,
  claudeExtraUsageLabel,
  claudeModelLimitRows,
  claudeResetHint,
  currentPlanUsageRows,
  modelPlanUsage,
  planUsageRowSpent,
  type PlanUsageDisplayRow,
} from '../lib/planUsage';
import {
  CodexResetAccount,
  CodexResetCreditCard,
  type CodexResetContext,
  type CodexResetCreditState,
} from './CodexResetCredit';
import { compactWindowLabel } from '../lib/sessionProviderChoices';
import { Button } from './ui/Button';
import { Popover } from './ui/Popover';
import { Tooltip } from './ui/Tooltip';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** What Tab moves between inside the popover. */
const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Whose quota the popover's windows are: one of the runner's Codex accounts, where it has several.
 *  `note` says how a new session came to it when nothing picked one. */
export interface PlanUsageAccount {
  label: string;
  note?: string;
}

/** The runner's other accounts of the session's engine, one line each under the windows
 *  (docs/mocks/plan-usage-accounts): its tightest window and when that resets, and a Switch that moves
 *  the session there, as picking it under Model → Provider does. No `onSwitch` where the runner
 *  can't carry the conversation across: the rows stay, to read. */
export interface PlanUsageOtherAccounts {
  accounts: { id: string; label: string; usage: PlanUsageSnapshot | null; signedOut?: boolean }[];
  onSwitch?: (id: string, signedOut: boolean) => void;
  /** The account a switch is on its way to. */
  switching?: string;
}

/** When a window resets, short enough for an account's line: the time today, the day otherwise. */
function resetsShort(iso: string, language: UiLanguage, now: number = Date.now()): string {
  const at = new Date(iso);
  const today = new Date(now);
  if (at.toDateString() === today.toDateString()) {
    return `${at.getHours() % 12 || 12}:${String(at.getMinutes()).padStart(2, '0')} ${at.getHours() < 12 ? 'AM' : 'PM'}`;
  }
  return at.toLocaleDateString(language === 'en' ? 'en-US' : language, { month: 'short', day: 'numeric' });
}

/** What a window has spent, or for Cursor's included allowance what is left of it: a share, or its cents ("$12.34 left"). */
function reading(row: PlanUsageDisplayRow, t: TranslateFn): string {
  if (row.headline) return t('sessions.pickerCursorCentsLeft', { amount: row.headline.replace(/ left$/, '') });
  const percent = `${row.percent}%`;
  return row.remaining ? t('sessions.pickerCursorCentsLeft', { amount: percent }) : percent;
}

/** `claudeExtraUsageLabel` in the interface's language, its amounts as written. */
function extraUsageWords(label: string, t: TranslateFn): string {
  if (label === 'Off') return t('common.off');
  if (label === 'On') return t('common.on');
  const of = /^(.+) of (.+)$/.exec(label);
  if (of) return t('settings.sandboxesDiskOf', { used: of[1], total: of[2] });
  return t('sessions.planUsageExtraUsed', { amount: label.replace(/ used$/, '') });
}

/** A Codex bucket's heading ("codex_other limit"), or another engine's own name for it. */
const groupName = (label: string, t: TranslateFn): string =>
  label.endsWith(' limit') ? t('sessions.composerWindowNamed', { name: label.slice(0, -' limit'.length) }) : label;

function SwitchAccountIcon() {
  return (
    <svg
      className="cu-acct-switch-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M2.5 5.5h11l-3-3" />
      <path d="M13.5 10.5h-11l3 3" />
    </svg>
  );
}

// Compact plan-usage indicator for the composer footer (right of the effort pill).
// The pill shows the binding/primary window of what `model` spends; hover or press reveals every
// reported window, the account they belong to, for a session on the runner's own Codex sign-in that
// account's earned reset credits, and the runner's other accounts a line each.
export function PlanUsageIndicator({
  usage,
  model,
  reset,
  account,
  others,
}: {
  usage: PlanUsageSnapshot;
  model?: string;
  reset?: CodexResetContext;
  account?: PlanUsageAccount;
  others?: PlanUsageOtherAccounts;
}) {
  const { t, resolved } = useLocale();
  const rows = [...currentPlanUsageRows(usage), ...claudeModelLimitRows(usage)];
  const extraUsage = claudeExtraUsageLabel(usage);
  const resetsLeft = usage.resetGrants?.eligible ? usage.resetGrants.resetsLeft : 0;
  const resetHint = claudeResetHint(usage) === null
    ? null
    : resetsLeft > 0 ? t('sessions.planUsageResetsLeft', { count: resetsLeft }) : t('sessions.planUsageResetsMaybe');
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focusPanel = useCallback(() => panel.current, []);
  // The session account's reset, as its CodexResetAccount below last reported it.
  const [ownCredit, setOwnCredit] = useState<CodexResetCreditState | null>(null);
  const onCredit = useCallback((_slot: string, state: CodexResetCreditState | null) => setOwnCredit(state), []);
  // The pill's one number is the window that stops this login (bindingPlanUsageRow), not the first —
  // of the windows the model spends: an Antigravity Gemini Flash run is not stopped by Argon's bucket.
  const primary = bindingPlanUsageRow(currentPlanUsageRows(modelPlanUsage(usage, model)));
  if (!primary) return null;

  // Only the session's own account offers its reset: another's is used once the session is on it.
  const sessionSlot = reset?.accountSlot ?? CODEX_DEFAULT_ACCOUNT_SLOT;
  const codexAccounts = reset?.runner.engines?.find((entry) => entry.engine === 'codex')?.accounts ?? [];
  // The confirmation names the account where the runner has more than one to tell apart.
  const sessionLabel =
    codexAccounts.length > 1 ? accountNameOf(codexAccounts.find((each) => each.id === sessionSlot) ?? { id: sessionSlot }) : undefined;
  const busy = !!ownCredit?.busy;
  // The confirmation open over the popover.
  const confirming = !!ownCredit?.confirmOpen;
  const otherRows = others?.accounts ?? [];

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const onPanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== 'Tab' || !panel.current) return;
    // The popover is portaled to the end of the page, so Tab would otherwise leave it for nowhere.
    event.preventDefault();
    const items = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (items.length === 0) {
      close();
      return;
    }
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[event.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at + 1) % items.length].focus();
  };

  // The popover itself is the dialog, named by its "Plan usage" title; focus lands on this body.
  const pop = (
    <div
      ref={panel}
      className={`cu-pop${reset || otherRows.length > 0 ? ' cu-pop-reset' : ''}`}
      tabIndex={-1}
      onKeyDown={onPanelKeyDown}
    >
      {account && (
        <div className="cu-account">
          <div className="cu-head">
            <span className="cu-label">{t('common.account')}</span>
            <span className="cu-account-name">{account.label}</span>
          </div>
          {account.note && <div className="cu-reset">{account.note}</div>}
        </div>
      )}
      {rows.map((row) => {
        const { key, label, groupLabel, window, percent, nearLimit, remaining, headline } = row;
        const spent = planUsageRowSpent(row);
        const said = remaining && !headline ? t('sessions.planUsageRemaining', { percent: String(percent) }) : reading(row, t);
        return (
          <div className="cu-row" key={key}>
            {groupLabel && <div className="cu-label">{groupName(groupLabel, t)}</div>}
            <div className="cu-head">
              <span className="cu-label">{windowName(label, t)}</span>
              {/* Cursor's included allowance counts what is left: said so, or 100% reads spent. It
                  prefers "$12.34 left" when Cursor sent cents. */}
              <span className="cu-pct">{said}</span>
            </div>
            <div className={`runner-util ${spent ? 'spent' : nearLimit ? 'full' : ''}`}>
              <span className="runner-util-fill" style={{ width: `${spent ? 100 : percent}%` }} />
            </div>
            {/* The Engines page's clock (formatResetTime), so one reset reads alike in both. */}
            {window.resetsAt && (
              <div className="cu-reset">{t('sessions.composerResetsAt', { time: formatResetTime(window.resetsAt, Date.now(), resolved, t) })}</div>
            )}
          </div>
        );
      })}
      {extraUsage && (
        <div className="cu-row">
          <div className="cu-head">
            <span className="cu-label">{t('sessions.planUsageExtra')}</span>
            <span className="cu-pct">{extraUsageWords(extraUsage, t)}</span>
          </div>
        </div>
      )}
      {resetHint && (
        <div className="cu-reset cu-reset-hint">
          {resetHint}{' '}
          <a href={CLAUDE_USAGE_PAGE} target="_blank" rel="noreferrer">
            {t('sessions.planUsageOpenClaude')}
          </a>
        </div>
      )}
      {ownCredit && <CodexResetCreditCard state={ownCredit} />}
      {otherRows.length > 0 && (
        <div className="cu-accts" role="group" aria-label={t('sessions.composerOtherAccounts')}>
          <div className="cu-label">{t('sessions.composerOtherAccounts')}</div>
          {otherRows.map(({ id, label, usage: theirs, signedOut = false }) => {
            const row = theirs ? bindingPlanUsageRow(currentPlanUsageRows(theirs)) : undefined;
            const spent = !!row && planUsageRowSpent(row);
            return (
              <div className="cu-acct" key={id}>
                <span className="cu-acct-name" title={label}>
                  {label}
                </span>
                <span className="cu-acct-use">
                  {signedOut ? (
                    t('sessions.composerSignedOut')
                  ) : row ? (
                    <>
                      {windowName(compactWindowLabel(row.label), t)}{' '}
                      <b className={spent ? 'spent' : undefined}>{reading(row, t)}</b>
                      {row.window.resetsAt && t('sessions.composerResets', { time: resetsShort(row.window.resetsAt, resolved) })}
                    </>
                  ) : null}
                </span>
                {others?.switching === id ? (
                  <Button
                    size="small"
                    loading
                    aria-label={t('sessions.composerSwitchingTo', { account: label })}
                  />
                ) : (
                  others?.onSwitch &&
                  (signedOut ? (
                    <Button
                      size="small"
                      disabled={!!others.switching}
                      aria-label={t('sessions.composerSignInTo', { account: label })}
                      onClick={() => others.onSwitch?.(id, true)}
                    >
                      {t('sessions.composerSignIn')}
                    </Button>
                  ) : (
                    <Tooltip content={t('sessions.composerSwitchAccount')} disabled={spent || !!others.switching}>
                      <Button
                        size="small"
                        // A spent account would stop the session at once; one switch at a time.
                        disabled={spent || !!others.switching}
                        aria-label={t('sessions.composerSwitchTo', { account: label })}
                        icon={<SwitchAccountIcon />}
                        onClick={() => others.onSwitch?.(id, false)}
                      />
                    </Tooltip>
                  ))
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
  return (
    <>
      <Popover
        title={t('sessions.composerPlanUsage')}
        side="top"
        align="end"
        // A hover shows it and leaves focus in what the user is typing in; a press opens it as a
        // dialog, focus following into its body. On a phone the composer drops its spacer and this
        // pill sits mid-row, where the popover fits against neither of its edges: it slides back
        // inside the screen rather than hang off it, flush to its edge as the replaced popover slid.
        collisionPadding={0}
        openOnHover
        initialFocus={panel}
        // The confirmation is a modal over this popover: pressing inside it is not leaving the popover.
        open={open || confirming}
        onOpenChange={(next) => {
          if (!next && confirming) return;
          setOpen(next);
        }}
        trigger={
          <button
            ref={trigger}
            type="button"
            className={`composer-pill composer-usage ${planUsageRowSpent(primary) ? 'spent' : primary.nearLimit ? 'full' : ''}`}
            aria-label={t(busy ? 'sessions.composerPlanUsageResetting' : 'sessions.composerPlanUsageReading', { reading: reading(primary, t) })}
          >
            <span className="composer-usage-bar">
              <span
                className="composer-usage-fill"
                style={{ width: `${planUsageRowSpent(primary) ? 100 : primary.percent}%` }}
              />
            </span>
            <span className="composer-usage-pct">
              {reading(primary, t)}
            </span>
            {busy && <span className="composer-usage-resetting" aria-hidden="true" />}
          </button>
        }
      >
        {pop}
      </Popover>
      {reset && (
        <CodexResetAccount
          key={`${reset.runner.id}:${sessionSlot}`}
          runner={reset.runner}
          workspaceId={reset.workspaceId}
          accountSlot={sessionSlot}
          accountLabel={sessionLabel}
          usagePercent={primary.percent}
          visible={open}
          fallbackFocus={focusPanel}
          onState={onCredit}
        />
      )}
    </>
  );
}
