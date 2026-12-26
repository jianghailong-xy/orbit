import { PERSONAL_SETTINGS } from './settingsIndex';
import { DEFAULT_AGENT_LANGUAGE, DEFAULT_TRANSLATION_LANGUAGE } from './translation';

/** Default account/platform liveness window for the G3 Platform Dead-Man's Switch (2 hours). */
export const DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS = 7_200;
/** Shortest optional account-level coordinator liveness window (5 minutes). */
export const MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS = 300;
/** Longest optional account-level coordinator liveness window (7 days). */
export const MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS = 604_800;

/**
 * Settings from a conversation (docs/settings-from-conversation-design.md §3): every preference key an agent may
 * propose, in one of three tiers. The apiserver's filing route, the runner's tool descriptions and the clients read
 * this one table. A key of `UpdatePreferencesDto` (src/apiserver/src/users/dto.ts) that is in no tier fails the
 * census in settingsTiers.spec.ts, so a new preference cannot be added without placing it here.
 *
 *   1  Personal               proposed, then a card
 *   2  Defaults for new work  proposed, then a card that says it applies to new sessions only
 *   3  Agent reach            only the narrowing direction (§3.2) may be proposed; widening is the owner's alone
 */
export type SettingTier = 1 | 2 | 3;

export const SETTING_TIER_KEYS = {
  1: [
    'theme',
    'uiLanguage',
    'translationEnabled',
    'translationLanguage',
    'translationAgentLanguage',
    'translationBilingual',
    'notifySessionFinished',
    'notifyAgentMessage',
    'coordinatorLivenessWindowSeconds',
    'recaps',
    'promptSuggestions',
    'promptOptimizer',
    'acceptBetaUpdates',
  ],
  // `optimizeFor` landed after the design's table was written (2026-11-19, account-wide Optimize For). Like
  // `modelRouting` it decides how new work is routed, and it gives agents no more reach, so it is tier 2.
  // `relaxBlockedPins` (docs/routing-account-health-design.md §7.5) decides where pinned work runs while its account
  // cannot: routing, like `modelRouting`, and inside the owner's SubAgent provider limits, so no more reach: tier 2.
  2: ['defaultModel', 'defaultModels', 'defaultEffort', 'modelRouting', 'optimizeFor', 'relaxBlockedPins'],
  // `cardFreeTaskCreates` landed after the table too (Settings › General, "Tasks a session files without asking"). It
  // decides how many tasks a session files without asking the owner, so it is agent reach: tier 3.
// `sandboxesEnabled` (Settings › Sandboxes, docs/sandbox-design.md §3) decides whether agents may create and wake
// Orbit Cloud sandboxes for the account, so it is agent reach: tier 3. Turning it off stops what runs.
// `previewsEnabled` (Settings › Sandboxes, docs/cloud-services-design.md §6) decides whether agents may expose
// preview URLs for the account, so it is agent reach too: tier 3. Turning it off removes the preview tools.
// `servicesEnabled` (Settings › Services, docs/cloud-services-design.md §6) decides whether agents may deploy and
// manage hosted services for the account, so it is agent reach too: tier 3.
  3: ['enableOrchestration', 'defaultPermissionMode', 'subagentBlockedProviders', 'cardFreeTaskCreates', 'sandboxesEnabled', 'previewsEnabled', 'servicesEnabled'],
} as const satisfies Record<SettingTier, readonly string[]>;

export type TieredSettingKey = (typeof SETTING_TIER_KEYS)[SettingTier][number];

/** Each key's tier, read off SETTING_TIER_KEYS. */
export const SETTING_TIERS: Readonly<Record<TieredSettingKey, SettingTier>> = Object.fromEntries(
  ([1, 2, 3] as const).flatMap((tier) => SETTING_TIER_KEYS[tier].map((key) => [key, tier])),
) as Record<TieredSettingKey, SettingTier>;

export function isTieredSettingKey(key: string): key is TieredSettingKey {
  return Object.prototype.hasOwnProperty.call(SETTING_TIERS, key);
}

/** The tier of a key, or undefined for a key that is not in the table (and so cannot be proposed). */
export function settingTier(key: string): SettingTier | undefined {
  return isTieredSettingKey(key) ? SETTING_TIERS[key] : undefined;
}

/**
 * What each key reads as when the account never wrote it, as the server reads it where the setting acts. A proposal's
 * `from` is the stored value or this one, so asking for what is already in effect is a no-op, and a direction is
 * judged against the value that is really in force (an absent `enableOrchestration` is on).
 */
