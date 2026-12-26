import { useNavigate } from 'react-router-dom';
import { PERSONAL_SETTINGS } from '@orbit/shared';
import { runnerBetaHeldTitle } from '../lib/runnerCopy';
import { Button } from './ui/Button';
import { useLocale } from '../lib/locale';

/**
 * In the Update card's place on a runner the account's Beta updates holds back from a newer beta (`betaHeld`, docs/runner-beta-
 * updates-design.md, board part-2 ② and ③), self-managed or Orbit Cloud alike: the beta it is held from, and a button that opens
 * Settings › General at the Beta updates row. No Update Now: the hold is the account's choice, not something to override here.
 */
export function BetaHeldCard({ latest }: { latest: string }) {
  const { t } = useLocale();
  const navigate = useNavigate();
  const row = PERSONAL_SETTINGS.acceptBetaUpdates;
  const title = runnerBetaHeldTitle(latest, t);
  return (
    <section className="rd-update-card warn" aria-label={title} data-phase="betaHeld" data-testid="beta-held-card">
      <div className="rd-update-title">{title}</div>
      <div className="rd-update-actions">
        <Button onClick={() => navigate(row.path, { state: { settingsAnchor: row.anchor } })}>{t('settings.runnerBetaHeldAction')}</Button>
      </div>
    </section>
  );
}
