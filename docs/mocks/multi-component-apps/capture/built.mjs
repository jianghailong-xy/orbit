// What the built page is asked to show: the mockup's own sample apps, as the real API describes them, and the same
// frames, each reached by pressing what a person presses. The clock stands at the mockup's moment.
import { join } from 'node:path';
const { SESSION, SESSION_PATH } = await import(join(process.cwd(), 'ui-migration/session-fixtures.mjs'));
export const NOW = '2026-12-27T15:54:00.000Z';
const at = (day, time) => `2026-12-${day}T${time}:00.000Z`;
const GiB = 2 ** 30;

const part = (over) => ({
  name: 'web', preset: null, hasUrl: true, sourceKind: 'SANDBOX', sourceSandboxId: 'sbx', imageRef: null, port: 3000, environment: {}, secrets: [],
  setByOrbit: [], notKept: [], health: 'HEALTHY', healthDetail: null, ...over,
});
const db = part({ name: 'db', preset: 'postgres', hasUrl: false, sourceKind: 'IMAGE', imageRef: 'postgres:17.12-bookworm@sha256:b05e', port: 5432 });
const test = { id: 't', kind: 'TEST', state: 'DONE', backupId: 'c1', targetAt: null, undoBackupId: null, failure: null, startedAt: at(26, '04:00'), endedAt: at(26, '04:02') };
const noBackup = { state: 'NOTHING_TO_BACK_UP', lastGoodAt: null, lastFailure: null, database: null, restore: null, restoreTest: null };
const app = (name, over) => ({
  id: name, name, purpose: null, state: 'RUNNING', components: [part({})], pendingChanges: [], url: `https://${name}.orbitd.app`, port: 3000,
  visibility: 'public', publicUntil: null, publicUntilTurnedOff: true, publicBlocked: false, pendingPublicApproval: false, backup: noBackup,
  sourceKind: 'SANDBOX', sourceSandboxId: 'sbx', imageRef: null, imageDigest: null, command: 'npm start', healthPath: '/', cpuMillis: 250, memoryMiB: 1024,
  diskGiB: 4, disk: null, requiredSecrets: [], secrets: [], currentReleaseId: 'r', folders: [], currentRelease: { sequence: 3, liveAt: at(20, '09:00'), changed: ['web'] },
  nextRelease: null, previousRelease: null, lastDeployFailure: null, crashCount: 0, health: 'HEALTHY', healthDetail: null, unhealthySince: null,
  nextRetryAt: null, stopReason: null, failure: null, createdBySessionId: null, runStartedAt: at(27, '13:05'), lastHealthyAt: NOW, stoppedAt: null,
  createdAt: at(10, '09:00'), updatedAt: NOW, ...over,
});

const wikids = app('wikids', {
  purpose: 'Learning games for children, with accounts and progress.', cpuMillis: 500, memoryMiB: 2048, diskGiB: 8,
  components: [part({
    environment: { LOG_LEVEL: 'info', SITE_NAME: 'Wikids' }, secrets: [{ name: 'AUTH_SECRET', required: true, set: true }], setByOrbit: ['DATABASE_URL'],
  }), db],
  folders: [
    { name: 'data', path: '/data', component: 'web', mounted: true, fromImage: false, usedBytes: 0.3 * GiB },
    { name: 'db-data', path: '/var/lib/postgresql/data', component: 'db', mounted: true, fromImage: false, usedBytes: 1.2 * GiB },
    { name: 'cache', path: '/app/cache', component: 'web', mounted: false, fromImage: true, usedBytes: 0.1 * GiB },
  ],
  disk: { totalBytes: 8 * GiB, usedBytes: 2.1 * GiB, freeBytes: 5.9 * GiB, low: false, largestFolder: 'db-data', measuredAt: at(27, '15:53') },
  backup: { state: 'OK', lastGoodAt: at(27, '15:16'), lastFailure: null, database: { state: 'OK', completeUntil: at(27, '15:52'), lastFailure: null }, restore: null, restoreTest: test },
  currentRelease: { sequence: 14, liveAt: at(27, '13:05'), changed: ['web'] },
  previousRelease: { sequence: 13, imageRef: null, sourceSandboxId: 'sbx', command: 'npm start', liveAt: at(24, '09:12'), changed: ['web', 'db'] },
});
const APPS = [
  wikids,
  app('status-page', {
    health: 'UNHEALTHY', unhealthySince: at(27, '15:50'), healthDetail: 'web: the health check was not answered',
    components: [part({ health: 'UNHEALTHY', healthDetail: 'the health check was not answered' })],
  }),
  app('webhook-relay', { visibility: 'owner', publicUntilTurnedOff: false }),
];
const failed = { ...wikids, lastDeployFailure: { sequence: 15, failure: 'web did not pass its health check within 5 minutes.', at: at(27, '15:40'), changed: ['web'] } };
const pending = { ...wikids, pendingChanges: [{ component: 'web', kind: 'environment', name: 'LOG_LEVEL' }, { component: 'web', kind: 'secret', name: 'AUTH_SECRET' }] };
const deploying = { ...wikids, state: 'DEPLOYING', health: null, nextRelease: { sequence: 15 }, components: wikids.components.map((one) => ({ ...one, health: null })) };

