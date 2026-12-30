// @vitest-environment jsdom
import { act } from 'react';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acme, button, clear, drawIn, ME, MEI, OWN, PEOPLE, press, settle, text } from '../../test/teamAccount';

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  api: vi.fn(),
  tokenUserId: () => ME,
}));
const { api, ApiError, readSignedOut } = await import('../../api');
const { forgetOpenListCursors } = await import('../../lib/openListDelta');
const { LANDING_POLICY_CHANGE_COPY } = await import('../../lib/landingPolicy');
const { SETTINGS_CHANGE_COPY } = await import('../../lib/settingsChange');
const { sessionsQuery } = await import('../../lib/queries');
const { ApprovalPanel } = await import('../ApprovalPanel');
const { OwnerRequestCard } = await import('../OwnerRequestCard');
const { ProjectReopenCard, ProjectReopenRow } = await import('../ProjectReopenCard');
const { SettingsChangeCard } = await import('../SettingsChangeCard');
const { LandingPolicyChangeCard } = await import('../LandingPolicyChangeCard');
const { PreviewOpenPage } = await import('../../pages/PreviewOpenPage');
const { TeamAdminOnly } = await import('./TeamAdminOnly');
import type { OwnerRequest } from '../../lib/ownerRequests';

const mei = { userId: MEI, admins: false, you: false };
const admins = { userId: null, admins: true, you: false };
const work = {
  kind: 'project' as const,
  id: 'p1',
  title: 'Team Billing',
  visibility: 'TEAM' as const,
  requestedById: MEI,
  responsibleId: MEI,
};

function baseRequest(overrides: Partial<OwnerRequest>): OwnerRequest {
  return {
    id: 'req-1',
    kind: 'ACTION',
    state: 'PENDING',
    title: 'Request title',
    what: 'Do something',
    why: 'Needed for rollout',
    blocksTaskIds: [],
    ifUnanswered: null,
    options: null,
    recommendedOption: null,
    steps: null,
    secretSpec: null,
    secretGrant: null,
    verifyHint: null,
    target: null,
    payload: null,
    secretMeta: null,
    askedBySessionId: 's1',
    askedBySessionTitle: 'Coordinator',
    askedByTaskId: null,
    askedByTaskTitle: null,
    resolutionNote: null,
    resolvedAt: null,
    createdAt: '2026-12-28T10:00:00.000Z',
    updatedAt: '2026-12-28T10:00:00.000Z',
    ...overrides,
  };
}

async function hitEnter(): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  await settle();
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
  forgetOpenListCursors();
  vi.mocked(api).mockReset().mockImplementation((async (path: string) => {
    if (path === '/account/members') return { members: PEOPLE, invites: [] };
    if (path === '/users/me') return { id: ME, name: 'Hailong', email: 'hailong@acme.test' };
    throw new Error(`unexpected ${path}`);
  }) as never);
});

afterEach(async () => {
  forgetOpenListCursors();
  await clear();
  vi.unstubAllGlobals();
});

describe('account-isolated open session delta cache', () => {
  it('never shares base session lists or delta cursors across Personal and Team accounts', async () => {
    const calls: string[] = [];
    vi.mocked(api).mockImplementation((async (path: string) => {
      calls.push(path);
      if (path === '/account/members') return { members: PEOPLE, invites: [] };
      const since = new URLSearchParams(path.split('?')[1] ?? '').get('since') ?? '';
      if (!since) {
        const inTeam = calls.filter((c) => c.startsWith('/sessions')).length === 2;
        return inTeam
          ? { full: true, sessions: [{ id: 'team-s1', title: 'Team session', status: 'IDLE' }], cursor: 'team-cur-1' }
          : { full: true, sessions: [{ id: 'own-s1', title: 'Own session', status: 'IDLE' }], cursor: 'own-cur-1' };
      }
      return { full: false, upserts: [], removedIds: [], cursor: `${since}-next` };
    }) as never);

    await drawIn(OWN, [OWN, acme()], null);
    const ownQuery = sessionsQuery({ view: 'open', scope: 'mine' });
    const ownRows = await (ownQuery.queryFn as () => Promise<Array<{ id: string }>>)();
    expect(ownRows.map((r) => r.id)).toEqual(['own-s1']);

    await clear();
    await drawIn(acme(), [OWN, acme()], null);
    const teamQuery = sessionsQuery({ view: 'open', scope: 'mine' });
    const teamRows = await (teamQuery.queryFn as () => Promise<Array<{ id: string }>>)();
    expect(teamRows.map((r) => r.id)).toEqual(['team-s1']);
    expect(calls.filter((c) => c.startsWith('/sessions'))).toEqual([
      '/sessions?view=open&since=',
      '/sessions?view=open&since=',
    ]);
  });
});

