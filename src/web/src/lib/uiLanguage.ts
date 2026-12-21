import { createTranslator, englishMessages, type UiLanguage } from '@orbit/shared';

/** Resolve the English catalog immediately and fetch the Chinese catalog only on demand. */
export async function loadUiTranslator(language: UiLanguage) {
  if (language === 'en') return createTranslator(language, englishMessages);
  const { messages } = await import('@orbit/shared/i18n/zh-Hans');
  return createTranslator(language, messages);
}
