import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ORBIT_MODEL_PRICES,
  ORBIT_MODELS,
  ORBIT_MODELS_MAX_MONTHLY_LIMIT,
  type OrbitModelsBillingView,
  type OrbitModelsCurrency,
} from '@orbit/shared';
import { api } from '../../api';
import { SettingsCard, SettingsRow, SettingsSection } from '../../components/settings';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import { Switch } from '../../components/ui/Switch';
import { renderSegments, useLocale } from '../../lib/locale';
import { billingDay, moneyText } from './billing';
import './OrbitModelsBilling.css';

const PLAN_KEY = { FREE: 'settings.billingPlanFree', PRO: 'settings.billingPlanPro', TEAM: 'settings.billingPlanTeam' } as const;
const ORBIT_MODELS_KEY = ['account', 'orbit-models'] as const;

export interface OrbitModelsSettingsInput {
  paying: boolean;
  monthlyLimit: number | null;
  continueOnQuota: boolean;
}

/** Reads `GET /account/orbit-models`. Only call with `enabled: true` for an owner on a server with Orbit models enabled. */
export function useOrbitModelsBilling(enabled: boolean) {
  return useQuery({
    queryKey: ORBIT_MODELS_KEY,
    queryFn: () => api<OrbitModelsBillingView>('/account/orbit-models'),
    enabled,
    refetchInterval: 60_000,
  });
}

/** Writes `PUT /account/orbit-models` and refreshes both Orbit models and Billing queries. */
export function useSetOrbitModels() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: OrbitModelsSettingsInput) =>
      api<OrbitModelsBillingView>('/account/orbit-models', { method: 'PUT', body }),
    onSuccess: (updated) => {
      queryClient.setQueryData(ORBIT_MODELS_KEY, updated);
      void queryClient.invalidateQueries({ queryKey: ['account', 'billing'] });
    },
  });
}

const currencySymbol = (currency: OrbitModelsCurrency): string => (currency === 'CNY' ? '¥' : '$');

const formatPrice = (micros: number, currency: OrbitModelsCurrency): string => {
  const value = micros / 1_000_000;
  const fixed = value >= 0.01 ? value.toFixed(2) : value.toFixed(3);
  return `${currencySymbol(currency)}${fixed}`;
};

export function isMonthlyLimitReached(orbit: OrbitModelsBillingView | undefined): boolean {
  return Boolean(orbit && orbit.paying && orbit.monthlyLimit !== null && orbit.used >= orbit.monthlyLimit);
}

/** Warning banner shown at the top of Billing when Orbit models hit the monthly limit. */
export function OrbitModelsLimitNotice({
  orbit,
  onChangeLimit,
}: {
  orbit: OrbitModelsBillingView;
  onChangeLimit: () => void;
}) {
  const { t, resolved: locale } = useLocale();
  if (!isMonthlyLimitReached(orbit) || !orbit.currency || orbit.monthlyLimit === null) return null;
  const limitText = moneyText(orbit.monthlyLimit, orbit.currency, locale);
  const dateText = orbit.periodEndsAt ? billingDay(orbit.periodEndsAt, locale) : '';
  return (
    <Alert
      className="billing-alert"
      type="warning"
      title={t('settings.billingOrbitModelsLimitReached', { limit: limitText })}
      description={dateText ? t('settings.billingOrbitModelsLimitReachedBody', { date: dateText }) : undefined}
      action={
        <Button variant="primary" size="small" onClick={onChangeLimit}>
          {t('settings.billingOrbitModelsChangeLimit')}
        </Button>
      }
    />
  );
}

