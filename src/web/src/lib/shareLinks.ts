import { formatUiDate, type UiLanguage } from '@orbit/shared';
import type { ShareLink } from '../api';
import { englishTranslator, type Translator } from './locale';
import { cardAgo } from './cardAgo';

/**
 * The words and small facts the Share dialog and Settings → Shared links both say about a public
 * link (docs/share-links-design.md §2, §8), so the two cannot drift apart.
 */

/** The public address of a link — what its owner copies and hands out. */
export const publicLinkUrl = (token: string): string => `${window.location.origin}/s/${token}`;

/** The same page as its owner's Preview opens it: `?preview=1`, which the link does not count as a
 *  view (its root page passes the flag on to the server). */
export const previewUrl = (token: string): string => `${publicLinkUrl(token)}?preview=1`;

/** "Oct 2", the way the dialog and the list name a day. */
export const shortDate = (iso: string, locale: UiLanguage = 'en'): string =>
  formatUiDate(new Date(iso), locale, { month: 'short', day: 'numeric' });

/** "Viewed 14 times · last 2h ago", or "Not opened yet". Only opening the root page counts. */
export function viewsLine(
  link: Pick<ShareLink, 'viewCount' | 'lastViewedAt'>,
  now: number,
  t: Translator['t'] = englishTranslator.t,
): string {
  if (link.viewCount === 0) return t('settings.shareNotOpenedYet');
  return link.lastViewedAt
    ? t('settings.shareViewedCountLast', { count: link.viewCount, ago: cardAgo(link.lastViewedAt, now, t) })
    : t('settings.shareViewedCount', { count: link.viewCount });
}

/** Expires: Never (the default) or a number of days from now; expiring ends the link. */
export const EXPIRY_CHOICES: readonly {
  value: string;
  label: string;
  labelKey:
    | 'settings.accessTokensExpiryNever'
    | 'settings.shareExpiry1Day'
    | 'settings.shareExpiry7Days'
    | 'settings.shareExpiry30Days';
  days: number | null;
}[] = [
  { value: 'never', label: 'Never', labelKey: 'settings.accessTokensExpiryNever', days: null },
  { value: '1', label: '1 day', labelKey: 'settings.shareExpiry1Day', days: 1 },
  { value: '7', label: '7 days', labelKey: 'settings.shareExpiry7Days', days: 7 },
  { value: '30', label: '30 days', labelKey: 'settings.shareExpiry30Days', days: 30 },
];

/** "N link(s)"-style counts: "1 message", "77 messages". */
export const countOf = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

/**
 * What a link lets a visitor see, one chip per layer it includes, in the dialog's order. The first
 * is the root's own content, which every link includes. Conversations and a wiki's Footnotes are the
 * chips to notice: they can carry command output and file contents.
 */
export function includeChips(
  link: Pick<ShareLink, 'kind' | 'include'> & { root?: { port?: number } },
  t: Translator['t'] = englishTranslator.t,
): { label: string; warn?: true }[] {
  const on = (layer: keyof ShareLink['include'], fallback: boolean) => link.include[layer] ?? fallback;
  if (link.kind === 'PREVIEW' || link.kind === 'SERVICE') {
    return [
      {
        label: link.root?.port
          ? t('settings.shareLayerPreviewPort', { port: String(link.root.port) })
          : link.kind === 'SERVICE'
            ? 'Hosted app'
            : t('settings.shareLayerLivePreview'),
      },
    ];
  }
  if (link.kind === 'SESSION') {
    return [
      { label: t('settings.shareLayerMessages') },
      ...(on('toolOutput', true) ? [{ label: t('settings.shareLayerToolOutputChip') }] : []),
    ];
  }
  if (link.kind === 'ASK') return [{ label: t('settings.shareLayerMessages') }];
  if (link.kind === 'WIKI') {
    return [
      { label: t('settings.shareLayerDocuments') },
      ...(on('footnotes', false) ? [{ label: t('settings.shareLayerFootnotes'), warn: true as const }] : []),
    ];
  }
  return [
    { label: t('settings.shareLayerOverview') },
    ...(link.kind === 'PROJECT' && on('taskPages', true) ? [{ label: t('settings.shareLayerTaskPages') }] : []),
    ...(on('commentsAndFiles', false) ? [{ label: t('settings.shareLayerCommentsChip') }] : []),
    ...(on('conversations', false) ? [{ label: t('settings.shareLayerConversations'), warn: true as const }] : []),
  ];
}
