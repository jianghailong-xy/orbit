import {
  DINGTALK_SESSION_MODEL_SETTING,
  PERSONAL_SETTINGS,
  SETTING_ROWS,
  UI_LANGUAGES,
  isTieredSettingKey,
  isTranslationLanguage,
  t as englishT,
  translationLanguageName,
  type PlainMessageKey,
  type SettingTier,
  type TieredSettingKey,
  type createTranslator,
} from '@orbit/shared';
import { MODEL_ROUTING_PAGE, PERSONAL_PAGES, PROFILE_PAGE, RESOURCE_PAGES } from '../pages/settings/settingsIndex';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * Settings from a conversation on the web (docs/settings-from-conversation-design.md §6, §8): the words a
 * SETTINGS_CHANGE card, an `orbit-settings:` link card and a changed Settings row are drawn with, and the rules with
 * no component in them — where a setting is in Settings, and how a value reads there.
 */

/** The words in the UI language, from the catalog keys every client reads. */
export const settingsChangeCopy = (t: TranslateFn = englishT) => ({
  heading: (count: number) => t('sessions.approvalSettingsHeading', { count }),
  newSessionsOnly: t('sessions.approvalSettingsNewSessionsOnly'),
  agentSays: (why: string) => t('sessions.approvalSettingsAgentSays', { why }),
  foot: t('sessions.approvalSettingsFoot'),
  save: t('sessions.approvalSaveChanges'),
  chat: t('sessions.approvalChatEmoji'),
  declinePlaceholder: t('sessions.approvalSettingsDeclinePlaceholder'),
  declineReason: t('sessions.ownerRequestDeclineReasonLabel'),
  decline: t('sessions.ownerRequestDecline'),
  keep: t('sessions.ownerRequestKeepIt'),
  notRecorded: t('sessions.ownerRequestNotRecorded'),
  changed: (count: number) => t('sessions.approvalSettingsChanged', { count }),
  undo: t('common.undo'),
  undone: t('sessions.approvalSettingsUndone'),
  declined: t('sessions.ownerRequestDeclined'),
  stale: t('sessions.approvalSettingsStale'),
  openInSettings: t('sessions.approvalSettingsOpen'),
  turnedOn: t('sessions.approvalSettingsTurnedOn'),
  turnedOff: t('sessions.approvalSettingsTurnedOff'),
  setFrom: t('sessions.approvalSettingsSetFrom'),
  theGuide: t('sessions.approvalSettingsTheGuide'),
  aConversation: t('sessions.approvalSettingsAConversation'),
  untitledConversation: t('sessions.approvalSettingsUntitled'),
  saved: t('sessions.approvalSettingsSaved'),
  saveFailed: t('sessions.approvalSettingsSaveFailed'),
});

export const SETTINGS_CHANGE_COPY = settingsChangeCopy();

/** A setting a card can change: a preference, or the DingTalk bot's model for new sessions, which is the bot's own. */
export type CardSettingKey = TieredSettingKey | typeof DINGTALK_SESSION_MODEL_SETTING;

/** One change on a card, as the request's payload holds it (apiserver owner-requests/settings-change.ts). */
export interface SettingsChangeEntry {
  key: CardSettingKey;
  from: unknown;
  to: unknown;
  tier: SettingTier;
}

/** The changes a SETTINGS_CHANGE request carries, in the order filed. Entries naming no known key are left out. */
export function settingsChangesOf(payload: unknown): SettingsChangeEntry[] {
  const changes = (payload as { changes?: unknown } | null | undefined)?.changes;
  if (!Array.isArray(changes)) return [];
  return changes.filter(
    (entry): entry is SettingsChangeEntry =>
      !!entry && typeof entry === 'object'
      && ((entry as { key?: unknown }).key === DINGTALK_SESSION_MODEL_SETTING || isTieredSettingKey((entry as { key?: unknown }).key as string)),
  );
}