/** Split bar and legend dots under the balance figure showing money kept for renewal vs spendable balance. */
export function OrbitModelsBalanceLegend({ orbit, currency }: { orbit: OrbitModelsBillingView; currency: OrbitModelsCurrency }) {
  const { t, resolved: locale } = useLocale();
  const kept = orbit.keptForRenewal ?? 0;
  const spendable = Math.max(0, orbit.spendable ?? 0);
  if (kept <= 0 || !orbit.renewalPlan || !orbit.renewalEndsAt) return null;
  const total = kept + spendable;
  const keptPct = total > 0 ? (kept / total) * 100 : 100;
  return (
    <>
      <div className="orbit-models-renewal-bar" aria-hidden>
        <span className="orbit-models-renewal-kept" style={{ width: `${keptPct}%` }} />
        <span className="orbit-models-renewal-spendable" style={{ width: `${100 - keptPct}%` }} />
      </div>
      <div className="billing-legend">
        <span className="k-kept">
          {t('settings.billingKeptForRenewal', {
            amount: moneyText(kept, currency, locale),
            plan: t(PLAN_KEY[orbit.renewalPlan]),
            date: billingDay(orbit.renewalEndsAt, locale),
          })}
        </span>
        <span className="k-included">
          {t('settings.billingForExtraAndModels', { amount: moneyText(spendable, currency, locale) })}
        </span>
      </div>
    </>
  );
}

/** Renewal info row on the Balance card when renewal money is kept. No switch, because turning it off isn't supported yet. */
export function OrbitModelsRenewalRow({ orbit }: { orbit: OrbitModelsBillingView }) {
  const { t } = useLocale();
  if ((orbit.keptForRenewal ?? 0) <= 0) return null;
  return (
    <SettingsRow
      title={t('settings.billingRenewalSwitch')}
      description={t('settings.billingRenewalSwitchDesc')}
    />
  );
}

