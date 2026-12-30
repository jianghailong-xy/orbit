// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServiceBackupList, ServiceBackupView, ServiceComponentView, ServiceState, ServiceView } from '../../api';
import { SettingsLayout } from '../../components/settings';
import { GuideProvider, useGuide } from '../../lib/guide';
import { HelpDrawerProvider } from '../../lib/helpDrawer';
import payloads from '../../test/servicePayloads.json';

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../../lib/toast', () => ({ useToast: () => toast }));

const { ServicesSettingsPage } = await import('./ServicesPage');
const { serviceStateInfo } = await import('./appStatus');

/**
 * Only `fetch` is replaced, by a small server that keeps the apps: a test reads the request that was really sent, and
 * what the page shows is what a later read answers.
 */
interface Sent { method: string; url: string; body: unknown }
let sent: Sent[] = [];
let refuse: Record<string, { status: number; body: unknown }> = {};
let services: ServiceView[] = [];
let backups: ServiceBackupList = { moments: [], backups: [], restoreUndoOffer: 'offers' };
let preferences = { servicesEnabled: true };
let container: HTMLDivElement | null = null;
let root: Root | null = null;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function serve(method: string, url: URL, body: Record<string, unknown>): Response {
  const path = url.pathname.replace(/^\/api/, '');
  const refusal = refuse[`${method} ${path}`];
  if (refusal) return json(refusal.body, refusal.status);
  if (path === '/users/me') return json({ ...payloads.meWithServices, preferences });
  if (path === '/users/me/preferences') {
    preferences = { ...preferences, ...body };
    return json({ ...payloads.meWithServices, preferences });
  }
  if (path === '/services') return json(services);
  if (path === '/services/usage') return json(payloads.usage);
  const [, , id, verb, name, tail] = path.split('/');
  const app = services.find((one) => one.id === id);
  if (!app) return json({ message: `Unexpected call: ${method} ${path}` }, 500);
  if (!verb) {
    if (method === 'DELETE') services = services.filter((one) => one !== app);
    return json(app);
  }
  if (verb === 'logs') return json({ ...payloads.logs, data: url.searchParams.get('component') ? `${url.searchParams.get('component')} says hello\n` : payloads.logs.data });
  if (verb === 'backups') return json(backups);
  if (verb === 'visibility') app.visibility = body.visibility as 'owner' | 'public';
  if (verb === 'components' && tail === 'environment') {
    app.components.find((one) => one.name === name)!.environment = body.environment as Record<string, string>;
  }
  if (verb === 'secrets') {
    const part = app.components.find((one) => one.name === url.searchParams.get('component'))!;
    part.secrets = [...part.secrets.filter((secret) => secret.name !== name), ...(method === 'PUT' ? [{ name, required: false, set: true }] : [])];
    return json(method === 'PUT' ? { id: 'sec-1', component: part.name, name } : { deleted: true });
  }
  return json(app);
}

const writes = () => sent.filter(({ method }) => method !== 'GET');
const body = () => document.body.textContent ?? '';
const section = (name: string) => document.body.querySelector<HTMLElement>(`[data-section="${name}"]`)!;
const button = (label: string, within: ParentNode = document.body) =>
  [...within.querySelectorAll<HTMLButtonElement>('button')].filter((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === label).pop();
const field = (label: string) => document.body.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}
async function press(label: string, within?: ParentNode): Promise<void> {
  const found = button(label, within);
  if (!found) throw new Error(`No button “${label}”`);
  await act(async () => { found.click(); });
  await settle();
}
async function type(label: string, value: string): Promise<void> {
  const el = field(label);
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function open(initialSelectedId: string | null = null): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={['/settings/apps']}>
        <QueryClientProvider client={client}>
          <main className="settings-shell"><ServicesSettingsPage initialSelectedId={initialSelectedId} /></main>
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000 - 5_000).toISOString();
const BACKUP: ServiceBackupView = {
  state: 'OK', lastGoodAt: ago(38), lastFailure: null, database: { state: 'OK', completeUntil: ago(2), lastFailure: null },
  restore: null,
  restoreTest: { id: 't', kind: 'TEST', state: 'DONE', backupId: 'b1', targetAt: null, undoBackupId: null, failure: null, startedAt: ago(3000), endedAt: ago(2990) },
};
const part = (over: Partial<ServiceComponentView>): ServiceComponentView => ({
  name: 'web', preset: null, hasUrl: false, sourceKind: 'SANDBOX', imageRef: null, port: 3000, environment: {}, secrets: [], setByOrbit: [],
  notKept: [], health: 'HEALTHY', healthDetail: null, ...over,
});

