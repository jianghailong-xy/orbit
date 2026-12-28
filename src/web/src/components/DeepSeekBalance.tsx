import type { ReactNode } from 'react';
import { ExclamationCircleFilled, ExportOutlined, ReloadOutlined, WarningFilled } from '@ant-design/icons';
import type { ProviderBalanceAmount } from '@orbit/shared';
import {
  balanceAgo,
  balanceSplit,
  balanceView,
  DEEPSEEK_TOP_UP_URL,
  formatBalance,
  useDeepSeekBalance,
  type BalanceView,
} from '../lib/deepseekBalance';
import { renderSegments, useLocale } from '../lib/locale';
import type { ProviderRow } from '../lib/providerAdmin';
import { useToast } from '../lib/toast';
import { useNow } from './WatchParts';
import { Button, LinkButton } from './ui/Button';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';
import './DeepSeekBalance.css';

// The DeepSeek account balance behind a DeepSeek key, on Infrastructure's API keys (one line under the
// row) and on the key's edit page (a section under the key). Every amount on screen is DeepSeek's own
// answer; while there is none it says so — loading, or why it failed — and never draws a 0.

export function useBalance(row: ProviderRow) {
  const { t } = useLocale();
  const message = useToast();
  const { query, refresh } = useDeepSeekBalance(row.id);
  const view = balanceView(query.data, query.error, t);
  const ask = () => {
    if (refresh.isPending) return;
    refresh.mutate(undefined, {
      onError: (e: Error) => message.error(t('settings.deepseekRefreshFailed'), e.message),
    });
  };
  return { view, ask, asking: refresh.isPending };
}

/** The row's line on Infrastructure's API keys: the total, or why there isn't one. */
export function DeepSeekBalanceLine({ row }: { row: ProviderRow }) {
  const { view, ask, asking } = useBalance(row);
  const now = useNow(30_000);
  return (
    <div className="prov-runtime dsb-row" data-testid="deepseek-balance-line">
      <BalanceLine view={view} ask={ask} asking={asking} now={now} />
    </div>
  );
}

function BalanceLine({ view, ask, asking, now }: { view: BalanceView; ask: () => void; asking: boolean; now: number }) {
  const { t, segments, resolved } = useLocale();
  if (view.kind === 'loading') return <div className="dsb-line">{t('settings.deepseekCheckingAccount')}</div>;
  if (view.kind === 'failed') {
    return (
      <Tooltip content={view.message} delay={TEXT_TOOLTIP_DELAY_MS}>
        <div className="dsb-line fail">
          {t('settings.deepseekUnavailableReason', { reason: view.label })} <span className="dsb-sep">·</span>{' '}
          <button type="button" className="re-link" disabled={asking} onClick={ask}>
            {t('common.retry')}
          </button>
        </div>
      </Tooltip>
    );
  }
  const { balances, isAvailable, fetchedAt } = view.balance;
  // The spaces between the parts are for whoever copies or reads the line aloud; the flex gap draws them.
  const amounts = balances.map((b, i) => (
    <span key={b.currency} className="dsb-amounts">
      {i > 0 && <>{' '}<span className="dsb-sep">·</span>{' '}</>}
      <b>{formatBalance(b.totalBalance, b.currency, resolved)}</b>
    </span>
  ));
  if (!isAvailable) {
    return (
      <>
        <div className="dsb-line low">
          {renderSegments(segments('settings.deepseekLowLine', { amounts: '' }), { 0: () => <>{amounts}</> })}
        </div>
        <div className="dsb-line">
          <a className="re-link" href={DEEPSEEK_TOP_UP_URL} target="_blank" rel="noreferrer">
            {t('settings.deepseekTopUpArrow')}
          </a>
        </div>
      </>
    );
  }
  const updated = (
    <>
      {t('settings.deepseekUpdatedLowerAgo', { ago: balanceAgo(fetchedAt, now, t) })}{' '}
      {/* Grey and quiet like the line it ends, with a press target the size of a small button. */}
      <Tooltip content={t('settings.providersRefreshBalance')}>
        <button type="button" className="dsb-refresh" aria-label={t('settings.deepseekRefreshAria')} disabled={asking} onClick={ask}>
          <ReloadOutlined spin={asking} />
        </button>
      </Tooltip>
    </>
  );
  // One currency fits on one line; a second one takes the room the time had.
  return balances.length === 1 ? (
    <div className="dsb-line">
      {t('settings.deepseekAccountBalance')} {amounts} <span className="dsb-sep">·</span> {updated}
    </div>
  ) : (
    <>
      <div className="dsb-line">{t('settings.deepseekAccountBalance')} {amounts}</div>
      <div className="dsb-line">{updated}</div>
    </>
  );
}

/** The edit page's section, right under the key it is the balance of. */
export function DeepSeekBalanceSection({ row }: { row: ProviderRow }) {
  const { t } = useLocale();
  const { view, ask, asking } = useBalance(row);
  const now = useNow(30_000);
  // While the balance reads fine, topping up is a link in the head; once it is too low it is the
  // section's main action, and while there is no balance there is nothing to top up from here.
  const headLink = view.kind === 'read' && view.balance.isAvailable;
  return (
    <section className="provider-step dsb-section" data-testid="deepseek-balance">
      <div className="ps-head">
        <span className="ps-title">{t('settings.deepseekBalanceTitle')}</span>
        {headLink && (
          <span className="ps-link">
            <a href={DEEPSEEK_TOP_UP_URL} target="_blank" rel="noreferrer">
              {t('settings.deepseekTopUpArrow')}
            </a>
          </span>
        )}
      </div>
      <BalanceCard view={view} ask={ask} asking={asking} now={now} />
    </section>
  );
}

