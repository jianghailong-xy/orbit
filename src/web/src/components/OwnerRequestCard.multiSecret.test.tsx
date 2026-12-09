// @vitest-environment jsdom
import { act, type JSX } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OwnerRequestCard, OwnerRequestResolved } from './OwnerRequestCard';
import { resetSnoozesForTest, type OwnerRequest, type OwnerRequestSecretGrant } from '../lib/ownerRequests';

/** A SECRET request asking for several keys: docs/mocks/owner-request-multi-secret/board.html, web. */

vi.mock('../api', () => ({ api: vi.fn() }));
const { api } = await import('../api');
const apiMock = vi.mocked(api);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const NOW = Date.parse('2026-12-09T10:30:00.000Z');
const DAY = 24 * 60 * 60_000;
const ACCESS = 'AKIA-canary-0123456789';
const SECRET = 'r2-secret-canary-abcdef0123456789';

const keys = [
  { name: 'Access key ID', envVar: 'R2_ACCESS_KEY_ID' },
  { name: 'Secret access key', envVar: 'R2_SECRET_ACCESS_KEY' },
];

function request(over: Partial<OwnerRequest> = {}): OwnerRequest {
  return {
    id: 'req1',
    kind: 'SECRET',
    state: 'PENDING',
    title: 'Cloudflare R2 keys for the backup bucket',
    why: 'The nightly backup uploads to R2.',
    blocksTaskIds: [],
    ifUnanswered: null,
    options: null,
    recommendedOption: null,
    steps: null,
    secretSpec: { ...keys[0], runnerId: 'run1' },
    secretSpecs: keys,
    secretGrant: null,
    verifyHint: null,
    expiresAt: new Date(NOW + 3 * DAY).toISOString(),
    askedBySessionId: 's1',
    projectId: null,
    resolvedAt: null,
    resolvedByUserId: null,
    resolvedBySessionId: null,
    resolutionNote: null,
    answer: null,
    createdAt: new Date(NOW - 120_000).toISOString(),
    ...over,
  };
}

const grant = (over: Partial<OwnerRequestSecretGrant>): OwnerRequestSecretGrant => ({
  state: 'PENDING_DELIVERY',
  endReason: null,
  exposure: 'ENV',
  expiresAt: new Date(NOW + 7 * DAY).toISOString(),
  deliveredAt: null,
  removedAt: null,
  removalNote: null,
  runnerOnline: true,
  runnerLastSeenAt: null,
  keyCount: 2,
  failedKey: null,
  ...over,
});

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
};
let root: Root | null = null;
let host: HTMLElement;
async function mount(node: JSX.Element) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => {
    root!.render(<QueryClientProvider client={qc}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>);
  });
  await flush();
}
const button = (name: string): HTMLButtonElement => {
  const found = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
  if (!found) throw new Error(`no button named ${name}: ${host.textContent}`);
  return found;
};
async function press(target: HTMLElement) {
  await act(async () => { target.click(); });
  await flush();
}
async function type(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const keyBlocks = () => [...host.querySelectorAll<HTMLElement>('.owner-request-keys .owner-request-key')];
const keyInput = (index: number) => keyBlocks()[index].querySelector<HTMLInputElement>('.owner-request-field input')!;

/** Answers the secret doors with the request in this state, and every read as before. */
function answering(view: OwnerRequest, saved: { id: string; label: string }[] = []) {
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/runners') return [{ id: 'run1', name: 'hpc-01', displayName: 'HPC' }] as never;
    if (path === '/account-secrets') return { secrets: saved.map((s) => ({ ...s, createdAt: '', updatedAt: '' })) } as never;
    if (path.startsWith('/owner-requests?')) return { requests: [] } as never;
    if (path.startsWith('/owner-requests/req1/secret')) return view as never;
    throw new Error(`unexpected ${path}`);
  });
}

beforeEach(() => {
  localStorage.clear();
  resetSnoozesForTest();
  apiMock.mockReset();
  answering(request());
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
});

