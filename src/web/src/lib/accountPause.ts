import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { formatUiDate, formatUiTime, type UiLanguage } from '@orbit/shared';
import { englishTranslator, type Translator } from './locale';

type TranslateFn = Translator['t'];
const pickT = (t?: TranslateFn): TranslateFn => (typeof t === 'function' ? t : englishTranslator.t);
const pickLocale = (locale?: UiLanguage): UiLanguage => (locale === 'en' || locale === 'zh-Hans' ? locale : 'en');

export const accountIsPaused = (until: string | null | undefined, now = Date.now()): boolean =>
  !!until && Date.parse(until) > now;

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