/** The Orbit models section on Settings → Billing (docs/mocks/orbit-models/02-billing.html). */
export function OrbitModelsSection({
  orbit,
  onOpenDialog,
  hasModelHistory = false,
  historyAnchor = '#billing-history',
}: {
  orbit: OrbitModelsBillingView;
  onOpenDialog: (mode: 'turn-on' | 'change-limit') => void;
  hasModelHistory?: boolean;
  historyAnchor?: string;
}) {
  const { t, segments, resolved: locale } = useLocale();
  const save = useSetOrbitModels();
  const [saveError, setSaveError] = useState<string | null>(null);
  const hasBalance = orbit.currency !== null;
  const currency = orbit.currency ?? orbit.freeCredit?.currency ?? 'USD';
  const freeCredit = orbit.freeCredit ?? null;
  const freeCreditEnded = Boolean(freeCredit && new Date(freeCredit.endsAt).getTime() <= Date.now());
  const freeCreditUsedUp = Boolean(freeCredit && freeCredit.used >= freeCredit.amount);
  const freeCreditActive = Boolean(freeCredit && !freeCreditEnded && !freeCreditUsedUp);
  const payingWithLimit = orbit.paying && orbit.monthlyLimit !== null && orbit.currency !== null;
  const showFreeUse = !orbit.paying && freeCredit !== null;
  const showPriorPaidUse = !payingWithLimit && !showFreeUse && orbit.used > 0 && orbit.currency !== null;
  const limitReached = isMonthlyLimitReached(orbit);
  const model = ORBIT_MODELS[0];
  const price = ORBIT_MODEL_PRICES[currency]?.[model.value];
  const sessions = orbit.sessions ?? 0;

  const periodAction = showFreeUse
    ? freeCreditEnded
      ? t('settings.billingOrbitModelsFreeEnded', { date: billingDay(freeCredit.endsAt, locale) })
      : freeCreditUsedUp
        ? t('settings.billingOrbitModelsFreeFinished')
        : t('settings.billingOrbitModelsFreeEnds', { date: billingDay(freeCredit.endsAt, locale) })
    : orbit.periodStartsAt && orbit.periodEndsAt
      ? t('settings.billingPeriod', {
          from: billingDay(orbit.periodStartsAt, locale),
          to: billingDay(orbit.periodEndsAt, locale),
        })
      : undefined;

  const strong = { 0: (children: ReactNode) => <b>{children}</b> };
  const pct = (used: number, max: number) => (max > 0 ? Math.min(100, Math.max(0, (used / max) * 100)) : 0);

  const runSave = (input: OrbitModelsSettingsInput) => {
    setSaveError(null);
    save.mutate(input, {
      onError: (err) => setSaveError(err instanceof Error ? err.message : String(err)),
    });
  };

  const handlePayToggle = (next: boolean) => {
    if (!hasBalance) return;
    if (next) {
      setSaveError(null);
      onOpenDialog('turn-on');
      return;
    }
    runSave({ paying: false, monthlyLimit: orbit.monthlyLimit, continueOnQuota: orbit.continueOnQuota });
  };

  const handleContinueToggle = (next: boolean) => {
    if (!hasBalance) return;
    runSave({ paying: orbit.paying, monthlyLimit: orbit.monthlyLimit, continueOnQuota: next });
  };

  const payDesc = orbit.paying
    ? t('settings.billingOrbitModelsPayOn')
    : freeCredit
      ? t('settings.billingOrbitModelsPayOffFree')
      : !hasBalance
        ? t('settings.billingOrbitModelsPayNoBalance')
        : t('settings.billingOrbitModelsPayOff');

  const continueDesc = !orbit.continueOnQuota
    ? t('settings.billingOrbitModelsContinueOff')
    : orbit.paying
      ? t('settings.billingOrbitModelsContinueOn')
      : freeCreditActive
        ? t('settings.billingOrbitModelsContinueOnFree')
        : t('settings.billingOrbitModelsContinueOnInactive');

  return (
    <SettingsSection
      title={t('settings.billingOrbitModels')}
      action={periodAction ? <span className="billing-period">{periodAction}</span> : undefined}
    >
      <SettingsCard>
        <div className="billing-block">
          {payingWithLimit ? (
            <>
              <div className="billing-used">
                {renderSegments(
                  segments('settings.billingOrbitModelsUsed', {
                    used: moneyText(orbit.used, orbit.currency!, locale),
                    limit: moneyText(orbit.monthlyLimit!, orbit.currency!, locale),
                  }),
                  strong,
                )}
              </div>
              <div className="billing-bar" aria-hidden>
                <span
                  className="orbit-models-bar-fill"
                  data-full={limitReached || undefined}
                  style={{ width: `${pct(orbit.used, orbit.monthlyLimit!)}%` }}
                />
              </div>
            </>
          ) : showFreeUse ? (
            <>
              <div className="billing-used">
                {renderSegments(
                  segments('settings.billingOrbitModelsFreeUsed', {
                    used: moneyText(freeCredit.used, freeCredit.currency, locale),
                    limit: moneyText(freeCredit.amount, freeCredit.currency, locale),
                  }),
                  strong,
                )}
              </div>
              <div className="billing-bar" aria-hidden>
                <span
                  className="orbit-models-bar-fill"
                  data-full={freeCreditUsedUp || freeCreditEnded || undefined}
                  style={{ width: `${pct(freeCredit.used, freeCredit.amount)}%` }}
                />
              </div>
            </>
          ) : showPriorPaidUse ? (
            <div className="billing-used">
              {renderSegments(
                segments('settings.billingOrbitModelsUsedOff', {
                  used: moneyText(orbit.used, orbit.currency!, locale),
                }),
                strong,
              )}
            </div>
          ) : (
            <div className="billing-used">{t('settings.billingOrbitModelsNotUsed')}</div>
          )}
          {saveError && (
            <p className="orbit-models-dialog-error" role="alert" style={{ marginTop: 10 }}>
              {saveError}
            </p>
          )}
        </div>

        <SettingsRow
          title={t('settings.billingOrbitModelsPay')}
          description={payDesc}
          control={
            <Switch
              checked={orbit.paying}
              disabled={!hasBalance || save.isPending}
              loading={save.isPending}
              aria-label={t('settings.billingOrbitModelsPay')}
              onCheckedChange={handlePayToggle}
            />
          }
        />

        {payingWithLimit && (
          <SettingsRow
            title={t('settings.billingOrbitModelsLimit')}
            description={t('settings.billingOrbitModelsLimitDesc', {
              limit: moneyText(orbit.monthlyLimit!, orbit.currency!, locale),
            })}
            control={
              <Button size="small" onClick={() => onOpenDialog('change-limit')}>
                {t('settings.billingOrbitModelsChange')}
              </Button>
            }
          />
        )}

        <SettingsRow
          title={t('settings.billingOrbitModelsContinue')}
          description={continueDesc}
          control={
            <Switch
              checked={orbit.continueOnQuota}
              disabled={!hasBalance || save.isPending}
              aria-label={t('settings.billingOrbitModelsContinue')}
              onCheckedChange={handleContinueToggle}
            />
          }
        />

        <SettingsRow
          title={model.label}
          description={[
            price && t('settings.billingOrbitModelsPrice', {
              input: formatPrice(price.input, currency),
              cached: formatPrice(price.cachedInput, currency),
              output: formatPrice(price.output, currency),
            }),
            sessions > 0 && t('settings.billingEntrySessions', { count: sessions }),
          ].filter(Boolean).join(' · ') || undefined}
          control={
            hasModelHistory ? (
              <a href={historyAnchor}>{t('settings.billingSeeUsage')}</a>
            ) : undefined
          }
        />
      </SettingsCard>
    </SettingsSection>
  );
}