describe('a SECRET request for several keys', () => {
  it('is one card with an input per key, one notice, and Provide 2 keys', async () => {
    await mount(<OwnerRequestCard now={NOW} request={request()} />);
    expect(host.querySelectorAll('.owner-request-card')).toHaveLength(1);
    expect(keyBlocks()).toHaveLength(2);
    expect(keyBlocks().map((b) => b.querySelector('.owner-request-key-label')?.textContent)).toEqual([
      'Access key ID R2_ACCESS_KEY_ID',
      'Secret access key R2_SECRET_ACCESS_KEY',
    ]);
    const text = host.textContent ?? '';
    expect(text).toContain('Runner HPC as R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY');
    expect(text).toContain('Goes straight to HPC. Orbit keeps these keys out of this conversation and away from the agent; only commands the agent runs with them can use them. Use keys you can revoke.');
    expect(host.querySelectorAll('.owner-request-notice')).toHaveLength(1);
    expect(host.querySelectorAll('.owner-request-save')).toHaveLength(2);
    expect(keyInput(0).type).toBe('password');
    expect(keyInput(1).getAttribute('autocomplete')).toBe('off');
    expect(button('Provide 2 keys').disabled).toBe(true);
  });

  it('Provide stays disabled until every key is filled, typed or saved', async () => {
    answering(request({ secretGrant: grant({}) }), [{ id: 'acct2', label: 'r2-backup-secret' }]);
    await mount(<OwnerRequestCard now={NOW} request={request()} />);
    await type(keyInput(0), ACCESS);
    expect(button('Provide 2 keys').disabled).toBe(true);
    expect(keyBlocks()[0].querySelector('.owner-request-key-ready')).not.toBeNull();
    expect(keyBlocks()[1].querySelector('.owner-request-key-ready')).toBeNull();
    // The second key from a saved secret: the chip under that key.
    const chip = [...keyBlocks()[1].querySelectorAll('button')].find((b) => b.textContent === 'r2-backup-secret')!;
    await press(chip);
    expect(keyBlocks()[1].textContent).toContain('Using saved “r2-backup-secret”');
    expect(keyBlocks()[0].textContent).not.toContain('Using saved');
    expect(button('Provide 2 keys').disabled).toBe(false);

    await press(button('Provide 2 keys'));
    expect(apiMock).toHaveBeenCalledWith('/owner-requests/req1/secret', {
      method: 'POST',
      body: { keys: [{ name: 'Access key ID', value: ACCESS }, { name: 'Secret access key', savedSecretId: 'acct2' }] },
    });
    for (const [path] of apiMock.mock.calls) expect(path).not.toContain(ACCESS);
    expect(host.innerHTML).not.toContain(ACCESS);
    expect(JSON.stringify({ ...localStorage })).not.toContain(ACCESS);
    expect(host.textContent).toContain('2 keys are on their way to HPC.');
  });

  it('saving a typed key asks for its own name, and a name left empty holds Provide', async () => {
    answering(request({ secretGrant: grant({}) }));
    await mount(<OwnerRequestCard now={NOW} request={request()} />);
    await type(keyInput(0), ACCESS);
    await type(keyInput(1), SECRET);
    await press(keyBlocks()[1].querySelector<HTMLElement>('.owner-request-save [role="checkbox"]')!);
    const name = keyBlocks()[1].querySelector<HTMLInputElement>('input[aria-label="Name to save it under"]')!;
    expect(name.value).toBe('Secret access key');
    await type(name, '');
    expect(button('Provide 2 keys').disabled).toBe(true);
    await type(name, 'r2-backup-secret');
    await press(button('Provide 2 keys'));
    expect(apiMock).toHaveBeenCalledWith('/owner-requests/req1/secret', {
      method: 'POST',
      body: { keys: [
        { name: 'Access key ID', value: ACCESS },
        { name: 'Secret access key', value: SECRET, saveAs: 'r2-backup-secret' },
      ] },
    });
    expect(host.innerHTML).not.toContain(SECRET);
  });

  it('on its way to an offline runner, plural; a failure names the key and asks for both again', async () => {
    await mount(<OwnerRequestCard now={NOW} request={request({ secretGrant: grant({ runnerOnline: false }) })} />);
    expect(host.textContent).toContain('2 keys are on their way to HPC.');
    expect(host.textContent).toContain('HPC is offline. Orbit will deliver these when it comes back, until ');
    expect(keyBlocks()).toHaveLength(0);
    act(() => root?.unmount());

    // While the runner drops the key it did receive, the card already says which failed (as the server answers it).
    await mount(<OwnerRequestCard now={NOW} request={request({ secretGrant: grant({
      state: 'REMOVING', endReason: 'DELIVERY_FAILED', removalNote: 'The runner could not hold the key.', failedKey: 'R2_SECRET_ACCESS_KEY',
    }) })} />);
    expect(host.textContent).toContain('R2_SECRET_ACCESS_KEY did not reach HPC, so neither key was delivered');
    expect(host.textContent).toContain('The runner could not hold the key. You can enter both again once HPC confirms the one it received is gone.');
    expect(host.textContent).not.toContain('Removal pending');
    expect(keyBlocks()).toHaveLength(0);
    expect(button('Provide 2 keys').disabled).toBe(true);
    act(() => root?.unmount());

    await mount(<OwnerRequestCard now={NOW} request={request({ secretGrant: grant({
      state: 'REMOVED', endReason: 'DELIVERY_FAILED', removalNote: 'The runner could not hold the key.', failedKey: 'R2_SECRET_ACCESS_KEY',
    }) })} />);
    expect(host.textContent).toContain('R2_SECRET_ACCESS_KEY did not reach HPC, so neither key was delivered');
    expect(host.textContent).toContain('The runner could not hold the key. Enter both again.');
    expect(keyBlocks()).toHaveLength(2);
    // The red box sits above the keys it asks for again (board frame 6).
    const failure = [...host.querySelectorAll('[role="alert"]')].find((n) => n.textContent?.includes('did not reach HPC'))!;
    expect(failure.compareDocumentPosition(keyBlocks()[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button('Provide 2 keys').disabled).toBe(true);
  });

  it('delivered: the fold names every env var and the keys as in', async () => {
    const done = request({
      state: 'DONE', resolvedAt: new Date(NOW - 60_000).toISOString(), resolvedByUserId: 'me',
      secretGrant: grant({ state: 'ACTIVE', deliveredAt: new Date(NOW - 60_000).toISOString() }),
    });
    await mount(<OwnerRequestResolved now={NOW} request={done} />);
    expect(host.textContent).toContain('Delivered to HPC as R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY');
    expect(host.textContent).toContain('Keys are in · expires');
    expect(button('Revoke')).toBeTruthy();
  });

  it('a single-key request keeps its own card', async () => {
    await mount(<OwnerRequestCard now={NOW} request={request({ secretSpecs: [keys[0]] })} />);
    expect(host.querySelector('.owner-request-keys')).toBeNull();
    expect(button('Provide key').disabled).toBe(true);
    expect(host.textContent).toContain('Use a key you can revoke.');
  });
});
