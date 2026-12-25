import { useState } from 'react';
import { LeftOutlined, RightOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import type { SandboxUsageView } from '@orbit/shared';
import { api } from '../api';
import { Dialog } from '../components/ui/Dialog';
import { Spinner } from '../components/ui/Spinner';
import { englishTranslator, useLocale } from '../lib/locale';
import { coreHoursLine, coreHoursNumber, monthLabel, shiftMonth } from '../lib/sandboxRows';
import { DailyChart } from './settings/SandboxUsageCharts';

/** The menu's entry on Admin → Users. */
export const SANDBOX_USAGE = englishTranslator.t('admin.sandboxUsageMenu');

/**
 * One account's sandbox usage for an administrator (`GET /admin/sandboxes/usage/:userId`), drawn as its own
 * Settings → Sandboxes draws it: a month's core-hours with its chart by UTC day, stepping back month by month. Below,
 * every month with any usage, so an account that used none this month still shows when it last did.
 */
export function AdminSandboxUsageDialog({ user, onClose }: { user: { id: string; name: string; email: string }; onClose: () => void }) {
  const { t, resolved } = useLocale();
  const usage = useQuery({
    queryKey: ['admin', 'sandboxes', 'usage', user.id],
    queryFn: () => api<SandboxUsageView>(`/admin/sandboxes/usage/${user.id}`),
  });
  const [monthsBack, setMonthsBack] = useState(0);
  const current = usage.data?.months[0]?.month;
  const viewed = current ? shiftMonth(current, -monthsBack) : null;
  const data = viewed ? usage.data?.months.find((m) => m.month === viewed) : undefined;
  const isCurrent = monthsBack === 0;
  const used = (usage.data?.months ?? []).filter((m) => m.coreHours > 0);

  return (
    <Dialog className="admin-user-dialog" title={t('admin.sandboxUsageTitle')} open onClose={onClose} width={560}>
      <div className="admin-user-form admin-drive-quota">
        <div className="admin-drive-quota-who">
          {user.name} · {user.email}
        </div>
        {usage.isPending ? (
          <Spinner />
        ) : usage.isError ? (
          <p className="admin-signin-error" role="alert">
            {t('admin.sandboxUsageLoadError', { error: usage.error.message })}
          </p>
        ) : viewed ? (
          <>
            <div className="sandbox-hero admin-sandbox-usage" data-usage-month={viewed}>
              <div className="sandbox-hero-header">
                <div className="sandbox-hero-label">
                  {isCurrent
                    ? t('admin.sandboxUsageMonthSoFar', { month: monthLabel(viewed, resolved) })
                    : monthLabel(viewed, resolved)}
                </div>
                <div className="sandbox-hero-nav">
                  <button type="button" className="sandbox-hero-nav-btn" aria-label={t('admin.sandboxUsagePrevMonth')} onClick={() => setMonthsBack((n) => n + 1)}>
                    <LeftOutlined />
                  </button>
                  <button
                    type="button"
                    className="sandbox-hero-nav-btn"
                    aria-label={t('admin.sandboxUsageNextMonth')}
                    disabled={isCurrent}
                    onClick={() => setMonthsBack((n) => Math.max(0, n - 1))}
                  >
                    <RightOutlined />
                  </button>
                </div>
              </div>
              <div className="sandbox-hero-figure">
                {coreHoursNumber(data?.coreHours ?? 0, resolved)}
                <span className="sandbox-hero-unit">{t('admin.sandboxUsageCoreHoursUnit')}</span>
              </div>
              <DailyChart month={viewed} days={data?.days ?? []} today={isCurrent ? new Date(usage.data.asOf).getUTCDate() : null} />
            </div>
            <div className="admin-sandbox-usage-months">
              <div className="admin-signin-hint">{t('admin.sandboxUsageMonthsWithUsage')}</div>
              {used.length === 0 ? (
                <div className="admin-signin-hint">{t('admin.sandboxUsageNeverRun')}</div>
              ) : (
                <ul>
                  {used.map((m) => (
                    <li key={m.month}>
                      <button
                        type="button"
                        aria-current={m.month === viewed ? 'true' : undefined}
                        onClick={() => setMonthsBack(monthsBetween(m.month, current!))}
                      >
                        <span>{monthLabel(m.month, resolved)}</span>
                        <span>{coreHoursLine(m.coreHours, t, resolved)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="admin-signin-hint">
              {t('admin.sandboxUsageFootNote')}
            </div>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

/** How many months `earlier` is before `later`, both `YYYY-MM`. */
function monthsBetween(earlier: string, later: string): number {
  const at = (month: string) => {
    const [year, index] = month.split('-').map(Number);
    return year * 12 + index;
  };
  return at(later) - at(earlier);
}
