import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatUiDate, formatUiTime, type UiLanguage } from '@orbit/shared';
import { accountHealthQuery, ACCOUNT_HEALTH_QUERY_KEY, checkAgain, runnerAccountBlock, type AccountHealthBlock } from '../lib/accountHealth';
import { pauseResumeTime } from '../lib/accountPause';
import { CLAUDE_HOLD_URL, isClaudeHold } from '../lib/claudeHold';
import { useLocale } from '../lib/locale';
import { useToast } from '../lib/toast';
import { Button } from './ui/Button';

/** Engine names as the row says them: "Cursor said …" (the same words the push uses). */
const PRODUCT: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', kimi: 'Kimi Code', antigravity: 'Antigravity', cursor: 'Cursor' };

/** `Nov 22, 17:19`: when the streak began. */
function sinceLabel(iso: string, locale: UiLanguage): string {
  const date = new Date(iso);
  return `${formatUiDate(date, locale, { month: 'short', day: 'numeric' })}, ${formatUiTime(date, locale, { hour: '2-digit', minute: '2-digit', hour12: false })}`;
}

/**
 * The account row's line for a blocked account (docs/routing-account-health-design.md §8 item 2).
 */
export function AccountHealthBlockLine({ block, now = Date.now() }: { block: AccountHealthBlock; now?: number }) {
  const qc = useQueryClient();
  const message = useToast();
  const { t, resolved } = useLocale();
  const classified = block.kind !== 'UNCLASSIFIED_ADMISSION';
  const product = (block.engine && PRODUCT[block.engine]) || t('settings.accountHealthTheProvider');
  const check = useMutation({
    mutationFn: () => checkAgain(block.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ACCOUNT_HEALTH_QUERY_KEY });
      message.success(t('settings.accountHealthCheckingAgain'));
    },
    onError: (error: Error) => { message.error(t('settings.accountHealthCheckFailed'), error.message); },
  });
  const held = isClaudeHold(block.said);
  const lead = held ? t('settings.accountHealthClaudeHold') : block.line ? block.line : classified
    ? (block.said
        ? t('settings.accountHealthNeedsActionSaid', { product, said: block.said })
        : t('settings.accountHealthNeedsActionRefused', { product }))
    : t('settings.accountHealthNotUsedFailedRuns', { count: String(block.trips + 1) });
  // Trying a held account again changes nothing, so its line offers the appeal instead of the next try.
  const next = held ? null : block.trialRunning
    ? t('settings.accountHealthTryingNow')
    : block.nextTrialAt ? t('settings.accountHealthTriedAgainAt', { time: pauseResumeTime(block.nextTrialAt, now, resolved) }) : null;
  return (
    <div className="re-health" role="status">
      <span className={`re-health-text${classified ? ' needs-action' : ''}`}>
        {[lead, t('settings.accountHealthSince', { since: sinceLabel(block.since, resolved) }), next].filter(Boolean).join(' · ')}
        {held && <>{' · '}<a href={CLAUDE_HOLD_URL} target="_blank" rel="noreferrer">{t('sessions.failureClaudeHoldAppeal')} ↗</a></>}
      </span>
      <Button size="small" className="re-health-check" loading={check.isPending} onClick={() => check.mutate()}>
        {t('settings.machineSetupCheckAgain')}
      </Button>
    </div>
  );
}

/** The line for one runner sign-in, drawn only while it is blocked. */
export function AccountHealthLine({ runnerId, engine, account }: { runnerId: string; engine: string; account: string }) {
  const { data } = useQuery(accountHealthQuery);
  const block = runnerAccountBlock(data?.blocks, runnerId, engine, account);
  return block ? <AccountHealthBlockLine block={block} /> : null;
}

/** Which of this runner's sign-ins Anthropic has on hold: signed in, and refused, so neither available nor next. One
 *  whose login is gone reads Signed out instead. */
export function useClaudeHolds(runnerId: string): (engine: string, account: { id: string; auth: string } | undefined) => boolean {
  const { data } = useQuery(accountHealthQuery);
  return (engine, account) =>
    account?.auth === 'yes' && isClaudeHold(runnerAccountBlock(data?.blocks, runnerId, engine, account.id)?.said);
}

/** The line for a key (or a Claude pool member, which is a key): `provider:<id>`, drawn only while it is blocked. */
export function AccountHealthProviderLine({ providerId }: { providerId: string }) {
  const { data } = useQuery(accountHealthQuery);
  const block = data?.blocks?.find((b) => b.providerId === providerId && b.scopeModel === '');
  return block ? <AccountHealthBlockLine block={block} /> : null;
}

/** The line for a Codex pool login: `pool-login:<pool>:<account>`. */
export function AccountHealthLoginLine({ poolId, accountId }: { poolId: string; accountId: string }) {
  const { data } = useQuery(accountHealthQuery);
  const block = data?.blocks?.find((b) => b.poolId === poolId && b.account === accountId && b.scopeModel === '');
  return block ? <AccountHealthBlockLine block={block} /> : null;
}
