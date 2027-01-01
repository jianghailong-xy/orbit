import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { SearchOutlined } from '@ant-design/icons';
import type { AdminBillingAccountView, AdminBillingEntryPage, AdminBillingEntryView } from '@orbit/shared';
import { ApiError, api } from '../api';
import { SettingsCard, SettingsHeader } from '../components/settings';
import { Alert } from '../components/ui/Alert';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Dialog } from '../components/ui/Dialog';
import { Field } from '../components/ui/Field';
import { Input } from '../components/ui/Input';
import { Segmented } from '../components/ui/Segmented';
import { Spinner } from '../components/ui/Spinner';
import { TableFrame } from '../components/ui/Table';
import { useLocale } from '../lib/locale';
import { useToast } from '../lib/toast';
import { billingDay, moneyText } from './settings/billing';
import './settings/Billing.css';

export const adminBillingAccountsQuery = () =>
  queryOptions({
    queryKey: ['admin', 'billing', 'accounts'] as const,
    queryFn: () => api<AdminBillingAccountView[]>('/admin/accounts/billing'),
  });

export const adminBillingEntriesQuery = (accountId: string) =>
  queryOptions({
    queryKey: ['admin', 'billing', 'entries', accountId] as const,
    queryFn: () => api<AdminBillingEntryPage>(`/admin/accounts/${encodeURIComponent(accountId)}/billing/entries`),
  });

type AmountPreset = '20' | '50' | '100' | 'OTHER';
type Currency = 'USD' | 'CNY';

const PRESETS: AmountPreset[] = ['20', '50', '100', 'OTHER'];
const MAX_GRANT_AMOUNT = 1_000_000;
const MIN_GRANT_AMOUNT = 0.01;

/** Validates a typed amount against GrantAmountDto: 0.01 to 1,000,000 with at most 2 decimals. */
export function parseGrantAmount(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < MIN_GRANT_AMOUNT || value > MAX_GRANT_AMOUNT) return null;
  return value;
}

function isLostAnswerError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status === 0 || error.status === 408 || error.status >= 500;
}

function planLabel(plan: AdminBillingAccountView['plan'], t: ReturnType<typeof useLocale>['t']): string {
  if (plan === 'FREE') return t('admin.billingPlanFree');
  if (plan === 'PRO') return t('admin.billingPlanPro');
  if (plan === 'TEAM') return t('admin.billingPlanTeam');
  return t('admin.billingPlanNotStarted');
}

/**
 * Admin → Billing: lists open people and teams with their plan and available balance, and lets an administrator
 * add a free balance (GRANT) to an account. No payment is collected.
 */
