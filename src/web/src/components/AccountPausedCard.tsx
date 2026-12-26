import { ExclamationCircleFilled } from '@ant-design/icons';
import { englishTranslator, useLocale, type Translator } from '../lib/locale';
import { AccountPauseActions } from './AccountPause';
import { Button } from './ui/Button';

/** Where the paused account's own Resume goes: the runner account's pause endpoint (AccountPauseActions). */
export interface AccountPausedResume {
  name: string;
  until: string | null;
  endpoint: string;
}

/** What the card says under its title. Names the account where the session runs on one of its runner's. */
export function accountPausedText(account: string | null, t: Translator['t'] = englishTranslator.t): string {
  return account ? t('projects.runnerAccountPausedText', { account }) : t('projects.runnerAccountPausedTextUnnamed');
}

/**
 * A queued session held by its paused account (`holdReason` ACCOUNT_PAUSED), in place of the queued note, which would
 * read as an ordinary wait: it says the account was paused — not a ban, and not a full runner — and offers the ways out,
 * a switch to each of the runner's other accounts that can take it now and Resume for the paused one. Where neither is
 * on offer (an account pool, a runner that can't carry the conversation across), its settings.
 */
export function AccountPausedCard({ account, others, onSwitch, switching, resume, onOpenSettings }: {
  account: string | null;
  /** The runner's other accounts of the session's engine that can take it now: signed in, not paused. */
  others: { id: string; label: string }[];
  /** Absent where the runner can't move the session to another account. */
  onSwitch?: (id: string) => void;
  /** The account a switch is on its way to. */
  switching?: string;
  resume: AccountPausedResume | null;
  onOpenSettings?: () => void;
}) {
  const { t } = useLocale();
  const switches = onSwitch ? others : [];
  return (
    <div className="chat-note chat-slot-wait chat-disk-low chat-account-paused" data-account-paused="">
      <ExclamationCircleFilled className="chat-disk-low-icon" aria-hidden="true" />
      <div className="chat-disk-low-text">
        <span>{t('sessions.displayAccountPaused')}</span>
        <span>{accountPausedText(account, t)}</span>
      </div>
      <div className="queued-start-anyway chat-account-paused-actions">
        {switches.map((other) => (
          <Button
            key={other.id}
            size="small"
            variant="primary"
            loading={switching === other.id}
            disabled={!!switching}
            onClick={() => onSwitch!(other.id)}
          >
            {t('sessions.composerSwitchTo', { account: other.label })}
          </Button>
        ))}
        {resume ? (
          <AccountPauseActions name={resume.name} until={resume.until} endpoint={resume.endpoint}>
            {({ pending, resume: resumeNow }) => (
              <Button size="small" loading={pending} disabled={!!switching} onClick={resumeNow}>
                {t('projects.runnerAccountResume')}
              </Button>
            )}
          </AccountPauseActions>
        ) : null}
        {switches.length === 0 && !resume && onOpenSettings ? (
          <Button size="small" onClick={onOpenSettings}>
            {t('projects.runnerAccountSettings')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