/**
 * Dialog to turn on paying from an existing balance or change the monthly limit
 * (docs/mocks/orbit-models/02-billing.html part 3: "Turn on, with a balance already there").
 * Shared by Settings → Billing and the conversation stop cards.
 */
export function OrbitModelsLimitDialog({
  open,
  mode,
  orbit,
  onClose,
}: {
  open: boolean;
  mode: 'turn-on' | 'change-limit';
  orbit: OrbitModelsBillingView;
  onClose: () => void;
}) {
  const { t, resolved: locale } = useLocale();
  const save = useSetOrbitModels();
  const currency: OrbitModelsCurrency = orbit.currency ?? 'USD';
  const max = ORBIT_MODELS_MAX_MONTHLY_LIMIT[currency];
  const initialLimit = orbit.monthlyLimit ?? Math.min(max, currency === 'CNY' ? 100 : 20);
  const [raw, setRaw] = useState(() => String(initialLimit));
  const [error, setError] = useState<string | null>(null);

  const kept = orbit.keptForRenewal ?? 0;
  const spendable = Math.max(0, orbit.spendable ?? 0);

  const handleSubmit = () => {
    const parsed = Number(raw.trim());
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setError(t('settings.billingOrbitModelsLimitRequired'));
      return;
    }
    const rounded = Math.round(parsed * 100) / 100;
    if (rounded > max) {
      setError(t('settings.billingOrbitModelsLimitTooHigh', { max: moneyText(max, currency, locale, true) }));
      return;
    }
    setError(null);
    save.mutate(
      { paying: true, monthlyLimit: rounded, continueOnQuota: orbit.continueOnQuota },
      {
        onSuccess: () => onClose(),
        onError: (err) => setError(err instanceof Error ? err.message : String(err)),
      },
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      width={440}
      title={t(mode === 'turn-on' ? 'settings.billingOrbitModelsDialogTurnOnTitle' : 'settings.billingOrbitModelsDialogLimitTitle')}
      footer={
        <div className="orbit-models-dialog-footer">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={save.isPending} onClick={handleSubmit}>
            {t(mode === 'turn-on' ? 'settings.billingOrbitModelsDialogTurnOn' : 'settings.billingOrbitModelsDialogSave')}
          </Button>
        </div>
      }
    >
      <div className="orbit-models-dialog-body">
        <label className="orbit-models-dialog-label">
          <span>{t('settings.billingOrbitModelsLimit')}</span>
          <Input
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0.01"
            max={max}
            prefix={currencySymbol(currency)}
            value={raw}
            onChange={(e) => {
              setRaw(e.target.value);
              if (error) setError(null);
            }}
            invalid={error !== null}
            aria-label={t('settings.billingOrbitModelsLimit')}
          />
        </label>
        {error && <p className="orbit-models-dialog-error" role="alert">{error}</p>}
        <p className="orbit-models-dialog-note">
          {kept > 0 && orbit.renewalPlan && orbit.renewalEndsAt
            ? t('settings.billingOrbitModelsDialogSpendableKept', {
                spendable: moneyText(spendable, currency, locale),
                kept: moneyText(kept, currency, locale),
                plan: t(PLAN_KEY[orbit.renewalPlan]),
                date: billingDay(orbit.renewalEndsAt, locale),
              })
            : t('settings.billingOrbitModelsDialogSpendable', {
                spendable: moneyText(spendable, currency, locale),
              })}
        </p>
        <p className="orbit-models-dialog-note">{t('settings.billingOrbitModelsDialogConsent')}</p>
      </div>
    </Dialog>
  );
}