describe('post-Dec-23 decision cards waiting on another member', () => {
  const writes = () => vi.mocked(api).mock.calls.filter(([, opts]) => opts?.method);

  it('disables OwnerRequestCard buttons and hotkeys when waiting on an admin', async () => {
    const req = baseRequest({ title: 'Raise runner concurrency', decider: admins });
    await drawIn(acme(), [OWN, acme()], <OwnerRequestCard request={req} />);
    expect(text()).toContain('Answers to an admin. This changes what the whole team shares.');
    const actionButtons = [...document.querySelectorAll('.owner-request-actions button')];
    expect(actionButtons.length).toBeGreaterThanOrEqual(2);
    expect(actionButtons.every((b) => b.matches(':disabled'))).toBe(true);
    await hitEnter();
    expect(writes()).toEqual([]);
  });

  it('disables SettingsChangeCard buttons and Enter hotkey when waiting on another member', async () => {
    const req = baseRequest({
      kind: 'SETTINGS_CHANGE',
      title: 'Change settings',
      decider: mei,
      payload: {
        changes: [{ key: 'recaps', from: false, to: true, tier: 1 }],
      },
    });
    await drawIn(acme(), [OWN, acme()], <SettingsChangeCard request={req} />);
    expect(text()).toContain('Answers to Mei. Only the person in charge decides.');
    expect(button(SETTINGS_CHANGE_COPY.save)!.matches(':disabled')).toBe(true);
    expect(button(SETTINGS_CHANGE_COPY.chat)!.matches(':disabled')).toBe(true);
    await hitEnter();
    expect(writes()).toEqual([]);
  });

  it('disables LandingPolicyChangeCard buttons and Enter hotkey when waiting on another member', async () => {
    const req = baseRequest({
      kind: 'LANDING_POLICY_CHANGE',
      title: 'Update landing policy',
      decider: mei,
      payload: {
        projectId: 'p1',
        previousPolicyText: 'Require two green checks.',
        proposedPolicyText: 'Require full web test suite.',
        proposedAuthority: 'ASK_OWNER',
        reason: 'Tighten web check',
      },
    });
    await drawIn(acme(), [OWN, acme()], <LandingPolicyChangeCard request={req} />);
    expect(text()).toContain('Answers to Mei. Only the person in charge decides.');
    expect(button(LANDING_POLICY_CHANGE_COPY.PRIMARY)!.matches(':disabled')).toBe(true);
    expect(button(LANDING_POLICY_CHANGE_COPY.DECLINE)!.matches(':disabled')).toBe(true);
    await hitEnter();
    expect(writes()).toEqual([]);
  });

  it('surfaces team-scoped ProjectReopenRow on a shared settled project and disables actions for non-deciders', async () => {
    const req = baseRequest({
      id: 'reopen-1',
      kind: 'PROJECT_REOPEN',
      title: 'Reopen Team Billing',
      decider: mei,
      payload: {
        projectId: 'p1',
        projectTitle: 'Team Billing',
        statusAtAsk: 'DONE',
        settledAt: '2026-12-25T00:00:00.000Z',
        plannedWork: 'Add invoice export',
      },
    });
    vi.mocked(api).mockImplementation((async (path: string) => {
      if (path === '/account/members') return { members: PEOPLE, invites: [] };
      if (path.startsWith('/owner-requests')) {
        return { requests: path.includes('scope=team') ? [req] : [] };
      }
      throw new Error(`unexpected ${path}`);
    }) as never);

    await drawIn(acme('ADMIN'), [OWN, acme('ADMIN')], <ProjectReopenRow projectId="p1" />);
    expect(button('Review')).toBeDefined();
    await press(button('Review'));
    expect(text()).toContain('Answers to Mei. Only the person in charge decides.');
    expect([...document.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Reopen'))!.matches(':disabled')).toBe(true);
    await hitEnter();
    expect(writes()).toEqual([]);

    await clear();
    await drawIn(acme('ADMIN'), [OWN, acme('ADMIN')], <ProjectReopenCard request={req} />);
    expect([...document.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Reopen'))!.matches(':disabled')).toBe(true);
  });

  it('disables hosted app approval actions and hotkeys when waiting on the member whose turn is running', async () => {
    const onDecide = vi.fn();
    const approval = {
      id: 'app-a1',
      sessionId: 's1',
      toolName: 'orbit_service_create',
      status: 'PENDING',
      createdAt: '2026-12-28T10:00:00.000Z',
      decider: mei,
      input: {
        action: 'create',
        name: 'billing-portal',
        purpose: 'Internal team billing dashboard',
        visibility: 'owner',
        cpu: 1,
        memoryMiB: 1024,
        diskGiB: 10,
        components: [
          {
            name: 'web',
            source: 'Sandbox sb-1',
            command: 'npm start',
            reachableFrom: 'Only signed-in members',
            port: 3000,
          },
        ],
      },
    };
    await drawIn(
      acme('ADMIN'),
      [OWN, acme('ADMIN')],
      <ApprovalPanel approval={approval as never} work={{ ...work, kind: 'session' }} onDecide={onDecide} />,
    );
    expect(text()).toContain('Create the app “billing-portal”?');
    expect(text()).toContain('Answers to Mei, whose turn is running.');
    const actionButtons = [...document.querySelectorAll('.approval-actions button')];
    expect(actionButtons.length).toBeGreaterThanOrEqual(2);
    expect(actionButtons.every((b) => b.matches(':disabled'))).toBe(true);
    await hitEnter();
    expect(onDecide).not.toHaveBeenCalled();
  });
});

describe('team preview handshake and admin-only settings routes', () => {
  it('retries POST /previews/grant against an admin team account when the personal account returns 404', async () => {
    const host = 'p-3000-team.preview.invalid';
    const state = 'signed-nonce';
    const callback = `https://${host}/.orbit/auth?code=team-code&state=${state}`;
    const replace = vi.fn();
    const real = window.location;
    vi.stubGlobal('location', new Proxy({} as Location, {
      get: (_, key) => key === 'replace' ? replace : (() => {
        const value: unknown = Reflect.get(real, key, real);
        return typeof value === 'function' ? value.bind(real) : value;
      })(),
    }));
    const grantHeaders: Array<string | undefined> = [];
    vi.mocked(api).mockImplementation((async (path: string, opts?: { headers?: Record<string, string> }) => {
      if (path === '/previews/grant') {
        const acct = opts?.headers?.['x-orbit-account'];
        grantHeaders.push(acct);
        if (acct === 'acme-id') return { authorizationUrl: callback };
        throw new ApiError('preview not found', 404);
      }
      if (path === '/account/members') return { members: PEOPLE, invites: [] };
      return {};
    }) as never);

    const memberOnly = { ...acme('MEMBER'), id: 'member-team', slug: 'member-team' };
    await drawIn(
      OWN,
      [OWN, memberOnly, acme('ADMIN')],
      <Routes>
        <Route path="*" element={<PreviewOpenPage />} />
      </Routes>,
    );
    // Re-render at the query URL inside MemoryRouter:
    await clear();
    const { enterAccount, setAccounts } = await import('../../lib/accounts');
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const { MemoryRouter } = await import('react-router-dom');
    const { createRoot } = await import('react-dom/client');
    setAccounts([OWN, memberOnly, acme('ADMIN')]);
    enterAccount(OWN);
    grantHeaders.length = 0;
    const div = document.body.appendChild(document.createElement('div'));
    const r = createRoot(div);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      r.render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[`/preview/open?host=${encodeURIComponent(host)}&state=${state}`]}>
            <PreviewOpenPage />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await settle();
    expect(grantHeaders).toEqual([undefined, 'acme-id']);
    expect(replace).toHaveBeenCalledWith(callback);
    await act(async () => r.unmount());
  });

  it('marks /settings/secrets and connect-group pages inert for non-admin team members', async () => {
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const { MemoryRouter } = await import('react-router-dom');
    const { createRoot } = await import('react-dom/client');
    const { enterAccount, setAccounts } = await import('../../lib/accounts');
    setAccounts([OWN, acme('MEMBER')]);
    enterAccount(acme('MEMBER'));
    for (const path of ['/settings/secrets', '/settings/integrations/dingtalk/connect-group']) {
      const div = document.body.appendChild(document.createElement('div'));
      const r = createRoot(div);
      const qc = new QueryClient();
      await act(async () => {
        r.render(
          <QueryClientProvider client={qc}>
            <MemoryRouter initialEntries={[path]}>
              <TeamAdminOnly><button type="button">Change secret</button></TeamAdminOnly>
            </MemoryRouter>
          </QueryClientProvider>,
        );
      });
      expect(div.textContent).toContain('Only an owner or admin of Acme can change this.');
      expect(div.querySelector('[inert]')).not.toBeNull();
      await act(async () => r.unmount());
      div.remove();
    }
  });

  it('keeps /team-invite readable signed out when clearing an expired token', () => {
    expect(readSignedOut('/team-invite')).toBe(true);
  });
});
