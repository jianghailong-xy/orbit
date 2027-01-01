// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { createTranslator, type ManagedRunnerStatus, type RunnerEngineHealth } from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enterAccount, setAccounts, type Account } from '../../lib/accounts';
import { acme, button, ME, MEI, member, OWN, press, settle, text, VIV } from '../../test/teamAccount';
import { clickRunnerMenuItem, openAccountGroups, openRunnerMenu } from '../RunnerEngines.test-helpers';
import type { Runner } from '../TasksSidePanel';

/** Whose a team's Cloud Machine is and members' own sign-ins on a team's runner (docs/mocks/team-accounts, boards 11 and 12). */

vi.mock('../../api', async (original) => ({ ...(await original<typeof import('../../api')>()), api: vi.fn(), tokenUserId: () => ME }));
const { api, ApiError } = await import('../../api');
const { MachineSettingsPage } = await import('./MachineSettingsPage');
const { ManagedRunnerSetupPage } = await import('./ManagedRunnerSetupPage');
const { SettingsLayout } = await import('./SettingsLayout');
const { RunNeverStartedCard, runNeverStarted } = await import('../RunNeverStartedCard');

const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../shared/src/managed-runner-states.fixture.json'), 'utf8')) as {
  capabilities: { name: string; body: unknown }[];
  states: { name: string; status: ManagedRunnerStatus }[];
};
const ON = fixture.capabilities.find((c) => c.name === 'switched on')!.body;
const state = (name: string) => fixture.states.find((s) => s.name === name)!.status;
const refused = (code: string, message: string) =>
  ({ ...state('no mapping, account not eligible'), reason: { code, message, retryable: false } }) as ManagedRunnerStatus;

const ONE = state('available').runnerId!;
const TWO = '33zx0JhRhJo8rd25d3qAM';
const THREE = '33zx0JhRhJo8rd25d3qAN';
const BUILD = '33zx0JhRhJo8rd25d3qAP';
const JUN = '01a2a127-d600-7000-8000-000000000001';
const SEATS = 'Every seat of this team has its Cloud Machine already. An admin can assign one of them to you.';

const health = (over: Partial<RunnerEngineHealth>): RunnerEngineHealth => ({ engine: 'claude', installed: true, auth: 'yes', ...over });
const MINE = { id: '3f9a1c2e', name: 'Hailong', home: '/root/.orbit/accounts/3f9a1c2e', auth: 'yes' as const };
const machine = (id: string, displayName: string, over: Partial<Runner> = {}): Runner => ({
  id, name: displayName, displayName, online: true, maxConcurrent: 4, activeSessions: 0, lastHeartbeatAt: new Date().toISOString(),
  capabilities: ['claude-account-swap/v1', 'claude-account-move/v1', 'account-sign-out/v1'],
  engines: [
    health({ accounts: [MINE], removedDefault: { home: '/', auth: 'no' } }),
    health({ engine: 'codex', auth: 'no' }),
    health({ engine: 'kimi', installed: false, auth: 'no' }),
  ],
  ...over,
}) as Runner;
const cloud = (id: string, n: number, assignedTo: Runner['assignedTo']) => machine(id, `Cloud Machine ${n}`, { managed: true, assignedTo });

let runners: Runner[];
let status: ManagedRunnerStatus;
let refuse: Error | null;
let root: Root | null = null;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  refuse = null;
  status = state('available');
  runners = [cloud(ONE, 1, { id: ME, name: 'Hailong' }), cloud(TWO, 2, { id: MEI, name: 'Mei' }), cloud(THREE, 3, null), machine(BUILD, 'acme-build')];
  vi.mocked(api).mockReset().mockImplementation((async (path: string, options?: { method?: string; body?: { engine?: string } }) => {
    if (options?.method) {
      if (refuse) throw refuse;
      // The server puts a sign-in that names no account into one of the member's own.
      if (path.endsWith('/login')) return { status: 'pending', engine: options.body?.engine, url: null, userCode: null, message: null, account: 'aa11bb22' };
      return {};
    }
    if (path === '/auth/capabilities') return ON;
    if (path === '/managed-runner') return status;
    if (path === '/runners') return runners;
    if (path === '/account/members') {
      return { members: [member(ME, 'Hailong', 'ADMIN'), member(MEI, 'Mei', 'MEMBER'), member(JUN, 'Jun', 'MEMBER'), member(VIV, 'Viv', 'VIEWER')], invites: [] };
    }
    if (path.endsWith('/login')) return { status: null, engine: null, url: null, userCode: null, message: null, account: null };
    if (path.endsWith('/browser')) throw new ApiError('Not Found', 404);
    return [];
  }) as typeof api);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  Element.prototype.scrollIntoView = () => {};
});