/** The section of its page each General row is drawn under (GeneralPage.tsx); a page with no sections has none. */
const SECTIONS: Readonly<Record<string, PlainMessageKey>> = {
  defaultPermissionMode: 'settings.sectionNewSessions',
  promptSuggestions: 'settings.sectionNewSessions',
  promptOptimizer: 'settings.sectionNewSessions',
  recaps: 'settings.sectionNewSessions',
  translationEnabled: 'settings.sectionTranslation',
  translationLanguage: 'settings.sectionTranslation',
  agentLanguage: 'settings.sectionTranslation',
  translationBilingual: 'settings.sectionTranslation',
  enableOrchestration: 'settings.sectionOrchestration',
  cardFreeTaskCreates: 'settings.sectionOrchestration',
  acceptBetaUpdates: 'settings.updates',
};

/** The keys with no row of their own in Settings, by title. */
const ROWLESS_TITLES: Readonly<Partial<Record<TieredSettingKey, PlainMessageKey>>> = {
  coordinatorLivenessWindowSeconds: 'sessions.approvalSettingsLivenessWindow',
  defaultModel: 'settings.providersDefaultModel',
  defaultModels: 'sessions.approvalSettingsDefaultModels',
  defaultEffort: 'sessions.approvalSettingsDefaultEffort',
};

/** A row's title in the UI language, by its anchor. */
export function settingPlaceTitle(place: Pick<SettingPlace, 'anchor' | 'title'>, t: TranslateFn = englishT): string {
  const key = (PERSONAL_SETTINGS as Record<string, { titleKey?: PlainMessageKey }>)[place.anchor]?.titleKey;
  return key ? t(key) : place.title;
}

/** A key's title as the card shows it, row or not. */
export function settingTitle(key: CardSettingKey, t: TranslateFn = englishT): string {
  if (key === DINGTALK_SESSION_MODEL_SETTING) return t('sessions.approvalSettingsDingTalkModel');
  const row = SETTING_ROWS[key];
  if (row.anchor) return settingPlaceTitle({ anchor: row.anchor, title: row.title }, t);
  const rowless = ROWLESS_TITLES[key];
  return rowless ? t(rowless) : row.title;
}

/** A Settings row, found by its anchor or by the preference key it writes. */
export interface SettingPlace {
  key: TieredSettingKey | null;
  anchor: string;
  title: string;
  path: string;
}

/**
 * The row an `orbit-settings:` link or a key names: its title, the page it is on and its anchor there. Either
 * spelling is taken — the server links by key (`orbit-settings:translationAgentLanguage`), a row's anchor may differ
 * (`agentLanguage`). Null for a name with no row in Settings.
 */
export function settingPlace(name: string): SettingPlace | null {
  if (isTieredSettingKey(name)) {
    const row = SETTING_ROWS[name];
    return row.path && row.anchor ? { key: name, anchor: row.anchor, title: row.title, path: row.path } : null;
  }
  const setting = (PERSONAL_SETTINGS as Record<string, { anchor: string; path: string; title: string }>)[name];
  if (!setting) return null;
  return { key: settingKeyOfAnchor(setting.anchor), anchor: setting.anchor, title: setting.title, path: setting.path };
}

/** The preference key a Settings row writes, or null for a row that writes none. */
export function settingKeyOfAnchor(anchor: string): TieredSettingKey | null {
  for (const [key, row] of Object.entries(SETTING_ROWS)) if (row.anchor === anchor) return key as TieredSettingKey;
  return null;
}

/** `Settings › General › Translation`: where a row is, as the card and the link card name it. */
export function settingPathLabel(place: Pick<SettingPlace, 'anchor' | 'path'>, t: TranslateFn = englishT): string {
  const page = [PROFILE_PAGE, ...PERSONAL_PAGES, ...RESOURCE_PAGES, MODEL_ROUTING_PAGE].find(
    (p) => p.path === place.path,
  );
  const section = SECTIONS[place.anchor];
  return [t('settings.title'), page && t(page.labelKey), section && t(section)].filter(Boolean).join(' › ');
}