/** The app of the mockup: a site from a sandbox with a database. */
const wikids = (over: Partial<ServiceView> = {}): ServiceView => ({
  ...structuredClone(payloads.services[0] as ServiceView),
  id: 'wikids', name: 'wikids', url: 'https://wikids.orbitd.app', publicUntil: null, publicUntilTurnedOff: true, lastDeployFailure: null,
  recovering: false, canRestore: true,
  components: [
    part({ hasUrl: true, environment: { LOG_LEVEL: 'info' }, secrets: [{ name: 'AUTH_SECRET', required: true, set: true }], setByOrbit: ['DATABASE_URL'] }),
    part({ name: 'worker', port: 3001, sourceKind: 'IMAGE', imageRef: 'ghcr.io/acme/worker:2@sha256:ab', secrets: [{ name: 'AUTH_SECRET', required: false, set: true }] }),
    part({ name: 'db', preset: 'postgres', sourceKind: 'IMAGE', imageRef: 'postgres:17.12-bookworm@sha256:b0', port: 5432 }),
  ],
  secrets: [],
  folders: [
    { name: 'uploads', path: '/data', component: 'web', mounted: true, fromImage: false, usedBytes: 200 * 2 ** 20 },
    { name: 'db-data', path: '/var/lib/postgresql/data', component: 'db', mounted: true, fromImage: false, usedBytes: 1.2 * 2 ** 30 },
    { name: 'cache', path: '/var/cache/pages', component: 'worker', mounted: false, fromImage: true, usedBytes: 50 * 2 ** 20 },
  ],
  disk: { totalBytes: 8 * 2 ** 30, usedBytes: 2 * 2 ** 30, freeBytes: 6 * 2 ** 30, low: false, largestFolder: 'db-data', measuredAt: ago(1) },
  backup: structuredClone(BACKUP),
  currentRelease: { sequence: 14, liveAt: ago(120), changed: ['web'] },
  previousRelease: { ...(payloads.services[0].previousRelease as NonNullable<ServiceView['previousRelease']>), sequence: 13, changed: ['web', 'db'] },
  ...over,
});

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const fn of Object.values(toast)) fn.mockReset();
  services = structuredClone(payloads.services) as ServiceView[];
  backups = { moments: [], backups: [] };
  preferences = { servicesEnabled: true };
  sent = [];
  refuse = {};
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://orbit.test');
    const method = init.method ?? 'GET';
    const data = init.body ? JSON.parse(init.body as string) as Record<string, unknown> : {};
    sent.push({ method, url: url.pathname + url.search, body: init.body ? data : undefined });
    return serve(method, url, data);
  }));
});

afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = null;
  container = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Settings → Apps: the list', () => {
  it('shows the beta notice, core-hours, the chart and every state', async () => {
    await open();
    expect(body()).toContain('Beta:');
    expect(body()).toContain('14.5');
    expect(body()).toContain('1 app running (0.5 core)');
    expect(container!.querySelector('.sandbox-chart')).toBeTruthy();
    for (const label of ['Healthy', 'Awaiting secrets', 'Crash loop', 'Stopped']) expect(body()).toContain(label);
  });

  it('lists each app with its components, address, size and backup age', async () => {
    services = [wikids()];
    await open();
    const row = container!.querySelector<HTMLElement>('[data-service-id="wikids"]')!;
    expect([...row.querySelectorAll('.app-part')].map((el) => el.textContent)).toEqual(['web', 'worker', 'Postgres 17']);
    expect(row.querySelector('.app-part-note')?.textContent).toMatch(/^Backed up 2 min ago/);
    expect(row.querySelector('.settings-row-description')?.textContent).toBe('wikids.orbitd.app · Public · 0.5 core · 2 GiB');
  });

  it.each([
    ['OFF', null, 'Not backed up'], ['NOTHING_TO_BACK_UP', null, 'No saved data'], ['WAITING', null, 'Not backed up yet'],
    ['LATE', ago(300), /^Backup is late, last one 5/],
  ] as const)('says how the backups stand when they are %s', async (state, lastGoodAt, expected) => {
    services = [wikids({ backup: { ...BACKUP, database: null, state, lastGoodAt } })];
    await open();
    const note = container!.querySelector('.app-part-note')!.textContent!;
    if (typeof expected === 'string') expect(note).toBe(expected); else expect(note).toMatch(expected);
    expect(body().includes('does not back up their data')).toBe(state === 'OFF');
  });

  it('says what is wrong with an unhealthy app, and when a crash loop is tried again', async () => {
    const crash = services.find((s) => s.state === 'CRASH_LOOP')!;
    services = [
      wikids({ health: 'UNHEALTHY', unhealthySince: '2026-12-24T11:50:00.000Z', healthDetail: 'web: http 503' }),
      { ...crash, failure: null, nextRetryAt: '2026-12-24T12:10:00.000Z' },
    ];
    await open();
    expect([...container!.querySelectorAll('.service-state-badge')].map((b) => [b.textContent, b.getAttribute('data-tone')]))
      .toEqual([['Unhealthy', 'warning'], ['Crash loop', 'danger']]);
    const lines = [...container!.querySelectorAll('.app-row-problem')].map((el) => el.textContent);
    expect(lines[0]).toMatch(/^Unhealthy since .+\. web: http 503$/);
    expect(lines[1]).toMatch(/^It keeps failing\. Orbit tries again at .+\.$/);
  });

  it('falls back for a state this client does not know', () => {
    expect(serviceStateInfo('QUEUED')).toEqual({ label: 'Queued', tone: 'deploying' });
    expect(serviceStateInfo('SOMETHING_NEW' as ServiceState)).toEqual({ label: 'Stopped', tone: 'stopped' });
  });

  it('asks before turning hosted apps off', async () => {
    await open();
    await act(async () => { field('Enable hosted apps').click(); });
    await settle();
    expect(writes()).toEqual([]);
    await press('Turn off');
    expect(writes()).toEqual([{ method: 'PATCH', url: '/api/users/me/preferences', body: { servicesEnabled: false } }]);
  });
});