async function unmount() {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = '';
}
afterEach(async () => {
  await unmount();
  setAccounts(null);
  enterAccount(null);
  vi.unstubAllGlobals();
});

async function draw(account: Account, at: string, children?: ReactNode) {
  await unmount();
  setAccounts(account === OWN ? [OWN, acme()] : [OWN, account]);
  enterAccount(account);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root!.render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}>
        {children ?? (
          <Routes>
            <Route path="/settings" element={<SettingsLayout />}>
              <Route path="machines/new" element={<p>register a machine</p>} />
              <Route path="machines/managed" element={<ManagedRunnerSetupPage />} />
              <Route path="machines/:id" element={<MachineSettingsPage />} />
            </Route>
          </Routes>
        )}
      </MemoryRouter>
    </QueryClientProvider>,
  ));
  await settle();
}
const open = (account: Account, id: string) => draw(account, `/settings/machines/${id}`);
const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const $$ = (selector: string, within: ParentNode = document) => [...within.querySelectorAll<HTMLElement>(selector)];
const said = (selector: string) => $(selector)?.textContent ?? '';
const listed = () => $$('[role="group"][aria-label="Machines"] .settings-nav-label').map((row) => row.textContent);
const written = () => vi.mocked(api).mock.calls.filter(([, options]) => options?.method).map(([path, options]) => [path, options?.body]);
const choose = (name: string) => press($$('.machine-assign-choices label').find((label) => label.textContent!.startsWith(name))!.querySelector('[role="radio"]')!);

describe("whose a team's Cloud Machine is", () => {
  it('names the member in the list and on the page, or says it is nobody’s', async () => {
    await open(acme(), ONE);
    expect(listed()).toEqual(['Cloud Machine 1Hailong', 'Cloud Machine 2Mei', 'Cloud Machine 3Nobody yet', 'acme-build']);
    expect(said('.settings-nav-cloud')).toContain('Cloud Machine 1');
    expect(said('.machine-section-assignee')).toBe('Assigned toHailongYour Cloud Machine. Your sessions start here.');
    expect(api).toHaveBeenCalledWith(`/runners/${ONE}/browser`);

    await open(acme(), TWO);
    expect(said('.machine-section-assignee')).toBe('Assigned toMeiTheir sessions start here.');
    expect(api).not.toHaveBeenCalledWith(`/runners/${TWO}/browser`);

    await open(acme(), THREE);
    expect(said('.machine-section-assignee')).toBe('Assigned toNobody yetAn admin can assign it to a member.');

    await open(acme(), BUILD);
    expect($('.machine-section-assignee')).toBeNull();
  });

  it("takes no other member's machine for the reader's own", async () => {
    runners = runners.slice(1);
    status = state('no mapping, offered');
    await open(acme(), TWO);
    expect($('.settings-nav-cloud')).toBeNull();
    expect(text()).not.toContain('Your Cloud Machine');
  });
});