export const SETTING_DEFAULTS: Readonly<Record<TieredSettingKey, unknown>> = {
  theme: 'system',
  uiLanguage: 'system',
  translationEnabled: false,
  translationLanguage: DEFAULT_TRANSLATION_LANGUAGE,
  translationAgentLanguage: DEFAULT_AGENT_LANGUAGE,
  translationBilingual: false,
  notifySessionFinished: true,
  notifyAgentMessage: true,
  coordinatorLivenessWindowSeconds: DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  recaps: true,
  promptSuggestions: true,
  promptOptimizer: true,
  // Off unless explicitly true (docs/runner-beta-updates-design.md).
  acceptBetaUpdates: false,
  defaultModel: null,
  defaultModels: {},
  defaultEffort: '',
  // On unless explicitly false, as the apiserver reads it (common/model-routing-switch.ts).
  modelRouting: true,
  optimizeFor: 'balance',
  // Off unless explicitly true, as the apiserver reads it (tasks/task-route-decision.ts).
  relaxBlockedPins: false,
  enableOrchestration: true,
  // The apiserver's DEFAULT_PERMISSION_MODE (common/permission-mode.ts).
  defaultPermissionMode: 'auto',
  subagentBlockedProviders: [],
  // The apiserver's DEFAULT_CARD_FREE_TASK_CREATES (runner-api/session-create-allowance.ts).
  cardFreeTaskCreates: 8,
  // On unless explicitly false, as the apiserver reads it (managed-runners/managed-sandbox-capacity.ts).
  sandboxesEnabled: true,
  // On unless explicitly false, as the apiserver reads it where a preview is admitted
  // (docs/cloud-services-design.md §6): agents may propose turning it off, never on.
  previewsEnabled: true,
  // On unless explicitly false, as the apiserver reads it where a hosted service is admitted
  // (docs/cloud-services-design.md §6): agents may propose turning it off, never on.
  servicesEnabled: true,
};

/** A key's value in force: the stored one, or its default when the account never wrote it. */
export function settingValueInForce(key: TieredSettingKey, preferences: Readonly<Record<string, unknown>>): unknown {
  const stored = preferences[key];
  return stored === undefined || stored === null ? SETTING_DEFAULTS[key] : stored;
}

/** The two permission modes a proposal may move `defaultPermissionMode` to (§3.2). */
export const NARROWING_PERMISSION_MODES: readonly string[] = ['plan', 'default'];

/**
 * Whether changing `key` from `from` to `to` gives agents more reach (design §3.2). Only tier 3 has a direction; a
 * tier 1 or 2 change never widens.
 *
 *   enableOrchestration       true → false narrows; false → true widens
 *   subagentBlockedProviders  adding providers and removing none narrows; removing any provider widens
 *   defaultPermissionMode     a new value of plan or default narrows; any other new value widens
 *   cardFreeTaskCreates       the count in force after the change (null or absent is the default) greater than the
 *                             count before it widens; an equal or lower count, 0 included, narrows
 *   sandboxesEnabled          true → false narrows; false → true widens
 *   previewsEnabled           true → false narrows; false → true widens
 *   servicesEnabled           true → false narrows; false → true widens
 *
 * `defaultPermissionMode` is ranked by those two values on purpose, not by an order of all six modes: whether
 * `dontAsk` is stricter than `acceptEdits` depends on the engine and the allow-list.
 */
export function widensAgentReach(key: TieredSettingKey, from: unknown, to: unknown): boolean {
  switch (key) {
    case 'enableOrchestration':
    case 'sandboxesEnabled':
    case 'previewsEnabled':
    case 'servicesEnabled':
      return to === true && from !== true;
    case 'subagentBlockedProviders': {
      const kept = new Set(Array.isArray(to) ? to : []);
      return (Array.isArray(from) ? from : []).some((provider) => !kept.has(provider));
    }
    case 'defaultPermissionMode':
      return !NARROWING_PERMISSION_MODES.includes(to as string);
    case 'cardFreeTaskCreates':
      return cardFreeTaskCreatesInForce(to) > cardFreeTaskCreatesInForce(from);
    default:
      return false;
  }
}

function cardFreeTaskCreatesInForce(value: unknown): number {
  return typeof value === 'number' ? value : (SETTING_DEFAULTS.cardFreeTaskCreates as number);
}

/**
 * Where each key is changed in Settings: the row's title and page, and its anchor there. The titles and pages are
 * PERSONAL_SETTINGS', where a key has a Personal row. `path` and `anchor` are null for a key with no row of its own
 * there: the composer's defaults, and the SubAgent providers list, which is on every Agent's settings.
 */
export interface SettingRow {
  title: string;
  path: string | null;
  anchor: string | null;
}

