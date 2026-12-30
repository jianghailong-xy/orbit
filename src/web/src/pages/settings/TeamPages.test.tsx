// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acme, button, clear, drawIn, ME, MEI, member, OWN, press, text, type, VIV } from '../../test/teamAccount';
import type { AccountRole } from '../../lib/accounts';

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  api: vi.fn(),
  tokenUserId: () => ME,
}));
const { api, ApiError } = await import('../../api');
const { TeamMembersPage, TeamPushPage, TeamVisibilityPage } = await import('./TeamPages');

let role: AccountRole;
let emailQueued: boolean;
let refuse: Error | null;
const written = () => vi.mocked(api).mock.calls.filter(([, options]) => options?.method).map(([path, options]) => [options!.method, path, options!.body]);

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  role = 'OWNER';
  emailQueued = true;
  refuse = null;
  vi.mocked(api).mockReset().mockImplementation((async (path: string, options?: { method?: string }) => {
    if (options?.method) {
      if (refuse) throw refuse;
      return { emailQueued, link: 'https://orbit.test/team-invite#s3cret', purgeBy: '2027-01-28T12:00:00.000Z' };
    }
    if (path === '/account/members') {
      return {
        members: [member(ME, 'Hailong', role), member(MEI, 'Mei', role === 'OWNER' ? 'ADMIN' : 'OWNER'), member(VIV, 'Viv', 'VIEWER')],
        invites: [{ id: 'i1', email: 'new@acme.test', role: 'MEMBER', createdAt: '', expiresAt: new Date(Date.now() + 3 * 86_400_000 - 1000).toISOString() }],
      };
    }
    if (path === '/account/visibility-default') return { visibility: 'PRIVATE' };
    if (path === '/account/push-as-me') return { answer: null, answeredAt: null, ask: true };
    if (path === '/accounts') return [OWN, acme(role)];
    throw new Error(`unexpected ${path}`);
  }) as never);
});
afterEach(async () => {
  await clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const draw = (page: JSX.Element) => drawIn(acme(role), [OWN, acme(role)], page);
const email = () => document.querySelector<HTMLInputElement>('input[type="email"]');

describe('the members of a team', () => {
  it('an owner invites by email, withdraws, and cannot leave as the last owner', async () => {
    await draw(<TeamMembersPage />);
    expect(text()).toContain('new@acme.testMember · expires in 3 days');
    expect(button('Leave…')!.disabled).toBe(true);
    await type(email()!, 'ana@acme.test');
    await press(button('Invite'));
    await press(button('Withdraw'));
    expect(written()).toEqual([
      ['POST', '/account/invites', { email: 'ana@acme.test', role: 'MEMBER' }],
      ['DELETE', '/account/invites/i1', undefined],
    ]);
    expect(button('Copy link')).toBeUndefined();
  });

  // Seats and the cap are shown on Billing (BillingPage.test.tsx), and only an administrator of the server sets them there.
  it.each([true, false])('has no control for seats or a cap, with billing on the server: %s', async (billingAvailable) => {
    const answer = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((async (path: string, options?: never) => (path === '/users/me' ? { id: ME, billingAvailable } : answer(path, options))) as never);
    await draw(<TeamMembersPage />);
    expect(text()).toContain('new@acme.test');
    expect(text()).not.toMatch(/seat|\bcap\b/i);
  });

  it('gives the link to copy when no email was sent', async () => {
    emailQueued = false;
    await draw(<TeamMembersPage />);
    await type(email()!, 'ana@acme.test');
    await press(button('Invite'));
    expect(text()).toContain("Orbit couldn't email ana@acme.test");
    expect(button('Copy link')).toBeDefined();
  });

  it('says a refusal in the form', async () => {
    refuse = new ApiError('Already a member', 409, 'TEAM_MEMBER_EXISTS');
    await draw(<TeamMembersPage />);
    await type(email()!, 'mei@acme.test');
    await press(button('Invite'));
    expect(document.querySelector('.team-error')?.textContent).toBe('Already a member');
  });

  it('an owner deletes the team only with its name, told what goes, who loses access and by when', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T12:00:00Z') });
    const went: string[] = [];
    await drawIn(acme(role), [OWN, acme(role)], <TeamMembersPage />, (account) => { went.push(account.id); });
    await press(button('Delete team…'));
    expect(text()).toContain("All 3 members lose access at once, you included. Everything the team owns is erased by January 28, 2027. This can't be undone.");
    for (const word of ['projects, tasks, sessions, workspaces, wiki and files', 'Running sessions, schedules, Cloud Machines and sandboxes', 'Invitations, access tokens, share links and provider keys', 'Members keep their own accounts, runners and sign-ins']) {
      expect(text()).toContain(word);
    }
    const name = document.querySelector<HTMLInputElement>('#delete-team-name')!;
    for (const wrong of ['', 'acme', 'Acme Inc']) {
      await type(name, wrong);
      expect(button('Delete team')!.disabled).toBe(true);
    }
    expect(written()).toEqual([]);
    await type(name, 'Acme');
    await press(button('Delete team'));
    expect(written()).toEqual([['DELETE', '/account', { name: 'Acme' }]]);
    expect(went).toEqual([OWN.id]);
  });

  it('says why the team was not deleted, and stays open', async () => {
    refuse = new ApiError("That is not the team's name, so nothing was deleted", 409, 'TEAM_NAME_MISMATCH');
    await draw(<TeamMembersPage />);
    await press(button('Delete team…'));
    await type(document.querySelector<HTMLInputElement>('#delete-team-name')!, 'Acme');
    await press(button('Delete team'));
    expect(text()).toContain("That is not the team's name, so nothing was deleted");
    expect(button('Delete team')).toBeDefined();
  });

  it.each(['ADMIN', 'MEMBER', 'VIEWER'] as const)('does not offer %s to delete the team', async (as) => {
    role = as;
    await draw(<TeamMembersPage />);
    expect(text()).toContain('In the team');
    expect(text()).not.toContain('Delete');
  });

  it('is a list to a member, who may leave', async () => {
    role = 'MEMBER';
    await draw(<TeamMembersPage />);
    expect(email()).toBeNull();
    for (const name of ['Remove…', 'Withdraw', 'Rename']) expect(button(name)).toBeUndefined();
    expect(document.querySelectorAll('[role="combobox"]')).toHaveLength(0);
    await press(button('Leave…'));
    expect(text()).toContain('your private work there passes to its owners');
    await press(button('Leave team'));
    expect(written()).toEqual([['POST', '/account/leave', undefined]]);
  });

  it('is no page in a personal account', async () => {
    await drawIn(OWN, [OWN, acme(role)], <TeamMembersPage />);
    expect(text()).toBe('');
  });
});

describe("a member's own choices in a team", () => {
  const radio = (title: string) => [...document.querySelectorAll('.team-choice')].find((each) => each.textContent!.startsWith(title))!.querySelector('[role="radio"]')!;

  it('who sees new work', async () => {
    role = 'MEMBER';
    await draw(<TeamVisibilityPage />);
    expect(radio('Only me').getAttribute('aria-checked')).toBe('true');
    await press(radio('Team'));
    expect(written()).toEqual([['PATCH', `/account/members/${ME}/visibility-default`, { visibility: 'TEAM' }]]);
    expect(radio('Team').getAttribute('aria-checked')).toBe('true');
  });

  it('whether the team may push under their name, which a viewer is not asked', async () => {
    role = 'MEMBER';
    await draw(<TeamPushPage />);
    expect(radio('Through a pull request').getAttribute('aria-checked')).toBe('true');
    await press(radio('Push under my name'));
    expect(written()).toEqual([['PUT', '/account/push-as-me', { answer: 'ALLOWED' }]]);
    await clear();
    role = 'VIEWER';
    await draw(<TeamPushPage />);
    expect(document.querySelectorAll('[role="radio"]')).toHaveLength(0);
  });
});
