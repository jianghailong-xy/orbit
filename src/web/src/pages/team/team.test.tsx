// @vitest-environment jsdom
import { useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountRole } from '../../lib/accounts';
import { acme, button, clear, drawIn, ME, MEI, member, OWN, press, text, type } from '../../test/teamAccount';

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  api: vi.fn(),
  tokenUserId: () => ME,
}));
const { api, ApiError } = await import('../../api');
const { CreateTeamPage } = await import('./CreateTeamPage');
const { GetStartedPage } = await import('./GetStartedPage');
const { InvitePage } = await import('./InvitePage');
const { WelcomePage } = await import('./WelcomePage');

const W1 = '01a2a127-e000-7000-8000-000000000001';
let reads: Record<string, unknown>;
let write: (path: string, body: any) => unknown;
const Address = () => { const { pathname, search } = useLocation(); return <p data-address>{pathname}{search}</p>; };
const address = () => document.querySelector('[data-address]')!.textContent;
const written = () => vi.mocked(api).mock.calls.filter(([, options]) => options?.method).map(([path, options]) => [path, options!.body]);
const team = (role: AccountRole, memberCount = 1): Account => ({ ...acme(role), memberCount });
const draw = (page: JSX.Element, account: Account, switchTo = vi.fn()) => drawIn(account, [OWN, account], <>{page}<Address /></>, switchTo);

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  reads = {
    '/accounts': [OWN, acme('OWNER')],
    '/auth/capabilities': { helpAsk: { enabled: false } },
    '/runners': [],
    '/providers': [],
    '/provider-pools': [],
    '/workspaces': [],
    '/account/join-link': { link: null },
    '/account/members': { members: [member(ME, 'Hailong', 'MEMBER'), member(MEI, 'Mei', 'OWNER')], invites: [] },
    '/sessions?view=all&limit=1&scope=team': [],
    '/sessions?view=all&limit=5&scope=team': [],
    '/projects?scope=team': [],
    '/tasks/page?limit=1&scope=team': { items: [] },
    '/tasks/page?limit=5&scope=team': { items: [] },
  };
  write = () => { throw new Error('unexpected write'); };
  vi.mocked(api).mockReset().mockImplementation((async (path: string, options?: { method?: string; body?: unknown }) => {
    if (options?.method) return write(path, options.body);
    if (path in reads) return reads[path];
    throw new Error(`unexpected ${path}`);
  }) as never);
});
  afterEach(async () => {
  await clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});
const submit = () => press([...document.querySelectorAll('button')].find((each) => each.type === 'submit'));

describe('creating a team', () => {
  it('sends one key however often it is pressed, and opens the team on Get started', async () => {
    const switchTo = vi.fn();
    let answers = 0;
    write = () => {
      answers += 1;
      if (answers === 1) throw new Error('Failed to fetch');
      return acme('OWNER');
    };
    await draw(<CreateTeamPage />, OWN, switchTo);
    expect(button('Create team')!.disabled).toBe(true);
    await type(document.querySelector('input')!, ' Acme ');
    expect(document.querySelector('.account-square')?.textContent).toBe('A');
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Failed to fetch');
    // The server not answering says nothing of the name.
    expect(document.querySelector('input')!.getAttribute('aria-invalid')).toBeNull();
    expect(switchTo).not.toHaveBeenCalled();
    await submit();
    const [first, second] = written();
    expect(first).toEqual(['/accounts', { name: 'Acme', key: expect.stringMatching(/^[0-9a-f-]{36}$/) }]);
    expect(second).toEqual(first);
    expect(switchTo).toHaveBeenCalledWith(acme('OWNER'), '/get-started');
  });
});

