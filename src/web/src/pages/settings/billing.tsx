import { useQuery } from '@tanstack/react-query';
import { formatUiDate, formatUiNumber, PRICE_LIST, type AccountBillingView, type BillingMoneyView, type BillingHoldReason, type UiLanguage } from '@orbit/shared';
import { api } from '../../api';
import { Alert } from '../../components/ui/Alert';
import { useLocale, type Translator } from '../../lib/locale';
import { isOrbitdWorkHost } from '../../lib/uiLanguage';
import { meQuery } from '../../lib/queries';
import { HOLD_REASON_KEY, SANDBOX_OS, isEphemeral } from '../../lib/sandboxRows';

/** What Settings → Billing and the notice on Settings → Sandboxes share (docs/account-balance-design.md §6.6). */

/** The current account's billing. Nothing is asked of a server without billing. */
export function useAccountBilling() {
  const available = useQuery(meQuery()).data?.billingAvailable === true;
  return useQuery({
    queryKey: ['account', 'billing'] as const,
    queryFn: () => api<AccountBillingView>('/account/billing'),
    enabled: available,
    refetchInterval: 60_000,
  });
}

/**
 * What an account on Free that has no currency yet is shown: a balance of nothing, in the currency of the price list its
 * domain shows, as HomePage.tsx chooses it. It is a view alone: the account's currency is set with its first amount or plan.
 */
export function noBalanceYet(hostname = window.location.hostname): BillingMoneyView {
  const currency = isOrbitdWorkHost(hostname) ? 'CNY' : 'USD';
  return { currency, planPrice: null, coreHourPrice: Number(PRICE_LIST[currency].CORE_HOUR) / 1_000_000, extraCost: 0, available: 0, spendCap: null };
}

/** "Feb 14". Billing's days are UTC ones, as its charges and Free's months are. */
export const billingDay = (iso: string, locale: UiLanguage): string =>
  formatUiDate(new Date(iso), locale, { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** "¥99.00", "−$1.20". `whole` leaves the cents off a price that has none: "¥99". */
export function moneyText(amount: number, currency: 'USD' | 'CNY', locale: UiLanguage, whole = false): string {
  const digits = whole && Number.isInteger(amount) ? 0 : 2;
  const text = formatUiNumber(Math.abs(amount), locale, {
    style: 'currency', currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: digits, maximumFractionDigits: digits,
  });
  return amount < 0 && /[1-9]/.test(text) ? `−${text}` : text;
}

export const holdReasonText = (reason: BillingHoldReason, t: Translator['t']): string => t(HOLD_REASON_KEY[reason]);

const EMPTY_KEY = {
  BALANCE_EMPTY: 'settings.billingEmptyBalance',
  SPEND_CAP: 'settings.billingEmptyCap',
} as const;
const REMEDY_KEY = {
  BALANCE: 'settings.billingRemedyBalance',
  CAP: 'settings.billingRemedyCap',
  PLAN: 'settings.billingRemedyPlan',
} as const;

/** What happens to the files of what runs now, once it stops. */
function filesLine(kinds: AccountBillingView['runningKinds'], t: Translator['t'], locale: UiLanguage): string {
  const lost = kinds.filter((kind) => isEphemeral({ kind }));
  if (lost.length === 0) return t('settings.billingKeepsFiles');
  const names = new Intl.ListFormat(locale, { type: 'conjunction' }).format(lost.map((kind) => t(SANDBOX_OS[kind]!.name)));
  return t(kinds.includes('LINUX') ? 'settings.billingLosesFilesNotLinux' : 'settings.billingLosesFiles', { kinds: names });
}

/**
 * What stops the account's cloud use now or soon, and what helps. `low` is the warning at 30 minutes or less, which only
 * Sandboxes gives. Nothing can be bought yet, so it says what an administrator can do in place of a button.
 */
export function BillingNotice({ billing, low = false }: { billing: AccountBillingView | undefined; low?: boolean }) {
  const { t, resolved: locale } = useLocale();
  const limit = billing?.limit;
  if (!billing || !limit || (limit.state === 'LOW' && !low)) return null;
  const waiting = billing.held.reduce((sum, { sandboxes }) => sum + sandboxes, 0);
  const comesBack = billing.renews && billing.period
    ? t('settings.billingHoursBack', { date: billingDay(billing.period.endsAt, locale) })
    : null;
  const remedy = t(limit.planEnded ? 'settings.billingRemedyPlanEnded' : REMEDY_KEY[limit.remedy]);
  if (limit.state === 'LOW') {
    const running = billing.runningKinds;
    return (
      <Alert
        className="billing-alert"
        type="warning"
        title={t('settings.billingLowTitle', { minutes: limit.minutes ?? 1 })}
        description={[
          running.length > 0 ? t('settings.billingLowStops') : t('settings.billingLowWaits'),
          running.length > 0 ? filesLine(running, t, locale) : null,
          remedy,
        ].filter(Boolean).join(' ')}
      />
    );
  }
  const title = limit.state === 'PLAN_NOT_STARTED'
    ? t(limit.planEnded ? 'settings.billingPlanEnded' : 'settings.billingPlanNotStarted')
    : t(EMPTY_KEY[limit.reason as keyof typeof EMPTY_KEY] ?? 'settings.billingEmptyCoreHours');
  return (
    <Alert
      className="billing-alert"
      type="error"
      title={[title, waiting > 0 && t('settings.billingWaiting', { count: waiting })].filter(Boolean).join(' ')}
      description={[remedy, limit.state === 'EMPTY' && comesBack].filter(Boolean).join(' ')}
    />
  );
}
