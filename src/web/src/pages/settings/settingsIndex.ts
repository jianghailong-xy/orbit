/**
 * The Personal group of Settings: each page's nav label and address. The settings on those pages, with the title and
 * one-line description each row shows, are PERSONAL_SETTINGS in @orbit/shared (settingsIndex.ts), where the server
 * reads them too (docs/settings-from-conversation-design.md §6); they are re-exported here for the pages and search.
 */
export { PERSONAL_SETTINGS, translationEnabledDescription, type PersonalSetting } from '@orbit/shared';

export const PROFILE_PAGE = { path: '/settings/profile', label: 'Profile', labelKey: 'settings.groupProfile' } as const;

export const PERSONAL_PAGES = [
  { path: '/settings/general', label: 'General', labelKey: 'settings.pageGeneral' },
  { path: '/settings/notifications', label: 'Notifications', labelKey: 'settings.pageNotifications' },
  { path: '/settings/appearance', label: 'Appearance', labelKey: 'settings.appearance' },
  { path: '/settings/shared-links', label: 'Shared links', labelKey: 'settings.pageSharedLinks' },
  { path: '/settings/access-tokens', label: 'Access tokens', labelKey: 'settings.pageAccessTokens' },
  { path: '/settings/secrets', label: 'Secrets', labelKey: 'settings.pageSecrets' },
] as const;

/** A team's audit log, for somebody who is an owner or an admin of a team (docs/team-design.md §8). */
export const TEAM_AUDIT_PAGE = { path: '/settings/team/audit-log', label: 'Audit log' } as const;

/** What a team shares and what each member used, for its owners (docs/mocks/team-accounts, board 13). */
export const TEAM_USAGE_PAGE = { path: '/settings/team/usage', label: 'Usage', labelKey: 'settings.pageTeamUsage' } as const;

/** A team's own part of Settings (docs/mocks/team-accounts 4 ⑱ and 7 ㉕㉙), under its name. Not there in a personal account. */
export const TEAM_PAGES = [
  { path: '/settings/team/members', label: 'Members' },
  { path: '/settings/team/visibility', label: 'Visibility' },
  { path: '/settings/team/github', label: 'Pushing to GitHub' },
] as const;

/**
 * The Resources group of Settings: account-level storage and Orbit Cloud sandboxes. Each page is left out of the nav
 * while the server has that feature off, and the group hides when neither is available.
 */
export const RESOURCE_PAGES = [
  // What this account keeps, Drive's quota and Trash included (docs/mocks/drive-settings-to-settings, Q3 A).
  { path: '/settings/storage', label: 'Storage', labelKey: 'settings.pageStorage' },
  // The account's Orbit Cloud sandboxes: its switch, every sandbox with its history, and core-hours
  // (docs/sandbox-design.md §9).
  { path: '/settings/sandboxes', label: 'Sandboxes', labelKey: 'settings.pageSandboxes' },
  // The account's Orbit Cloud hosted services (docs/cloud-services-design.md §6).
  { path: '/settings/apps', label: 'Apps', labelKey: 'settings.pageServices' },
  // The account's plan, balance and core-hours (docs/account-balance-design.md §6.6).
  { path: '/settings/billing', label: 'Billing', labelKey: 'settings.pageBilling' },
] as const;

/** The Resources pages this server has: Settings' nav and the account menu list the same ones. */
export const availableResourcePages = (has: { drive: boolean; sandboxes: boolean; services: boolean; billing: boolean }) =>
  RESOURCE_PAGES.filter(
    (page) =>
      (has.drive || page.path !== '/settings/storage') &&
      (has.sandboxes || page.path !== '/settings/sandboxes') &&
      (has.services || page.path !== '/settings/apps') &&
      (has.billing || page.path !== '/settings/billing'),
  );

/**
 * Providers → Model routing: each model's tier beside how its runs went, and the account's routing switches (Route
 * by tier, Optimize For). It holds what Model tiers and the Routing report were.
 */
export const MODEL_ROUTING_PAGE = { path: '/settings/providers/routing', label: 'Model routing', labelKey: 'settings.pageModelRouting' } as const;

/** The Integrations group of Settings: each connected service's page, its nav label and address. */
export const INTEGRATION_PAGES = [
  { path: '/settings/integrations/feishu', label: 'Feishu', labelKey: 'settings.pageFeishu' },
  { path: '/settings/integrations/dingtalk', label: 'DingTalk', labelKey: 'settings.pageDingTalk' },
  { path: '/settings/integrations/github', label: 'GitHub', labelKey: 'settings.pageGithub' },
] as const;
