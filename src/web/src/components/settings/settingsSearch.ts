import { createTranslator, englishMessages } from '@orbit/shared';
import {
  INTEGRATION_PAGES,
  MODEL_ROUTING_PAGE,
  PERSONAL_PAGES,
  PERSONAL_SETTINGS,
  PROFILE_PAGE,
  RESOURCE_PAGES,
  TEAM_AUDIT_PAGE,
  TEAM_PAGES,
  TEAM_USAGE_PAGE,
} from '../../pages/settings/settingsIndex';
import { vendorName, vendorOf } from '../ProviderGallery';
import { machineName } from '../../lib/machineSetup';
import {
  WIKI_MAINTENANCE,
  WIKI_REVIEW_MODE,
  wikiSettingsPath,
} from '../../lib/wikiReviewMode';

/** The settings on each wiki's page, by the anchor of the card that holds them (WikiSettingsPage). */
const WIKI_SETTINGS_ROWS = [
  { label: WIKI_REVIEW_MODE, anchor: 'review-mode' },
  { label: WIKI_MAINTENANCE, anchor: 'maintenance' },
] as const;

/**
 * Settings' search box (docs/mocks/settings-redesign, board-2 note 2): one query over all five groups —
 * Personal pages and the title and description of each setting on them, machine names and hostnames,
 * vendor names and key labels, workspace names and working directories. Each hit opens a page, and
 * names the row on it to flash (SettingsRow's `anchor`) when the match was a row's.
 */
export type SettingsHit = {
  key: string;
  label: string;
  /** A second line: where the match is, or what the row is. */
  detail?: string;
  to: string;
  anchor?: string;
};

export type SettingsHitGroup = {
  title: string;
  hits: SettingsHit[];
};

export type SettingsSearchSources = {
  runners: ReadonlyArray<{
    id: string;
    name: string;
    displayName?: string | null;
    hostname?: string | null;
    managed?: boolean;
  }>;
  /** The account's managed runner, named Orbit Cloud (machineName). */
  managedRunnerId?: string | null;
  keys: ReadonlyArray<{ id: string; label: string; presetSlug: string | null }>;
  workspaces: ReadonlyArray<{
    id: string;
    name: string;
    workDir?: string | null;
    machine?: string | null;
  }>;
  /** The server sends web push, so Notifications has its This browser row (docs/web-push-design.md). */
  webPush?: boolean;
  /** The server has Drive, so Storage is a page of Settings. */
  drive?: boolean;
  /** The server has Orbit Cloud sandboxes, so Sandboxes is a page of Settings. */
  sandboxes?: boolean;
  /** The reader is an owner or an admin of a team, so its audit log is a page of Settings. */
  audited?: boolean;
  /** The team this Settings window is in, whether the reader is an owner or an admin of it, and whether an owner. */
  team?: { name: string; manages: boolean; owns?: boolean } | null;
  /** The server has Orbit Cloud hosted services, so Services is a page of Settings. */
  services?: boolean;
  /** The server has billing on, so Billing is a page of Settings. */
  billing?: boolean;
  /** The account's wikis, each a page of the Wikis group, by the name it has everywhere. */
  wikis?: ReadonlyArray<{ slug: string; name: string; repository?: string | null }>;
};

const has = (text: string | null | undefined, needle: string): boolean => !!text && text.toLowerCase().includes(needle);

/** A long line cut so the match shows: from a little before it, when it is far in. */
export function around(text: string, query: string): string {
  const at = text.toLowerCase().indexOf(query.trim().toLowerCase());
  return at > 40 ? `…${text.slice(at - 24)}` : text;
}

const englishT = createTranslator('en', englishMessages).t;