describe('Settings → Apps: one app', () => {
  it('shows components with what they are made of, their health and the private connection', async () => {
    services = [wikids()];
    services[0].components[1].health = 'UNHEALTHY';
    services[0].components[1].healthDetail = 'http 500';
    await open('wikids');
    const cards = [...section('components').querySelectorAll<HTMLElement>('[data-component-card]')];
    expect(cards.map((el) => el.querySelector('.app-card-title')!.textContent)).toEqual([
      'webFrom a sandboxHealthy', 'workerghcr.io/acme/worker:2Unhealthy', 'dbPostgres 17Healthy',
    ]);
    expect(cards[0].textContent).toContain('Public address · Port 3000 · 200 MiB of data');
    expect(cards[1].textContent).toContain('http 500');
    expect(cards[2].textContent).toContain('Private connection. Orbit manages the password.');
    expect(cards[2].textContent).toContain('Private · Port 5432 · 1.2 GiB of data');
  });

  it('shows the age of each backup and the last restore test', async () => {
    services = [wikids()];
    await open('wikids');
    const facts = [...section('backups').querySelectorAll('.app-fact')].map((el) => el.textContent ?? '');
    expect(facts[0]).toMatch(/^DatabaseEvery few minutes · restore to any minute in the last 7 days\s+2 min ago/);
    expect(facts[1]).toMatch(/^Files in \/dataEvery hour · kept for 7 days\s+38\s?m/);
    expect(facts[2]).toMatch(/^Restore test.*Passed /);
    expect(button('Restore…')!.disabled).toBe(false);
  });

  it('shows a late backup with its reason, a failed test, and offers nothing where no backups are made', async () => {
    services = [wikids({ backup: {
      ...BACKUP, state: 'LATE', lastFailure: { at: ago(5), reason: 'the storage refused it' },
      restoreTest: { ...BACKUP.restoreTest!, state: 'FAILED', failure: 'A folder differs.' },
    } }), wikids({ id: 'plain', backup: { ...BACKUP, state: 'OFF', database: null, lastGoodAt: null, restoreTest: null } })];
    await open('wikids');
    expect(section('backups').textContent).toContain('The last try failed: the storage refused it');
    expect(section('backups').textContent).toContain('A folder differs.');
    await act(async () => { root!.unmount(); });
    document.body.innerHTML = '';
    await open('plain');
    expect(section('backups').textContent).toContain('This Orbit server makes no backups.');
    expect(button('Restore…')).toBeUndefined();
  });

  it('lists the versions, and goes back only after saying what that changes', async () => {
    services = [wikids()];
    await open('wikids');
    const rows = [...section('versions').querySelectorAll('.app-fact')].map((el) => el.textContent);
    expect(rows[0]).toMatch(/^Version 14 Live.* · web only$/);
    expect(rows[1]).toMatch(/^Version 13.* · web and dbGo back to this$/);
    await press('Go back to this');
    expect(body()).toContain('Go back to version 13?');
    expect(body()).toContain('data and secrets stay as they are now');
    expect(writes()).toEqual([]);
    await press('Go back');
    expect(writes()).toEqual([{ method: 'POST', url: '/api/services/wikids/rollback', body: {} }]);
  });

  it('says after a failed deploy which version runs and that nothing was lost', async () => {
    services = [wikids({ lastDeployFailure: { sequence: 15, failure: 'web did not become healthy in time.', at: ago(4), changed: ['web'] } })];
    await open('wikids');
    expect(document.body.querySelector('.orbit-alert')?.textContent).toBe(
      'Version 15 did not start, so Orbit went back to version 14web did not become healthy in time. The app and its data are as they were before the deploy.',
    );
    expect(section('versions').textContent).toMatch(/^VersionsVersion 15 Failed.*web onlyVersion 14 Live/);
  });

  it('says while a deploy lasts that the app is offline and how long it can take', async () => {
    services = [wikids({
      state: 'DEPLOYING', health: null, nextRelease: { sequence: 15 }, canRestore: false,
      lastDeployFailure: { sequence: 12, failure: 'old', at: ago(9000), changed: [] },
    })];
    await open('wikids');
    expect(body()).toContain('Deploying version 15');
    expect(body()).toContain('usually for about a minute');
    expect(body()).toContain('That can take more than 6 minutes.');
    expect(body()).not.toContain('did not start');
    expect([button('Restore…')!.disabled, button('Grow…')!.disabled, button('Go back to this')!.disabled]).toEqual([true, true, true]);
  });

  it('enables Restore while Orbit keeps recovering a live release whose disk is gone', async () => {
    services = [wikids({
      state: 'DEPLOYING',
      health: 'UNHEALTHY',
      healthDetail: 'The hosted service volume is missing.',
      nextRelease: null,
      nextRetryAt: ago(1),
      recovering: true,
      canRestore: true,
    })];
    await open('wikids');
    expect(button('Restore…')!.disabled).toBe(false);
  });

  it('keeps Restore disabled while stopping, during a restore, and for a viewer', async () => {
    services = [wikids({ state: 'STOPPING', canRestore: false })];
    await open('wikids');
    expect(button('Restore…')!.disabled).toBe(true);
    await act(async () => { root!.unmount(); });
    document.body.innerHTML = '';
    services = [wikids({
      state: 'DEPLOYING', health: null, canRestore: false,
      backup: { ...BACKUP, restore: { ...BACKUP.restoreTest!, kind: 'RESTORE', state: 'RUNNING', targetAt: ago(60) } },
    })];
    await open('wikids');
    expect(button('Restore…')!.disabled).toBe(true);
    await act(async () => { root!.unmount(); });
    document.body.innerHTML = '';
    const accounts = await import('../../lib/accounts');
    vi.spyOn(accounts, 'useMayWork').mockReturnValue(false);
    services = [wikids()];
    await open('wikids');
    expect(button('Restore…')!.disabled).toBe(true);
  });

  it.each([
    ['a restore', { state: 'DEPLOYING', health: null, backup: { ...BACKUP, restore: { ...BACKUP.restoreTest!, kind: 'RESTORE', state: 'RUNNING', targetAt: ago(60) } } }, 'Restoring the data of', 'Restoring'],
    ['a restart', { state: 'DEPLOYING', health: null }, 'The app is offline until it passes its health check.', 'Starting'],
    ['a first start', { state: 'PROVISIONING', health: null, currentRelease: null, nextRelease: { sequence: 1 }, previousRelease: null }, 'Starting for the first time', 'Deploying'],
    ['a queue', { state: 'QUEUED', health: null }, 'Waiting for room to start', 'Queued'],
  ] as [string, Partial<ServiceView>, string, string][])('names what is under way: %s', async (_what, over, text, badge) => {
    services = [wikids(over)];
    await open('wikids');
    expect(body()).toContain(text);
    expect(document.body.querySelector('.app-panel-title .service-state-badge')?.textContent).toBe(badge);
    expect(button('Stop app')).toBeTruthy();
  });

  it('names the secrets an app waits for', async () => {
    services = [wikids({ state: 'AWAITING_SECRETS', health: null })];
    services[0].components[0].secrets[0].set = false;
    await open('wikids');
    expect(body()).toContain('The app starts once it has AUTH_SECRET (web). Set them under Configuration.');
  });

  it('shows the log of all components, and of one', async () => {
    services = [wikids()];
    await open('wikids');
    expect(section('logs').querySelector('pre')!.textContent).toBe('web     web says hello\nworker  worker says hello\ndb      db says hello');
    sent = [];
    await press('db', section('logs'));
    expect(sent.map(({ url }) => url)).toContain('/api/services/wikids/logs?component=db&tail=200');
    expect(section('logs').querySelector('pre')!.textContent).toBe('db says hello\n');
  });

  it('stops, restarts and starts the app', async () => {
    services = [wikids()];
    await open('wikids');
    expect(button('Start app')).toBeUndefined();
    await press('Restart app');
    await press('Stop app');
    expect(writes().map(({ url }) => url)).toEqual(['/api/services/wikids/restart', '/api/services/wikids/stop']);
  });

  it('keeps an app public until its owner turns it off, only after they confirm', async () => {
    await open('svc-healthy-1');
    await press('Public until I turn it off');
    expect(writes()).toEqual([]);
    expect(body()).toContain('with no end date, and search engines may list it');
    await press('Make public');
    expect(writes()).toEqual([{ method: 'POST', url: '/api/services/svc-healthy-1/visibility', body: { visibility: 'public', untilTurnedOff: true } }]);
    await act(async () => { field('Public').click(); });
    await settle();
    expect(writes()[1].body).toEqual({ visibility: 'owner' });
  });

  it('offers no end date without backups, and nothing after an administrator’s revoke', async () => {
    services[0].backup.state = 'OFF';
    await open('svc-healthy-1');
    expect(button('Public until I turn it off')!.disabled).toBe(true);
    await act(async () => { root!.unmount(); });
    document.body.innerHTML = '';
    Object.assign(services[0], { visibility: 'owner', publicUntil: null, publicBlocked: true });
    await open('svc-healthy-1');
    expect(body()).toContain('An administrator revoked this app’s public access.');
    expect(button('Public until I turn it off')).toBeUndefined();
    expect(field('Public').matches('[disabled], [data-disabled], [aria-disabled="true"]')).toBe(true);
  });
});

