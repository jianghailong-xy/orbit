import type { UiLanguage } from '@orbit/shared';
import { resolveUserUiLanguage, type UiLanguageReader } from '../common/ui-language';

/**
 * Fallback locale for a Feishu/Lark app when the bot owner's `uiLanguage` is `'system'` and no
 * `ClientVersion.locale` has been recorded yet (docs/design/language-switching.md §2):
 *   - `FEISHU` (open.feishu.cn) -> `'zh-Hans'`
 *   - `LARK` (open.larksuite.com) -> `'en'`
 */
export function platformDefaultFeishuLocale(platform: string | null | undefined): UiLanguage {
  return platform === 'FEISHU' ? 'zh-Hans' : 'en';
}

/**
 * Resolve the Feishu bot's UI locale for DMs, group chats, open-access non-owner DMs, cards, and
 * card callbacks:
 *   bot owner's explicit `uiLanguage` -> latest `ClientVersion.locale` -> `FeishuApp.platform`.
 *
 * Strictly read-only: never mutates `User` or any other row.
 */
export function resolveFeishuLocale(
  prisma: UiLanguageReader | null | undefined,
  ownerId: string,
  platform: string | null | undefined,
): Promise<UiLanguage> {
  return resolveUserUiLanguage(prisma, ownerId, platformDefaultFeishuLocale(platform));
}
