import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { formatUiDate, formatUiTime, type UiLanguage } from '@orbit/shared';
import { englishTranslator, type Translator } from './locale';
import type { PlanUsageDisplayRow } from './planUsage';

type TranslateFn = Translator['t'];
const pickT = (t?: TranslateFn): TranslateFn => (typeof t === 'function' ? t : englishTranslator.t);
const pickLocale = (locale?: UiLanguage): UiLanguage => (locale === 'en' || locale === 'zh-Hans' ? locale : 'en');

export const accountIsPaused = (until: string | null | undefined, now = Date.now()): boolean =>
  !!until && Date.parse(until) > now;

/** The pauses offered beside the quota's reset and a time of the reader's own. */
export const PAUSE_PRESETS = [
  { minutes: 60, key: 'projects.runnerPausePreset1h', label: '1 hour' },
  { minutes: 8 * 60, key: 'projects.runnerPausePreset8h', label: '8 hours' },
  { minutes: 24 * 60, key: 'projects.runnerPausePreset1d', label: '1 day' },
  { minutes: 3 * 24 * 60, key: 'projects.runnerPausePreset3d', label: '3 days' },
] as const;

/** The longest pause the server takes: 7 days. */
export const PAUSE_MAX_MINUTES = 7 * 24 * 60;

/** The pause that ends at `at`, in whole minutes and never before it; null when that is past or more than
 *  7 days away. */
export function pauseMinutesUntil(at: number, now: number): number | null {
  const minutes = Math.ceil((at - now) / 60_000);
  return minutes >= 1 && minutes <= PAUSE_MAX_MINUTES ? minutes : null;
}

export interface PauseReset {
  label: string;
  at: number;
}

/** The reset a pause can wait for: the weekly window's, else any other's, that a pause can reach. Of
 *  several, the last — the quota is whole again only then. Null when none is known. */
export function pauseReset(windows: PlanUsageDisplayRow[], now: number): PauseReset | null {
  const known = windows
    .map((row) => ({ label: row.label, at: Date.parse(row.window.resetsAt ?? '') }))
    .filter((reset) => pauseMinutesUntil(reset.at, now) !== null);
  const weekly = known.filter((reset) => /weekly/i.test(reset.label));
  return (weekly.length > 0 ? weekly : known).reduce<PauseReset | null>(
    (last, reset) => (!last || reset.at > last.at ? reset : last),
    null,
  );
}

/** Include the date across midnight, even when the pause is less than a day away. */
export function pauseResumeTime(until: string, now = Date.now(), locale?: UiLanguage): string {
  const lang = pickLocale(locale);
  const date = new Date(until);
  const today = new Date(now);
  const time = formatUiTime(date, lang, { hour: '2-digit', minute: '2-digit', hour12: false });
  return date.toDateString() === today.toDateString()
    ? time
    : `${formatUiDate(date, lang, { month: 'short', day: 'numeric' })}, ${time}`;
}

export function pauseRemaining(until: string, now = Date.now(), t?: TranslateFn): string {
  const tr = pickT(t);
  const minutes = Math.max(1, Math.ceil((Date.parse(until) - now) / 60_000));
  const hours = Math.floor(minutes / 60);
  if (hours) {
    const rest = minutes % 60;
    return rest
      ? tr('settings.accountPauseLeftHoursMinutes', { hours: String(hours), minutes: String(rest) })
      : tr('settings.accountPauseLeftHours', { hours: String(hours) });
  }
  return tr('settings.accountPauseLeftMinutes', { minutes: String(minutes) });
}

/** Keep an open row current, and re-read server selection when a pause expires. */
export function usePauseClock(until: string | null | undefined): number {
  const [now, setNow] = useState(Date.now);
  const qc = useQueryClient();
  useEffect(() => {
    if (!accountIsPaused(until)) { setNow(Date.now()); return; }
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      if (accountIsPaused(until, current)) {
        timer = setTimeout(tick, Math.min(30_000, Date.parse(until!) - current));
      } else {
        void qc.invalidateQueries({ queryKey: ['runners'] });
        void qc.invalidateQueries({ queryKey: ['providers'] });
      }
    };
    tick();
    return () => clearTimeout(timer);
  }, [until, qc]);
  return now;
}
