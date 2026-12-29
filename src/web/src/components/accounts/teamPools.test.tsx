// @vitest-environment jsdom
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountRole } from '../../lib/accounts';
import type { ProviderRow } from '../../lib/providerAdmin';
import type { SharedPool, SharedPoolKey } from '../../lib/sharedPools';
import { acme, button, clear, drawIn, ME, MEI, OWN, press, text, VIV } from '../../test/teamAccount';

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  api: vi.fn(),
  tokenUserId: () => ME,
}));
const { api, ApiError } = await import('../../api');
const { ProviderPoolPage } = await import('../../pages/ProviderPoolPage');
const { ProviderConnectPage, ProviderPickPage } = await import('../../pages/ProviderConnectPage');
const { SettingsKeysPage, SettingsPoolsPage, SettingsProvidersHome } = await import('../settings/SettingsProviderPages');
const { TeamAdminOnly } = await import('./TeamAdminOnly');
const { encodeId } = await import('../../lib/idCodec');

/** A team's pool and keys, and moving a shared pool into a team (docs/mocks/team-accounts, board 10). */

const POOL = '01a2a127-d5aa-7000-8000-000000000001';
const PAGE = `/settings/providers/pools/${encodeId(POOL)}`;
const MOVE = `/account/pools/${encodeId(POOL)}/move-in`;
const NAMES: Record<string, string> = { [ME]: 'Hailong', [MEI]: 'Mei', [VIV]: 'Viv' };
const none = { inputTokens: 0, outputTokens: 0, costUsd: 0 };

const poolKey = (n: number, label: string, by: string): SharedPoolKey => ({
  id: `01a2a127-d5aa-7000-8000-00000000010${n}`, label, fingerprint: `sk-…000${n}`, state: 'ACTIVE', enabled: true, shareCap: null, spentUntil: null,
  contributor: { userId: by, name: NAMES[by], you: by === ME }, usage: { ...none, othersCostUsd: 0 }, running: false, next: n === 1,
});
/** Mei's key and mine, in a team's pool or in a shared one that `maker` made. */
const pool = ({ team = false, admin = false, maker = ME, shared = true }: { team?: boolean; admin?: boolean; maker?: string; shared?: boolean } = {}): SharedPool => ({
  id: POOL, slug: 'codex-keys', label: 'Codex keys', engine: 'codex', shared, team, logins: [],
  membersCanAdd: true, membersCanAddAccounts: true, ownKeyFirst: true, viewerRole: admin || (!team && maker === ME) ? 'ADMIN' : 'MEMBER',
  window: { start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' },
  people: [ME, MEI, VIV].map((userId) => ({
    userId, name: NAMES[userId], role: (team ? userId === MEI || (userId === ME && admin) : userId === maker) ? 'ADMIN' : 'MEMBER',
    creator: !team && userId === maker, you: userId === ME, keys: userId === VIV ? 0 : 1, sessions: 2, usage: none,
  })),
  keys: [poolKey(1, "Mei's key", MEI), poolKey(2, 'My key', ME)],
});
const row: ProviderRow = {
  id: 'p1', slug: 'anthropic', label: 'Acme Claude', runtime: 'claude', engines: ['claude'] as ProviderRow['engines'], baseUrl: 'https://api.anthropic.com',
  models: [], defaultModel: null, presetSlug: 'anthropic', followsPreset: true, enabled: true, hasApiKey: true, poolRefusal: null, lastUsedAt: null,
} as ProviderRow;
const first = { poolId: POOL, title: 'Move "Codex keys" to Acme?', lines: ['Its people become the 3 members of Acme.', 'It cannot be moved back.'], confirm: 'first' };
const second = { ...first, lines: ['Its people become the 4 members of Acme.', 'It cannot be moved back.'], confirm: 'second' };

let shown: SharedPool[];
let keys: ProviderRow[];
let cards: object[];
let refusals: Error[];
const calls = (method: string) => vi.mocked(api).mock.calls.filter(([, options]) => (options?.method ?? 'GET') === method);

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  shown = [pool()];
  keys = [row];
  cards = [first];
  refusals = [];
  vi.mocked(api).mockReset().mockImplementation((async (path: string, options?: { method?: string }) => {
    if (options?.method) {
      const refusal = refusals.shift();
      if (refusal) throw refusal;
      return {};
    }
    if (path === MOVE) return cards.length > 1 ? cards.shift() : cards[0];
    if (path === '/providers/shared-pools') return shown;
    if (path === '/providers/pools') return [];
    if (path === '/providers/mine') return keys;
    if (path === '/providers/presets') return {};
    return [];
  }) as never);
});
afterEach(async () => {
  await clear();
  vi.unstubAllGlobals();
});

