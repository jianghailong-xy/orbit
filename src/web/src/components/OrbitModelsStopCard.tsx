import { useState } from 'react';
import { WarningFilled } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { ORBIT_MODELS_CREDIT_DAYS, type OrbitModelsStopCode } from '@orbit/shared';
import { useTeam } from '../lib/accounts';
import { useLocale } from '../lib/locale';
import { meQuery } from '../lib/queries';
import { OrbitModelsLimitDialog, useOrbitModelsBilling } from '../pages/settings/OrbitModelsBilling';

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
 * Why Orbit's own models stopped the agent (docs/mocks/orbit-models/01-first-message, 02-billing).
 * For the monthly limit, an owner can change the limit right here; on the free-use-finished card, an owner with a balance
 * can turn paying on. Adding money waits for real payments, so no add-money dialog is offered.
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
  const team = useTeam();
  const isOwner = !team || team.role === 'OWNER';
  const me = useQuery({ ...meQuery(), retry: false }).data;
  const wantsOrbitBilling =
    live && isOwner && me?.orbitModelsAvailable === true && me?.billingAvailable === true
    && (code === 'ORBIT_MODELS_MONTHLY_LIMIT' || code === 'ORBIT_MODELS_CREDIT_USED_UP');
  const orbit = useOrbitModelsBilling(wantsOrbitBilling).data;
  const [dialogMode, setDialogMode] = useState<'turn-on' | 'change-limit' | null>(null);

  const canChangeLimit = live && code === 'ORBIT_MODELS_MONTHLY_LIMIT' && Boolean(orbit && orbit.currency !== null);
  const canTurnOnPaying = live && code === 'ORBIT_MODELS_CREDIT_USED_UP' && Boolean(orbit && orbit.currency !== null && !orbit.paying);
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
      {live && (canChangeLimit || canTurnOnPaying || onConnect) && (
        <div className="chat-quota-actions">
          {canChangeLimit && (
            <button type="button" className="chat-quota-retry" onClick={() => setDialogMode('change-limit')}>
              {t('sessions.orbitStopChangeLimit')}
            </button>
          )}
          {canTurnOnPaying && (
            <button type="button" className="chat-quota-retry" onClick={() => setDialogMode('turn-on')}>
              {t('sessions.orbitStopTurnOnPaying')}
            </button>
          )}
          {onConnect && (
            <button type="button" className="chat-quota-retry" onClick={onConnect}>
              {t('sessions.freeTrialConnect')}
            </button>
          )}
        </div>
      )}
      {orbit && dialogMode && (
        <OrbitModelsLimitDialog
          key={`${dialogMode}-${orbit.monthlyLimit ?? 'none'}`}
          open
          mode={dialogMode}
          orbit={orbit}
          onClose={() => setDialogMode(null)}
        />
      )}
    </div>
  );
}
