import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isTieredSettingKey, type GuideActionCard, type GuideCard } from '@orbit/shared';
import { api } from '../../api';
import { copyText } from '../../lib/clipboard';
import { approveGuideAction, dismissGuideAction, helpAskQuery } from '../../lib/help/helpAsk';
import { meQuery, type Me } from '../../lib/queries';
import { settingPlace, settingPlaceTitle, settingValueLabel } from '../../lib/settingsChange';
import { useLocale, type Translator } from '../../lib/locale';
import { useToast } from '../../lib/toast';
import { AppLink } from '../AppLink';

// The guide's action cards in its panel (docs/mocks/guide-in-ask board 02 ①; docs/guide-in-ask-design.md §4.3): one
// proposed action under the answer that proposed it. Every word but the reason is the server's. Nothing is changed
// or sent until Approve (or Re-send) is pressed, and that press is the signed-in owner's own.

const clock = (iso: string | null, locale: string) => (iso ? new Date(iso).toLocaleTimeString(locale, { hour: locale === 'en' ? 'numeric' : '2-digit', minute: '2-digit' }) : '');

/** A setting's value as Settings shows it, for a key this client knows; the raw value otherwise. */
function valueLabel(key: string, value: unknown, t: Translator['t']): string {
  return isTieredSettingKey(key) ? settingValueLabel(key, value, t) : String(value);
}

/** A command to copy and run by hand. Copying is all this card does. */
export function GuideCommandCard({ card }: { card: Extract<GuideCard, { kind: 'copy-command' }> }) {
  const { t } = useLocale();
  const [copied, setCopied] = useState(false);
  const copy = async () => setCopied(await copyText(card.command));
  return (
    <div className="guide-card" data-guide-card="copy-command">
      <div className="guide-card-head">{card.title}</div>
      <pre className="guide-command">{card.command}</pre>
      <div className="guide-card-note">{card.note}</div>
      <div className="guide-card-foot">
        <button type="button" className="guide-card-primary" onClick={() => void copy()}>{t(copied ? 'common.guideCopied' : 'common.guideCopyCommand')}</button>
      </div>
    </div>
  );
}

/**
 * A card that waits for the owner, or had their decision: a setting to change, or a failed session's last message to
 * send again. Approve carries it out; Dismiss declines it. An approved setting can be undone, which is the owner's
 * own save of the value the card replaced.
 */
export function GuideActionView({ askId, action }: { askId: string; action: GuideActionCard }) {
  const { t, resolved } = useLocale();
  const qc = useQueryClient();
  const toast = useToast();
  const [pressing, setPressing] = useState(false);
  const [undone, setUndone] = useState(false);
  const key = helpAskQuery(askId).queryKey;
  const press = async (work: () => Promise<unknown>, failed: string) => {
    if (pressing) return;
    setPressing(true);
    try {
      await work();
    } catch (error) {
      toast.error((error as Error).message || failed);
      // A card that was decided elsewhere, or went stale, reads so once the Ask is read again.
      await qc.invalidateQueries({ queryKey: key });
    } finally {
      setPressing(false);
    }
  };
  const approve = () =>
    press(async () => {
      qc.setQueryData(key, await approveGuideAction(askId, action.id));
      if (action.setting) await qc.invalidateQueries({ queryKey: meQuery().queryKey });
    }, t('common.guideApproveError'));
  const dismiss = () =>
    press(async () => qc.setQueryData(key, await dismissGuideAction(askId, action.id)), t('common.guideDismissError'));
  const undo = (setting: NonNullable<GuideActionCard['setting']>) =>
    press(async () => {
      qc.setQueryData(meQuery().queryKey, await api<Me>('/users/me/preferences', { method: 'PATCH', body: { [setting.key]: setting.from } }));
      setUndone(true);
    }, t('sessions.approvalSettingsSaveFailed'));

  const { setting, resend } = action;
  const place = setting ? settingPlace(setting.key) : null;
  const settingTitle = setting?.key === 'modelRouting' && setting.title === 'Model routing'
    ? t('settings.pageModelRouting')
    : place ? settingPlaceTitle(place, t) : setting?.title;
  if (action.state === 'approved') {
    return (
      <div className="guide-card" data-guide-action={action.kind} data-guide-action-state="approved">
        <div className="guide-card-head">{t(setting ? 'common.guideChanged' : 'common.guideSentAgain')}</div>
        {setting && <div className="guide-card-title">{settingTitle} <span className="guide-card-value">{valueLabel(setting.key, setting.to, t)}</span></div>}
        {resend && <div className="guide-card-title">{resend.sessionTitle}</div>}
        <div className="guide-card-note">
          {t('sessions.approvalRecordApproved', { time: clock(action.decidedAt, resolved) })}
          {setting && (
            <>
              {' · '}
              {undone ? t('sessions.approvalSettingsUndone') : (
                <button type="button" className="guide-card-link" disabled={pressing} onClick={() => void undo(setting)}>{t('common.undo')}</button>
              )}
              {place && <>{' · '}<AppLink className="guide-card-link" to={place.path}>{t('sessions.approvalSettingsOpen')}</AppLink></>}
            </>
          )}
        </div>
      </div>
    );
  }
  const pending = action.state === 'pending';
  return (
    <div className="guide-card" data-guide-action={action.kind} data-guide-action-state={action.state}>
      <div className="guide-card-head">
        <span>{t(setting ? 'common.guideChangeSetting' : 'common.guideResendLast')}</span>
        <span className="guide-card-tag">{t('common.guideProposed')}</span>
      </div>
      {setting && (
        <div className="guide-card-title">
          {settingTitle}{' '}
          <span className="guide-card-value">{valueLabel(setting.key, setting.from, t)} → {valueLabel(setting.key, setting.to, t)}</span>
        </div>
      )}
      {resend && (
        <>
          <div className="guide-card-title">{resend.sessionTitle}</div>
          <div className="guide-card-note guide-card-quote">{resend.text}</div>
        </>
      )}
      {action.reason && <div className="guide-card-note">{t('common.guideReason', { reason: action.reason })}</div>}
      {pending ? (
        <div className="guide-card-foot">
          <button type="button" className="guide-card-text" disabled={pressing} onClick={() => void dismiss()}>{t('common.dismiss')}</button>
          <button type="button" className="guide-card-primary" disabled={pressing} onClick={() => void approve()}>
            {resend ? t('common.guideResend') : t('sessions.approvalApprove')}
          </button>
        </div>
      ) : (
        <div className="guide-card-note">
          {action.state === 'dismissed'
            ? t('common.guideDismissed')
            : setting ? t('common.guideSettingStale') : t('common.guideResendStale')}
        </div>
      )}
    </div>
  );
}
