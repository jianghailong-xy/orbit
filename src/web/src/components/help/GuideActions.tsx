import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isTieredSettingKey, type GuideActionCard, type GuideCard } from '@orbit/shared';
import { api } from '../../api';
import { copyText } from '../../lib/clipboard';
import { approveGuideAction, dismissGuideAction, helpAskQuery } from '../../lib/help/helpAsk';
import { meQuery, type Me } from '../../lib/queries';
import { settingPlace, settingValueLabel } from '../../lib/settingsChange';
import { useToast } from '../../lib/toast';
import { AppLink } from '../AppLink';

// The guide's action cards in its panel (docs/mocks/guide-in-ask board 02 ①; docs/guide-in-ask-design.md §4.3): one
// proposed action under the answer that proposed it. Every word but the reason is the server's. Nothing is changed
// or sent until Approve (or Re-send) is pressed, and that press is the signed-in owner's own.

const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');

/** A setting's value as Settings shows it, for a key this client knows; the raw value otherwise. */
function valueLabel(key: string, value: unknown): string {
  return isTieredSettingKey(key) ? settingValueLabel(key, value) : String(value);
}

/** A command to copy and run by hand. Copying is all this card does. */
export function GuideCommandCard({ card }: { card: Extract<GuideCard, { kind: 'copy-command' }> }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => setCopied(await copyText(card.command));
  return (
    <div className="guide-card" data-guide-card="copy-command">
      <div className="guide-card-head">{card.title}</div>
      <pre className="guide-command">{card.command}</pre>
      <div className="guide-card-note">{card.note}</div>
      <div className="guide-card-foot">
        <button type="button" className="guide-card-primary" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy command'}</button>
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
    }, 'The card could not be approved.');
  const dismiss = () =>
    press(async () => qc.setQueryData(key, await dismissGuideAction(askId, action.id)), 'The card could not be dismissed.');
  const undo = (setting: NonNullable<GuideActionCard['setting']>) =>
    press(async () => {
      qc.setQueryData(meQuery().queryKey, await api<Me>('/users/me/preferences', { method: 'PATCH', body: { [setting.key]: setting.from } }));
      setUndone(true);
    }, "Couldn't save the setting");

  const { setting, resend } = action;
  if (action.state === 'approved') {
    const place = setting ? settingPlace(setting.key) : null;
    return (
      <div className="guide-card" data-guide-action={action.kind} data-guide-action-state="approved">
        <div className="guide-card-head">{setting ? '✓ Changed' : '✓ Sent again'}</div>
        {setting && <div className="guide-card-title">{setting.title} <span className="guide-card-value">{valueLabel(setting.key, setting.to)}</span></div>}
        {resend && <div className="guide-card-title">{resend.sessionTitle}</div>}
        <div className="guide-card-note">
          Approved by you · {clock(action.decidedAt)}
          {setting && (
            <>
              {' · '}
              {undone ? 'Undone' : (
                <button type="button" className="guide-card-link" disabled={pressing} onClick={() => void undo(setting)}>Undo</button>
              )}
              {place && <>{' · '}<AppLink className="guide-card-link" to={place.path}>Open in Settings</AppLink></>}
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
        <span>{action.title}</span>
        <span className="guide-card-tag">Proposed by the assistant</span>
      </div>
      {setting && (
        <div className="guide-card-title">
          {setting.title}{' '}
          <span className="guide-card-value">{valueLabel(setting.key, setting.from)} → {valueLabel(setting.key, setting.to)}</span>
        </div>
      )}
      {resend && (
        <>
          <div className="guide-card-title">{resend.sessionTitle}</div>
          <div className="guide-card-note guide-card-quote">{resend.text}</div>
        </>
      )}
      {action.reason && <div className="guide-card-note">The assistant's reason: {action.reason}</div>}
      {pending ? (
        <div className="guide-card-foot">
          <button type="button" className="guide-card-text" disabled={pressing} onClick={() => void dismiss()}>Dismiss</button>
          <button type="button" className="guide-card-primary" disabled={pressing} onClick={() => void approve()}>
            {resend ? 'Re-send' : 'Approve'}
          </button>
        </div>
      ) : (
        <div className="guide-card-note">
          {action.state === 'dismissed'
            ? 'Dismissed. Nothing was changed.'
            : setting ? 'This setting changed since it was proposed. Nothing was changed.' : 'This card no longer applies. Nothing was sent.'}
        </div>
      )}
    </div>
  );
}