describe('Get started', () => {
  const steps = () =>
    [...document.querySelectorAll('.team-guide-step-btn')].map((btn) => btn.getAttribute('aria-label'));

  it('shows Cloud Machine 1, team model setup, inline workspace skip, and immediate inviting before a workspace exists', async () => {
    reads['/runners'] = [{ id: 'r-cloud', name: 'managed-1', displayName: 'Cloud Machine 1', online: true, managed: true, assignedTo: { id: ME, name: 'Hailong' } }];
    reads['/free-model-trial?runnerId=r-cloud'] = { eligible: false, reason: 'MANAGED_RUNNER', consented: false, models: [], defaultModel: '' };
    await draw(<GetStartedPage />, team('OWNER'));
    expect(steps()).toEqual([
      'Connect model — To do',
      'Create workspace — To do',
      'Invite people — To do',
      'Share first work — To do',
    ]);
    expect(document.querySelector('[data-testid="team-machine-bar"]')?.textContent).toContain('Cloud Machine 1');
    expect(document.querySelector('[data-testid="team-machine-bar"]')?.textContent).toContain('Needs a model');
    expect(document.querySelector('[data-step="model"]')).not.toBeNull();
    // No dead disabled New session button while there is no workspace.
    expect(button('New session')).toBeUndefined();

    // Inviting works right away without waiting for a workspace: Copy link creates once and reuses.
    const copied: string[] = [];
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (value: string) => { copied.push(value); } } });
    write = () => ({ link: 'https://orbit.test/join#s3cret' });
    expect(text()).not.toContain('/join#');
    await press(button('Copy link'));
    await press(button('Copy link'));
    expect(written()).toEqual([['/account/join-link', {}]]);
    expect(copied).toEqual(['https://orbit.test/join#s3cret', 'https://orbit.test/join#s3cret']);
    expect(text()).toContain('https://orbit.test/join#s3cret');

    // Skipping the model step folds Step 1 and opens Step 2 inline on the same page.
    await press(button('Skip for now →'));
    expect(address()).toBe('/');
    expect(document.querySelector('[data-step="workspace"]')).not.toBeNull();

    await press(button('Invite by email'));
    expect(address()).toBe('/invite');
  });

  it('ticks what is done, and starts the first session shared with the team', async () => {
    reads['/providers'] = [{ id: 'p1', label: 'Team Anthropic' }];
    reads['/workspaces'] = [{ id: W1, name: 'core-api', runnerId: 'r1', createdAt: '2026-12-01' }];
    await draw(<GetStartedPage />, team('ADMIN', 2));
    expect(steps()).toEqual([
      'Connect model — Done',
      'Create workspace — Done',
      'Invite people — Done',
      'Share first work — To do',
    ]);
    await press(button('New shared session in #core-api'));
    expect(address()).toMatch(/^\/workspaces\/\w+\/new\?visibility=team$/);
  });

  it('is not done while the shared work is still being read, and celebrates once all steps finish', async () => {
    reads['/providers'] = [{ id: 'p1', label: 'Team Anthropic' }];
    reads['/workspaces'] = [{ id: W1, name: 'web', runnerId: 'r1', createdAt: '2026-12-01' }];
    reads['/sessions?view=all&limit=1&scope=team'] = new Promise(() => {});
    await draw(<GetStartedPage />, team('ADMIN', 2));
    expect(steps().map((s) => s?.split(' — ')[1])).toEqual(['Done', 'Done', 'Done', 'To do']);
    expect(document.querySelector('[data-step="done"]')).toBeNull();

    await clear();
    reads['/sessions?view=all&limit=1&scope=team'] = [{ id: 's1' }];
    await draw(<GetStartedPage />, team('ADMIN', 2));
    expect(document.querySelector('[data-step="done"]')?.textContent).toContain('Acme is all set up');
  });

  it('counts a shared task, and surfaces waiting invitations and join requests', async () => {
    reads['/workspaces'] = [{ id: W1, name: 'web', runnerId: 'r1', createdAt: '2026-12-01' }];
    reads['/tasks/page?limit=1&scope=team'] = { items: [{ id: 't1' }] };
    const invite = (id: string, days: number) => ({ id, email: `${id}@acme.test`, role: 'MEMBER', createdAt: '', expiresAt: new Date(Date.now() + days * 86_400_000).toISOString() });
    reads['/account/members'] = { members: [], invites: [invite('a', 3), invite('b', 3), invite('c', -3)] };
    await draw(<GetStartedPage />, { ...team('OWNER'), joinRequests: 2 });
    expect(steps()[3]).toBe('Share first work — Done');
    expect(text()).toContain('2 people ask to join');
    expect(text()).toContain('2 invitations are waiting to be accepted.');
    await press(button('Review →'));
    expect(address()).toBe('/settings/team/members');
  });

  it('offers adding a team machine inline when self-hosted with no machines', async () => {
    await draw(<GetStartedPage />, team('OWNER'));
    expect(document.querySelector('[data-testid="team-machine-bar"]')?.textContent).toContain('No team machine yet');
    await press(button('Skip for now →'));
    expect(document.querySelector('[data-step="workspace"]')?.textContent).toContain('Register a dedicated machine for Acme');
    await press(button('Add a team machine'));
    expect(address()).toBe('/settings/machines/new');
  });

  it('is home for a member', async () => {
    await draw(<GetStartedPage />, team('MEMBER', 2));
    expect(address()).toBe('/');
  });
});