describe('assigning it', () => {
  it.each(['ADMIN', 'OWNER'] as const)('lets an %s choose a member, told first what happens', async (role) => {
    await open(acme(role), TWO);
    await press(button('Assign…'));
    expect(text()).toContain('Assign Cloud Machine 2');
    expect(said('.machine-assign-choices')).toContain('Mei Has it now');
    expect(button('Assign')!.disabled).toBe(true);
    await choose('Jun');
    expect($$('.machine-assign-effects li').map((li) => li.textContent)).toEqual([
      "Jun's next sessions start on this machine.",
      'What runs here now goes on.',
      'The disk stays as it is.',
      "Mei's sign-ins stay theirs.",
      "The machine's browser is cleared.",
    ]);
    expect(written()).toEqual([]);
    await press(button('Assign'));
    expect(written()).toEqual([[`/runners/${TWO}/assignee`, { userId: JUN }]]);
  });

  it('assigns it to nobody', async () => {
    await open(acme('ADMIN'), TWO);
    await press(button('Assign…'));
    await choose('Nobody');
    expect(said('.machine-assign-effects')).toContain("No member's sessions start on this machine by default.");
    await press(button('Assign'));
    expect(written()).toEqual([[`/runners/${TWO}/assignee`, { userId: null }]]);
  });

  it.each([
    [409, 'MEMBER_HAS_MACHINE', 'Hailong has Cloud Machine 1 already, and a member has one Cloud Machine.'],
    [409, 'MANAGED_RUNNER_NOT_ELIGIBLE', 'A viewer has no Cloud Machine. Give them the member role first.'],
    [404, undefined, 'nobody with that id is in this team'],
  ] as const)('shows the refusal %i %s in the server’s words', async (code, reason, message) => {
    await open(acme('ADMIN'), THREE);
    await press(button('Assign…'));
    await choose('Hailong');
    expect(said('.machine-assign-effects')).toContain("Members' sign-ins stay theirs.");
    refuse = new ApiError(message, code, reason);
    await press(button('Assign'));
    expect(said('.runner-team-card [role="alert"]')).toBe(message);
  });

  it.each(['MEMBER', 'VIEWER'] as const)('offers a %s no way to assign it', async (role) => {
    await open(acme(role), TWO);
    expect($('.machine-section-assignee')).not.toBeNull();
    expect(button('Assign…')).toBeUndefined();
  });
});

describe('having none', () => {
  const entry = 'a[href="/settings/machines/managed"]';

  it('lets a member set up their own', async () => {
    runners = runners.slice(1);
    status = state('no mapping, offered');
    await draw(acme(), '/settings/machines/managed');
    expect($(entry)).not.toBeNull();
    expect($('.managed-runner-setup button')!.closest('[inert]')).toBeNull();
  });

  it("says the server's sentence where the button would be once every seat has its machine", async () => {
    runners = runners.slice(1);
    status = refused('MANAGED_RUNNER_SEATS_TAKEN', SEATS);
    await open(acme(), TWO);
    expect(said('[aria-label="Machines"] .settings-nav-note')).toBe(SEATS);
    expect($(entry)).toBeNull();
    await draw(acme(), '/settings/machines/managed');
    expect(said('.managed-runner-setup')).toContain(SEATS);
    expect($('.managed-runner-setup button')).toBeNull();
  });

  it('offers a viewer none', async () => {
    runners = runners.slice(1);
    status = refused('MANAGED_RUNNER_NOT_ELIGIBLE', 'A viewer has no Cloud Machine in this team.');
    await open(acme('VIEWER'), TWO);
    expect($(entry)).toBeNull();
    expect($('.settings-nav-note')).toBeNull();
  });
});

describe('Add a machine in the Machines group', () => {
  const adds = () => $$('.settings-nav-add, a[href="/settings/machines/new"]', $('[role="group"][aria-label="Machines"]') ?? document.createElement('i')).length;

  it.each([
    ['a personal account', OWN, true],
    ['an OWNER', acme('OWNER'), true],
    ['an ADMIN', acme('ADMIN'), true],
    ['a MEMBER', acme('MEMBER'), false],
    ['a VIEWER', acme('VIEWER'), false],
  ] as const)('%s', async (_who, account, offered) => {
    await open(account, BUILD);
    expect(listed()).toContain('acme-build');
    expect(adds()).toBe(offered ? 1 : 0);

    // With no machine at all the group is the way to add one, or is not there.
    runners = [];
    status = refused('MANAGED_RUNNER_NOT_ELIGIBLE', 'Not here.');
    await draw(account, '/settings/machines/new');
    expect(listed()).toEqual(offered ? ['Add a machine'] : []);
    expect($('[role="group"][aria-label="Machines"]') !== null).toBe(offered);
    expect(adds()).toBe(offered ? 2 : 0);
  });
});