describe('Settings → Apps: restore and delete', () => {
  const minute = (iso: string) => {
    const d = new Date(iso);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  };
  beforeEach(() => {
    services = [wikids()];
    backups = {
      moments: [{ from: '2026-12-20T15:54:20.000Z', to: '2026-12-27T15:52:10.000Z' }],
      backups: [
        { id: 'copy-2', kind: 'HOURLY', dataAt: '2026-12-27T15:00:00.000Z', folders: [{ name: 'uploads', files: 3, bytes: 2 ** 30 }] },
        { id: 'copy-1', kind: 'BEFORE_RESTORE', dataAt: '2026-12-27T14:00:00.000Z', folders: [{ name: 'uploads', files: 3, bytes: 2 ** 30 }] },
      ],
      restoreUndoOffer: 'offers',
    };
  });

  it('describes undo copy as offers, withholds, or neither', async () => {
    await open('wikids');
    await press('Restore…');
    expect(body()).toContain('you can undo this for 7 days');
    await act(async () => { root!.unmount(); });
    document.body.innerHTML = '';
    backups = { ...backups, restoreUndoOffer: 'withholds' };
    await open('wikids');
    await press('Restore…');
    expect(body()).toContain('There is no current data to save, so this restore cannot be undone.');
    expect(body()).not.toContain('you can undo this for 7 days');
    await act(async () => { root!.unmount(); });
    document.body.innerHTML = '';
    backups = { moments: backups.moments, backups: backups.backups, restoreUndoOffer: 'unknown' };
    services = [wikids({
      state: 'DEPLOYING', health: 'UNHEALTHY', healthDetail: 'The app’s machine is not responding.', recovering: true, canRestore: true, nextRelease: null,
    })];
    await open('wikids');
    await press('Restore…');
    expect(body()).toContain('The app is offline while it restores.');
    expect(body()).not.toContain('you can undo this for 7 days');
    expect(body()).not.toContain('cannot be undone');
  });

  it('restores to a chosen minute, saying what the database and the files come back to', async () => {
    await open('wikids');
    await press('Restore…');
    expect(field('Go back to').value).toBe(minute('2026-12-27T15:52:00.000Z'));
    await type('Go back to', minute('2026-12-27T14:52:00.000Z'));
    const facts = [...document.body.querySelectorAll('.app-dialog .app-fact')].map((el) => el.textContent);
    expect(facts[0]).toMatch(/^DatabaseRestored to Dec 27/);
    expect(facts[1]).toMatch(/^Files in \/dataRestored to Dec 27.*, the last copy before that$/);
    expect(facts[2]).toBe('App versionStays on version 14');
    expect(body()).toContain('Changes made after this time are removed');
    expect(body()).toContain('you can undo this for 7 days');
    await press('Restore data');
    expect(writes()).toEqual([{ method: 'POST', url: '/api/services/wikids/restore', body: { at: '2026-12-27T14:52:00.000Z' } }]);
  });

  it('refuses a minute the database’s log does not reach', async () => {
    await open('wikids');
    await press('Restore…');
    await type('Go back to', minute('2026-12-19T00:00:00.000Z'));
    expect(button('Restore data')!.disabled).toBe(true);
    expect(body()).toContain('The database can be brought back to any minute from Dec 20');
  });

  it('restores a copy, the only choice for an app without a database, and shows a refusal in the server’s words', async () => {
    backups.moments = [];
    refuse['POST /services/wikids/restore'] = { status: 409, body: { message: 'There is no room on the cluster.' } };
    await open('wikids');
    await press('Restore…');
    expect(body()).not.toContain('A minute you choose');
    await press('Restore data');
    expect(writes()).toEqual([{ method: 'POST', url: '/api/services/wikids/restore', body: { backupId: 'copy-2' } }]);
    expect(document.body.querySelector('.app-dialog [role="alert"].app-form-error')?.textContent).toBe('There is no room on the cluster.');
  });

  it('undoes the last restore after a confirmation, and says when one failed', async () => {
    const restore = { ...BACKUP.restoreTest!, kind: 'RESTORE' as const, undoBackupId: 'before', endedAt: ago(60) };
    services[0].backup.restore = restore;
    await open('wikids');
    await press('Undo…');
    expect(writes()).toEqual([]);
    await press('Undo restore');
    expect(writes()).toEqual([{ method: 'POST', url: '/api/services/wikids/restore', body: { backupId: 'before' } }]);
    await act(async () => { root!.unmount(); });
    document.body.innerHTML = '';
    services[0].backup.restore = { ...restore, state: 'FAILED', failure: 'The copy could not be read.' };
    await open('wikids');
    expect(body()).toContain('The last restore failedThe copy could not be read. The app’s data was not changed.');
    expect(button('Undo…')).toBeUndefined();
  });

  it('deletes only once the app’s name is typed, and says how long the backups stay', async () => {
    await open('wikids');
    await press('Delete…');
    expect(body()).toContain('deletes all 3 components, their disk and their secrets');
    expect(body()).toContain('Backups are kept until');
    expect(body()).toContain('This page cannot restore an app once it is deleted.');
    await type('App name', 'wikid');
    expect(button('Delete app')!.disabled).toBe(true);
    await type('App name', 'wikids');
    await press('Delete app');
    expect(writes()).toEqual([{ method: 'DELETE', url: '/api/services/wikids', body: undefined }]);
    expect(section('controls')).toBeNull();
  });

  it('says when there is no backup to go back to', async () => {
    services[0].backup = { ...BACKUP, state: 'OFF', database: null, lastGoodAt: null };
    await open('wikids');
    await press('Delete…');
    expect(body()).toContain('There is no backup of this app');
  });
});

