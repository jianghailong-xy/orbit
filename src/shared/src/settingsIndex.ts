import type { MessageKey, MessageParams } from './i18n/generated/keys';

/** A catalog message key that takes no interpolation parameters (safe for static titles and descriptions). */
export type PlainMessageKey = {
  [K in MessageKey]: MessageParams[K] extends undefined ? K : never;
}[MessageKey];

/**
 * The Personal group of Settings' rows, as words: each setting's title, the page it is on and the one-line description
 * its row shows. The web's pages draw their rows from here and Settings' search box searches it, so a setting's copy
 * has one home (docs/mocks/settings-redesign, board-2 note 2). It lives in shared so the server can name a row too: a
 * refused settings proposal links the row the owner changes it on (docs/settings-from-conversation-design.md §6).
 *
 * Canonical English `title` and `description` stay intact for agent-facing `SETTING_ROWS` / `settingsView()`; localized
 * UI surfaces read `titleKey` and `descriptionKey` when present (docs/design/language-switching.md).
 *
 * `anchor` is the row's name on its page (the web's SettingsRow `anchor`): search scrolls to it and flashes it.
 */
export type PersonalSetting = {
  readonly anchor: string;
  readonly path: string;
  readonly title: string;
  readonly description?: string;
  readonly titleKey?: PlainMessageKey;
  readonly descriptionKey?: PlainMessageKey;
};

const setting = <K extends string>(
  anchor: K,
  path: string,
  title: string,
  description?: string,
  keys?: { readonly titleKey?: PlainMessageKey; readonly descriptionKey?: PlainMessageKey },
): PersonalSetting & { anchor: K } => ({
  anchor,
  path,
  title,
  description,
  ...(keys?.titleKey ? { titleKey: keys.titleKey } : {}),
  ...(keys?.descriptionKey ? { descriptionKey: keys.descriptionKey } : {}),
});

/** The Translate conversations row's line, naming the language agents work in ("Agents work in"). */
export function translationEnabledDescription(agentLanguage: string): string {
  return `Agents read and write in ${agentLanguage}; you write and read in your language. Your messages are translated before the agent gets them, its replies before you see them. Tool calls, output and code stay as they are.`;
}