const row = (setting: { title: string; path: string; anchor: string }): SettingRow =>
  ({ title: setting.title, path: setting.path, anchor: setting.anchor });

export const SETTING_ROWS: Readonly<Record<TieredSettingKey, SettingRow>> = {
  theme: row(PERSONAL_SETTINGS.theme),
  uiLanguage: row(PERSONAL_SETTINGS.uiLanguage),
  translationEnabled: row(PERSONAL_SETTINGS.translationEnabled),
  translationLanguage: row(PERSONAL_SETTINGS.translationLanguage),
  translationAgentLanguage: row(PERSONAL_SETTINGS.agentLanguage),
  translationBilingual: row(PERSONAL_SETTINGS.translationBilingual),
  notifySessionFinished: row(PERSONAL_SETTINGS.notifySessionFinished),
  notifyAgentMessage: row(PERSONAL_SETTINGS.notifyAgentMessage),
  coordinatorLivenessWindowSeconds: { title: 'Coordinator liveness window', path: null, anchor: null },
  recaps: row(PERSONAL_SETTINGS.recaps),
  promptSuggestions: row(PERSONAL_SETTINGS.promptSuggestions),
  promptOptimizer: row(PERSONAL_SETTINGS.promptOptimizer),
  acceptBetaUpdates: row(PERSONAL_SETTINGS.acceptBetaUpdates),
  defaultModel: { title: 'Default model', path: null, anchor: null },
  defaultModels: { title: 'Default model per provider', path: null, anchor: null },
  defaultEffort: { title: 'Default effort', path: null, anchor: null },
  modelRouting: row(PERSONAL_SETTINGS.modelRouting),
  optimizeFor: row(PERSONAL_SETTINGS.optimizeFor),
  relaxBlockedPins: row(PERSONAL_SETTINGS.relaxBlockedPins),
  enableOrchestration: row(PERSONAL_SETTINGS.enableOrchestration),
  defaultPermissionMode: row(PERSONAL_SETTINGS.defaultPermissionMode),
  subagentBlockedProviders: row(PERSONAL_SETTINGS.subagentBlockedProviders),
  cardFreeTaskCreates: row(PERSONAL_SETTINGS.cardFreeTaskCreates),
  sandboxesEnabled: row(PERSONAL_SETTINGS.sandboxesEnabled),
  previewsEnabled: row(PERSONAL_SETTINGS.previewsEnabled),
  servicesEnabled: row(PERSONAL_SETTINGS.servicesEnabled),
};

/** The link a reply puts on a setting's name; clients open Settings on its row (design §6), or null when it has no row. */
export function settingLink(key: TieredSettingKey): string | null {
  const entry = SETTING_ROWS[key];
  return entry.path !== null && entry.anchor !== null ? `orbit-settings:${key}` : null;
}

/** One refused key in a `403 SETTING_OWNER_ONLY` body (design §6). */
export interface SettingOwnerOnlyEntry {
  key: TieredSettingKey;
  title: string;
  path: string | null;
  link: string | null;
}

export const SETTING_OWNER_ONLY = 'SETTING_OWNER_ONLY';

/** The `403 SETTING_OWNER_ONLY` body for the keys a proposal would widen (design §6). */
export function settingOwnerOnlyBody(keys: readonly TieredSettingKey[]): {
  code: typeof SETTING_OWNER_ONLY;
  message: string;
  settings: SettingOwnerOnlyEntry[];
} {
  const settings = keys.map((key) => ({
    key,
    title: SETTING_ROWS[key].title,
    path: SETTING_ROWS[key].path,
    link: settingLink(key),
  }));
  return { code: SETTING_OWNER_ONLY, message: settingOwnerOnlyMessage(keys), settings };
}

function settingOwnerOnlyMessage(keys: readonly TieredSettingKey[]): string {
  const names = keys.map((key) => `"${SETTING_ROWS[key].title}"`);
  if (keys.length === 1) {
    return keys[0] === 'enableOrchestration' || keys[0] === 'sandboxesEnabled' || keys[0] === 'previewsEnabled' || keys[0] === 'servicesEnabled'
      ? `${names[0]} gives agents more reach; only you can turn it on, in Settings.`
      : `This change to ${names[0]} gives agents more reach; only you can make it, in Settings.`;
  }
  return `These changes give agents more reach; only you can make them, in Settings: ${names.join(', ')}.`;
}

/** The card's title, which the server writes (design §5.1): "Change 1 setting?", "Change 2 settings?". */
export function settingsChangeTitle(count: number): string {
  return `Change ${count} setting${count === 1 ? '' : 's'}?`;
}