describe('Settings → Apps: configuration', () => {
  const of = (component: string) => section('configuration').querySelector<HTMLElement>(`[data-component="${component}"]`)!;
  const group = (component: string, title: string) => of(component).querySelector<HTMLElement>(`[role="group"][aria-label="${title}"]`)!;
  const ENV = '/api/services/wikids/components/web/environment';
  beforeEach(() => { services = [wikids()]; });

  it('shows variables with their values, and secrets by name, for each component', async () => {
    await open('wikids');
    expect(group('web', 'Environment variables').querySelector('[data-variable="LOG_LEVEL"]')?.textContent).toContain('LOG_LEVELinfo');
    expect(group('worker', 'Environment variables').textContent).toContain('No environment variables.');
    expect(group('web', 'Secrets').querySelector('[data-secret="AUTH_SECRET"]')?.textContent).toContain('AUTH_SECRETSet');
    const managed = group('web', 'Secrets').querySelector('[data-secret="DATABASE_URL"]')!;
    expect(managed.textContent).toBe('DATABASE_URLManaged by Orbit');
    expect(managed.querySelector('button')).toBeNull();
    expect(of('db').textContent).toContain('Orbit sets the variables and secrets of db itself');
    expect(of('db').querySelector('button')).toBeNull();
  });

  it('adds a variable to the chosen component, over what the app has by then', async () => {
    await open('wikids');
    services[0].components[0].environment = { LOG_LEVEL: 'info', ADDED_BY_AGENT: '1' };
    await press('Add a variable to web');
    await type('Variable name', 'FEATURE_X');
    await type('Variable value', 'on\nsecond line');
    await press('Add variable');
    expect(writes()).toEqual([{ method: 'PUT', url: ENV, body: { environment: { LOG_LEVEL: 'info', ADDED_BY_AGENT: '1', FEATURE_X: 'on\nsecond line' } } }]);
    expect(group('web', 'Environment variables').querySelector('[data-variable="FEATURE_X"] .app-value')?.textContent).toBe('on\nsecond line');
    expect(group('worker', 'Environment variables').textContent).toContain('No environment variables.');
  });

  it('edits and removes a variable', async () => {
    await open('wikids');
    await press('Edit LOG_LEVEL');
    await type('Value of LOG_LEVEL', 'debug');
    await press('Save');
    expect(writes()).toEqual([{ method: 'PUT', url: ENV, body: { environment: { LOG_LEVEL: 'debug' } } }]);
    await press('Remove LOG_LEVEL');
    expect(writes()).toHaveLength(1);
    await press('Remove');
    expect(writes()[1]).toEqual({ method: 'PUT', url: ENV, body: { environment: {} } });
    expect(group('web', 'Environment variables').textContent).toContain('No environment variables.');
  });

  it('refuses a bad or taken variable name before it is sent, and shows the server’s refusal of another', async () => {
    refuse['PUT /services/wikids/components/web/environment'] = { status: 400, body: { message: 'ORBIT_HOME is a name Orbit keeps for itself.' } };
    await open('wikids');
    await press('Add a variable to web');
    const refusal = () => group('web', 'Environment variables').querySelector('.app-form-error')?.textContent;
    await type('Variable name', '1ST');
    await press('Add variable');
    expect(refusal()).toContain('do not start with a digit');
    await type('Variable name', 'LOG_LEVEL');
    await press('Add variable');
    expect(refusal()).toBe('web already has LOG_LEVEL. Edit it instead.');
    await type('Variable name', 'AUTH_SECRET');
    await press('Add variable');
    expect(refusal()).toContain('AUTH_SECRET is a secret of web.');
    expect(writes()).toEqual([]);
    await type('Variable name', 'ORBIT_HOME');
    await press('Add variable');
    expect(refusal()).toBe('ORBIT_HOME is a name Orbit keeps for itself.');
    expect(field('Variable name').value).toBe('ORBIT_HOME');
  });

  it('adds, replaces and removes a secret of the chosen component, and never shows a value again', async () => {
    await open('wikids');
    await press('Add a secret to worker');
    await type('Secret name', 'STRIPE_KEY');
    await type('Secret value', 'sk_live_first');
    await press('Add secret');
    expect(group('worker', 'Secrets').querySelector('[data-secret="STRIPE_KEY"]')?.textContent).toContain('STRIPE_KEYSet');
    expect(group('web', 'Secrets').querySelector('[data-secret="STRIPE_KEY"]')).toBeNull();

    await press('Replace STRIPE_KEY');
    expect(field('New value for STRIPE_KEY').value).toBe('');
    await type('New value for STRIPE_KEY', 'sk_live_second');
    await press('Save');
    const page = document.documentElement.outerHTML + [...document.querySelectorAll('input, textarea')].map((el) => (el as HTMLInputElement).value).join();
    expect(page).not.toMatch(/sk_live/);
    expect(JSON.stringify(toast.success.mock.calls)).not.toMatch(/sk_live/);

    await press('Remove STRIPE_KEY');
    await press('Remove');
    const url = '/api/services/wikids/secrets/STRIPE_KEY?component=worker';
    expect(writes()).toEqual([
      { method: 'PUT', url, body: { value: 'sk_live_first' } },
      { method: 'PUT', url, body: { value: 'sk_live_second' } },
      { method: 'DELETE', url, body: undefined },
    ]);
    expect(group('worker', 'Secrets').querySelector('[data-secret="STRIPE_KEY"]')).toBeNull();
  });

  it('refuses a secret name that is bad, taken, a variable or Orbit’s own', async () => {
    await open('wikids');
    await press('Add a secret to web');
    await type('Secret value', 'x');
    const refusal = async (name: string) => {
      await type('Secret name', name);
      await press('Add secret');
      return group('web', 'Secrets').querySelector('.app-form-error')?.textContent;
    };
    expect(await refusal('api-key')).toContain('Use capital letters, digits and underscores');
    expect(await refusal('AUTH_SECRET')).toBe('web already has AUTH_SECRET. Replace it instead.');
    expect(await refusal('LOG_LEVEL')).toContain('LOG_LEVEL is an environment variable of web.');
    expect(await refusal('DATABASE_URL')).toBe('Orbit sets DATABASE_URL itself. Use another name.');
    expect(writes()).toEqual([]);
  });

  it('warns that an app stops without a secret it needs', async () => {
    await open('wikids');
    await press('Remove AUTH_SECRET', of('web'));
    expect(body()).toContain('The app needs this secret. It stops, and starts again once the secret is set.');
    expect(writes()).toEqual([]);
  });

  it('says what is not applied yet, and restarts the app', async () => {
    services[0].pendingChanges = [
      { component: 'web', kind: 'environment', name: 'LOG_LEVEL' }, { component: 'web', kind: 'secret', name: 'AUTH_SECRET' },
      { component: 'worker', kind: 'secret', name: 'API_KEY' },
    ];
    await open('wikids');
    const notice = section('configuration').querySelector<HTMLElement>('.orbit-alert')!;
    expect(notice.textContent).toContain('Not applied yet');
    expect(notice.textContent).toContain('web: LOG_LEVEL and AUTH_SECRET. worker: API_KEY. The running app gets these changes at its next start.');
    await press('Restart app', notice);
    expect(writes()).toEqual([{ method: 'POST', url: '/api/services/wikids/restart', body: {} }]);
  });

  it('shows no such notice when all is applied, and says when a stopped app gets a change', async () => {
    await open('wikids');
    expect(body()).not.toContain('Not applied yet');
    await act(async () => { root!.unmount(); });
    document.body.innerHTML = '';
    services[0].state = 'STOPPED';
    await open('wikids');
    expect(section('configuration').textContent).toContain('Changes apply when the app next starts.');
  });

  it('keeps showing the secrets of a component the app no longer has', async () => {
    services[0].secrets = [{ component: 'old', name: 'OLD_KEY', set: true }];
    await open('wikids');
    expect(of('old').textContent).toContain('The app has no component old now.');
    expect(of('old').querySelector('[data-secret="OLD_KEY"]')).toBeTruthy();
  });
});