const BACKUPS = {
  moments: [{ from: at(20, '15:54'), to: at(27, '15:52') }],
  backups: ['15:16', '14:31', '13:46'].map((time, i) => ({ id: `c${i}`, kind: 'HOURLY', dataAt: at(27, time), folders: [{ name: 'data', files: 9, bytes: 1.5 * GiB }] })),
  restores: [],
};
const LOGS = { web: 'Migrations applied.\nReady on http://0.0.0.0:3000\nGET /games 200 in 41ms\n', db: 'database system is ready to accept connections\n' };

/** The create card's input, as `serviceCardInput` of the apiserver writes it. */
const CARD = {
  action: 'create', name: 'wikids', purpose: 'Runs Wikids as a permanent public site with its own database.',
  components: [
    {
      name: 'web', source: 'a copy of sandbox 34WpHmIOCNqjUHndfWUoW', command: 'npm start', port: 3000, reachableFrom: 'the app’s URL, and the other components',
      startsAfter: ['db'], environment: { LOG_LEVEL: 'info', SITE_NAME: 'Wikids' }, setByOrbit: ['DATABASE_URL'], secretsItNeeds: ['AUTH_SECRET'], keptFolders: ['data (/data)'],
    },
    {
      name: 'db', source: 'Postgres, set up by Orbit (postgres:17.12-bookworm)', port: 5432, reachableFrom: 'the other components only', environment: {}, secretsItNeeds: [],
      keptFolders: ['db-data (/var/lib/postgresql/data)'],
    },
  ],
  cpu: 0.5, memoryMiB: 2048, diskGiB: 8, monthlyCoreHours: 365, visibility: 'public', publicMinutes: null, publicAccess: 'Asked for. It opens once you confirm a second card.',
  afterDeploy: 'Kept after a deploy: data (/data), db-data (/var/lib/postgresql/data). Everything else is replaced.', backups: true,
  notice: 'The components share the cores, memory and disk above. Metered in core-hours until the app is stopped or deleted. Beta: single node, shared egress address.',
};

const openApp = async (p) => {
  await p.locator('[data-service-id="wikids"]').first().click();
  await p.locator('.orbit-drawer').waitFor();
  await p.locator('.service-log-tail', { hasText: 'Migrations' }).or(p.locator('.service-log-tail', { hasText: 'log' })).first().waitFor();
};
const press = async (p, label) => { await openApp(p); await p.getByRole('button', { name: label, exact: true }).click(); };
const show = (section) => async (p) => { await openApp(p); await p.locator(`[data-section="${section}"]`).scrollIntoViewIfNeeded(); };

/** The mockup's frames first, under its names and at its sizes; then the states it has none for. */
const PHONE = { w: 390, h: 844, phone: true };
export const FRAMES = (card) => {
  const both = (name, o) => [[name, o], [`${name}-dark`, { ...o, theme: 'dark' }], [`${name}-phone`, { ...o, ...PHONE, h: o.ph ?? 844 }], [`${name}-phone-dark`, { ...o, ...PHONE, h: o.ph ?? 844, theme: 'dark' }]];
  return [
    ...both('list', { h: 1130, ph: 1330 }),
    ...both('app', { h: 1960, ph: 2200, act: openApp }),
    ...both('rollback', { h: 2010, ph: 2200, act: openApp, apps: [failed, ...APPS.slice(1)] }),
    ...both('restore', { w: 800, h: 780, act: (p) => press(p, 'Restore…') }),
    ...both('delete', { w: 800, h: 780, act: (p) => press(p, 'Delete…') }),
    ...both('card', { url: card, card: true, h: 1500, ph: 1900 }),
    ...both('deploying', { h: 900, act: openApp, apps: [deploying, ...APPS.slice(1)] }),
    ...both('configuration', { h: 900, apps: [pending, ...APPS.slice(1)], act: async (p) => {
      await openApp(p);
      await p.getByRole('button', { name: 'Edit LOG_LEVEL' }).click();
      await p.getByRole('button', { name: 'Add a secret to web' }).click();
      await p.getByLabel('Secret name').fill('api-key');
      await p.getByLabel('Secret value').fill('x');
      await p.getByRole('button', { name: 'Add secret', exact: true }).click();
      await p.locator('[data-section="configuration"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    } }),
    ...both('disk', { h: 900, act: async (p) => { await show('disk')(p); } }),
    ...both('grow', { w: 800, h: 780, act: (p) => press(p, 'Grow…') }),
  ];
};

export async function routes(p, { apps = APPS }) {
  await p.route('**/api/services**', (r) => {
    const url = new URL(r.request().url());
    if (url.pathname.endsWith('/logs')) return r.fulfill({ json: { data: LOGS[url.searchParams.get('component')] ?? '' } });
    if (url.pathname.endsWith('/backups')) return r.fulfill({ json: BACKUPS });
    return r.fulfill({ json: apps });
  });
  // A turn still running: only then can its card be answered.
  const asking = { ...SESSION, status: 'RUNNING', runState: 'RUNNING' };
  await p.route((url) => url.pathname === '/api/sessions', (r) => r.fulfill({ json: [asking] }));
  await p.route((url) => url.pathname === `/api${SESSION_PATH}`, (r) => r.fulfill({ json: asking }));
  await p.route('**/api/sessions/*/approvals**', (r) => r.fulfill({ json: new URL(r.request().url()).searchParams.get('status') === 'PENDING'
    ? [{ id: 'a1', toolName: 'orbit_service_create', input: CARD, status: 'PENDING', createdAt: NOW }] : [] }));
}
