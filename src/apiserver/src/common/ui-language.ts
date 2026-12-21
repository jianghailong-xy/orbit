import { createTranslator, englishMessages, type UiLanguage } from '@orbit/shared';
import { messages as chineseMessages } from '@orbit/shared/i18n/zh-Hans';

/** Human-facing server builders receive a resolved locale. Both catalogs are loaded at startup. */
export function uiTranslator(language: UiLanguage) {
  return createTranslator(language, language === 'zh-Hans' ? chineseMessages : englishMessages);
}
