import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { SearchOutlined } from '@ant-design/icons';
import {
  PLAN_CORE_HOURS,
  type AdminBillingAccountView,
  type AdminBillingEntryPage,
  type AdminBillingEntryView,
} from '@orbit/shared';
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
type DialogState = { kind: 'grant' | 'start' | 'end'; accountId: string } | null;

const PRESETS: AmountPreset[] = ['20', '50', '100', 'OTHER'];
const MAX_GRANT_AMOUNT = 1_000_000;
const MIN_GRANT_AMOUNT = 0.01;
const MAX_PLAN_SEATS = 10_000;

/** Validates a typed amount against GrantAmountDto: 0.01 to 1,000,000 with at most 2 decimals. */
export function parseGrantAmount(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < MIN_GRANT_AMOUNT || value > MAX_GRANT_AMOUNT) return null;
  return value;
}

/** Validates a typed seat count against StartPlanDto: a whole number from 1 to 10,000. */
export function parsePlanSeats(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_PLAN_SEATS) return null;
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
  const [dialog, setDialog] = useState<DialogState>(null);
  const accountsQ = useQuery(adminBillingAccountsQuery());
  const all = accountsQ.data ?? [];
  const wanted = query.trim().toLowerCase();
  const rows = useMemo(
    () => (wanted ? all.filter((a) => `${a.name}\n${a.email ?? ''}`.toLowerCase().includes(wanted)) : all),
    [all, wanted],
  );
  const selected = useMemo(
    () => (dialog ? all.find((a) => a.id === dialog.accountId) ?? null : null),
    [all, dialog],
  );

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
                    <div className="admin-billing-actions">
                      <Button size="small" onClick={() => setDialog({ kind: 'grant', accountId: account.id })}>
                        {t('admin.billingAddBalance')}
                      </Button>
                      {((account.kind === 'PERSONAL' && account.plan === 'FREE') || (account.kind === 'TEAM' && account.plan === null)) && (
                        <Button size="small" onClick={() => setDialog({ kind: 'start', accountId: account.id })}>
                          {t('admin.billingStartPlan')}
                        </Button>
                      )}
                      {(account.plan === 'PRO' || account.plan === 'TEAM') && (
                        <Button size="small" onClick={() => setDialog({ kind: 'end', accountId: account.id })}>
                          {t('admin.billingEndPlan')}
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </TableFrame>

      {selected && dialog?.kind === 'grant' && (
        <AddBalanceDialog
          key={`grant-${selected.id}`}
          account={selected}
          refetchAccounts={() => accountsQ.refetch()}
          onClose={() => setDialog(null)}
        />
      )}
      {selected && dialog?.kind === 'start' && (
        <StartPlanDialog
          key={`start-${selected.id}`}
          account={selected}
          refetchAccounts={() => accountsQ.refetch()}
          onClose={() => setDialog(null)}
        />
      )}
      {selected && dialog?.kind === 'end' && (
        <EndPlanDialog
          key={`end-${selected.id}`}
          account={selected}
          refetchAccounts={() => accountsQ.refetch()}
          onClose={() => setDialog(null)}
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

function invalidateBillingAfterPlanChange(qc: ReturnType<typeof useQueryClient>, accountId: string) {
  void qc.invalidateQueries({ queryKey: adminBillingAccountsQuery().queryKey });
  void qc.invalidateQueries({ queryKey: adminBillingEntriesQuery(accountId).queryKey });
  void qc.invalidateQueries({ queryKey: ['account', 'billing'] });
}

function planErrorMessage(
  error: ApiError,
  fallbackKey: 'admin.billingStartErrorGeneric' | 'admin.billingEndErrorGeneric',
  t: ReturnType<typeof useLocale>['t'],
): string {
  if (error.code === 'PLAN_ALREADY_STARTED') return t('admin.billingPlanErrorAlreadyStarted', { message: error.message });
  if (error.code === 'TEAM_SEATS_IN_USE') return t('admin.billingPlanErrorSeatsInUse', { message: error.message });
  if (error.code === 'BALANCE_NOT_EMPTY') return t('admin.billingPlanErrorBalanceNotEmpty', { message: error.message });
  if (error.code === 'PLAN_NOT_FOR_ACCOUNT') return t('admin.billingPlanErrorNotForAccount', { message: error.message });
  if (error.code === 'PLAN_SEATS_REQUIRED') return t('admin.billingPlanErrorSeatsRequired', { message: error.message });
  if (error.status === 404 && error.code === 'BILLING_DISABLED') return t('admin.billingErrorDisabled');
  if (error.status === 404) return t('admin.billingPlanErrorClosed');
  return t(fallbackKey, { message: error.message });
}

function unknownPlanRefreshDescription(
  refreshState: RefreshState,
  currentPlan: string,
  alreadyApplied: boolean,
  alreadyAppliedKey: 'admin.billingStartUnknownAlreadyStarted' | 'admin.billingEndUnknownAlreadyEnded',
  refreshedSameKey: 'admin.billingStartUnknownRefreshedSame' | 'admin.billingEndUnknownRefreshedSame',
  t: ReturnType<typeof useLocale>['t'],
): string {
  if (refreshState === 'refreshing') return t('admin.billingPlanUnknownRefreshing');
  if (refreshState === 'failed') return t('admin.billingPlanUnknownRefreshFailed');
  return alreadyApplied ? t(alreadyAppliedKey, { plan: currentPlan }) : t(refreshedSameKey, { plan: currentPlan });
}

export function StartPlanDialog({
  account,
  refetchAccounts,
  onClose,
}: {
  account: AdminBillingAccountView;
  refetchAccounts: () => Promise<{ isError: boolean }>;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const seatsFieldId = useId();

  const plan: 'PRO' | 'TEAM' = account.kind === 'TEAM' ? 'TEAM' : 'PRO';
  const planName = plan === 'PRO' ? t('admin.billingPlanPro') : t('admin.billingPlanTeam');
  const accountLabel = account.email ? `${account.name} (${account.email})` : account.name;

  const [seatsInput, setSeatsInput] = useState('');
  const [chosenCurrency, setChosenCurrency] = useState<Currency>('USD');
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [unknownResult, setUnknownResult] = useState(false);
  const [refreshState, setRefreshState] = useState<RefreshState>('idle');
  const inFlightRef = useRef(false);

  const currency: Currency = account.currency ?? chosenCurrency;
  const seats = plan === 'TEAM' ? parsePlanSeats(seatsInput) : null;
  const seatsInvalid = plan === 'TEAM' && (submitAttempted || seatsInput.trim() !== '') && seats === null;
  const alreadyStarted = account.plan === 'PRO' || account.plan === 'TEAM';
  const currentPlanText = planLabel(account.plan, t);
  const refreshing = unknownResult && refreshState === 'refreshing';

  const start = useMutation({
    retry: false,
    mutationFn: (body: { plan: 'PRO' | 'TEAM'; seats?: number; currency: Currency }) =>
      api(`/admin/accounts/${encodeURIComponent(account.id)}/plan`, { method: 'POST', body }),
    onSuccess: () => {
      inFlightRef.current = false;
      invalidateBillingAfterPlanChange(qc, account.id);
      message.success(t('admin.billingStartedToast', { plan: planName, account: accountLabel }));
      onClose();
    },
    onError: (error) => {
      inFlightRef.current = false;
      if (!(error instanceof ApiError) || isLostAnswerError(error)) {
        setServerError(null);
        setUnknownResult(true);
        setRefreshState('refreshing');
        void Promise.all([
          refetchAccounts(),
          qc.invalidateQueries({ queryKey: adminBillingEntriesQuery(account.id).queryKey }),
        ]).then(([accRes]) => {
          setRefreshState(!accRes.isError ? 'refreshed' : 'failed');
        });
        return;
      }
      setUnknownResult(false);
      setRefreshState('idle');
      setServerError(planErrorMessage(error, 'admin.billingStartErrorGeneric', t));
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (inFlightRef.current || start.isPending || refreshing || alreadyStarted) return;
    setSubmitAttempted(true);
    if (plan === 'TEAM' && seats === null) return;
    setServerError(null);
    setUnknownResult(false);
    setRefreshState('idle');
    inFlightRef.current = true;
    start.mutate(plan === 'TEAM' ? { plan, seats: seats!, currency } : { plan, currency });
  };

  return (
    <Dialog
      open
      onClose={() => { if (!start.isPending) onClose(); }}
      title={t('admin.billingStartDialogTitle', { plan: planName })}
      description={accountLabel}
      width={520}
      busy={start.isPending}
      footer={
        <div className="admin-billing-dialog-footer">
          <Button onClick={onClose} disabled={start.isPending}>
            {unknownResult ? t('admin.billingClose') : t('admin.billingCancel')}
          </Button>
          {!(unknownResult && refreshState === 'refreshed' && alreadyStarted) && (
            <Button
              variant="primary"
              type="submit"
              form="admin-billing-start-plan-form"
              disabled={start.isPending || refreshing}
              loading={start.isPending}
            >
              {t('admin.billingStartSubmit', { plan: planName })}
            </Button>
          )}
        </div>
      }
    >
      <form id="admin-billing-start-plan-form" className="admin-billing-dialog-body" onSubmit={handleSubmit} noValidate>
        {unknownResult && (
          <Alert
            type={refreshState === 'refreshed' && alreadyStarted ? 'info' : 'warning'}
            title={t('admin.billingStartUnknownTitle')}
            description={unknownPlanRefreshDescription(
              refreshState,
              currentPlanText,
              alreadyStarted,
              'admin.billingStartUnknownAlreadyStarted',
              'admin.billingStartUnknownRefreshedSame',
              t,
            )}
          />
        )}
        {serverError && <Alert type="error" title={serverError} />}

        <div className="admin-billing-currency-row">
          <span className="admin-billing-field-label">{t('admin.billingStartPlanLabel')}</span>
          <span className="admin-billing-fixed-currency" data-testid="start-plan-name">{planName}</span>
        </div>

        {plan === 'TEAM' && (
          <Field
            id={seatsFieldId}
            label={t('admin.billingStartSeatsLabel')}
            errors={seatsInvalid ? [t('admin.billingStartSeatsInvalid')] : []}
            required
          >
            {(control) => (
              <Input
                {...control}
                type="text"
                inputMode="numeric"
                placeholder={t('admin.billingStartSeatsPlaceholder')}
                value={seatsInput}
                disabled={start.isPending}
                onChange={(e) => setSeatsInput(e.target.value)}
              />
            )}
          </Field>
        )}

        <div className="admin-billing-currency-row">
          <span className="admin-billing-field-label">{t('admin.billingCurrencyLabel')}</span>
          {account.currency ? (
            <span className="admin-billing-fixed-currency" data-testid="fixed-currency">{account.currency}</span>
          ) : (
            <Segmented
              aria-label={t('admin.billingCurrencyLabel')}
              value={chosenCurrency}
              onValueChange={(next) => setChosenCurrency(next)}
              disabled={start.isPending}
              options={[
                { value: 'USD', label: t('admin.billingCurrencyUsd') },
                { value: 'CNY', label: t('admin.billingCurrencyCny') },
              ]}
            />
          )}
        </div>

        <div className="admin-billing-summary">
          <p className="admin-billing-plan-note">
            {plan === 'PRO'
              ? t('admin.billingStartProIncludes', { coreHours: String(PLAN_CORE_HOURS.PRO) })
              : t('admin.billingStartTeamIncludes', { coreHours: String(PLAN_CORE_HOURS.TEAM) })}
          </p>
          <p className="admin-billing-plan-note">{t('admin.billingStartTerms')}</p>
        </div>
      </form>
    </Dialog>
  );
}

export function EndPlanDialog({
  account,
  refetchAccounts,
  onClose,
}: {
  account: AdminBillingAccountView;
  refetchAccounts: () => Promise<{ isError: boolean }>;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const cancelRef = useRef<HTMLButtonElement>(null);

  const plan: 'PRO' | 'TEAM' = account.kind === 'TEAM' ? 'TEAM' : 'PRO';
  const planName = plan === 'PRO' ? t('admin.billingPlanPro') : t('admin.billingPlanTeam');
  const accountLabel = account.email ? `${account.name} (${account.email})` : account.name;
  const alreadyEnded = (account.kind === 'PERSONAL' && account.plan === 'FREE') || (account.kind === 'TEAM' && account.plan === null);
  const currentPlanText = planLabel(account.plan, t);

  const [serverError, setServerError] = useState<string | null>(null);
  const [unknownResult, setUnknownResult] = useState(false);
  const [refreshState, setRefreshState] = useState<RefreshState>('idle');
  const refreshing = unknownResult && refreshState === 'refreshing';
  const inFlightRef = useRef(false);

  const end = useMutation({
    retry: false,
    mutationFn: () => api(`/admin/accounts/${encodeURIComponent(account.id)}/plan`, { method: 'DELETE' }),
    onSuccess: () => {
      inFlightRef.current = false;
      invalidateBillingAfterPlanChange(qc, account.id);
      message.success(t('admin.billingEndedToast', { plan: planName, account: accountLabel }));
      onClose();
    },
    onError: (error) => {
      inFlightRef.current = false;
      if (!(error instanceof ApiError) || isLostAnswerError(error)) {
        setServerError(null);
        setUnknownResult(true);
        setRefreshState('refreshing');
        void Promise.all([
          refetchAccounts(),
          qc.invalidateQueries({ queryKey: adminBillingEntriesQuery(account.id).queryKey }),
        ]).then(([accRes]) => {
          setRefreshState(!accRes.isError ? 'refreshed' : 'failed');
        });
        return;
      }
      setUnknownResult(false);
      setRefreshState('idle');
      setServerError(planErrorMessage(error, 'admin.billingEndErrorGeneric', t));
    },
  });

  const handleConfirm = () => {
    if (inFlightRef.current || end.isPending || refreshing || alreadyEnded) return;
    setServerError(null);
    setUnknownResult(false);
    setRefreshState('idle');
    inFlightRef.current = true;
    end.mutate();
  };

  return (
    <Dialog
      open
      onClose={() => { if (!end.isPending) onClose(); }}
      title={t('admin.billingEndDialogTitle', { plan: planName })}
      description={accountLabel}
      width={500}
      busy={end.isPending}
      initialFocus={cancelRef}
      footer={
        <div className="admin-billing-dialog-footer">
          <Button ref={cancelRef} onClick={onClose} disabled={end.isPending}>
            {unknownResult ? t('admin.billingClose') : t('admin.billingCancel')}
          </Button>
          {!(unknownResult && refreshState === 'refreshed' && alreadyEnded) && (
            <Button
              variant="primary"
              danger
              onClick={handleConfirm}
              disabled={end.isPending || refreshing}
              loading={end.isPending}
            >
              {t('admin.billingEndSubmit', { plan: planName })}
            </Button>
          )}
        </div>
      }
    >
      <div className="admin-billing-dialog-body">
        {unknownResult && (
          <Alert
            type={refreshState === 'refreshed' && alreadyEnded ? 'info' : 'warning'}
            title={t('admin.billingEndUnknownTitle')}
            description={unknownPlanRefreshDescription(
              refreshState,
              currentPlanText,
              alreadyEnded,
              'admin.billingEndUnknownAlreadyEnded',
              'admin.billingEndUnknownRefreshedSame',
              t,
            )}
          />
        )}
        {serverError && <Alert type="error" title={serverError} />}

        {!(unknownResult && refreshState === 'refreshed' && alreadyEnded) && (
          <Alert
            type="warning"
            title={
              plan === 'PRO'
                ? t('admin.billingEndProWarning', {
                    plan: planName,
                    account: accountLabel,
                    coreHours: String(PLAN_CORE_HOURS.FREE),
                  })
                : t('admin.billingEndTeamWarning', {
                    plan: planName,
                    account: accountLabel,
                  })
            }
          />
        )}
      </div>
    </Dialog>
  );
}
