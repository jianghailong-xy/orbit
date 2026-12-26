import { AlignLeftOutlined, CloseOutlined } from '@ant-design/icons';
import type { UiLanguage } from '@orbit/shared';
import { useLocale } from '../lib/locale';
import { dateLocales } from '../lib/timeWords';
import { Tooltip } from './ui/Tooltip';

/** When the recap was written: "5:38 PM" today, "Wed, Aug 6, 5:38 PM" beyond it, because a bare
 *  clock time on another day misleads. Null for a recap with no stamp (an older control plane). */
export function recapWhen(recapAt?: string | null, now: Date = new Date(), language: UiLanguage = 'en'): string | null {
  const at = recapAt ? new Date(recapAt) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  const locales = dateLocales(language);
  const time = at.toLocaleTimeString(locales, { hour: 'numeric', minute: '2-digit' });
  if (at.toDateString() === now.toDateString()) return time;
  const day = at.toLocaleDateString(locales, { weekday: 'short', month: 'short', day: 'numeric' });
  return language === 'en' ? `${day}, ${time}` : `${day} ${time}`;
}

/** What a recap this device hid is remembered by (the owner, 2026-11-01,
 *  docs/mocks/session-recap-display/06-hide): when it was written, so the next one the server writes
 *  shows again — or its words, for a recap that came with no time (an older control plane). */
export const recapHideKey = (recapAt: string | null | undefined, text: string): string =>
  recapAt || `text:${text}`;

/** Where this device keeps the recap it hid in a conversation: one entry per session. */
const recapHiddenStorageKey = (sessionId: string): string => `orbit.recap.hidden.${sessionId}`;

/** The recap this device hid in the conversation (`recapHideKey`), or null. */
export function readHiddenRecap(sessionId: string): string | null {
  try {
    return localStorage.getItem(recapHiddenStorageKey(sessionId));
  } catch {
    return null;
  }
}

export function rememberHiddenRecap(sessionId: string, key: string): void {
  try {
    localStorage.setItem(recapHiddenStorageKey(sessionId), key);
  } catch {
    /* the memory is a convenience; losing it only brings the recap back */
  }
}

/**
 * The conversation's last row while it is at rest (the owner, 2026-10-22,
 * docs/mocks/session-recap-display/04-decided): the recap its list row reads in one line, here in
 * full, with when it was written. Where it is drawn and when it steps aside is the conversation's
 * business (WorkspaceView); this is the card.
 *
 * Drawn as a footnote, not a panel (the owner, 2026-10-27, 05-quiet A): one paragraph in the list
 * line's own size and colour — the head runs into the recap. One × at the end of the last line
 * (07-last-line B) hides this recap in this conversation on this device (06-hide; the conversation
 * remembers that). It had a ⋯ menu with Refresh too; the owner, 2026-11-16: no menu, no refresh,
 * just the ×. The × shows under the pointer and on keyboard focus (always, on a screen with no hover).
 *
 * The native clients say the same words by the same catalog keys (OrbitKit `RecapCard`, Android's
 * `RecapCard`); OrbitKit's copy-parity test holds them to this file.
 */
export function SessionRecapCard({
  text,
  recapAt,
  onHide,
}: {
  text: string;
  recapAt?: string | null;
  onHide: () => void;
}) {
  const { t, resolved } = useLocale();
  const when = recapWhen(recapAt, undefined, resolved);
  return (
    <div className="chat-recap">
      <p className="chat-recap-line">
        <span className="chat-recap-head">
          <AlignLeftOutlined aria-hidden="true" />
          <span className="chat-recap-word">{t('sessions.listRecap')}</span>
          {when && <span className="chat-recap-when">· {when}</span>}
        </span>
        <span className="chat-recap-text">{text}</span>
      </p>
      <span className="chat-recap-actions">
        <Tooltip content={t('sessions.listHideRecap')} align="end">
          <button type="button" className="chat-recap-hide" aria-label={t('sessions.listHideRecap')} onClick={onHide}>
            <CloseOutlined />
          </button>
        </Tooltip>
      </span>
    </div>
  );
}