describe('Settings → Apps: disk', () => {
  beforeEach(() => { services = [wikids()]; });

  it('shows the size, the space used and every kept folder, one that is no longer mounted included', async () => {
    services[0].components[0].notKept = [{ path: '/run/web', reason: 'Orbit provides that folder itself.' }];
    await open('wikids');
    const disk = section('disk');
    expect(disk.textContent).toContain('8 GiB2 GiB used · 6 GiB free');
    expect(disk.querySelector('[aria-label="25% used"]')).toBeTruthy();
    const folder = (name: string) => disk.querySelector(`[data-folder="${name}"]`)?.textContent;
    expect(folder('uploads')).toBe('/dataweb · uploads200 MiB');
    expect(folder('cache')).toBe(
      '/var/cache/pagesNot mountedworker · cache · declared by the image · the app no longer sees it, and its data is still on the disk50 MiB',
    );
    expect(disk.textContent).toContain('/run/webNot keptweb · the image declares it, but Orbit provides that folder itself.');
  });

  it('says when the disk is nearly full and which folder uses the most', async () => {
    services[0].disk!.low = true;
    await open('wikids');
    expect(section('disk').textContent).toContain('Nearly full. db-data uses the most.');
  });

  it('says nothing is kept when no folder is', async () => {
    services[0].folders = [];
    await open('wikids');
    expect(section('disk').textContent).toContain('Nothing is kept after a deploy.');
  });

  it('grows the disk after saying that it restarts the app and cannot be undone', async () => {
    await open('wikids');
    await press('Grow…');
    expect(body()).toContain('A disk cannot be made smaller again');
    expect(body()).toContain('The app restarts to get the new size');
    expect(writes()).toEqual([]);
    await type('New size in GiB', '20');
    await press('Grow disk and restart');
    expect(writes()).toEqual([{ method: 'POST', url: '/api/services/wikids/disk', body: { diskGiB: 20 } }]);
    expect(button('Grow disk and restart')).toBeUndefined();
  });

  it.each(['4', '8', '0', '-20'])('does not send %s GiB for a disk of 8 GiB, and says why', async (size) => {
    await open('wikids');
    await press('Grow…');
    await type('New size in GiB', size);
    const check = () => {
      expect(button('Grow disk and restart')!.disabled).toBe(true);
      expect(document.body.querySelector('.app-dialog .app-form-error')?.textContent).toBe('A disk can only grow, so enter at least 9 GiB.');
    };
    check();
    // Leaving the field keeps the size as typed: it is not raised to one that would be sent.
    await act(async () => { field('New size in GiB').focus(); field('New size in GiB').blur(); });
    expect(field('New size in GiB').value).toBe(size);
    check();
    await act(async () => { button('Grow disk and restart')!.click(); });
    await settle();
    expect(writes()).toEqual([]);
  });

  it('sends the smallest larger size, one GiB more', async () => {
    await open('wikids');
    await press('Grow…');
    await type('New size in GiB', '8');
    await type('New size in GiB', '9');
    expect(document.body.querySelector('.app-dialog .app-form-error')).toBeNull();
    await press('Grow disk and restart');
    expect(writes()).toEqual([{ method: 'POST', url: '/api/services/wikids/disk', body: { diskGiB: 9 } }]);
  });

  it.each(['A disk can grow and never shrink. This app has 8 GiB, and nothing was changed.', 'There is no room on the cluster to grow this disk from 8 to 16 GiB.'])(
    'keeps the dialog open with the server’s reason: %s', async (message) => {
      refuse['POST /services/wikids/disk'] = { status: 409, body: { message } };
      await open('wikids');
      await press('Grow…');
      await press('Grow disk and restart');
      expect(document.body.querySelector('.app-dialog .app-form-error')?.textContent).toBe(message);
    });
});