describe('inviting by email', () => {
  const field = () => document.querySelector<HTMLInputElement>('#team-invite-emails')!;
  const chips = () => [...document.querySelectorAll('.orbit-multi-chip-label')].map((each) => each.textContent);
  const sentOk = { emailQueued: true, link: 'https://orbit.test/team-invite#x' };

  it('takes a pasted list, sends to each full address once, and keeps the rest', async () => {
    write = () => sentOk;
    await draw(<InvitePage />, team('OWNER'));
    await type(field(), 'Ana@acme.test，bo@acme.test; <ana@acme.test> kim@acme ');
    expect(chips()).toEqual(['ana@acme.test', 'bo@acme.test', 'kim@acme']);
    expect(text()).toContain('kim@acme is not a full email address.');
    // What is still being typed counts too.
    await type(field(), 'zoe@acme.test');
    expect(button('Send 3 invitations')).toBeDefined();
    await submit();
    expect(written()).toEqual(['ana', 'bo', 'zoe'].map((name) => ['/account/invites', { email: `${name}@acme.test`, role: 'MEMBER' }]));
    expect(chips()).toEqual(['kim@acme']);
    expect(document.querySelector('[role="status"]')?.textContent).toBe('3 invitations sent.');
    expect(button('Done')).toBeDefined();
  });

  it('invites as a viewer, and goes on past somebody already in the team', async () => {
    write = (_path, { email }) => {
      if (email === 'mei@acme.test') throw new ApiError('mei@acme.test is already in this team', 409, 'TEAM_ALREADY_MEMBER');
      return sentOk;
    };
    await draw(<InvitePage />, team('ADMIN'));
    await press([...document.querySelectorAll('.team-choice')][1].querySelector('[role="radio"]')!);
    await type(field(), 'mei@acme.test bo@acme.test ');
    await submit();
    expect(written()[1]).toEqual(['/account/invites', { email: 'bo@acme.test', role: 'VIEWER' }]);
    expect(chips()).toEqual(['mei@acme.test']);
    expect(text()).toContain('mei@acme.test is already in this team');
  });

  it('stops at a refusal that every address would meet, and says how many were not sent', async () => {
    write = (_path, { email }) => {
      if (email === 'a@acme.test') return sentOk;
      throw new ApiError('You can send 50 invitations a day; try again tomorrow', 429, 'TEAM_INVITE_LIMIT');
    };
    await draw(<InvitePage />, team('OWNER'));
    await type(field(), 'a@acme.test b@acme.test c@acme.test ');
    await submit();
    expect(written()).toHaveLength(2);
    expect(chips()).toEqual(['b@acme.test', 'c@acme.test']);
    expect(text()).toContain('You can send 50 invitations a day');
    expect(text()).toContain('2 invitations were not sent.');
  });

  it('gives each link to copy where the server sends no email', async () => {
    const copied: string[] = [];
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (value: string) => { copied.push(value); } } });
    write = (_path, { email }) => ({ emailQueued: false, link: `https://orbit.test/team-invite#${email[0]}` });
    await draw(<InvitePage />, team('OWNER'));
    await type(field(), 'a@acme.test b@acme.test ');
    await submit();
    expect(text()).not.toContain('sent.');
    await press(button('Copy the link for b@acme.test'));
    await press(button('Copy all'));
    expect(copied).toEqual(['https://orbit.test/team-invite#b', 'a@acme.test: https://orbit.test/team-invite#a\nb@acme.test: https://orbit.test/team-invite#b']);
    // Typing the next one does not take away a link that is shown only once.
    await type(field(), 'c@acme.test ');
    expect(button('Copy all')).toBeDefined();
  });

  it('is no page for a member', async () => {
    await draw(<InvitePage />, team('MEMBER', 2));
    expect(address()).toBe('/');
  });
});

describe("a member's first visit", () => {
  const shared = { id: W1, title: 'Fix login redirect', visibility: 'TEAM', responsibleId: MEI };

  it('shows what is shared, whose it is, and a new session of their own', async () => {
    reads['/workspaces'] = [{ id: W1, name: 'web', runnerId: 'r1', createdAt: '2026-12-01' }];
    reads['/sessions?view=all&limit=5&scope=team'] = [shared];
    reads['/projects?scope=team'] = [{ ...shared, title: 'Billing rewrite' }];
    await draw(<WelcomePage />, team('MEMBER', 2));
    expect([...document.querySelectorAll('.team-shared li')].map((row) => row.textContent)).toEqual(['Billing rewriteProject · Mei', 'Fix login redirectSession · Mei']);
    await press(button('New session'));
    expect(address()).toMatch(/\/new$/);
  });

  it('says why it is empty and who can change it', async () => {
    await draw(<WelcomePage />, team('MEMBER', 2));
    expect(text()).toContain('Nothing is shared here yet.');
    expect(text()).toContain('Acme has no workspace yet, so no session can start. Owners and admins set one up: Mei.');
    expect(button('New session')).toBeUndefined();
    expect(button('See all shared work')).toBeUndefined();
  });

  it('never offers a viewer a session', async () => {
    reads['/workspaces'] = [{ id: W1, name: 'web', runnerId: 'r1', createdAt: '2026-12-01' }];
    await draw(<WelcomePage />, team('VIEWER', 2));
    expect(text()).toContain('You are a viewer');
    expect(button('New session')).toBeUndefined();
  });
});