export function searchSettings(query: string, sources: SettingsSearchSources, t = englishT): SettingsHitGroup[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const labelOf = (page: { label: string; labelKey: Parameters<typeof englishT>[0] }) => t(page.labelKey as 'settings.appearance');
  const pageMatches = (page: { label: string; labelKey: Parameters<typeof englishT>[0] }) => has(page.label, q) || has(labelOf(page), q);
  const pageLabel = new Map<string, string>([
    [PROFILE_PAGE.path, labelOf(PROFILE_PAGE)],
    ...PERSONAL_PAGES.map((page) => [page.path, labelOf(page)] as const),
    ...RESOURCE_PAGES.map((page) => [page.path, labelOf(page)] as const),
    [MODEL_ROUTING_PAGE.path, labelOf(MODEL_ROUTING_PAGE)],
  ]);
  const resourcePaths = new Set<string>(RESOURCE_PAGES.map((page) => page.path));
  // A row on Model routing is found under Providers, where that page is.
  const routingRows: SettingsHit[] = [];

  const resourceOff = (path: string) =>
    (path === '/settings/storage' && !sources.drive) ||
    (path === '/settings/sandboxes' && !sources.sandboxes) ||
    (path === '/settings/apps' && !sources.services) ||
    (path === '/settings/billing' && !sources.billing);
  const profile: SettingsHit[] = pageMatches(PROFILE_PAGE)
    ? [{ key: PROFILE_PAGE.path, label: labelOf(PROFILE_PAGE), to: PROFILE_PAGE.path }]
    : [];
  const personal: SettingsHit[] = PERSONAL_PAGES.filter((page) => pageMatches(page)).map((page) => ({
    key: page.path,
    label: labelOf(page),
    to: page.path,
  }));
  const teamPages = sources.team
    ? [...TEAM_PAGES, ...(sources.team.manages ? [TEAM_AUDIT_PAGE] : [])]
    : sources.audited
      ? [TEAM_AUDIT_PAGE]
      : [];
  const team: SettingsHit[] = teamPages
    .filter((page) => has(page.label, q))
    .map((page) => ({ key: page.path, label: page.label, to: page.path }));
  if (sources.team?.owns && pageMatches(TEAM_USAGE_PAGE))
    team.push({ key: TEAM_USAGE_PAGE.path, label: labelOf(TEAM_USAGE_PAGE), to: TEAM_USAGE_PAGE.path });
  const resources: SettingsHit[] = RESOURCE_PAGES.filter((page) => !resourceOff(page.path) && pageMatches(page)).map(
    (page) => ({
      key: page.path,
      label: labelOf(page),
      to: page.path,
    }),
  );
  for (const s of Object.values(PERSONAL_SETTINGS)) {
    if (s === PERSONAL_SETTINGS.browserNotifications && !sources.webPush) continue;
    if (resourceOff(s.path)) continue;
    const description = 'description' in s ? s.description : undefined;
    const localizedTitle = s.titleKey ? t(s.titleKey) : s.title;
    const localizedDescription = s.descriptionKey ? t(s.descriptionKey) : description;
    if (![s.title, description, localizedTitle, localizedDescription].some((text) => has(text, q))) continue;
    const bucket =
      s.path === MODEL_ROUTING_PAGE.path
        ? routingRows
        : s.path === PROFILE_PAGE.path
          ? profile
          : resourcePaths.has(s.path)
            ? resources
            : personal;
    bucket.push({
      key: `${s.path}#${s.anchor}`,
      label: localizedTitle,
      detail: localizedDescription && has(localizedDescription, q) ? around(localizedDescription, q) : description && has(description, q) ? around(description, q) : pageLabel.get(s.path),
      to: s.path,
      anchor: s.anchor,
    });
  }

  const integrations: SettingsHit[] = INTEGRATION_PAGES.filter((page) => pageMatches(page)).map((page) => ({
    key: page.path,
    label: labelOf(page),
    to: page.path,
  }));

  const machines: SettingsHit[] = [];
  for (const runner of sources.runners) {
    const name = machineName(runner, sources.managedRunnerId, t);
    const byName = has(name, q) || has(runner.name, q);
    if (!byName && !has(runner.hostname, q)) continue;
    machines.push({
      key: runner.id,
      label: name,
      detail: runner.hostname || undefined,
      to: `/settings/machines/${runner.id}`,
      anchor: byName ? 'name' : 'hostname',
    });
  }

  const providers: SettingsHit[] = [];
  const vendors = new Map<string, number>();
  for (const key of sources.keys) {
    const vendor = vendorOf(key.presetSlug);
    vendors.set(vendor, (vendors.get(vendor) ?? 0) + 1);
  }
  for (const [vendor, count] of vendors) {
    if (!has(vendorName(vendor), q)) continue;
    providers.push({
      key: `vendor:${vendor}`,
      label: vendorName(vendor),
      detail: t('settings.keysCount', { count }),
      to: `/settings/providers/${vendor}`,
    });
  }
  for (const key of sources.keys) {
    if (!has(key.label, q)) continue;
    const vendor = vendorOf(key.presetSlug);
    providers.push({
      key: `key:${key.id}`,
      label: key.label,
      detail: t('settings.vendorKey', { vendor: vendorName(vendor) }),
      to: `/settings/providers/${vendor}`,
      anchor: `key:${key.id}`,
    });
  }
  const poolsLabel = t('settings.pageAccountPools');
  if (has('Account pools', q) || has(poolsLabel, q))
    providers.push({
      key: 'pools',
      label: poolsLabel,
      to: '/settings/providers/pools',
    });
  // The page holds what Model tiers and the Routing report were, so their names find it too.
  const routingLabel = labelOf(MODEL_ROUTING_PAGE);
  if (['Model routing', 'Model tiers', 'Routing report', routingLabel].some((name) => has(name, q)))
    providers.push({
      key: 'routing',
      label: routingLabel,
      to: MODEL_ROUTING_PAGE.path,
    });
  providers.push(...routingRows);

  const workspaces: SettingsHit[] = [];
  for (const workspace of sources.workspaces) {
    const byName = has(workspace.name, q);
    if (!byName && !has(workspace.workDir, q)) continue;
    workspaces.push({
      key: workspace.id,
      label: workspace.name,
      detail: byName ? workspace.machine || undefined : workspace.workDir || undefined,
      to: `/settings/workspaces/${workspace.id}`,
      anchor: byName ? 'name' : 'workDir',
    });
  }

  // A wiki is found by its name or repository, and each of its settings once per wiki, named for the wiki.
  const wikis: SettingsHit[] = [];
  for (const wiki of sources.wikis ?? []) {
    const to = wikiSettingsPath(wiki.slug);
    if (has(wiki.name, q) || has(wiki.repository, q) || has('Wiki', q))
      wikis.push({ key: wiki.slug, label: wiki.name, detail: wiki.repository || undefined, to });
    for (const row of WIKI_SETTINGS_ROWS) {
      if (!has(row.label, q) && !has(`Wiki ${row.label}`, q)) continue;
      wikis.push({ key: `${wiki.slug}:${row.label}`, label: `${wiki.name} · ${row.label}`, to, anchor: row.anchor });
    }
  }

  const groups: SettingsHitGroup[] = [
    { title: t('settings.groupProfile'), hits: profile },
    { title: sources.team ? 'You' : t('settings.groupPersonal'), hits: personal },
    { title: sources.team?.name ?? 'Team', hits: team },
    { title: t('settings.groupResources'), hits: resources },
    { title: t('settings.groupIntegrations'), hits: integrations },
    { title: t('settings.groupProviders'), hits: providers },
    { title: t('settings.groupMachines'), hits: machines },
    { title: t('settings.groupWorkspaces'), hits: workspaces },
    { title: t('settings.groupWikis'), hits: wikis },
  ];
  return groups.filter((group) => group.hits.length > 0);
}
