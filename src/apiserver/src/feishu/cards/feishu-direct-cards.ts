/**
 * The cards the bot answers the owner's direct messages with (docs/feishu-bot-design.md §7.3): the default-workspace
 * picker, and `status`. Card chrome follows the bot owner's resolved UI language; workspace names and session titles
 * are the owner's own words and go as they are.
 */
import type { UiLanguage } from '@orbit/shared';
import { uiTranslator } from '../../common/ui-language';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Element = Record<string, any>;

/** A card as Feishu's card JSON 2.0 takes it. */
export interface FeishuDirectCard {
  schema: '2.0';
  config: { update_multi: true; summary: { content: string } };
  header: { title: { tag: 'plain_text'; content: string }; template: string };
  body: { direction: 'vertical'; elements: Element[] };
}

/** The callback value of a default-workspace button: what the router reads back from the click. */
export const DEFAULT_WORKSPACE_ACTION = 'default-workspace';

/** At most this many workspaces are offered, and this many entries listed by `status`. */
export const DIRECT_CARD_MAX_ENTRIES = 20;

const plain = (content: string) => ({ tag: 'plain_text' as const, content });
const text = (content: string): Element => ({ tag: 'div', text: plain(content) });
const button = (label: string, behavior: Element): Element => ({ tag: 'button', text: plain(label), type: 'default', behaviors: [behavior] });
const openInOrbit = (url: string, label: string): Element => button(label, { type: 'open_url', default_url: url });

function card(title: string, template: string, elements: Element[]): FeishuDirectCard {
  return {
    schema: '2.0',
    config: { update_multi: true, summary: { content: title } },
    header: { title: plain(title), template },
    body: { direction: 'vertical', elements },
  };
}

/** No default workspace yet: one button per workspace; a click makes it the default (§7.3). */
export function renderWorkspacePickerCard(
  workspaces: ReadonlyArray<{ id: string; name: string }>,
  localeOrEventId: UiLanguage | string = 'en',
  eventId?: string,
): FeishuDirectCard {
  const locale: UiLanguage = localeOrEventId === 'zh-Hans' ? 'zh-Hans' : 'en';
  const callbackEventId = localeOrEventId === 'en' || localeOrEventId === 'zh-Hans' ? eventId : localeOrEventId;
  const { t } = uiTranslator(locale);
  return card(t('server.feishuPickerTitle'), 'blue', [
    text(t('server.feishuPickerBody')),
    ...workspaces.slice(0, DIRECT_CARD_MAX_ENTRIES).map((w) =>
      button(w.name, { type: 'callback', value: { kind: DEFAULT_WORKSPACE_ACTION, workspaceId: w.id, ...(callbackEventId ? { eventId: callbackEventId } : {}) } })),
  ]);
}

/** The picker once a workspace was chosen: what the default is now, and no buttons. */
export function renderWorkspaceChosenCard(name: string, localeOrStarting: UiLanguage | boolean = 'en', starting = false): FeishuDirectCard {
  const locale: UiLanguage = localeOrStarting === 'zh-Hans' ? 'zh-Hans' : 'en';
  if (typeof localeOrStarting === 'boolean') starting = localeOrStarting;
  const { t } = uiTranslator(locale);
  return card(t('server.feishuPickerChosenTitle'), 'green', [
    text(t(starting ? 'server.feishuPickerStartingBody' : 'server.feishuPickerChosenBody', { name })),
  ]);
}

/** One session waiting on the owner, with the owner items waiting in it; or one card of a session its reader does not see. */
export interface StatusEntry {
  title: string;
  ownerItems: string[];
  url: string;
}

/**
 * `status`: what waits on the owner, each with Open in Orbit (§7.3); with no button at all when Show Orbit in Feishu is
 * off (`showOrbit`, §15.2).
 */
export function renderStatusCard(
  entries: readonly StatusEntry[],
  showOrbit: boolean,
  locale: UiLanguage = 'en',
): FeishuDirectCard {
  const { t } = uiTranslator(locale);
  if (entries.length === 0) return card(t('server.feishuStatusEmptyTitle'), 'grey', [text(t('server.feishuStatusEmptyBody'))]);
  const shown = entries.slice(0, DIRECT_CARD_MAX_ENTRIES);
  const openLabel = t('server.feishuOpenInOrbit');
  const elements: Element[] = [];
  for (const entry of shown) {
    elements.push(text(entry.title));
    for (const item of entry.ownerItems) elements.push(text(`• ${item}`));
    if (showOrbit) elements.push(openInOrbit(entry.url, openLabel));
  }
  const more = entries.length - shown.length;
  if (more > 0) elements.push(text(t('server.feishuStatusMore', { count: String(more) })));
  return card(t('server.feishuStatusWaitingTitle', { count: String(entries.length) }), 'orange', elements);
}
