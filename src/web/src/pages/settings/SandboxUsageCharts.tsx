import type { ReactElement, ReactNode } from 'react';
import type { SandboxDayUsage } from '@orbit/shared';
import { Tooltip } from '../../components/ui/Tooltip';
import { chartNumber, chartTop, coreHoursLine, dayLabel, daysInMonth, monthLabel, monthSlots } from '../../lib/sandboxRows';

/**
 * Settings → Sandboxes' charts (docs/mocks/sandboxes-page-rethink board 03): this month by UTC day, each sandbox's
 * share as a bar, and the months. One series in the accent; what is still adding (today, this month) is the lighter
 * step. Each mark names its value to a screen reader and on hover or focus; the page's rows list the same figures.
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
 * This month's core-hours by UTC day: a slot for every day of the month, so the empty ones on the right say how far
 * into it we are. Today is the lighter step, still adding. Only the busiest day and today print their value.
 */
export function DailyChart({ month, days, today }: { month: string; days: readonly SandboxDayUsage[]; today: number }) {
  const count = daysInMonth(month);
  const byDay = new Map(days.map((d) => [Number(d.day.slice(8, 10)), d]));
  const top = chartTop(Math.max(0, ...days.map((d) => d.coreHours)));
  const busiest = days.reduce<SandboxDayUsage | undefined>((best, d) => (best && best.coreHours >= d.coreHours ? best : d), undefined);
  const columns = { gridTemplateColumns: `repeat(${count}, 1fr)` };
  return (
    <div className="sandbox-chart" role="group" aria-label={`Core-hours by day, ${monthLabel(month)}`}>
      <div className="sandbox-chart-title">By day</div>
      <div className="sandbox-chart-plot" style={columns}>
        <Grid top={top} />
        {Array.from({ length: count }, (_, i) => {
          const day = i + 1;
          if (day > today) return <span key={day} className="sandbox-chart-slot" data-future />;
          const usage = byDay.get(day);
          const value = coreHoursLine(usage?.coreHours ?? 0);
          const label = `${dayLabel(month, day)}${day === today ? ', so far' : ''}${usage ? ` · ${usage.sandboxes} sandbox${usage.sandboxes === 1 ? '' : 'es'}` : ''}`;
          return (
            <Tip key={day} value={value} label={label}>
              <span className="sandbox-chart-slot" tabIndex={0} aria-label={`${label}: ${value}`} data-day={day}>
                {usage && usage.coreHours > 0 && (
                  <span className="sandbox-chart-col" data-now={day === today || undefined} style={{ height: height(usage.coreHours, top) }}>
                    {(usage === busiest || day === today) && <span className="sandbox-chart-value">{chartNumber(usage.coreHours)}</span>}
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
          // The 1st, every week after it, and today; a week's label too close to today's gives way to it.
          const shown = day === today || (day % 7 === 1 && Math.abs(day - today) > 2);
          return (
            <span key={day} data-now={day === today || undefined}>
              {shown ? (day === today ? 'Today' : dayLabel(month, day)) : ''}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The months, one column each, oldest first and ending with this month (the lighter step, still adding). An earlier
 * month's column opens its row, as pressing the row does.
 */
export function MonthChart({
  months,
  current,
  open,
  onOpen,
}: {
  months: ReadonlyArray<{ month: string; coreHours: number }>;
  current: string;
  open: string | null;
  onOpen: (month: string) => void;
}) {
  const slots = monthSlots(months, current);
  const byMonth = new Map(months.map((m) => [m.month, m.coreHours]));
  const top = chartTop(Math.max(0, ...slots.map((s) => byMonth.get(s) ?? 0)));
  const columns = { gridTemplateColumns: `repeat(${slots.length}, 1fr)` };
  return (
    <div className="sandbox-chart sandbox-month-chart" role="group" aria-label="Core-hours by month">
      <div className="sandbox-chart-plot" style={columns}>
        <Grid top={top} />
        {slots.map((slot) => {
          const coreHours = byMonth.get(slot) ?? 0;
          const now = slot === current;
          const value = coreHoursLine(coreHours);
          const label = `${monthLabel(slot)}${now ? ', so far' : ''}`;
          const column = coreHours > 0 && (
            <span className="sandbox-chart-col" data-now={now || undefined} style={{ height: height(coreHours, top) }}>
              <span className="sandbox-chart-value">{chartNumber(coreHours)}</span>
            </span>
          );
          return (
            <Tip key={slot} value={value} label={label}>
              {now || coreHours === 0 ? (
                <span className="sandbox-chart-slot" tabIndex={0} aria-label={`${label}: ${value}`}>
                  {column}
                </span>
              ) : (
                <button
                  type="button"
                  className="sandbox-chart-slot"
                  aria-label={`${label}: ${value}`}
                  aria-expanded={open === slot}
                  data-open={open === slot || undefined}
                  onClick={() => onOpen(slot)}
                >
                  {column}
                </button>
              )}
            </Tip>
          );
        })}
      </div>
      <div className="sandbox-chart-axis" style={columns} aria-hidden>
        {slots.map((slot) => (
          <span key={slot} data-now={slot === current || undefined}>
            {new Date(`${slot}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })}
          </span>
        ))}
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
