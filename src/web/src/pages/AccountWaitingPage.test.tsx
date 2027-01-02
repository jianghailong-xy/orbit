// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acme, button, clear, drawIn, ME, MEI, OWN, PEOPLE, press, settle, text } from '../test/teamAccount';
import type { SwitchAccount } from '../lib/accountLinks';
import type { Account } from '../lib/accounts';

vi.mock('../api', async (importOriginal) => {
  const api = vi.fn();
  return {
    ...(await importOriginal<typeof import('../api')>()),
    api,
    tokenUserId: () => ME,
    decideWaitingApproval: (id: string, body: unknown) => api(`/account/approvals/${id}/decision`, { method: 'POST', body }),
  };
});
const { api, ApiError } = await import('../api');
const { AccountWaitingPage } = await import('./AccountWaitingPage');

const you = { userId: ME, admins: false, you: true };
const approval = (id: string, more: object = {}) => ({
  id, sessionId: `s-${id}`, toolName: 'orbit_task_create', status: 'PENDING', createdAt: '2026-12-23T00:00:00Z',
  input: { title: `Task of ${id}` }, decider: you, sessionTitle: `Talk of ${id}`, requestedById: ME, ...more,
});
let approvals: object[];
let requests: object[];
let sessions: object[];
let elsewhere: object[];
let moves: object[];
let joins: object[];
let refuse: Error | null;
let accounts: Account[];

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  approvals = []; requests = []; sessions = []; elsewhere = []; moves = []; joins = []; refuse = null;
  vi.mocked(api).mockReset().mockImplementation((async (path: string, options?: { method?: string; headers?: Record<string, string> }) => {
    if (options?.method === 'POST') {
      approvals = [];
      moves = [];
      if (refuse) throw refuse;
      return {};
    }
    if (path === '/account/approvals') return approvals;
    if (path.startsWith('/owner-requests')) return { requests };
    if (path.startsWith('/sessions?')) return options?.headers ? elsewhere : sessions;
    if (path === '/account/push-as-me') return { answer: null, answeredAt: null, ask: false };
    if (path === '/account/move-requests') return moves;
    if (path === '/account/join-requests') return joins;
    if (path === '/account/members') return { members: PEOPLE, invites: [] };
    if (path === '/accounts') return accounts;
    if (path === '/users/me') return { id: ME, name: 'Hailong', email: 'hailong@acme.test' };
    throw new Error(`unexpected ${path}`);
  }) as never);
});
afterEach(async () => {
  await clear();
  vi.unstubAllGlobals();
});
/** The page, in `account`, of somebody who is in the team in that role. */
const draw = (account: Account, team: Account, switchTo?: SwitchAccount) => {
  accounts = [OWN, team];
  return drawIn(account, accounts, <AccountWaitingPage />, switchTo);
};
const decided = () => vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'POST');