const switched = vi.fn();
const At = () => <output>{useLocation().pathname}</output>;
/** Settings at `path`, as somebody with that role in Acme reads it; null for the person's own account. */
const open = (path: string, role: AccountRole | null, accounts = [OWN, acme(role ?? 'ADMIN')]) => {
  switched.mockReset();
  return drawIn(role ? acme(role) : OWN, accounts, (
    <>
      <At />
      <TeamAdminOnly>
        <Routes>
          <Route path="/" element={<Navigate to={path} replace />} />
          <Route path="/settings/providers" element={<SettingsProvidersHome />} />
          <Route path="/settings/providers/new" element={<ProviderPickPage />} />
          <Route path="/settings/providers/new/:slug" element={<ProviderConnectPage />} />
          <Route path="/settings/providers/keys/:id" element={<ProviderConnectPage />} />
          <Route path="/settings/providers/pools" element={<SettingsPoolsPage />} />
          <Route path="/settings/providers/pools/:id" element={<ProviderPoolPage />} />
          <Route path="/settings/providers/:vendor" element={<SettingsKeysPage />} />
        </Routes>
      </TeamAdminOnly>
    </>
  ), switched);
};
const at = () => document.querySelector('output')?.textContent;
const buttons = () => [...document.querySelectorAll('button')].map((each) => each.getAttribute('aria-label') ?? each.textContent);
const menu = () => [...document.querySelectorAll('[role^="menuitem"]')].map((each) => each.textContent);
const lines = () => [...document.querySelectorAll('.pool-move-lines li')].map((each) => each.textContent);
const chooseAcme = async () => {
  await press(button('Choose a team '));
  await press(document.querySelector('[role^="menuitem"]') ?? undefined);
};

describe('moving a shared pool into a team', () => {
  it("shows the server's card word for word, sends back its confirm to that team, and opens the pool there", async () => {
    await open(PAGE, null);
    await chooseAcme();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(first.title);
    expect(lines()).toEqual(first.lines);
    expect(calls('GET').filter(([path]) => path === MOVE)).toEqual([[MOVE, { headers: { 'x-orbit-account': 'acme-id' } }]]);
    expect(calls('POST')).toEqual([]);
    await press(button('Move to Acme'));
    expect(calls('POST')).toEqual([[MOVE, { method: 'POST', headers: { 'x-orbit-account': 'acme-id' }, body: { confirm: 'first' } }]]);
    expect(switched).toHaveBeenCalledWith(expect.objectContaining({ id: 'acme-id' }), PAGE, { say: true });
  });

  it('reads a card that changed again, says so, and waits for another press', async () => {
    cards = [first, second];
    refusals = [new ApiError('changed', 409, 'POOL_MOVE_CHANGED')];
    await open(PAGE, null);
    await chooseAcme();
    await press(button('Move to Acme'));
    expect(lines()).toEqual(second.lines);
    expect(text()).toContain('The pool or the team changed since you read this.');
    expect(calls('POST')).toHaveLength(1);
    expect(switched).not.toHaveBeenCalled();
    await press(button('Move to Acme'));
    expect(calls('POST').map(([, options]) => options?.body)).toEqual([{ confirm: 'first' }, { confirm: 'second' }]);
    expect(switched).toHaveBeenCalledTimes(1);
  });

  it('says any other refusal, and moves nothing', async () => {
    refusals = [new ApiError('pool not found', 404)];
    await open(PAGE, null);
    await chooseAcme();
    await press(button('Move to Acme'));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('pool not found');
    expect(switched).not.toHaveBeenCalled();
  });

  it('is not offered to an admin of no team, on a pool somebody else made, or on one that is not shared', async () => {
    const offered = () => text().includes('Move to a team');
    await open(PAGE, null);
    expect(offered()).toBe(true);
    for (const accounts of [[OWN], [OWN, acme('MEMBER')], [OWN, acme('VIEWER')]]) {
      await clear();
      await open(PAGE, null, accounts);
      expect(text()).toContain('Codex keys');
      expect(offered()).toBe(false);
    }
    for (const other of [pool({ maker: MEI }), pool({ shared: false })]) {
      await clear();
      shown = [other];
      await open(PAGE, null);
      expect(text()).toContain('Codex keys');
      expect(offered()).toBe(false);
    }
  });
});

