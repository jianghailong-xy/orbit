import { t as englishT, type createTranslator } from '@orbit/shared';
import { ago } from './watches';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** An `ago` line ("just now", "12m ago", "3h 20m ago") in the UI language. Anything else keeps its own words. */
export function localizedAgo(text: string, t: TranslateFn = englishT): string {
  if (text === 'just now') return t('sessions.ownerRequestJustNow');
  const parts = /^(\d+)([smhd])(?: (\d+)[mh])? ago$/.exec(text);
  if (!parts) return text;
  const [, count, unit, rest] = parts as unknown as [string, string, string, string | undefined];
  const span =
    unit === 's' ? t('sessions.ownerRequestSpanSeconds', { count })
      : unit === 'm' ? t('sessions.ownerRequestSpanMinutes', { count })
        : unit === 'h'
          ? rest ? t('sessions.ownerRequestSpanHoursMinutes', { hours: count, minutes: rest }) : t('sessions.ownerRequestSpanHours', { count })
          : rest ? t('sessions.ownerRequestSpanDaysHours', { days: count, hours: rest }) : t('sessions.ownerRequestSpanDays', { count });
  return t('sessions.ownerRequestAgo', { span });
}

/** `ago` (lib/watches) in the UI language, rounded as it rounds. */
export const cardAgo = (iso: string | null | undefined, now: number, t: TranslateFn = englishT): string =>
  localizedAgo(ago(iso, now), t);
