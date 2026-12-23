/**
 * The Personal group of Settings: each page's nav label and address. The settings on those pages, with the title and
 * one-line description each row shows, are PERSONAL_SETTINGS in @orbit/shared (settingsIndex.ts), where the server
 * reads them too (docs/settings-from-conversation-design.md §6); they are re-exported here for the pages and search.
 */
export { PERSONAL_SETTINGS, translationEnabledDescription, type PersonalSetting } from '@orbit/shared';

export const PROFILE_PAGE = { path: '/settings/profile', label: 'Profile' } as const;

export const PERSONAL_PAGES = [
  { path: '/settings/general', label: 'General' },
  { path: '/settings/notifications', label: 'Notifications' },
  { path: '/settings/appearance', label: 'Appearance' },
  { path: '/settings/shared-links', label: 'Shared links' },
  { path: '/settings/access-tokens', label: 'Access tokens' },
  { path: '/settings/secrets', label: 'Secrets' },
] as const;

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
  { path: '/settings/storage', label: 'Storage' },
  // The account's Orbit Cloud sandboxes: its switch, every sandbox with its history, and core-hours
  // (docs/sandbox-design.md §9).
  { path: '/settings/sandboxes', label: 'Sandboxes' },
] as const;

/**
 * Providers → Model routing: each model's tier beside how its runs went, and the account's routing switches (Route
 * by tier, Optimize For). It holds what Model tiers and the Routing report were.
 */
export const MODEL_ROUTING_PAGE = { path: '/settings/providers/routing', label: 'Model routing' } as const;

/** The Integrations group of Settings: each connected service's page, its nav label and address. */
export const INTEGRATION_PAGES = [
  { path: '/settings/integrations/feishu', label: 'Feishu' },
  { path: '/settings/integrations/github', label: 'GitHub' },
] as const;