describe("a team's pool", () => {
  const PEOPLE_CONTROLS = ['Add people', 'Just me', 'Me and people I add', 'Leave pool', 'Manage Mei', 'Manage Viv'];

  it.each(['ADMIN', 'MEMBER'] as const)('offers no people controls to a team %s, and points at the members page', async (role) => {
    shown = [pool({ team: true, admin: role === 'ADMIN' })];
    await open(PAGE, role);
    for (const name of PEOPLE_CONTROLS) expect(buttons()).not.toContain(name);
    expect([...document.querySelectorAll('.pool-person-name')].map((each) => each.textContent)).toHaveLength(3);
    expect(document.querySelector('.who-card a')?.getAttribute('href')).toBe('/settings/team/members');
    expect(text()).toContain('Everyone in Acme');
    expect(text()).not.toContain('Move to a team');
  });

  it('gives an admin the rules, deleting it and pausing', async () => {
    shown = [pool({ team: true, admin: true })];
    await open(PAGE, 'ADMIN');
    expect(document.querySelectorAll('[role="switch"]')).toHaveLength(2);
    expect(button('Delete pool')).toBeDefined();
    await press(button("More for Mei's key"));
    expect(menu()).toEqual(['Pause…', 'Remove from pool']);
  });

  it('gives a member their own key and a way to add one, and nothing of the admins', async () => {
    shown = [pool({ team: true })];
    await open(PAGE, 'MEMBER');
    expect(document.querySelector('[inert]')).toBeNull();
    expect(document.querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(button('Delete pool')).toBeUndefined();
    expect(button("More for Mei's key")).toBeUndefined();
    await press(button('More for My key'));
    expect(menu()).toEqual(['Disable', 'Remove from pool']);
    await press(button('Add account'));
    expect([...document.querySelectorAll('.add-kind-t')].map((each) => each.textContent)).toEqual(['Sign in with ChatGPT', 'Paste an OpenAI API key']);
  });

  it('is made by an admin, for everyone in the team', async () => {
    shown = [pool({ team: true })];
    await open('/settings/providers/pools', 'MEMBER');
    expect(text()).toContain('2 of 2 accounts available');
    expect(button('New pool')).toBeUndefined();
    await clear();
    vi.mocked(api).mockClear();
    await open('/settings/providers/pools', 'ADMIN');
    await press(button('New pool'));
    expect(text()).toContain('Everyone in Acme.');
    expect(document.querySelector('[name="new-pool-who"]')).toBeNull();
    await press(button('Create pool'));
    expect(calls('POST')).toEqual([['/providers/shared-pools', { method: 'POST', body: { label: 'Codex keys' } }]]);
  });
});

describe("a team's keys", () => {
  const KEY = '/settings/providers/keys/p1';

  it('cannot be shown, by an admin either, who saves a new one instead', async () => {
    await open(KEY, 'ADMIN');
    expect(text()).toContain('A team’s key can’t be shown again. Save a new one to replace it.');
    expect(text()).not.toContain('Show the current key');
    for (const eye of document.querySelectorAll('input[type="password"] ~ button, .orbit-password-toggle')) await press(eye);
    expect(calls('GET').some(([path]) => String(path).endsWith('/key'))).toBe(false);
    await clear();
    await open(KEY, null);
    expect(text()).toContain('Show the current key');
  });

  it('are listed for a member with no add, edit or delete', async () => {
    await open('/settings/providers', 'MEMBER');
    expect(text()).toContain('Acme Claude');
    expect(buttons()).toEqual([]);
    expect(document.querySelector('.settings-row--link')).toBeNull();
    await clear();
    await open('/settings/providers', 'ADMIN');
    expect(buttons()).toEqual(['Add key', 'Add Anthropic key', 'More for Acme Claude']);
  });

  it.each([KEY, '/settings/providers/new', '/settings/providers/new/anthropic'])('take a member from %s back to the list, an empty one too', async (path) => {
    keys = path === KEY ? [row] : [];
    await open(path, 'MEMBER');
    expect(at()).toBe('/settings/providers');
  });
});
