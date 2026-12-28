// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeId } from '../lib/idCodec';

/**
 * Add a machine (/runners/register) once the machine it waits for comes online: what it says the next
 * step is, and where its button goes. It is the one the approval page (/enroll) and an empty machine's
 * page name too: Start a session, on the machine's new session page (board rule 12).
 */

// The device-enrollment calls reach `api` inside their own module, out of the mock's reach, so they are
// routed through the mocked one here, on the paths they really use.
vi.mock('../api', async (importOriginal) => {
  const api = vi.fn();
  return {
    ...(await importOriginal<typeof import('../api')>()),
    api,
    getDeviceEnrollment: (code: string) => api(`/runners/device/${code}`),
    approveDeviceEnrollment: (code: string) => api(`/runners/device/${code}/approve`, { method: 'POST' }),
    denyDeviceEnrollment: (code: string) => api(`/runners/device/${code}/deny`, { method: 'POST' }),
  };
});
const { api } = await import('../api');
const { RunnerRegisterGuide } = await import('./RunnerRegisterGuide');

const RUNNER_ID = '0199f0a8-3c2e-7b51-9a6e-1f2d3c4b5a69';
const OLD_ID = '0199f0a8-3c2e-7b51-9a6e-1f2d3c4b5a70';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

async function open(qc: QueryClient, inSettings = false): Promise<HTMLDivElement> {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[inSettings ? '/settings/machines/new' : '/runners/register']}>
          <Routes>
            <Route path="/runners/register" element={<RunnerRegisterGuide />} />
            <Route path="/settings/machines/new" element={<RunnerRegisterGuide inSettings />} />
            <Route path="*" element={<Where />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
  return container;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.mocked(api).mockReset();
});

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  container?.remove();
  container = null;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe('Add a machine, once the machine comes online', () => {
  it('names the next step the approval page names, and Start a session opens its new session page', async () => {
    // The page opens with no machine online (an account that has one, offline); the next read finds the new one.
    let reads = 0;
    const old = { id: OLD_ID, name: 'hpc', online: false };
    vi.mocked(api).mockImplementation(async (path: string) => {
      expect(path).toBe('/runners');
      return reads++ === 0 ? [old] : [old, { id: RUNNER_ID, name: 'orbit@austin', online: true }];
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = await open(qc);
    expect(page.querySelector('.runner-step[data-step="1"]')?.className).toContain('waiting');

    await act(async () => {
      await qc.refetchQueries({ queryKey: ['runners'] });
    });
    await settle();

    const said = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim();
    // Approved in the browser tab, found online: the ways in fold away and every step is done.
    expect(page.querySelector('.runner-way')).toBeNull();
    expect([...page.querySelectorAll('.runner-step')].map((step) => step.classList.contains('done'))).toEqual([true, true, true, true]);
    expect(said(page.querySelector('.runner-step[data-step="3"] .runner-step-title'))).toBe('“orbit@austin” is online');
    expect(said(page.querySelector('.runner-step[data-step="3"] .runner-step-sub'))).toBe(
      "It's now on the Machines & models page, under Machines. Next, start a session on it — you pick the " +
        'folder it works in and sign in a coding CLI there.',
    );
    const button = page.querySelector<HTMLButtonElement>('.runner-done-btn');
    expect(said(button)).toBe('Start a session');
    expect(page.textContent).not.toContain('Create a workspace');
    expect(page.textContent).not.toContain('Open machine');

    await act(async () => {
      button!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(page.querySelector('[data-testid="where"]')?.textContent).toBe(`/runners/${encodeId(RUNNER_ID)}/new`);
  });
});

/**
 * An account with no machine at all is a new one (docs/mocks/new-user-onboarding, P3): the guide is the first
 * step of its welcome card, and once the machine is online the page moves on to its setup card by itself.
 */
describe('Add a machine, for an account with no machine yet', () => {
  it('is the welcome card’s first step, and moves on to the machine’s new session page once it is online', async () => {
    let reads = 0;
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path === '/users/me') return { id: 'u', email: 'mia@example.com', name: 'Mia Chen', createdAt: '' };
      expect(path).toBe('/runners');
      return reads++ === 0 ? [] : [{ id: RUNNER_ID, name: 'orbit@austin', online: true }];
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = await open(qc);
    const said = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim();
    await settle();
    expect(said(page.querySelector('.msc-title'))).toBe('Welcome to Orbit, Mia');
    const steps = [...page.querySelectorAll('.msc-step .msc-step-title')].map(said);
    expect(steps).toEqual(['A computer to work on', 'A model to think with', 'Your first message']);
    expect(page.querySelector('.runner-cmd-text')?.textContent).toContain('/install.sh');
    expect(page.textContent).toContain('Waiting for it to connect');
    expect(page.textContent).not.toContain('Add a machine');

    await act(async () => {
      await qc.refetchQueries({ queryKey: ['runners'] });
    });
    await settle();
    expect(page.querySelector('[data-testid="where"]')?.textContent).toBe(`/runners/${encodeId(RUNNER_ID)}/new`);
  });
});

/**
 * Settings' own Add a machine (/settings/machines/new, docs/mocks/settings-add-machine): never the welcome card, even
 * for an account with no machine — a new account's first sign-in still gets that at /runners/register — and once the
 * machine is online it offers its Settings page beside Start a session, staying put until one is pressed.
 */
describe('Add a machine, in Settings', () => {
  it('is the plain guide for an account with no machine, and Machine settings opens the new machine’s page', async () => {
    let reads = 0;
    vi.mocked(api).mockImplementation(async (path: string) => {
      expect(path).toBe('/runners');
      return reads++ === 0 ? [] : [{ id: RUNNER_ID, name: 'orbit@austin', online: true }];
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = await open(qc, true);
    const said = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim();
    expect(said(page.querySelector('.page-title'))).toBe('Add a machine');
    expect(page.querySelector('.welcome-card')).toBeNull();
    expect(page.querySelectorAll('.runner-way')).toHaveLength(2);

    await act(async () => {
      await qc.refetchQueries({ queryKey: ['runners'] });
    });
    await settle();
    expect(page.querySelector('[data-testid="where"]')).toBeNull();
    expect(said(page.querySelector('.runner-step[data-step="3"] .runner-step-sub'))).toBe(
      "It's now under Machines on the left. Next, start a session on it — you pick the folder it works in and " +
        'sign in a coding CLI there.',
    );
    expect(said(page.querySelector('.runner-done-btn'))).toBe('Start a session');
    const settings = [...page.querySelectorAll('button')].find((b) => said(b) === 'Machine settings');
    await act(async () => {
      settings!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(page.querySelector('[data-testid="where"]')?.textContent).toBe(`/settings/machines/${encodeId(RUNNER_ID)}`);
  });
});

const said = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim();
const click = (element: Element | null | undefined) =>
  act(async () => {
    element!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
const buttonNamed = (page: HTMLElement, name: string) => [...page.querySelectorAll('button')].find((b) => said(b) === name);
const typeInto = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

const PENDING = {
  userCode: 'K7QFM-2XDPA',
  name: 'longde-mbp',
  hostname: 'longde-mbp.local',
  labels: [],
  maxConcurrent: 4,
  status: 'PENDING' as const,
  requesterIp: '203.0.113.24',
  sameNetwork: true,
  nameConflict: false,
  existingLastSeenAt: null,
  runnerId: null,
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 9 * 60_000).toISOString(),
};

/**
 * Add a machine as it opens (docs/mocks/add-runner-with-agent, A): the agent's prompt first, today's command in full
 * beside it, and an approval step that asks for no code — the code is a fallback behind a link.
 */
describe('Add a machine, as it opens', () => {
  it('offers the agent prompt and today’s command, and asks for no code until the fallback is chosen', async () => {
    vi.mocked(api).mockResolvedValue([]);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = await open(qc, true);

    const ways = [...page.querySelectorAll('.runner-way')];
    expect(ways.map((way) => said(way.querySelector('.runner-way-title')))).toEqual([
      '✦Ask the agent on that machine',
      'Run the command yourself',
    ]);
    // Either one, not both: an "or" stands between them.
    expect(said(page.querySelector('.runner-way-agent + .runner-ways-or'))).toBe('or');
    expect(page.querySelector('.runner-ways-or + .runner-way-command')).not.toBeNull();
    expect(said(ways[0].querySelector('.runner-prompt-text'))).toBe(
      `Add this machine to my Orbit at ${window.location.origin}. Follow ${window.location.origin}/runner-setup.md and tell me ` +
        'when it needs my approval.',
    );
    expect(said(ways[1].querySelector('.runner-cmd-text'))).toBe(`$curl -fsSL ${window.location.origin}/install.sh | bash`);
    expect(ways[1].querySelector('.runner-os')).not.toBeNull();
    // Windows: a visible note outside the command box; the box holds the PowerShell command.
    await click([...ways[1].querySelectorAll('.runner-os .orbit-segmented-item')].find((b) => b.textContent === 'Windows') as HTMLElement);
    expect(said(ways[1].querySelector('.runner-os + .runner-way-help'))).toBe(
      'Run this in PowerShell. It needs Git for Windows, and offers to install it if it is missing.',
    );
    expect(said(ways[1].querySelector('.runner-cmd-text'))).toBe(`$irm ${window.location.origin}/install.ps1 | iex`);
    expect(ways[1].querySelector('.runner-cmd')?.textContent).not.toContain('Git for Windows');

    expect(said(page.querySelector('.runner-step[data-step="2"] .runner-step-sub'))).toBe(
      'Confirm it in the browser tab that opens.',
    );
    expect(page.querySelector('input[aria-label="Verification code"]')).toBeNull();
    await click(buttonNamed(page, 'No browser on that machine? Enter its code'));
    expect(page.querySelector('input[aria-label="Verification code"]')).not.toBeNull();
  });

  it('Having trouble? hands over a prompt for the agent', async () => {
    vi.mocked(api).mockResolvedValue([]);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = await open(qc, true);
    await click(buttonNamed(page, 'Having trouble?'));
    expect(said(page.querySelector('.runner-trouble .runner-prompt-text'))).toBe(
      `Adding this machine to my Orbit at ${window.location.origin} isn't working. Follow ` +
        `${window.location.origin}/runner-setup.md#troubleshooting and fix it.`,
    );
  });
});

/**
 * The fallback for a machine with no browser (board C, D, E): the code — or the whole /enroll link — finds the
 * request, Approve admits it here, and the page then waits for that runner and no other.
 */
describe('Add a machine, approved here by its code', () => {
  it('approves the request, waits for that runner, and lists its engines', async () => {
    let reads = 0;
    const calls: string[] = [];
    const other = { id: OLD_ID, name: 'hpc', online: true };
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${path}`);
      if (path === '/auth/capabilities') return {};
      if (path === '/runners/device/K7QFM-2XDPA') return PENDING;
      if (path === '/runners/device/K7QFM-2XDPA/approve') return { ok: true, name: 'longde-mbp', replaced: false, runnerId: RUNNER_ID };
      expect(path).toBe('/runners');
      reads++;
      // Another machine comes online while this one is approved: the page waits for its own.
      if (reads === 1) return [];
      if (reads === 2) return [other];
      return [
        other,
        {
          id: RUNNER_ID,
          name: 'longde-mbp',
          online: true,
          engines: [
            { engine: 'claude', installed: true, auth: 'yes' },
            { engine: 'codex', installed: true, auth: 'no' },
          ],
        },
      ];
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = await open(qc, true);

    await click(buttonNamed(page, 'No browser on that machine? Enter its code'));
    await typeInto(page.querySelector<HTMLInputElement>('input[aria-label="Verification code"]')!, 'https://orbit.example.com/enroll?code=k7qfm-2xdpa');
    await click(buttonNamed(page, 'Check code'));
    await settle();
    expect(calls).toContain('GET /runners/device/K7QFM-2XDPA');
    expect(page.querySelector('.runner-way')).toBeNull();
    expect(said(page.querySelector('.runner-request'))).toContain('longde-mbp');
    expect(said(page.querySelector('.runner-request'))).toContain('203.0.113.24');

    await click(buttonNamed(page, 'Approve this machine'));
    await settle();
    expect(calls).toContain('POST /runners/device/K7QFM-2XDPA/approve');
    expect(said(page.querySelector('.runner-step[data-step="2"] .runner-step-title'))).toBe('Approved');

    await act(async () => {
      await qc.refetchQueries({ queryKey: ['runners'] });
    });
    await settle();
    expect(page.querySelector('.runner-step[data-step="3"]')?.classList.contains('done')).toBe(false);

    await act(async () => {
      await qc.refetchQueries({ queryKey: ['runners'] });
    });
    await settle();
    expect(said(page.querySelector('.runner-step[data-step="3"] .runner-step-title'))).toBe('“longde-mbp” is online');
    const engines = [...page.querySelectorAll('.runner-engines > div')].map(said);
    expect(engines).toEqual(['Claude CodeSigned in', 'CodexSigned out', 'Kimi CodeNot installed · ask your agent to add it']);
  });

  it('says so when a code finds no request', async () => {
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path === '/runners') return [];
      if (path === '/auth/capabilities') return {};
      throw new Error('not found');
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = await open(qc, true);
    await click(buttonNamed(page, 'No browser on that machine? Enter its code'));
    await typeInto(page.querySelector<HTMLInputElement>('input[aria-label="Verification code"]')!, 'ZZZZZ-ZZZZZ');
    await click(buttonNamed(page, 'Check code'));
    await settle();
    expect(said(page.querySelector('.runner-code-note.error'))).toBe(
      'No request with this code. Codes last 10 minutes — run orbit register again for a new one.',
    );
  });

  it('turns the online step amber, with a prompt for the agent, when the approved machine stays offline', async () => {
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path === '/runners/device/K7QFM-2XDPA') return PENDING;
      if (path === '/runners/device/K7QFM-2XDPA/approve') return { ok: true, name: 'longde-mbp', replaced: false, runnerId: RUNNER_ID };
      return [];
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = await open(qc, true);
    await click(buttonNamed(page, 'No browser on that machine? Enter its code'));
    await typeInto(page.querySelector<HTMLInputElement>('input[aria-label="Verification code"]')!, 'K7QFM-2XDPA');
    await click(buttonNamed(page, 'Check code'));
    await settle();
    await click(buttonNamed(page, 'Approve this machine'));
    await settle();
    expect(page.querySelector('.runner-step[data-step="3"]')?.classList.contains('warn')).toBe(false);

    const later = Date.now() + 3 * 60_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 1100)));
    } finally {
      clock.mockRestore();
    }
    expect(page.querySelector('.runner-step[data-step="3"]')?.classList.contains('warn')).toBe(true);
    expect(said(page.querySelector('.runner-step[data-step="3"] .runner-step-title'))).toBe(
      "“longde-mbp” hasn't come online yet",
    );
    expect(said(page.querySelector('.runner-trouble.warn .runner-prompt-text'))).toContain('runner-setup.md#troubleshooting');
  });
});

/**
 * The welcome card's first step (docs/mocks/add-runner-with-agent, welcome-card): the agent's prompt, then today's command; the
 * code fallback approves in place, and the card moves on once that runner is online.
 */
describe('Add a machine, as the welcome card’s first step', () => {
  it('offers the prompt and the command, and approves by code before moving on', async () => {
    let reads = 0;
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path === '/users/me') return { id: 'u', email: 'mia@example.com', name: 'Mia Chen', createdAt: '' };
      if (path === '/runners/device/K7QFM-2XDPA') return PENDING;
      if (path === '/runners/device/K7QFM-2XDPA/approve') return { ok: true, name: 'longde-mbp', replaced: false, runnerId: RUNNER_ID };
      expect(path).toBe('/runners');
      return reads++ === 0 ? [] : [{ id: RUNNER_ID, name: 'longde-mbp', online: true }];
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = await open(qc);
    await settle();
    const step = page.querySelector('.msc-step[data-step="computer"]')!;
    expect(said(step.querySelector('.msc-step-help'))).toBe(
      'Connect the computer you want the agent to work on. If Claude Code, Codex, or Kimi is on it, paste this there and it does the setup:',
    );
    expect(said(step.querySelector('.runner-prompt-text'))).toBe(
      `Add this machine to my Orbit at ${window.location.origin}. Follow ${window.location.origin}/runner-setup.md and tell me ` +
        'when it needs my approval.',
    );
    expect(said(step.querySelector('.welcome-run-yourself'))).toBe('Or run this there yourself:');
    expect(step.querySelector('.runner-cmd-text')?.textContent).toContain('/install.sh');
    expect(step.querySelector('input[aria-label="Verification code"]')).toBeNull();

    await click(buttonNamed(page, 'No browser on that machine? Enter its code'));
    await typeInto(page.querySelector<HTMLInputElement>('input[aria-label="Verification code"]')!, 'K7QFM-2XDPA');
    await click(buttonNamed(page, 'Check code'));
    await settle();
    expect(step.querySelector('.runner-prompt')).toBeNull();
    await click(buttonNamed(page, 'Approve this machine'));
    await settle();
    expect(said(step.querySelector('.msc-verdict'))).toBe('Approved. Waiting for “longde-mbp” to come online…');

    await act(async () => {
      await qc.refetchQueries({ queryKey: ['runners'] });
    });
    await settle();
    expect(page.querySelector('[data-testid="where"]')?.textContent).toBe(`/runners/${encodeId(RUNNER_ID)}/new`);
  });

  it('Having trouble? hands over the prompt for the agent', async () => {
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path === '/users/me') return { id: 'u', email: 'mia@example.com', name: 'Mia Chen', createdAt: '' };
      return [];
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = await open(qc);
    await settle();
    await click(buttonNamed(page, 'Having trouble?'));
    expect(said(page.querySelector('.welcome-card .runner-trouble .runner-prompt-text'))).toContain('runner-setup.md#troubleshooting');
  });
});