function RefreshButton({ label, ask, asking, disabled }: { label: string; ask: () => void; asking: boolean; disabled?: boolean }) {
  return (
    <Button size="small" icon={<ReloadOutlined />} loading={asking} disabled={disabled} onClick={ask}>
      {label}
    </Button>
  );
}

function BalanceCard({ view, ask, asking, now }: { view: BalanceView; ask: () => void; asking: boolean; now: number }) {
  const { t, segments } = useLocale();
  if (view.kind === 'loading') {
    return (
      <div className="dsb-card" aria-busy="true">
        <div className="dsb-top">
          <div className="dsb-skel-head">
            <div className="dsb-cap">{t('settings.deepseekTotal')}</div>
            <div className="dsb-skel dsb-skel-total" />
          </div>
          <div className="dsb-right">
            {t('settings.deepseekChecking')}
            <RefreshButton label={t('settings.deepseekRefresh')} ask={ask} asking={false} disabled />
          </div>
        </div>
        <div className="dsb-split">
          <div className="dsb-bar" />
          <div className="dsb-skel-legend">
            <div className="dsb-skel" />
            <div className="dsb-skel" />
          </div>
        </div>
      </div>
    );
  }

  if (view.kind === 'failed') {
    // What happened is the server's sentence; what to do about it is this page's.
    const next = view.reason === 'KEY_REJECTED' ? ` ${t('settings.deepseekKeyRejectedNext')}` : '';
    return (
      <div className="dsb-card fail">
        <div className="dsb-alert">
          <WarningFilled className="ic" />
          <div>
            <div className="t">{t('settings.deepseekFailedTitle')}</div>
            <div className="d">
              {view.message}
              {next}
            </div>
          </div>
        </div>
        <div className="dsb-top dsb-unknown-row">
          <div className="dsb-unknown">{t('settings.deepseekBalanceUnknown')}</div>
          <div className="dsb-right">
            {view.triedAt && t('settings.deepseekTriedAgo', { ago: balanceAgo(view.triedAt, now, t) })}
            <RefreshButton label={t('common.retry')} ask={ask} asking={asking} />
          </div>
        </div>
      </div>
    );
  }

  const { balances, isAvailable, fetchedAt, sharedWith } = view.balance;
  const updated = (
    <div className="dsb-right">
      {t('settings.deepseekUpdatedAgo', { ago: balanceAgo(fetchedAt, now, t) })}
      <RefreshButton label={t('settings.deepseekRefresh')} ask={ask} asking={asking} />
    </div>
  );
  const currencies = balances.map((balance, i) => (
    <Currency key={balance.currency} balance={balance} first={i === 0} low={!isAvailable} updated={i === 0 ? updated : null} />
  ));
  const sharedNodes = sharedWith.map((sibling, i) => (
    <span key={sibling.id}>
      {i > 0 && (i === sharedWith.length - 1 ? ' and ' : ', ')}
      <b>{sibling.label}</b>
    </span>
  ));
  return (
    <>
      {isAvailable ? (
        <div className="dsb-card">{currencies}</div>
      ) : (
        <div className="dsb-card low">
          <div className="dsb-alert">
            <ExclamationCircleFilled className="ic" />
            <div>
              <div className="t">{t('settings.deepseekLowTitle')}</div>
              <div className="d">{t('settings.deepseekLowDetailWeb')}</div>
            </div>
          </div>
          {currencies}
          <div className="dsb-actions">
            <LinkButton variant="primary" size="small" icon={<ExportOutlined />} href={DEEPSEEK_TOP_UP_URL} target="_blank" rel="noreferrer">
              {t('settings.deepseekTopUp')}
            </LinkButton>
            <span className="dsb-hint">{t('settings.deepseekTopUpHint')}</span>
          </div>
        </div>
      )}
      <div className="dsb-note">
        {t('settings.deepseekNoteWeb')}
        {balances.length > 1 && <div>{t('settings.deepseekMultiCurrency')}</div>}
      </div>
      {sharedWith.length > 0 && (
        <div className="dsb-shared">
          {renderSegments(
            segments(sharedWith.length === 1 ? 'settings.deepseekSameAccountOne' : 'settings.deepseekSameAccountMany', { names: '' }),
            { 0: () => <>{sharedNodes}</> },
          )}
        </div>
      )}
    </>
  );
}

/** One currency of the balance: its total, then how much of it is granted and how much topped up. */
function Currency({
  balance,
  first,
  low,
  updated,
}: {
  balance: ProviderBalanceAmount;
  first: boolean;
  low: boolean;
  updated: ReactNode;
}) {
  const { t, resolved } = useLocale();
  const split = balanceSplit(balance);
  return (
    <div className="dsb-cur">
      <div className="dsb-top">
        <div>
          {first && <div className="dsb-cap">{t('settings.deepseekTotal')}</div>}
          <div className={`dsb-total${first ? '' : ' minor'}${low ? ' low' : ''}`}>
            {formatBalance(balance.totalBalance, balance.currency, resolved)}
            <span className="cur">{balance.currency}</span>
          </div>
        </div>
        {updated}
      </div>
      <div className="dsb-split">
        <div className="dsb-bar">
          {split && (
            <>
              <span className="g" style={{ width: `${split.granted}%` }} />
              <span className="t" style={{ width: `${split.toppedUp}%` }} />
            </>
          )}
        </div>
        <div className="dsb-legend">
          <span>
            <i className="gk" />
            {t('settings.deepseekGranted')}<b>{formatBalance(balance.grantedBalance, balance.currency, resolved)}</b>
          </span>
          <span>
            <i className="tk" />
            {t('settings.deepseekToppedUp')}<b>{formatBalance(balance.toppedUpBalance, balance.currency, resolved)}</b>
          </span>
        </div>
      </div>
    </div>
  );
}