describe("sign-ins on a team's runner", () => {
  const row = (engine: string) => $(`.machine-engines [data-engine="${engine}"]`)!;
  const items = (menu: Element) => $$('[role="menuitem"]', menu).map((item) => item.textContent);

  it("shows a member their own accounts alone, with no Set as default and none of the machine's controls", async () => {
    runners = [machine(BUILD, 'acme-build', {
      engines: [health({ accounts: [{ id: 'default', home: '/root/.claude', auth: 'yes' }, MINE], removedDefault: { home: '/root/.claude', auth: 'yes' } })],
    })];
    await open(acme(), BUILD);
    expect(text()).not.toContain('can change this');
    expect(said('.machine-section-engines .machine-section-note')).toBe('Your sign-ins here are used only for sessions you ask for.');
    expect($$('.re-acct .re-name-text').map((name) => name.textContent)).toEqual(['Hailong']);
    expect($('.re-removed')).toBeNull();
    expect(items(await openRunnerMenu($('.re-acct')!))).toEqual(['Rename', 'Re-sign in', 'Pause account…', 'Remove account']);
    await clickRunnerMenuItem($('.re-acct')!, 'Remove account');
    await settle();
    expect(text()).toContain('Its sign-in is deleted from acme-build. Your sessions that need it wait until you sign in again.');
    expect($('.machine-more')).toBeNull();
    expect($('.machine-capacity[inert]')).not.toBeNull();
    expect($('.machine-section-delete')).toBeNull();
    expect($('.machine-section-member-logins')).toBeNull();
  });

  it('lets a member sign in for themselves, and follows the account the server picked', async () => {
    await open(acme(), BUILD);
    expect(row('kimi').querySelector('.re-install')).toBeNull();
    await press($$('button', row('codex')).find((b) => b.textContent === 'Sign in'));
    expect(written()).toEqual([[`/runners/${BUILD}/login`, { engine: 'codex' }]]);
    expect(row('codex').textContent).toContain('Starting sign-in on the runner');
  });

  it("shows a refused sign-in in the server's words", async () => {
    await open(acme(), BUILD);
    refuse = new ApiError('Another member is signing in on this runner. Try again when they are done.', 409, 'RUNNER_RELAY_BUSY');
    await press($$('button', row('codex')).find((b) => b.textContent === 'Sign in'));
    expect(row('codex').textContent).toContain(refuse.message);
  });

  it("signs a member's Grok login out", async () => {
    runners = [machine(BUILD, 'acme-build', { engines: [health({ engine: 'grok' })] })];
    await open(acme(), BUILD);
    expect(items(await openRunnerMenu(row('grok')))).toContain('Sign out…');
  });

  it("lists members' sign-ins for an admin, with nothing to press", async () => {
    runners = [machine(BUILD, 'acme-build', {
      memberLogins: [
        { engine: 'claude', member: { id: MEI, name: 'Mei' }, signedInAt: '2026-12-03T12:00:00Z' },
        { engine: 'codex', member: null, signedInAt: '2026-12-09T12:00:00Z' },
      ],
    })];
    await open(acme('ADMIN'), BUILD);
    const list = $('.machine-section-member-logins')!;
    expect($$('.settings-row', list).map((each) => each.textContent)).toEqual([
      'MeiClaude Code · Since Dec 3, 2026',
      'Somebody who left the teamCodex · Since Dec 9, 2026 · Still to be signed out',
    ]);
    expect($$('button, a, input', list)).toEqual([]);
    expect($('.machine-more')).not.toBeNull();
    expect(items(await openRunnerMenu($('.re-acct')!)).join()).not.toContain('Set as default');

    runners = [machine(BUILD, 'acme-build', { memberLogins: [] })];
    await open(acme('OWNER'), BUILD);
    expect(said('.machine-section-member-logins')).toContain('No member has signed in here yet.');
  });
});

