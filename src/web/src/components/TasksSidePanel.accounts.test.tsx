// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLocation } from 'react-router-dom';
import type { Account } from '../lib/accounts';
import { acme, clear, drawIn, ME, OWN, press } from '../test/teamAccount';

/** The sidebar's top and foot by account: a person in no team, one with a team, and one inside it (board
 *  docs/mocks/team-accounts 1). */
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
  tokenUserId: () => ME,
}));
vi.mock('../lib/theme', () => ({ useThemeMode: () => ({ mode: 'system', setMode: () => {} }) }));
const { api } = await import('../api');
const { TasksSidePanel } = await import('./TasksSidePanel');

const Address = () => <p data-address>{useLocation().pathname}</p>;
const switchTo = vi.fn();
const onNavigate = vi.fn();
const draw = (account: Account, accounts: Account[]) => drawIn(account, accounts, <><TasksSidePanel onNavigate={onNavigate} /><Address /></>, switchTo);
const top = () => document.querySelector('.tp-brand')!;
const foot = () => document.querySelector<HTMLButtonElement>('.tp-user-trigger')!;
const rows = () => [...document.querySelectorAll<HTMLElement>('.tp-account-menu [role="menuitem"]')];
const words = () => rows().map((row) => row.textContent);
const separators = () => document.querySelectorAll('.tp-account-menu [role="separator"]').length;
const row = (name: string) => rows().find((each) => each.textContent?.includes(name));
let invites: object[] = [];
const PROFILE = 'Hailonghailong@acme.test';
const REST = ['AppearanceSystem', 'MachinesNone', 'Download apps', 'Help center', 'Settings', 'Log out'];

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  switchTo.mockReset();
  onNavigate.mockReset();
  invites = [];
  vi.mocked(api).mockReset().mockImplementation((async (path: string) => {
    if (path === '/users/me') return { id: ME, name: 'Hailong', email: 'hailong@acme.test', role: 'MEMBER', avatarUpdatedAt: null };
    if (path === '/accounts/invites') return invites;
    // Said, not left to fail: a read that fails counts as Drive being on, and adds Resources to the menu a second later.
    if (path === '/auth/capabilities') return { managedRunners: { enabled: false }, documents: { enabled: false } };
    if (['/projects/sidebar', '/runners', '/workspaces', '/sessions/counts', '/wiki/spaces'].includes(path)) return [];
    throw new Error(`unstubbed ${path}`);
  }) as never);
});
afterEach(async () => {
  await clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const isOrbitOnTop = () => {
  expect(top().textContent).toBe('Orbit');
  expect(top().querySelector('.tp-brand-logo svg')).not.toBeNull();
  expect([...top().querySelectorAll('button')].map((each) => each.getAttribute('aria-label'))).toEqual(['Collapse sidebar']);
};

describe('in the own account, with no team', () => {
  it('has Orbit at the top, the person at the foot, and Create a team as the one row more in the menu', async () => {
    await draw(OWN, [OWN]);
    isOrbitOnTop();
    expect(document.querySelector('.app-nav')!.hasAttribute('data-team')).toBe(false);
    expect(foot().textContent).toBe('Hailong');
    expect(foot().querySelector('.orbit-avatar')).not.toBeNull();
    expect(foot().getAttribute('aria-label')).toBe('Account menu, Hailong');
    await press(foot());
    expect(words()).toEqual([PROFILE, 'Create a team', ...REST]);
    expect(separators()).toBe(2);
  });

  it('shows an invitation sent to this address, and opens it', async () => {
    invites = [{ id: 'i1', teamName: 'Harbor', invitedBy: 'Mei', role: 'MEMBER', email: 'hailong@acme.test', expiresAt: '' }];
    await draw(OWN, [OWN]);
    expect(foot().getAttribute('aria-label')).toBe('Account menu, Hailong. Something is waiting on you');
    await press(foot());
    expect(words()).toEqual([PROFILE, 'HJoin HarborMei invited you', 'Create a team', ...REST]);
    await press(row('Join Harbor'));
    expect(document.querySelector('[data-address]')?.textContent).toBe('/team-invite');
  });

  it('opens the page of a new team from Create a team', async () => {
    await draw(OWN, [OWN]);
    await press(foot());
    await press(row('Create a team'));
    expect(onNavigate).toHaveBeenCalled();
    expect(document.querySelector('[data-address]')?.textContent).toBe('/teams/new');
  });

  it('adds nothing to the menu on a server that keeps no accounts', async () => {
    await draw(OWN, []);
    expect(foot().textContent).toBe('Hailong');
    await press(foot());
    expect(words()).toEqual([PROFILE, ...REST]);
  });
});

describe('in the own account, with a team', () => {
  it('keeps the person at the foot, says a team waits, and lists the accounts in the menu', async () => {
    await draw(OWN, [OWN, acme('ADMIN', 3)]);
    isOrbitOnTop();
    expect(foot().textContent).toBe('Hailong');
    expect(foot().querySelector('.account-dot')).not.toBeNull();
    expect(foot().getAttribute('aria-label')).toBe('Account menu, Hailong. Something is waiting on you in another account');
    await press(foot());
    expect(words()).toEqual([
      PROFILE,
      'HHailongPersonal · only you', 'AAcmeTeam · 3 members · Admin3',
      'Waiting on you', 'Create a team', 'Manage Acme…',
      ...REST,
    ]);
    expect(row('Personal · only you')!.querySelector('[aria-label="This account"]')).not.toBeNull();
    expect(row('Team · 3 members')!.querySelector('[aria-label="This account"]')).toBeNull();
  });

  it('counts the people who ask to join, here and in another account', async () => {
    const team = { ...acme('ADMIN', 1), joinRequests: 2 };
    await draw(OWN, [OWN, team]);
    await press(foot());
    expect(words()).toContain('AAcmeTeam · 3 members · Admin3');
    await clear();
    await draw(team, [OWN, team]);
    expect(foot().querySelector('.account-dot')).not.toBeNull();
    await press(foot());
    expect(words()).toContain('Waiting on you2');
  });

  it('switches to the team that is chosen, and closes the narrow drawer', async () => {
    const team = acme('ADMIN', 3);
    await draw(OWN, [OWN, team]);
    await press(foot());
    await press(row('Team · 3 members'));
    expect(switchTo).toHaveBeenCalledWith(team, undefined);
    expect(onNavigate).toHaveBeenCalled();
  });
});

describe('in a team', () => {
  it('names the team at the foot under the Orbit row, and keeps its colour line', async () => {
    await draw(acme(), [OWN, acme()]);
    isOrbitOnTop();
    expect(document.querySelector('.app-nav')!.hasAttribute('data-team')).toBe(true);
    expect(foot().textContent).toBe('AAcme');
    expect(foot().querySelector('.account-square')).not.toBeNull();
    expect(foot().querySelector('.account-dot')).toBeNull();
    expect(foot().getAttribute('aria-label')).toBe('Account menu, Acme');
    await press(foot());
    expect(row('Team · 3 members')!.querySelector('[aria-label="This account"]')).not.toBeNull();
    await press(row('Personal · only you'));
    expect(switchTo).toHaveBeenCalledWith(OWN, undefined);
  });

  it('keeps a viewer out of managing it, and marks what waits in another account', async () => {
    await draw(acme('VIEWER'), [{ ...OWN, waitingCount: 1 }, acme('VIEWER')]);
    expect(foot().getAttribute('aria-label')).toBe('Account menu, Acme. Something is waiting on you in another account');
    await press(foot());
    expect(words()).not.toContain('Manage Acme…');
    expect(words()).toContain('Create a team');
  });
});

describe('Get started', () => {
  const nav = () => [...document.querySelectorAll('.tp-section .tp-item')].map((each) => each.querySelector('.tp-label')!.textContent);

  it('is above the rest for an owner or admin, until everything is done', async () => {
    await draw(acme('ADMIN'), [OWN, acme('ADMIN')]);
    expect(nav()[0]).toBe('Get started');
    await clear();
    const reads = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((async (path: string) => {
      if (path === '/workspaces') return [{ id: 'w1', name: 'web', runnerId: 'r1', createdAt: '2026-12-01' }];
      return path.includes('scope=team') ? [{ id: 's1' }] : reads(path);
    }) as never);
    await draw(acme('ADMIN'), [OWN, acme('ADMIN')]);
    expect(nav()[0]).toBe('Projects');
    await clear();
    await draw({ ...acme('ADMIN'), memberCount: 1 }, [OWN, { ...acme('ADMIN'), memberCount: 1 }]);
    expect(nav()[0]).toBe('Get started');
  });

  it('is not there for a member, or in a person\'s own account', async () => {
    await draw(acme('MEMBER'), [OWN, acme('MEMBER')]);
    expect(nav()).not.toContain('Get started');
    await clear();
    await draw(OWN, [OWN]);
    expect(nav()).not.toContain('Get started');
  });
});
