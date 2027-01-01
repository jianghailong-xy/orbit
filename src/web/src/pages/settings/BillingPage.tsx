import { useEffect, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { AccountBillingView, BillingEntryPage, BillingEntryView, BillingMoneyView, OrbitModelsBillingView } from '@orbit/shared';
import { api } from '../../api';
import { AppLink } from '../../components/AppLink';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../../components/settings';
import { Button } from '../../components/ui/Button';
import { Spinner } from '../../components/ui/Spinner';
import { useTeam } from '../../lib/accounts';
import { renderSegments, useLocale } from '../../lib/locale';
import { meQuery } from '../../lib/queries';
import { coreHoursNumber } from '../../lib/sandboxRows';
import { teamMembersQuery } from '../../lib/teamAccount';
import { billingDay, BillingNotice, holdReasonText, moneyText, noBalanceYet, useAccountBilling } from './billing';
import {
  OrbitModelsBalanceLegend,
  OrbitModelsLimitDialog,
  OrbitModelsLimitNotice,
  OrbitModelsRenewalRow,
  OrbitModelsSection,
  useOrbitModelsBilling,
} from './OrbitModelsBilling';
import './Billing.css';

const PLAN_KEY = { FREE: 'settings.billingPlanFree', PRO: 'settings.billingPlanPro', TEAM: 'settings.billingPlanTeam' } as const;

/**
 * Settings → Billing (docs/mocks/account-billing, A1 B1 C1): the account's plan, its balance, the core-hours of its period
 * and what changed the balance. The server sends amounts to a team's owners and to a person in their own account alone, so
 * for everybody else there is no Balance and no History here. There are no payments yet: nothing on it is bought or changed.
 */
export function BillingSettingsPage() {
  const { t } = useLocale();
  const me = useQuery(meQuery()).data;
  const billing = useAccountBilling();
  const view = billing.data;
  // Absent for whoever sees no amounts. Null before the account has a currency, which on Free is a balance of nothing.
  const money = view?.money ?? (view?.money === null && view.plan === 'FREE' ? noBalanceYet() : null);
  const orbitEnabled = me?.orbitModelsAvailable === true && view?.money !== undefined;
  const orbitQuery = useOrbitModelsBilling(orbitEnabled);
  const orbit = orbitEnabled ? orbitQuery.data : undefined;
  const [orbitDialog, setOrbitDialog] = useState<'turn-on' | 'change-limit' | null>(null);
  const [hasModelHistory, setHasModelHistory] = useState(false);
  return (
    <div className="settings-page billing-page">
      <SettingsHeader
        title={t('settings.pageBilling')}
        description={t(me?.orbitModelsAvailable === true ? 'settings.billingDescriptionOrbitModels' : 'settings.billingDescription')}
      />
      {view ? (
        <>
          {orbit && <OrbitModelsLimitNotice orbit={orbit} onChangeLimit={() => setOrbitDialog('change-limit')} />}
          <BillingNotice billing={view} />
          <Plan view={view} />
          {money && <Balance view={view} money={money} orbit={orbit} orbitEnabled={orbitEnabled} />}
          {orbit && <OrbitModelsSection orbit={orbit} onOpenDialog={setOrbitDialog} hasModelHistory={hasModelHistory} />}
          <CoreHours view={view} />
          {money && <History id={orbitEnabled ? 'billing-history' : undefined} onModelEntries={orbitEnabled ? setHasModelHistory : undefined} />}
          {orbit && orbitDialog && (
            <OrbitModelsLimitDialog
              key={`${orbitDialog}-${orbit.monthlyLimit ?? 'none'}`}
              open
              mode={orbitDialog}
              orbit={orbit}
              onClose={() => setOrbitDialog(null)}
            />
          )}
        </>
      ) : billing.isError ? (
        <SettingsCard>
          <SettingsRow
            title={t('settings.billingCouldNotLoad')}
            description={billing.error.message}
            control={<Button onClick={() => void billing.refetch()}>{t('common.feedbackTryAgain')}</Button>}
          />
        </SettingsCard>
      ) : (
        <Spinner aria-busy="true" />
      )}
    </div>
  );
}

function Plan({ view }: { view: AccountBillingView }) {
  const { t, resolved: locale } = useLocale();
  const { plan, seats, nextSeats, money, period } = view;
  const price = money && money.planPrice !== null ? { each: money.planPrice, currency: money.currency } : null;
  const line = () => {
    // The notice above says what a team without a plan waits for.
    if (!plan) return undefined;
    if (plan === 'FREE') return t('settings.billingFreeLine', { hours: coreHoursNumber(period?.includedCoreHours ?? 0, locale) });
    const date = billingDay(period!.endsAt, locale);
    const cost = seats !== null
      ? price
        ? t('settings.billingSeatsPrice', { seats, price: moneyText(price.each, price.currency, locale, true), total: moneyText(price.each * seats, price.currency, locale, true) })
        : t('settings.billingSeats', { seats })
      : price && t('settings.billingPrice', { price: moneyText(price.each, price.currency, locale, true) });
    return [
      cost,
      t(view.renews && period ? 'settings.billingRenewsOn' : 'settings.billingEndsOn', { date }),
      nextSeats !== null && t('settings.billingNextSeats', { seats: nextSeats, date }),
    ].filter(Boolean).join(' ');
  };
  return (
    <SettingsCard>
      <SettingsRow title={<span className="billing-plan">{t(plan ? PLAN_KEY[plan] : 'settings.billingPlanNone')}</span>} description={line()} />
    </SettingsCard>
  );
}

/** The balance less the usage not charged yet, what it pays for, and the cap on that. */
function Balance({
  view,
  money,
  orbit,
  orbitEnabled,
}: {
  view: AccountBillingView;
  money: BillingMoneyView;
  orbit?: OrbitModelsBillingView;
  orbitEnabled: boolean;
}) {
  const { t, resolved: locale } = useLocale();
  const { currency, available, coreHourPrice, spendCap } = money;
  const amount = (value: number) => moneyText(value, currency, locale);
  // A team without a plan has no extra usage: a balance is only kept, and one never used is not worth a word.
  if (coreHourPrice === null && available === 0) return null;
  const hours = coreHourPrice === null ? 0 : Math.floor(Math.max(0, available) / coreHourPrice + 1e-6);
  const hasRenewalKept = Boolean(orbit && (orbit.keptForRenewal ?? 0) > 0 && orbit.renewalPlan && orbit.renewalEndsAt);
  const use = coreHourPrice === null
    ? t(orbitEnabled ? 'settings.billingBalanceUnusedOrbitModels' : 'settings.billingBalanceUnused')
    : hours > 0
      ? orbitEnabled
        ? t(hasRenewalKept ? 'settings.billingBalanceHoursKept' : 'settings.billingBalanceHoursOrbitModels', { hours: coreHoursNumber(hours, locale) })
        : t('settings.billingBalanceHours', { hours: coreHoursNumber(hours, locale) })
      : t(orbitEnabled ? 'settings.billingBalanceNoneOrbitModels' : 'settings.billingBalanceNone');
  return (
    <SettingsSection title={t('settings.billingBalance')}>
      <SettingsCard>
        <div className="billing-block">
          <div className="billing-figure">{amount(available)}</div>
          {/* An account that never had a balance has nothing "left". */}
          {view.money && <div className="billing-legend">{use}</div>}
          {view.plan === 'FREE' && coreHourPrice !== null && (
            <div className="billing-legend">
              {t(orbitEnabled ? 'settings.billingBalanceFreeOrbitModels' : 'settings.billingBalanceFree', { price: amount(coreHourPrice) })}
            </div>
          )}
          {hasRenewalKept && orbit && <OrbitModelsBalanceLegend orbit={orbit} currency={currency} />}
          {/* The notice above says it when it is what the account waits for. */}
          {coreHourPrice !== null && view.limit?.state !== 'EMPTY' && <p className="billing-note">{t('settings.billingRemedyBalance')}</p>}
        </div>
        {orbit && <OrbitModelsRenewalRow orbit={orbit} />}
        {view.money && coreHourPrice !== null && (
          <SettingsRow
            title={t('settings.billingCap')}
            description={[
              spendCap === null ? t('settings.billingCapNone') : t('settings.billingCapAmount', { cap: amount(spendCap), used: amount(money.extraCost) }),
              t('settings.billingCapSetBy'),
            ].join(' ')}
          />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

function CoreHours({ view }: { view: AccountBillingView }) {
  const { t, segments, resolved: locale } = useLocale();
  const team = useTeam();
  const sandboxes = useQuery(meQuery()).data?.sandboxesAvailable === true;
  const { period, usedCoreHours: used, extraCoreHours: extra, unchargedCoreHours: uncharged, money, plan } = view;
  const hours = (value: number) => coreHoursNumber(value, locale);
  if (!period) return team && view.money === undefined ? <OwnersSee /> : null;
  const span = Math.max(used, period.includedCoreHours);
  const strong = { 0: (children: React.ReactNode) => <b>{children}</b> };
  return (
    <SettingsSection
      title={t('settings.billingCoreHours')}
      action={<span className="billing-period">{t('settings.billingPeriod', { from: billingDay(period.startsAt, locale), to: billingDay(period.endsAt, locale) })}</span>}
    >
      <SettingsCard>
        <div className="billing-block">
          <div className="billing-used">
            {renderSegments(extra > 0 || uncharged > 0
              ? segments('settings.billingUsed', { used: hours(used) })
              : segments('settings.billingUsedOf', { used: hours(used), included: hours(period.includedCoreHours) }), strong)}
          </div>
          <div className="billing-bar" aria-hidden>
            <span className="billing-included" style={{ width: `${span > 0 ? ((used - extra - uncharged) / span) * 100 : 0}%` }} />
            {uncharged > 0 && <span className="billing-uncharged" style={{ width: `${(uncharged / span) * 100}%` }} />}
            {extra > 0 && <span className="billing-extra" />}
          </div>
          <div className="billing-legend">
            <span className="k-included">
              {plan === 'TEAM'
                ? t('settings.billingIncludedTeam', { hours: hours(period.includedCoreHours) })
                : t('settings.billingIncluded', { hours: hours(period.includedCoreHours), plan: t(PLAN_KEY[plan ?? 'FREE']) })}
            </span>
            {uncharged > 0 && <span className="k-uncharged">{t('settings.billingUncharged', { hours: hours(uncharged) })}</span>}
            {extra > 0 && (
              <span className="k-extra">
                {money && money.coreHourPrice !== null
                  ? t('settings.billingExtraCost', { hours: hours(extra), price: moneyText(money.coreHourPrice, money.currency, locale), cost: moneyText(money.extraCost, money.currency, locale) })
                  : t('settings.billingExtra', { hours: hours(extra) })}
              </span>
            )}
          </div>
          {/* Where nothing is left, the notice above has said it. */}
          {(!view.limit || view.limit.state === 'LOW') && view.held.map(({ reason, sandboxes: count }) => (
            <p key={reason} className="billing-note">{t('settings.billingHeldLine', { count, reason: holdReasonText(reason, t) })}</p>
          ))}
          {team && money === undefined && <OwnersSee />}
        </div>
        {sandboxes && (
          <SettingsRow title={t('settings.billingUsedBy')} control={<AppLink to="/settings/sandboxes">{t('settings.billingSeeUsage')}</AppLink>} />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

/** For somebody in a team who sees no amounts: who does. */
function OwnersSee() {
  const { t, resolved: locale } = useLocale();
  const owners = (useQuery(teamMembersQuery()).data?.members ?? []).filter(({ role }) => role === 'OWNER').map(({ name, email }) => name || email);
  if (owners.length === 0) return null;
  return (
    <p className="billing-note">
      {t('settings.billingOwnersSee', { names: new Intl.ListFormat(locale, { type: 'unit' }).format(owners) })}
    </p>
  );
}

function History({ id, onModelEntries }: { id?: string; onModelEntries?: (has: boolean) => void }) {
  const { t } = useLocale();
  const pages = useInfiniteQuery({
    queryKey: ['account', 'billing', 'entries'] as const,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => api<BillingEntryPage>(`/account/billing/entries${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ''}`),
    getNextPageParam: (page) => page.nextBefore,
  });
  const entries = pages.data?.pages.flatMap((page) => page.entries) ?? [];
  const hasModels = entries.some((entry) => entry.kind === 'MODEL');
  useEffect(() => {
    onModelEntries?.(hasModels);
  }, [hasModels, onModelEntries]);
  return (
    <SettingsSection id={id} title={t('settings.billingHistory')}>
      <SettingsCard>
        {pages.isError && entries.length === 0 ? (
          <SettingsRow
            title={t('settings.billingCouldNotLoad')}
            description={pages.error.message}
            control={<Button onClick={() => void pages.refetch()}>{t('common.feedbackTryAgain')}</Button>}
          />
        ) : pages.isPending ? (
          <Spinner aria-busy="true" />
        ) : entries.length === 0 ? (
          <div className="settings-row settings-empty">{t('settings.billingHistoryEmpty')}</div>
        ) : (
          entries.map((entry) => <Entry key={entry.id} entry={entry} />)
        )}
        {pages.hasNextPage && (
          <div className="settings-row">
            <Button size="small" loading={pages.isFetchingNextPage} onClick={() => void pages.fetchNextPage()}>{t('settings.sandboxesShowMore')}</Button>
          </div>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

function Entry({ entry }: { entry: BillingEntryView }) {
  const { t, resolved: locale } = useLocale();
  const adds = entry.amount > 0;
  const what = entry.kind === 'GRANT'
    ? t('settings.billingEntryGrant')
    : entry.kind === 'ADJUSTMENT'
      ? t('settings.billingEntryAdjustment')
      : entry.kind === 'MODEL'
        ? t('settings.billingEntryModel')
        : t(adds ? 'settings.billingEntryCorrection' : 'settings.billingEntryCharge');
  const detail = entry.kind === 'CHARGE'
    ? entry.coreHours !== null && t('settings.billingEntryHours', { hours: coreHoursNumber(Math.abs(entry.coreHours), locale) })
    : entry.kind === 'MODEL'
      ? (entry.sessions != null && entry.sessions > 0
          ? t('settings.billingEntrySessions', { count: entry.sessions })
          : entry.reason)
      : entry.reason;
  return (
    <div className="billing-entry">
      <span className="billing-day">{billingDay(entry.at, locale)}</span>
      <span className="billing-what">{what}{detail && <small>{detail}</small>}</span>
      <span className="billing-amount" data-in={adds || undefined}>{adds && '+'}{moneyText(entry.amount, entry.currency, locale)}</span>
    </div>
  );
}