describe('a session waiting for its requester to sign in', () => {
  const RULE = 'Not signed in to Claude Code on this runner. A session runs only on a login of the member who asked for it, ';
  const WAITS = `${RULE}never on another member's. It starts once they sign in on the runner's page, or with one of the team's keys.`;
  const card = (error: string, requestedById?: string) =>
    runNeverStarted({ session: { status: 'QUEUED', runState: 'QUEUED', numTurns: 0, engineStartedAt: null, error, requestedById }, runtime: 'claude' })!;
  function Waiting({ error, by }: { error: string; by: string }) {
    const navigate = useNavigate();
    const other = () => { throw new Error('no other press'); };
    return <RunNeverStartedCard never={card(error, by)} actions={{ openRunner: () => navigate(`/settings/machines/${BUILD}`), openProviders: other, sendAgain: other }} />;
  }
  const waiting = (error: string, by: string) => draw(acme(), '/', (
    <Routes>
      <Route path="/" element={<Waiting error={error} by={by} />} />
      <Route path="/settings/machines/:id" element={<MachineSettingsPage />} />
    </Routes>
  ));

  it("leads its requester to the runner's page", async () => {
    await waiting(WAITS, ME);
    expect(said('.chat-authfix-title')).toBe('Waiting for a sign-in');
    expect(text()).toContain(WAITS);
    expect($$('button').map((b) => b.textContent)).toEqual(['Open the runner']);
    await press(button('Open the runner'));
    expect(said('.machine-title')).toBe('acme-build');
  });

  it('only says why to everybody else', async () => {
    await waiting(WAITS, MEI);
    expect(said('.chat-authfix-title')).toBe('Waiting for a sign-in');
    expect(text()).toContain(WAITS);
    expect($$('button, a')).toEqual([]);
  });

  it('says it in the language the reader reads', () => {
    const zh = createTranslator('zh-Hans', messages).t;
    const said = runNeverStarted({ session: { status: 'QUEUED', runState: 'QUEUED', numTurns: 0, engineStartedAt: null, error: WAITS, requestedById: ME }, runtime: 'claude' }, zh)!;
    expect(said.why).toBe('正在等待登录');
    expect(said.body).toBe('未在此运行器上登录 Claude Code。会话只使用其发起成员的登录，绝不使用其他成员的登录。该成员在运行器页面登录后，会话就会开始；也可以使用团队的密钥启动。');
    expect(said.actions).toEqual(card(WAITS, ME).actions);
  });

  it('offers no way there when signing in would not help', () => {
    expect(card(`${RULE}and this runner is another member's own. It starts with one of the team's keys, or on another machine.`, ME).actions).toEqual([]);
  });

  it('leaves an ordinary signed-out session as it was', () => {
    expect(card('Not signed in to Claude Code')).toMatchObject({ cause: 'ENGINE_SIGNED_OUT', actions: ['open-providers', 'send-again'] });
  });
});

describe('the no-CLI card in a team', () => {
  const signedOut = {
    engines: [health({ auth: 'no', accounts: [] }), health({ engine: 'codex', auth: 'no' })],
  };

  it("says the reader is not signed in, and leaves another member's machine without the card", async () => {
    runners = [
      cloud(ONE, 1, { id: ME, name: 'Hailong' }),
      cloud(TWO, 2, { id: MEI, name: 'Mei' }),
      machine(BUILD, 'acme-build', signedOut),
    ].map((runner) => (runner.id === ONE || runner.id === TWO ? { ...runner, ...signedOut } : runner));
    await open(acme('MEMBER'), BUILD);
    expect(said('.rd-attention-title')).toBe("You're not signed in here");
    expect(text()).toContain("Your sessions can't run on a subscription here until you sign in.");
    expect(text()).not.toContain('No coding CLI is signed in');
    expect(text()).not.toContain('Nothing can run on this machine until one is');
    expect($(`a[href="/settings/machines/${BUILD}"] .settings-dot--attention`)).not.toBeNull();

    runners = [
      cloud(ONE, 1, { id: ME, name: 'Hailong' }),
      { ...cloud(TWO, 2, { id: MEI, name: 'Mei' }), ...signedOut },
      machine(BUILD, 'acme-build'),
    ];
    await open(acme('MEMBER'), TWO);
    expect($('.rd-attention-title')).toBeNull();
    expect(text()).not.toContain('No coding CLI is signed in');
    expect($(`a[href="/settings/machines/${TWO}"] .settings-dot--attention`)).toBeNull();
  });

  it('keeps the personal words in a personal account', async () => {
    runners = [machine(ONE, 'Orbit Cloud', { managed: true, ...signedOut })];
    await open(OWN, ONE);
    expect(text()).toContain('No coding CLI is signed in');
    expect(text()).toContain('Nothing can run on this machine until one is');
    expect(text()).not.toContain("You're not signed in here");
  });
});