export function AdminBillingPage() {
  const { t, resolved: locale } = useLocale();
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const accountsQ = useQuery(adminBillingAccountsQuery());
  const all = accountsQ.data ?? [];
  const wanted = query.trim().toLowerCase();
  const rows = useMemo(
    () => (wanted ? all.filter((a) => `${a.name}\n${a.email ?? ''}`.toLowerCase().includes(wanted)) : all),
    [all, wanted],
  );
  const selected = useMemo(() => all.find((a) => a.id === selectedId) ?? null, [all, selectedId]);

  if (accountsQ.isError && !accountsQ.data) {
    return (
      <div className="settings-page settings-page--wide admin-billing-page">
        <SettingsHeader title={t('admin.navBilling')} description={t('admin.billingDesc')} />
        <p className="admin-signin-error" role="alert">
          {t('admin.billingLoadError', { error: accountsQ.error.message })}
        </p>
      </div>
    );
  }

  return (
    <div className="settings-page settings-page--wide admin-billing-page">
      <SettingsHeader title={t('admin.navBilling')} description={t('admin.billingDesc')} />
      <Input
        className="admin-billing-search"
        prefix={<SearchOutlined />}
        placeholder={t('admin.billingSearchPlaceholder')}
        aria-label={t('admin.billingSearchAria')}
        value={query}
        allowClear
        onClear={() => setQuery('')}
        onChange={(e) => setQuery(e.target.value)}
      />
      <TableFrame className="admin-billing-frame" loading={accountsQ.isLoading}>
        <table className="orbit-table admin-billing-table">
          <thead>
            <tr>
              <th scope="col">{t('admin.billingColAccount')}</th>
              <th scope="col">{t('admin.billingColPlan')}</th>
              <th scope="col" className="admin-billing-col-num">{t('admin.billingColBalance')}</th>
              <th scope="col" className="admin-billing-col-actions" />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr className="orbit-table-placeholder">
                <td colSpan={4} className="admin-billing-none">
                  {wanted && all.length > 0
                    ? t('admin.billingNoMatches', { query: query.trim() })
                    : t('admin.billingEmpty')}
                </td>
              </tr>
            ) : (
              rows.map((account) => (
                <tr key={account.id} data-account-id={account.id}>
                  <td>
                    <div className="admin-billing-account-name">
                      <span>{account.name}</span>
                      {account.kind === 'TEAM' && <Badge tone="default">{t('admin.billingKindTeam')}</Badge>}
                    </div>
                    {account.email && <div className="admin-billing-account-sub">{account.email}</div>}
                  </td>
                  <td>
                    <span className={account.plan === null ? 'admin-billing-plan-unstarted' : undefined}>
                      {planLabel(account.plan, t)}
                    </span>
                  </td>
                  <td className="admin-billing-col-num">
                    {account.available !== null && account.currency !== null ? (
                      <span className="admin-billing-balance" data-negative={account.available < 0 || undefined}>
                        {moneyText(account.available, account.currency, locale)}
                      </span>
                    ) : (
                      <span className="admin-billing-dash" aria-label="—">—</span>
                    )}
                  </td>
                  <td className="admin-billing-col-actions">
                    <Button size="small" onClick={() => setSelectedId(account.id)}>
                      {t('admin.billingAddBalance')}
                    </Button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </TableFrame>

      {selected && (
        <AddBalanceDialog
          key={selected.id}
          account={selected}
          refetchAccounts={() => accountsQ.refetch()}
          onClose={() => setSelectedId(null)}
        />
      )}
    </div>
  );
}

type RefreshState = 'idle' | 'refreshing' | 'refreshed' | 'failed';

export function AddBalanceDialog({
  account,
  refetchAccounts,
  onClose,
}: {
  account: AdminBillingAccountView;
  refetchAccounts: () => Promise<{ isError: boolean }>;
  onClose: () => void;
}) {
  const { t, resolved: locale } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const amountFieldId = useId();
  const reasonFieldId = useId();

  const [preset, setPreset] = useState<AmountPreset>('20');
  const [customAmount, setCustomAmount] = useState('');
  const [chosenCurrency, setChosenCurrency] = useState<Currency>('USD');
  const [reason, setReason] = useState('');
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [unknownResult, setUnknownResult] = useState(false);
  const [refreshState, setRefreshState] = useState<RefreshState>('idle');
  const inFlightRef = useRef(false);

  const entriesQ = useQuery(adminBillingEntriesQuery(account.id));

  const currency: Currency = account.currency ?? chosenCurrency;
  const amount: number | null = preset === 'OTHER' ? parseGrantAmount(customAmount) : Number(preset);
  const amountInvalid = preset === 'OTHER' && (submitAttempted || customAmount.trim() !== '') && amount === null;
  const reasonTrimmed = reason.trim();
  const reasonInvalid = submitAttempted && reasonTrimmed.length === 0;

  const accountLabel = account.email ? `${account.name} (${account.email})` : account.name;

  const grant = useMutation({
    retry: false,
    mutationFn: (body: { amount: number; currency: Currency; reason: string }) =>
      api(`/admin/accounts/${encodeURIComponent(account.id)}/grants`, { method: 'POST', body }),
    onSuccess: (_data, variables) => {
      inFlightRef.current = false;
      void qc.invalidateQueries({ queryKey: adminBillingAccountsQuery().queryKey });
      void qc.invalidateQueries({ queryKey: adminBillingEntriesQuery(account.id).queryKey });
      message.success(
        t('admin.billingAddedToast', {
          amount: moneyText(variables.amount, variables.currency, locale),
          account: accountLabel,
        }),
      );
      onClose();
    },
    onError: (error) => {
      inFlightRef.current = false;
      if (!(error instanceof ApiError) || isLostAnswerError(error)) {
        setServerError(null);
        setUnknownResult(true);
        setRefreshState('refreshing');
        void Promise.all([refetchAccounts(), entriesQ.refetch()]).then(([accRes, entRes]) => {
          setRefreshState(!accRes.isError && !entRes.isError ? 'refreshed' : 'failed');
        });
        return;
      }
      setUnknownResult(false);
      setRefreshState('idle');
      if (error.code === 'BALANCE_CURRENCY') {
        setServerError(t('admin.billingErrorCurrency', { message: error.message }));
      } else if (error.status === 404 && error.code === 'BILLING_DISABLED') {
        setServerError(t('admin.billingErrorDisabled'));
      } else if (error.status === 404) {
        setServerError(t('admin.billingErrorClosed'));
      } else {
        setServerError(t('admin.billingErrorGeneric', { message: error.message }));
      }
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (inFlightRef.current || grant.isPending) return;
    setSubmitAttempted(true);
    if (amount === null || reasonTrimmed.length === 0) return;
    setServerError(null);
    setUnknownResult(false);
    setRefreshState('idle');
    inFlightRef.current = true;
    grant.mutate({ amount, currency, reason: reasonTrimmed });
  };

  const firstCurrency = account.currency === null;
  const firstFreeBalance = account.kind === 'PERSONAL' && account.plan === 'FREE' && account.currency === null;
  const teamUnstarted = account.kind === 'TEAM' && account.plan === null;

  return (
    <Dialog
      open
      onClose={() => { if (!grant.isPending) onClose(); }}
      title={t('admin.billingDialogTitle')}
      description={accountLabel}
      width={560}
      busy={grant.isPending}
      footer={
        <div className="admin-billing-dialog-footer">
          <Button onClick={onClose} disabled={grant.isPending}>
            {unknownResult ? t('admin.billingClose') : t('admin.billingCancel')}
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="admin-billing-grant-form"
            disabled={grant.isPending}
            loading={grant.isPending}
          >
            {t('admin.billingSubmit')}
          </Button>
        </div>
      }
    >
      <form id="admin-billing-grant-form" className="admin-billing-dialog-body" onSubmit={handleSubmit} noValidate>
        <div className="admin-billing-dialog-balance" data-testid="dialog-balance">
          <span className="admin-billing-field-label">{t('admin.billingDialogBalance')}</span>
          {account.available !== null && account.currency !== null ? (
            <span className="admin-billing-balance" data-negative={account.available < 0 || undefined}>
              {moneyText(account.available, account.currency, locale)}
            </span>
          ) : (
            <span className="admin-billing-dash" aria-label="—">—</span>
          )}
        </div>
        {unknownResult && (
          <Alert
            type="warning"
            title={t('admin.billingUnknownResultTitle')}
            description={
              refreshState === 'refreshing'
                ? t('admin.billingUnknownResultRefreshing')
                : refreshState === 'failed'
                  ? t('admin.billingUnknownResultRefreshFailed')
                  : t('admin.billingUnknownResultRefreshed')
            }
          />
        )}
        {serverError && (
          <Alert type="error" title={serverError} />
        )}

        <Field
          id={amountFieldId}
          label={t('admin.billingAmountLabel')}
          errors={amountInvalid ? [t('admin.billingAmountInvalid')] : []}
          required
        >
          {(control) => (
            <div className="admin-billing-amount-group">
              <Segmented
                aria-label={t('admin.billingAmountLabel')}
                value={preset}
                onValueChange={(next) => setPreset(next)}
                disabled={grant.isPending}
                options={PRESETS.map((p) => ({
                  value: p,
                  label: p === 'OTHER' ? t('admin.billingAmountOther') : moneyText(Number(p), currency, locale, true),
                }))}
              />
              {preset === 'OTHER' && (
                <Input
                  {...control}
                  type="text"
                  inputMode="decimal"
                  placeholder={t('admin.billingAmountPlaceholder')}
                  value={customAmount}
                  disabled={grant.isPending}
                  onChange={(e) => setCustomAmount(e.target.value)}
                />
              )}
            </div>
          )}
        </Field>

        <div className="admin-billing-currency-row">
          <span className="admin-billing-field-label">{t('admin.billingCurrencyLabel')}</span>
          {account.currency ? (
            <span className="admin-billing-fixed-currency" data-testid="fixed-currency">{account.currency}</span>
          ) : (
            <Segmented
              aria-label={t('admin.billingCurrencyLabel')}
              value={chosenCurrency}
              onValueChange={(next) => setChosenCurrency(next)}
              disabled={grant.isPending}
              options={[
                { value: 'USD', label: t('admin.billingCurrencyUsd') },
                { value: 'CNY', label: t('admin.billingCurrencyCny') },
              ]}
            />
          )}
        </div>

        {firstCurrency && (
          <Alert type="info" title={t('admin.billingCurrencyFirstNotice', { currency })} />
        )}

        <Field
          id={reasonFieldId}
          label={t('admin.billingReasonLabel')}
          errors={reasonInvalid ? [t('admin.billingReasonRequired')] : []}
          extra={t('admin.billingReasonHint')}
          required
        >
          {(control) => (
            <Input
              {...control}
              maxLength={500}
              placeholder={t('admin.billingReasonPlaceholder')}
              value={reason}
              disabled={grant.isPending}
              onChange={(e) => setReason(e.target.value)}
            />
          )}
        </Field>

        {amount !== null && (
          <p className="admin-billing-summary">
            {t('admin.billingSummary', {
              amount: moneyText(amount, currency, locale),
              currency,
              account: accountLabel,
            })}
          </p>
        )}

        {firstFreeBalance && (
          <Alert type="info" title={t('admin.billingFreeFirstWarning')} />
        )}
        {teamUnstarted && (
          <Alert type="warning" title={t('admin.billingTeamUnstartedWarning')} />
        )}

        <div className="admin-billing-entries">
          <h3 className="admin-billing-entries-title">{t('admin.billingEntriesTitle')}</h3>
          <SettingsCard>
            {entriesQ.isPending ? (
              <div className="settings-row settings-empty"><Spinner /></div>
            ) : entriesQ.isError ? (
              <div className="settings-row settings-empty" role="alert">
                {t('admin.billingEntriesLoadError', { error: entriesQ.error.message })}
              </div>
            ) : entriesQ.data.entries.length === 0 ? (
              <div className="settings-row settings-empty">{t('admin.billingEntriesEmpty')}</div>
            ) : (
              entriesQ.data.entries.slice(0, 5).map((entry) => (
                <AdminEntryRow key={entry.id} entry={entry} />
              ))
            )}
          </SettingsCard>
        </div>
      </form>
    </Dialog>
  );
}

function AdminEntryRow({ entry }: { entry: AdminBillingEntryView }) {
  const { t, resolved: locale } = useLocale();
  const adds = entry.amount > 0;
  const what = entry.kind === 'GRANT'
    ? t('admin.billingEntryGrant')
    : entry.kind === 'ADJUSTMENT'
      ? t('admin.billingEntryAdjustment')
      : t(adds ? 'admin.billingEntryCorrection' : 'admin.billingEntryCharge');
  const details = [
    entry.reason,
    entry.actor ? t('admin.billingEntryBy', { actor: entry.actor }) : null,
  ].filter(Boolean).join(' · ');

  return (
    <div className="billing-entry admin-billing-entry">
      <span className="billing-day">{billingDay(entry.at, locale)}</span>
      <span className="billing-what">
        {what}
        {details && <small>{details}</small>}
      </span>
      <span className="billing-amount" data-in={adds || undefined}>
        {adds && '+'}{moneyText(entry.amount, entry.currency, locale)}
      </span>
    </div>
  );
}