describe('Settings → Apps: the side panel', () => {
  let width = 1600;
  let toggleGuide: () => void;
  const GuideKey = () => { toggleGuide = useGuide().toggleGuide; return null; };
  const panel = () => document.body.querySelector<HTMLElement>('.app-panel')!;
  const row = (id: string) => container!.querySelector<HTMLElement>(`.service-list-row[data-service-id="${id}"]`)!;
  const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); await settle(); };
  const key = async (name: string) => {
    await act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })); });
    await settle();
  };

  /** The page in the real Settings window, with Help and the guide beside it. */
  async function openWindow(): Promise<void> {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <MemoryRouter initialEntries={['/settings/apps']}>
          <QueryClientProvider client={client}>
            <HelpDrawerProvider>
              <GuideProvider>
                <GuideKey />
                <Routes>
                  <Route path="/settings" element={<SettingsLayout />}><Route path="apps" element={<ServicesSettingsPage />} /></Route>
                  <Route path="*" element={<p>Left Settings</p>} />
                </Routes>
              </GuideProvider>
            </HelpDrawerProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      );
    });
    await settle();
  }

  beforeEach(() => {
    width = 1600;
    localStorage.clear();
    services = [wikids({ purpose: 'Learning games for children.' }), wikids({ id: 'other', name: 'other', purpose: null })];
    vi.stubGlobal('innerWidth', width);
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: width <= Number(/max-width: ([\d.]+)px/.exec(query)?.[1] ?? 0), media: query, addEventListener: () => {}, removeEventListener: () => {},
    }));
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('settings-shell') ? width : 0;
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('docks beside the list, with nothing dimmed, and turns to another app in place', async () => {
    await openWindow();
    await click(row('wikids'));
    expect(panel().parentElement).toBe(container!.querySelector('.settings-shell'));
    expect(panel().classList.contains('panel')).toBe(true);
    expect(document.body.querySelector('.orbit-overlay-backdrop, [role="dialog"]')).toBeNull();
    expect(panel().querySelector('.app-panel-title')?.textContent).toBe('wikidsHealthy');
    expect(panel().querySelector('.session-folder-workspace')?.textContent).toBe('Learning games for children.');
    expect(document.activeElement).toBe(panel());

    const handle = document.body.querySelector<HTMLElement>('[role="separator"][aria-label="Resize app details"]')!;
    expect(handle.nextElementSibling).toBe(panel());
    await act(async () => { handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
    expect(panel().style.width).toBe('488px');

    await click(row('other'));
    expect(document.body.querySelectorAll('.app-panel')).toHaveLength(1);
    expect(panel().getAttribute('aria-label')).toBe('other');
    expect(panel().querySelector('.session-folder-workspace')).toBeNull();
    expect(panel().style.width).toBe('488px');
  });

  it.each([[1000, 'side-panel--over'], [390, 'side-panel--page']])('at %i px it is SidePanel’s %s', async (w, surface) => {
    width = w;
    vi.stubGlobal('innerWidth', w);
    await openWindow();
    await click(row('wikids'));
    expect(panel().classList.contains(surface)).toBe(true);
    expect(document.body.querySelector('[aria-label="Resize app details"]')).toBeNull();
  });

  it('closes with ✕ and with Esc, focus going back to the app’s row, and Esc does not leave Settings', async () => {
    await openWindow();
    await click(row('wikids'));
    await press('Close', panel());
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(row('wikids'));
    await click(row('other'));
    await key('Escape');
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(row('other'));
    expect(body()).not.toContain('Left Settings');
  });

  it('gives Esc to a dialog over it first', async () => {
    await openWindow();
    await click(row('wikids'));
    for (const [open, title] of [['Grow…', 'Grow'], ['Go back to this', 'Go back to version 13?'], ['Delete…', 'Delete wikids']]) {
      await press(open, panel());
      expect(document.body.querySelector('[role="dialog"], [role="alertdialog"]')?.textContent).toContain(title);
      await key('Escape');
      expect(document.body.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
      expect(panel()).toBeTruthy();
    }
    await key('Escape');
    expect(panel()).toBeNull();
  });

  it.each([
    ['Help', '.help-drawer', () => key('?')],
    ['the guide', '.guide-panel', () => act(async () => toggleGuide())],
  ])('gives its place to %s, and comes back as it was', async (_what, selector, toggle) => {
    await openWindow();
    await click(row('wikids'));
    await press('Add a variable to web');
    await type('Variable name', 'HALF_TYPED');
    (document.activeElement as HTMLElement | null)?.blur();

    await toggle();
    await settle();
    const other = document.body.querySelector<HTMLElement>(selector)!;
    expect(panel().contains(other)).toBe(true);
    expect(document.body.querySelectorAll('.settings-shell > aside')).toHaveLength(1);
    expect(panel().querySelector<HTMLElement>('.app-panel-view')!.hidden).toBe(true);
    expect(button('Back to wikids', other)).toBeTruthy();

    await key('Escape');
    expect(document.body.querySelector(selector)).toBeNull();
    expect(panel().querySelector<HTMLElement>('.app-panel-view')!.hidden).toBe(false);
    expect(field('Variable name').value).toBe('HALF_TYPED');

    // An app chosen in the list, the same one or another, comes to the front.
    for (const id of ['wikids', 'other']) {
      await toggle();
      await settle();
      await click(row(id));
      expect(document.body.querySelector(selector)).toBeNull();
      expect(panel().getAttribute('aria-label')).toBe(id);
    }
  });

  it('explains when a stopped app ran out of core-hours, waits for the plan to start, or had its crash-loop retry blocked by limits, and stays quiet for an owner stop', async () => {
    services = [
      wikids({ id: 'limit', name: 'limit-app', state: 'STOPPED', stopReason: 'PLAN_LIMIT', health: null, failure: null }),
      wikids({ id: 'unstarted', name: 'team-app', state: 'STOPPED', stopReason: 'PLAN_NOT_STARTED', health: null, failure: null }),
      wikids({ id: 'ended', name: 'ended-app', state: 'STOPPED', stopReason: 'PLAN_NOT_STARTED', planEnded: true, health: null, failure: null }),
      wikids({
        id: 'crash-blocked',
        name: 'crash-blocked-app',
        state: 'CRASH_LOOP',
        stopReason: 'CRASH_LOOP',
        health: null,
        nextRetryAt: null,
        failure: "The app kept failing, and Orbit did not try it again: this team's plan has not started, and an administrator of this Orbit server must start it. Start it again once the limit allows.",
      }),
      wikids({ id: 'owner', name: 'owner-app', state: 'STOPPED', stopReason: 'OWNER', health: null, failure: null }),
    ];
    await open('limit');
    expect(row('limit').textContent).toContain('Stopped because no core-hours are left. Orbit starts it again once an hour is available.');
    expect(panel().textContent).toContain('Stopped because no core-hours are left. Orbit starts it again once an hour is available.');
    expect(row('unstarted').textContent).toContain('Stopped because the plan has not started. Orbit starts it again once the plan starts.');
    expect(row('ended').textContent).toContain('Stopped because the plan has ended. Orbit starts it again once a new plan starts.');
    expect(row('crash-blocked').textContent).toContain('Crash loop');
    expect(row('crash-blocked').textContent).toContain("The app kept failing, and Orbit did not try it again: this team's plan has not started");
    await click(row('crash-blocked'));
    expect(panel().textContent).toContain("The app kept failing, and Orbit did not try it again: this team's plan has not started");
    expect(button('Start app', panel())).toBeTruthy();
    expect(button('Restart app', panel())).toBeTruthy();
    expect(row('owner').querySelector('.app-row-problem')).toBeNull();
  });
});
