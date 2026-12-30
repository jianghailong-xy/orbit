import type { UiLanguage } from './locales.js';

export function formatUiDate(value: Date | number, locale: UiLanguage, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }): string {
  return new Intl.DateTimeFormat(locale, options).format(value);
}

export function formatUiTime(value: Date | number, locale: UiLanguage, options: Intl.DateTimeFormatOptions = { timeStyle: 'short' }): string {
  return new Intl.DateTimeFormat(locale, options).format(value);
}

export function formatUiRelativeTime(value: number, unit: Intl.RelativeTimeFormatUnit, locale: UiLanguage): string {
  return new Intl.RelativeTimeFormat(locale).format(value, unit);
}

export function formatUiNumber(value: number, locale: UiLanguage, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(locale, options).format(value);
}