export const PERSONAL_SETTINGS = {
  defaultPermissionMode: setting(
    'defaultPermissionMode',
    '/settings/general',
    'Default permission mode',
    'The mode a new session starts in, unless the composer picks another.',
    { titleKey: 'settings.defaultPermissionMode', descriptionKey: 'settings.defaultPermissionModeShort' },
  ),
  // Providers → Model routing, beside the model tiers they route by.
  modelRouting: setting(
    'modelRouting',
    '/settings/providers/routing',
    'Route by tier',
    'Task runs and SubAgents run on a model of the tier their work needs.',
    { titleKey: 'settings.routeByTier', descriptionKey: 'settings.routeByTierShort' },
  ),
  optimizeFor: setting(
    'optimizeFor',
    '/settings/providers/routing',
    'Optimize For',
    'What to favour when a model is picked at a tier.',
    { titleKey: 'settings.optimizeFor', descriptionKey: 'settings.optimizeForDescription' },
  ),
  // docs/routing-account-health-design.md §7.5: off by default; the providers the owner blocked stay out either way.
  relaxBlockedPins: setting(
    'relaxBlockedPins',
    '/settings/providers/routing',
    'Run pinned tasks elsewhere',
    "When the account a task is pinned to can't run, let it run on another account. Providers you've blocked stay out either way.",
    { titleKey: 'settings.runPinnedElsewhere', descriptionKey: 'settings.runPinnedElsewhereDescription' },
  ),
  subagentBlockedProviders: setting(
    'subagentBlockedProviders',
    '/settings/providers/routing',
    'SubAgent providers',
    'Block specific providers from running SubAgents and model routing on this account.',
    { titleKey: 'settings.subagentBlockedProviders', descriptionKey: 'settings.subagentBlockedProvidersDescription' },
  ),
  promptSuggestions: setting(
    'promptSuggestions',
    '/settings/general',
    'Suggested replies',
    "When a Claude turn ends, the empty message box offers what you'd probably type next.",
    { titleKey: 'settings.suggestedReplies', descriptionKey: 'settings.suggestedRepliesShort' },
  ),
  // Board docs/mocks/prompt-optimizer frame 1: right under Suggested replies.
  promptOptimizer: setting(
    'promptOptimizer',
    '/settings/general',
    'Prompt optimizer',
    "Show an Optimize button in the composer. DeepSeek rewrites your draft with this session's context; you review it before it replaces the draft.",
    { titleKey: 'settings.promptOptimizer', descriptionKey: 'settings.promptOptimizerDescription' },
  ),
  // docs/runner-beta-updates-design.md: off unless explicitly true; the last row of Settings › General.
  acceptBetaUpdates: setting(
    'acceptBetaUpdates',
    '/settings/general',
    'Beta updates',
    'Your runners, Orbit Cloud included, and the Mac app install beta releases as they ship. Off: each stays on its release until a stable release is out.',
    { titleKey: 'settings.betaUpdates', descriptionKey: 'settings.betaUpdatesDescription' },
  ),
  recaps: setting(
    'recaps',
    '/settings/general',
    'Session recaps',
    'Session lists show a one-line summary of each conversation instead of its raw last reply.',
    { titleKey: 'settings.sessionRecaps', descriptionKey: 'settings.sessionRecapsShort' },
  ),
  enableOrchestration: setting(
    'enableOrchestration',
    '/settings/general',
    'Let sessions orchestrate',
    'Sessions can start and manage other sessions, and manage agents and runners, via the orbit MCP tools.',
    { titleKey: 'settings.letSessionsOrchestrate', descriptionKey: 'settings.letSessionsOrchestrateShort' },
  ),
  cardFreeTaskCreates: setting(
    'cardFreeTaskCreates',
    '/settings/general',
    'Tasks a session files without asking',
    'After this many, each task a session creates waits for your OK on a card. 0 asks for every one.',
    { titleKey: 'settings.cardFreeTaskCreates', descriptionKey: 'settings.cardFreeTaskCreatesShort' },
  ),
  // Settings › Translation (docs/mocks/session-translation, frames 1 and 2): between New sessions and Orchestration.
  translationEnabled: setting(
    'translationEnabled',
    '/settings/general',
    'Translate conversations',
    translationEnabledDescription('English'),
    { titleKey: 'settings.translateConversations' },
  ),
  translationLanguage: setting(
    'translationLanguage',
    '/settings/general',
    'Your language',
    'What you write in, and what replies are shown in.',
    { titleKey: 'settings.yourLanguage', descriptionKey: 'settings.yourLanguageDescription' },
  ),
  translationBilingual: setting('translationBilingual', '/settings/general', 'Show both languages', undefined, {
    titleKey: 'settings.showBothLanguages',
  }),
  agentLanguage: setting('agentLanguage', '/settings/general', 'Agents work in', 'What the agent receives and answers in.', {
    titleKey: 'settings.agentsWorkIn',
    descriptionKey: 'settings.agentsWorkInDescription',
  }),
  notifySessionFinished: setting(
    'notifySessionFinished',
    '/settings/notifications',
    'When a session finishes',
    'Alert your devices when a session you started finishes on its own or fails for good. Task, coordinator and agent-started sessions stay quiet; Project done still rings.',
    { titleKey: 'settings.notifySessionFinished', descriptionKey: 'settings.notifySessionFinishedDescription' },
  ),
  // This browser's own switch (docs/web-push-design.md): a row only where the server sends web push, so search finds it
  // only there too (settingsSearch's `webPush`).
  browserNotifications: setting(
    'browserNotifications',
    '/settings/notifications',
    'Notifications in this browser',
    'Show Orbit alerts on this computer, even with no Orbit tab open.',
    { titleKey: 'settings.browserNotifications', descriptionKey: 'settings.browserNotificationsDescription' },
  ),
  notifyAgentMessage: setting(
    'notifyAgentMessage',
    '/settings/notifications',
    'When an agent asks for you',
    'Let a running agent alert your devices itself — to ask something only you can answer, or to report what you were waiting for. At most one per session per minute.',
    { titleKey: 'settings.notifyAgentMessage', descriptionKey: 'settings.notifyAgentMessageDescription' },
  ),
  theme: setting('theme', '/settings/appearance', 'Theme', 'Synced to your account across devices.', {
    titleKey: 'settings.theme',
    descriptionKey: 'settings.themeDescription',
  }),
  uiLanguage: setting('uiLanguage', '/settings/appearance', 'Language', 'Language used by Orbit.', {
    titleKey: 'settings.language',
    descriptionKey: 'settings.languageDescription',
  }),
  // The Name row's caption stays NAME_CAPTION in the web's ProfilePage.tsx, where the iOS copy-parity test reads it.
  photo: setting('photo', '/settings/profile', 'Photo', undefined, { titleKey: 'settings.photo' }),
  name: setting('name', '/settings/profile', 'Name', undefined, { titleKey: 'settings.name' }),
  email: setting('email', '/settings/profile', 'Email', undefined, { titleKey: 'settings.email' }),
  // Settings › Sandboxes (docs/sandbox-design.md §3, §9): the account's own switch. A page of Settings only where the
  // server has sandboxes.
  sandboxesEnabled: setting(
    'sandboxesEnabled',
    '/settings/sandboxes',
    'Sandboxes',
    'Agents can create Orbit Cloud sandboxes and wake stopped Linux sandboxes for this account. Turning this off stops every running sandbox. Linux disks are kept for 30 days. Android devices are discarded. Windows and macOS sandboxes are discarded with their files and installed programs.',
    { titleKey: 'settings.sandboxes', descriptionKey: 'settings.sandboxesDescription' },
  ),
  // Settings › Sandboxes (docs/cloud-services-design.md §6): the account's own preview switch, beside Sandboxes.
  // Agents may propose turning it off, never on (settingsTiers.ts tier 3).
  previewsEnabled: setting(
    'previewsEnabled',
    '/settings/sandboxes',
    'Previews',
    'Agents can expose a port of a running Linux sandbox on a preview URL for this account. Turning this off removes the preview tools from their sessions.',
    { titleKey: 'settings.previews', descriptionKey: 'settings.previewsDescription' },
  ),
  // Settings › Apps (docs/cloud-services-design.md §6): the account's own hosted services switch.
  // Agents may propose turning it off, never on (settingsTiers.ts tier 3). The switch is on
  // '/settings/apps'; this path moves there once the native clients' cards name that page too.
  servicesEnabled: setting(
    'servicesEnabled',
    '/settings/sandboxes',
    'Apps',
    'Agents can deploy and manage hosted apps for this account. Turning this off prevents new deploys and removes the app hosting tools from their sessions.',
    { titleKey: 'settings.services', descriptionKey: 'settings.servicesDescription' },
  ),
  storedFiles: setting(
    'storedFiles',
    '/settings/storage',
    'Storage used',
    'All the files this account keeps, the Drive and everything else, each counted once however many sessions use it.',
    { titleKey: 'settings.storedFiles', descriptionKey: 'settings.storedFilesDescription' },
  ),
} as const;
