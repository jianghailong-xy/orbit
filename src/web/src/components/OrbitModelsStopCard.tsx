import { WarningFilled } from '@ant-design/icons';
import { ORBIT_MODELS_CREDIT_DAYS, type OrbitModelsStopCode } from '@orbit/shared';
import { useLocale } from '../lib/locale';

const COPY = {
  ORBIT_MODELS_CREDIT_USED_UP: ['sessions.orbitStopFinishedTitle', 'sessions.orbitStopFinishedBody'],
  ORBIT_MODELS_CREDIT_ENDED: ['sessions.orbitStopEndedTitle', 'sessions.orbitStopEndedBody'],
  ORBIT_MODELS_CREDIT_NONE: ['sessions.orbitStopNoneTitle', 'sessions.orbitStopNoneBody'],
  ORBIT_MODELS_CREDIT_HELD: ['sessions.orbitStopHeldTitle', 'sessions.orbitStopHeldBody'],
  ORBIT_MODELS_FREE_DAILY_LIMIT: ['sessions.orbitStopDailyTitle', 'sessions.orbitStopDailyBody'],
  ORBIT_MODELS_BALANCE_EMPTY: ['sessions.orbitStopBalanceTitle', 'sessions.orbitStopBalanceBody'],
  ORBIT_MODELS_MONTHLY_LIMIT: ['sessions.orbitStopLimitTitle', 'sessions.orbitStopLimitBody'],
} as const satisfies Record<OrbitModelsStopCode, readonly [string, string]>;

/**
 * Why Orbit's own models stopped the agent (docs/mocks/orbit-models/01-first-message, "The free use is finished"). Paying
 * is not built, so the one way on it offers is a model of the person's own.
 */
export function OrbitModelsStopCard({
  code,
  live,
  seq,
  onConnect,
}: {
  code: OrbitModelsStopCode;
  /** The conversation still stands where it stopped. Once it has moved on, the card is history. */
  live: boolean;
  seq?: number;
  onConnect?: () => void;
}) {
  const { t } = useLocale();
  const [title, body] = COPY[code];
  return (
    <div className="chat-quota" data-seq={seq} data-needs-you={live} data-orbit-stop={code}>
      <div className="chat-quota-head">
        <WarningFilled className="chat-quota-icon" />
        <div className="chat-quota-title">{t(title)}</div>
      </div>
      <p className="chat-quota-msg">
        {body === 'sessions.orbitStopEndedBody' ? t(body, { days: String(ORBIT_MODELS_CREDIT_DAYS) }) : t(body)}
      </p>
      {live && onConnect && (
        <div className="chat-quota-actions">
          <button type="button" className="chat-quota-retry" onClick={onConnect}>
            {t('sessions.freeTrialConnect')}
          </button>
        </div>
      )}
    </div>
  );
}