/** A key's place in Settings as the card names it, or null for a key with no Settings row (the composer's defaults). */
export function keyPathLabel(key: CardSettingKey, t: TranslateFn = englishT): string | null {
  if (key === DINGTALK_SESSION_MODEL_SETTING) return null;
  const row = SETTING_ROWS[key];
  return row.path && row.anchor ? settingPathLabel({ anchor: row.anchor, path: row.path }, t) : null;
}

const THEME_LABELS: Readonly<Record<string, PlainMessageKey>> = {
  system: 'settings.system', light: 'settings.light', dark: 'settings.dark',
};
const OPTIMIZE_LABEL_KEYS: Readonly<Record<string, PlainMessageKey>> = {
  cost: 'settings.optimizeCost', balance: 'settings.optimizeBalance', intelligence: 'settings.optimizeIntelligence',
};
const MODE_LABELS: Readonly<Record<string, PlainMessageKey>> = {
  default: 'settings.feishuGroupModeDefault',
  plan: 'settings.feishuGroupModePlan',
  acceptEdits: 'settings.feishuGroupModeAcceptEdits',
  auto: 'settings.feishuGroupModeAuto',
  dontAsk: 'settings.feishuGroupModeDontAsk',
  bypassPermissions: 'settings.feishuGroupModeBypass',
};

/** A value as the Settings page shows it: `Chinese (Simplified)`, not `zh-Hans`; `On`, not `true`. */
export function settingValueLabel(key: CardSettingKey, value: unknown, t: TranslateFn = englishT): string {
  const named = (labels: Readonly<Record<string, PlainMessageKey>>) => {
    const label = labels[value as string];
    return label ? t(label) : String(value);
  };
  if (typeof value === 'boolean') return t(value ? 'common.on' : 'common.off');
  switch (key) {
    case 'translationLanguage':
    case 'translationAgentLanguage':
      return isTranslationLanguage(value) ? translationLanguageName(value, t) : String(value);
    case 'theme':
      return named(THEME_LABELS);
    case 'uiLanguage':
      return value === 'system'
        ? t('settings.system')
        : UI_LANGUAGES.find((language) => language.code === value)?.name ?? String(value);
    case 'optimizeFor':
      return named(OPTIMIZE_LABEL_KEYS);
    case 'defaultPermissionMode':
      return named(MODE_LABELS);
    case 'defaultEffort':
      return value ? String(value) : t('sessions.approvalSettingsEngineDefault');
    case 'defaultModel':
      return value ? String(value) : t('common.none');
    case 'defaultModels': {
      const entries = Object.entries((value ?? {}) as Record<string, string>);
      return entries.length > 0 ? entries.map(([provider, model]) => `${provider}: ${model}`).join(', ') : t('common.none');
    }
    case DINGTALK_SESSION_MODEL_SETTING: {
      // The server names the key or pool and the engine: `Company gateway · Claude Code`.
      const choice = value as { label: string; model: string | null } | null;
      return choice ? `${choice.label} · ${choice.model ?? t('settings.providersDefaultModel')}` : t('settings.dingtalkSessionModelWorkspace');
    }
    case 'subagentBlockedProviders':
      return Array.isArray(value) && value.length > 0 ? value.join(', ') : t('common.none');
    default:
      return value === null || value === undefined ? t('sessions.approvalSettingsDefault') : String(value);
  }
}

/** One setting's mark from `GET /users/me` (design §5.3): the conversation it was changed from, when, and what it was. */
export interface SettingChangedBy {
  sessionId: string;
  requestId: string;
  at: string;
  from: unknown;
  sessionTitle: string | null;
}

/** A setting's mark when it was changed from one of the guide's cards (`changedByGuide`): the Ask, when, and what it was. */
export interface SettingChangedByGuide {
  askId: string;
  at: string;
  from: unknown;
}

/** The first words of a changed row's line: a switch was turned on or off; any other value was set. */
export function changedByLead(mark: Pick<SettingChangedBy, 'from'>, t: TranslateFn = englishT): string {
  if (typeof mark.from !== 'boolean') return t('sessions.approvalSettingsSetFrom');
  return t(mark.from ? 'sessions.approvalSettingsTurnedOff' : 'sessions.approvalSettingsTurnedOn');
}
