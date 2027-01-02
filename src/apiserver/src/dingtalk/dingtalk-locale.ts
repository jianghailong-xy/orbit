import type { UiLanguage } from '@orbit/shared';
import { resolveUserUiLanguage, type UiLanguageReader } from '../common/ui-language';

/**
 * Resolve the DingTalk bot's UI locale for status cards and reaction labels:
 *   bot owner's explicit `uiLanguage` -> latest `ClientVersion.locale` -> `'zh-Hans'`.
 *
 * Strictly read-only: never mutates `User` or any other row.
 */
export function resolveDingTalkLocale(
  prisma: UiLanguageReader | null | undefined,
  ownerId: string,
): Promise<UiLanguage> {
  return resolveUserUiLanguage(prisma, ownerId, 'zh-Hans');
}
