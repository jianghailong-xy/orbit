import type { ReactElement, ReactNode } from 'react';
import type { SandboxDayUsage } from '@orbit/shared';
import { Tooltip } from '../../components/ui/Tooltip';
import { useLocale } from '../../lib/locale';
import { chartNumber, chartTop, coreHoursLine, dayLabel, daysInMonth, monthLabel } from '../../lib/sandboxRows';

/**
 * Settings → Sandboxes' charts: a month's core-hours by day, and each active sandbox's share as a bar. One series
 * in the accent; what is still adding (today) is the lighter step. Each mark names its value to a screen reader and on
 * hover or focus.
 */

function Tip({ children, value, label }: { children: ReactElement; value: string; label: string }) {
  const content: ReactNode = (
    <span className="sandbox-chart-tip">
      <b>{value}</b>
      <span>{label}</span>
    </span>
  );
  return (
    <Tooltip content={content} delay={100}>
      {children}
    </Tooltip>
  );
}

/** The top and half-way gridlines with their ticks, and the baseline. */
function Grid({ top }: { top: number }) {
  return (
    <div className="sandbox-chart-grid" aria-hidden>
      {[top, top / 2, 0].map((tick, i) => (
        <span key={i} style={{ bottom: `${(tick / top) * 100}%` }}>
          <i>{chartNumber(tick)}</i>
        </span>
      ))}
    </div>
  );
}

const height = (value: number, top: number) => `${Math.max(2, (value / top) * 100)}%`;

/**
 * A month's core-hours by day (the browser's time zone's): a slot for every day of the month. For the current month (`today !== null`), future
 * days stay empty and today is the lighter step, still adding. Only the busiest day and today print their value.
 */
export function DailyChart({
  month,
  days,
  today,
  unitLabel = 'sandbox',
}: {
  month: string;
  days: readonly SandboxDayUsage[];
  today: number | null;
  unitLabel?: 'sandbox' | 'service';
}) {
  const { t, resolved: locale } = useLocale();
  const count = daysInMonth(month);
  const byDay = new Map(days.map((d) => [Number(d.day.slice(8, 10)), d]));
  const top = chartTop(Math.max(0, ...days.map((d) => d.coreHours)));
  const busiest = days.reduce<SandboxDayUsage | undefined>((best, d) => (best && best.coreHours >= d.coreHours ? best : d), undefined);
  const columns = { gridTemplateColumns: `repeat(${count}, 1fr)` };
  return (
    <div className="sandbox-chart" role="group" aria-label={t('settings.sandboxesByDayAria', { month: monthLabel(month, locale) })}>
      <div className="sandbox-chart-title">{t('settings.sandboxesByDay')}</div>
      <div className="sandbox-chart-plot" style={columns}>
        <Grid top={top} />
        {Array.from({ length: count }, (_, i) => {
          const day = i + 1;
          if (today !== null && day > today) return <span key={day} className="sandbox-chart-slot" data-future />;
          const isToday = today !== null && day === today;
          const usage = byDay.get(day);
          const value = coreHoursLine(usage?.coreHours ?? 0, t, locale);
          const dayText = dayLabel(month, day, locale);
          const baseDay = isToday ? t('settings.sandboxesDaySoFar', { day: dayText }) : dayText;
          const label = usage
            ? unitLabel === 'service'
              ? `${baseDay} · ${usage.services ?? 0} ${(usage.services ?? 0) === 1 ? 'service' : 'services'}`
              : `${baseDay} · ${t('settings.sandboxesDaySandboxes', { count: usage.sandboxes })}`
            : baseDay;
          return (
            <Tip key={day} value={value} label={label}>
              <span className="sandbox-chart-slot" tabIndex={0} aria-label={`${label}: ${value}`} data-day={day}>
                {usage && usage.coreHours > 0 && (
                  <span className="sandbox-chart-col" data-now={isToday || undefined} style={{ height: height(usage.coreHours, top) }}>
                    {(usage === busiest || isToday) && <span className="sandbox-chart-value">{chartNumber(usage.coreHours)}</span>}
                  </span>
                )}
              </span>
            </Tip>
          );
        })}
      </div>
      <div className="sandbox-chart-axis sandbox-chart-days" style={columns} aria-hidden>
        {Array.from({ length: count }, (_, i) => {
          const day = i + 1;
          const isToday = today !== null && day === today;
          // The 1st, every week after it, and today (when viewing this month); a week's label too close to today yields.
          const shown = isToday || (day % 7 === 1 && (today === null || Math.abs(day - today) > 2));
          return (
            <span key={day} data-now={isToday || undefined}>
              {shown ? (isToday ? t('settings.sandboxesToday') : dayLabel(month, day, locale)) : ''}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** A sandbox's share of the month as a thin bar against the largest share, so the rows compare as bars. */
export function ShareBar({ coreHours, largest }: { coreHours: number; largest: number }) {
  return (
    <span className="sandbox-share" aria-hidden>
      <span style={{ width: `${coreHours > 0 && largest > 0 ? Math.max(2, (coreHours / largest) * 100) : 0}%` }} />
    </span>
  );
}