describe('Waiting on you, for a person in several accounts', () => {
  it('says nothing waits here, and points to what waits in the others', async () => {
    elsewhere = [{ id: 'x', title: 'Why staging is slow', needsYou: true }, { id: 'y', title: 'Nothing asked', needsYou: false }];
    const switchTo = vi.fn();
    await draw(OWN, acme('MEMBER', 3), switchTo);
    expect(text()).toContain('Nothing here in Personal');
    expect(text()).toContain('3 waiting in other accounts:');
    expect([...document.querySelectorAll('.waiting-elsewhere li')].map((each) => each.textContent)).toEqual(['AAcmeWhy staging is slow', 'AAcme2 more']);
    await press(button('Open in Acme'));
    expect(switchTo).toHaveBeenCalledWith(expect.objectContaining({ id: 'acme-id' }), '/account/waiting');
  });

  it('answers a card by its own id, and links to the conversation only where the reader sees it', async () => {
    approvals = [approval('a1'), approval('a2', { sessionTitle: null, requestedById: MEI })];
    await draw(acme(), acme());
    expect([...document.querySelectorAll('.waiting-from')].map((each) => each.textContent)).toEqual(['In Talk of a1', 'Asked in a private conversation of Mei’s']);
    expect([...document.querySelectorAll('.waiting-from a')].map((each) => each.getAttribute('href'))).toEqual(['/sessions/s-a1']);
    // No conversation to talk about it in: it is refused where it stands, and says so.
    const buttons = [...document.querySelectorAll('.waiting-approval')].map((card) => [...card.querySelectorAll('.approval-actions button')].map((each) => each.textContent));
    expect(buttons[0]).toContain('💬 Chat about this');
    expect(buttons[1]).toContain('Reject');
    await press(document.querySelectorAll('.waiting-approval')[1].querySelector('.approval-actions button') ?? undefined);
    expect(decided()[0][0]).toBe('/account/approvals/a2/decision');
    expect(decided()[0][1]?.body).toMatchObject({ behavior: 'allow' });
    await settle();
    expect(document.querySelector('.waiting-approval')).toBeNull();
  });

  it('says on a create card who will see what it makes, as the card in its conversation does', async () => {
    approvals = [approval('a1'), approval('a2'), approval('a3')];
    sessions = [
      { id: 's-a1', title: 'Talk of a1', visibility: 'PRIVATE', responsibleId: ME },
      { id: 's-a2', title: 'Talk of a2', visibility: 'TEAM', responsibleId: ME },
    ];
    await draw(acme(), acme());
    expect([...document.querySelectorAll('.card-where')].map((each) => each.textContent)).toEqual([
      "AAcmeOnly you see it · answers to you · runs on Acme's runner",
      "AAcmeEveryone in Acme sees it · answers to you · runs on Acme's runner",
      // Asked in a conversation that is not in the reader's list: nothing is guessed.
      "AAcmeanswers to you · runs on Acme's runner",
    ]);
  });

  it('reads the list again when the card is somebody else’s by now', async () => {
    approvals = [approval('a1')];
    refuse = new ApiError('not yours', 403, 'NOT_IN_CHARGE');
    await draw(acme(), acme());
    await press(document.querySelector('.approval-actions button') ?? undefined);
    await settle();
    expect(document.querySelector('.waiting-approval')).toBeNull();
    expect(text()).toContain('Nothing here in Acme');
  });

  it('lists the other conversations that need the reader once, and none that wait for somebody else', async () => {
    approvals = [approval('a1')];
    sessions = [
      { id: 's-a1', title: 'Talk of a1', needsYou: true },
      { id: 's2', title: 'Pick a colour', needsYou: true, visibility: 'TEAM', responsibleId: ME },
      { id: 's3', title: 'Flaky checkout test', pendingApprovals: 1, visibility: 'TEAM', responsibleId: MEI },
    ];
    await draw(acme(), acme());
    expect([...document.querySelectorAll('.waiting-rows a')].map((each) => each.textContent)).toEqual(['Pick a colour']);
  });

  it('asks an admin, and nobody else, about a task somebody wants to take out of the team', async () => {
    moves = [{ id: 'm1', kind: 'task', requestedById: MEI, createdAt: '2026-12-23T00:00:00Z' }];
    await draw(acme(), acme());
    expect(text()).not.toContain('asks to move');
    await clear();
    await draw(acme('ADMIN'), acme('ADMIN'));
    expect(text()).toContain('Mei asks to move a task out of Acme');
    await press(button('Approve'));
    expect(decided().map(([path]) => path)).toEqual(['/account/move-requests/m1/approve']);
    expect(text()).not.toContain('asks to move');
  });

  it('asks an admin about somebody who wants to join, by their address first', async () => {
    joins = [{ id: 'j1', userId: 'u9', name: 'Wang Min', email: 'wang@acme.test', createdAt: '' }];
    await draw(acme('ADMIN'), acme('ADMIN'));
    expect(text()).toContain('wang@acme.test asks to join Acme');
    await press(button('Decline'));
    expect(decided().map(([path]) => path)).toEqual(['/account/join-requests/j1/decline']);
  });

  it('opens on the request a notification names', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = function () { scrolled(this.textContent); };
    joins = ['j1', 'j2'].map((id) => ({ id, userId: `u-${id}`, name: 'Wang Min', email: `${id}@acme.test`, createdAt: '' }));
    accounts = [OWN, acme('ADMIN')];
    await drawIn(acme('ADMIN'), accounts, <AccountWaitingPage />, undefined, '/account/waiting#join-j2');
    expect(scrolled.mock.calls).toEqual([[expect.stringContaining('j2@acme.test asks to join Acme')]]);
    expect([...document.querySelectorAll('.is-named h2')].map((each) => each.id)).toEqual(['join-j2']);
  });

  it('is not a page for somebody in one account', async () => {
    await drawIn(OWN, [OWN], <AccountWaitingPage />);
    expect(text()).toBe('');
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });
});
