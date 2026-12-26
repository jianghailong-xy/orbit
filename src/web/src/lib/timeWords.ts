import { t as englishT, type createTranslator, type UiLanguage } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** The locale dates are written in: the browser's own while the interface is English, else the interface's. */
export const dateLocales = (language: UiLanguage): string[] => (language === 'en' ? [] : [language]);

/**
 * A span as the English helpers write it (`45s`, `3m 12s`, `2h 5m`, `3d 4h`: checkDuration, formatSpan,
 * formatThinkingDuration, wikiDuration), in the interface's language. Anything else keeps its own words.
 */
export function spanWords(span: string, t: TranslateFn = englishT): string {
  const parts = /^(\d+)([smhd])(?: (\d+)([smh]))?$/.exec(span);
  if (!parts) return span;
  const [, count, unit, rest, restUnit = ''] = parts;
  switch (unit + restUnit) {
    case 's':
      return t('sessions.ownerRequestSpanSeconds', { count });
    case 'm':
      return t('sessions.ownerRequestSpanMinutes', { count });
    case 'ms':
      return t('sessions.transcriptSpanMinutesSeconds', { minutes: count, seconds: rest });
    case 'h':
      return t('sessions.ownerRequestSpanHours', { count });
    case 'hm':
      return t('sessions.ownerRequestSpanHoursMinutes', { hours: count, minutes: rest });
    case 'd':
      return t('sessions.ownerRequestSpanDays', { count });
    case 'dh':
      return t('sessions.ownerRequestSpanDaysHours', { days: count, hours: rest });
    default:
      return span;
  }
}