describe('a personal account', () => {
  it('is drawn as before', async () => {
    runners = [machine(ONE, 'Orbit Cloud', {
      managed: true,
      engines: [health({ accounts: [{ id: 'default', home: '/root/.claude', auth: 'yes' }, { ...MINE, name: 'Work' }] }), health({ engine: 'kimi', installed: false, auth: 'unknown' })],
    })];
    openAccountGroups(runners);
    await open(OWN, ONE);
    expect(listed()).toEqual(['Orbit Cloud']);
    expect($('.settings-nav-cloud')).not.toBeNull();
    expect($('.machine-section-assignee')).toBeNull();
    expect($('.machine-section-member-logins')).toBeNull();
    expect($('.machine-more')).not.toBeNull();
    expect($('[inert]')).toBeNull();
    expect(said('.machine-section-engines .machine-section-note')).toBe('Subscriptions signed in here are spent only by sessions on this machine.');
    expect($$('.re-acct .re-name-text').map((name) => name.textContent)).toEqual(['Default', 'Work']);
    expect((await openRunnerMenu($$('.re-acct')[1])).textContent).toContain('Set as default');
    expect($('[data-engine="kimi"] .re-install')).not.toBeNull();
  });
});

describe('Team Cloud Machine', () => {
  const shared = (canEnsureOwnMachine = false) => machine(BUILD, 'Team Cloud Machine', {
    teamShared: true, canEnsureOwnMachine, assignedTo: null, managed: true,
    sharedNotice: "Members' agents share this machine. Any of them can read the files a private session leaves here.",
  });

  it.each(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'] as const)('shows shared engines and role-specific controls for %s', async (role) => {
    const mayManage = role === 'OWNER' || role === 'ADMIN';
    runners = [runners[1], shared(true), runners[0], runners[2]];
    const original = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((path, options) => {
      if (path === `/runners/${BUILD}/managed`) return Promise.resolve({
        ...status, runnerId: BUILD, actions: { ...status.actions, canWake: true, canSleep: true },
      });
      return original(path, options);
    });
    await open(acme(role), BUILD);
    expect(listed().slice(0, 2)).toEqual(['Cloud Machine 1Hailong', 'Team Cloud MachineShared by the team']);
    expect(said('.machine-section-assignee')).toContain('Shared byAcme');
    expect(said('.machine-shared-notice')).toContain("Members' agents share this machine.");
    expect(said('.machine-section-engines')).toContain('No team key yet');
    expect(button('Put to sleep') !== undefined).toBe(mayManage);
    expect(button('Wake') !== undefined).toBe(role !== 'VIEWER');
    expect(button('Assign…')).toBeUndefined();
    expect($('a[href="/settings/machines/managed"]') !== null).toBe(role !== 'VIEWER');
    expect($('.settings-nav-cloud a[href="/settings/providers/new"]') !== null).toBe(mayManage);
    expect($('.machine-section-member-logins')).toBeNull();
    expect($('.machine-section-delete')).toBeNull();
    expect(api).not.toHaveBeenCalledWith(`/runners/${BUILD}/browser`);
    expect(text()).not.toContain('Sign In');
  });

  it('displays the private notice only on a shared machine, with setup only while there is a seat', async () => {
    const { TeamMachinePrivateNotice } = await import('../TeamMachineSessionNotices');
    for (const [visibility, teamShared, canEnsureOwnMachine] of [
      ['PRIVATE', true, true], ['PRIVATE', true, false], ['TEAM', true, true], ['PRIVATE', false, true],
    ] as const) {
      await draw(acme(), '/', <TeamMachinePrivateNotice {...{ visibility, teamShared, canEnsureOwnMachine }} />);
      const visible = visibility === 'PRIVATE' && teamShared;
      expect($('.team-machine-session-notice') !== null).toBe(visible);
      expect(button('Set up my Cloud Machine') !== undefined).toBe(visible && canEnsureOwnMachine);
    }
  });

  it.each(['ADMIN', 'MEMBER', 'VIEWER'] as const)('explains the key hold with the right access for %s', async (role) => {
    const { TeamMachineKeyHold } = await import('../TeamMachineSessionNotices');
    await draw(acme(role), '/', <TeamMachineKeyHold session={{ waitingOn: 'HOLD', holdReason: 'NO_TEAM_KEY',
      phase: 'PENDING', error: "Team Cloud Machine uses only the team's keys, and Acme has none for Codex." }} />);
    expect(text()).toContain('Waiting for a team key');
    expect(text()).toContain('Acme has none for Codex.');
    expect($('a[href="/settings/providers/new"]') !== null).toBe(role === 'ADMIN');
  });
});
