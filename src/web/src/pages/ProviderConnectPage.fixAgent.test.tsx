// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { PROVIDERS_BASE, type ProviderRow } from '../lib/providerAdmin';
import { readKeyFixHandoff } from '../lib/keyFixPrompt';
import { ProviderConnectPage } from './ProviderConnectPage';

/**
 * A key whose connection test failed (docs/mocks/provider-connect-fix-with-agent ①②): one panel with the
 * error, Fix with an agent as its one button and Save anyway as a link. Fix with an agent saves the key
 * turned off and opens a New Session holding a message about it — never the key — for the owner to send.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const apiMock = vi.mocked(api);

const WORKSPACE = '11111111-1111-4111-8111-111111111111';

type Answer = { ok: boolean; message: string; region?: { id: string; label: string; baseUrl: string } };

describe('Fix with an agent on a failed connection test', { timeout: 30_000 }, () => {
  let container: HTMLDivElement;
  let root: Root;
  let client: QueryClient;
  let rows: ProviderRow[] = [];
  let sent: { method: string; path: string; body?: unknown }[] = [];
  let answers: Answer[] = [];

  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  };
  const mount = async (at: string) => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={[at]}>
            <Routes>
              <Route path="/settings/providers" element={<div>providers</div>} />
              <Route path="/settings/providers/:vendor" element={<div>vendor</div>} />
              <Route path="/settings/providers/new/:slug" element={<ProviderConnectPage />} />
              <Route path="/settings/providers/keys/:id" element={<ProviderConnectPage />} />
              <Route path="/workspaces/:id/new" element={<div>new session</div>} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await settle();
  };
  const text = () => (container.textContent ?? '').replace(/\s+/g, ' ');
  const button = (words: string) =>
    Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((el) => el.textContent?.trim() === words) ?? null;
  const option = (words: string) =>
    Array.from(container.querySelectorAll<HTMLElement>('[role="radio"]')).find((el) => el.textContent?.trim() === words) ?? null;
  const keyLink = () =>
    Array.from(container.querySelectorAll<HTMLAnchorElement>('a')).find((a) => a.textContent?.includes('Get your API key'))?.href;
  const click = async (el: Element | null | undefined) => {
    if (!el) throw new Error('nothing to click');
    await act(async () => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await settle();
  };
  const type = async (input: HTMLInputElement | null | undefined, value: string) => {
    if (!input) throw new Error('nothing to type into');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
  };
  const probes = () => sent.filter((s) => s.path === '/providers/test').map((s) => (s.body as { baseUrl: string }).baseUrl);

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    rows = [];
    sent = [];
    sessionStorage.clear();
    answers = [];
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false, media: query, onchange: null,
      addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    }));
    apiMock.mockReset();
    apiMock.mockImplementation((async (p: string, init?: { method?: string; body?: unknown }) => {
      const method = init?.method ?? 'GET';
      if (method === 'GET') {
        if (p === PROVIDERS_BASE) return rows;
        if (p === '/providers/presets') return {};
        if (p === '/workspaces') return [{ id: WORKSPACE, runnerId: 'r1', createdAt: '2026-01-01T00:00:00Z' }];
        return [];
      }
      sent.push({ method, path: p, body: init?.body });
      if (p === '/providers/test' || p.endsWith('/test')) return answers.shift() ?? { ok: true, message: 'Connected' };
      return { id: 'p-new', slug: 'minimax-2' };
    }) as typeof api);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  });

  const KEY = 'sk-cp-abcdefghijklmnopqrstuvwxyz0123456789';
  const failConnect = async () => {
    answers = [{ ok: false, message: `401 Unauthorized: invalid api key ${KEY}` }];
    await mount('/settings/providers/new/minimax');
    await type(container.querySelector<HTMLInputElement>('input[type="password"]'), KEY);
    await click(button('Connect'));
  };

  it('shows one panel: the error, Fix with an agent, and Save anyway as a link', async () => {
    await failConnect();
    const panel = container.querySelector('.provider-test-failed');
    expect(panel?.textContent).toContain('Connection test failed');
    expect(panel?.textContent).toContain('401 Unauthorized');
    expect(panel?.textContent).toContain('Saves this key as disabled and prepares a message for you to review and send.');
    expect(button('Fix with an agent')).not.toBeNull();
    expect(button('Save anyway')?.className).toBe('provider-test-failed-save');
    expect(sent.some((s) => s.path === PROVIDERS_BASE)).toBe(false);
  });

  it('saves the key turned off and opens a New Session with a message that never holds the key', async () => {
    await failConnect();
    await click(button('Fix with an agent'));
    expect(sent.find((s) => s.path === PROVIDERS_BASE)?.body).toMatchObject({ enabled: false, apiKey: KEY });
    expect(text()).toContain('new session');
    const handoff = readKeyFixHandoff();
    expect(handoff?.text).toContain('slug minimax-2');
    expect(handoff?.text).toContain('failed its connection test');
    expect(handoff?.text).toContain('It is saved as disabled.');
    expect(handoff?.text).toContain('provider_update');
    expect(handoff?.text).not.toContain(KEY);
  });

  it('Save anyway saves the key as it is set, with no hand-off', async () => {
    await failConnect();
    await click(button('Save anyway'));
    expect(sent.find((s) => s.path === PROVIDERS_BASE)?.body).toMatchObject({ enabled: true });
    expect(readKeyFixHandoff()).toBeNull();
    expect(text()).toContain('vendor');
  });

  const offKey = (): ProviderRow => ({
    id: 'p-off', slug: 'my-endpoint', label: 'My endpoint', runtime: 'claude', engines: ['claude'] as ProviderRow['engines'],
    baseUrl: 'https://llm.example.com', models: [{ value: 'm-1', label: 'M 1' }], defaultModel: 'm-1', presetSlug: null,
    followsPreset: false, enabled: false, hasApiKey: true,
  });

  it('Test and enable tests the stored key and turns it on only when that passes', async () => {
    rows = [offKey()];
    await mount('/settings/providers/keys/p-off');
    await click(button('Test and enable'));
    expect(sent.map((s) => `${s.method} ${s.path}`)).toEqual([`POST ${PROVIDERS_BASE}/p-off/test`, `PATCH ${PROVIDERS_BASE}/p-off`]);
    expect(sent[1].body).toEqual({ enabled: true });
    expect(button('Test and enable')).toBeNull();
  });

  it('a stored key that fails its test stays off, in the failure panel', async () => {
    rows = [offKey()];
    answers = [{ ok: false, message: '404 Not Found' }];
    await mount('/settings/providers/keys/p-off');
    await click(button('Test and enable'));
    expect(sent.map((s) => `${s.method} ${s.path}`)).toEqual([`POST ${PROVIDERS_BASE}/p-off/test`]);
    expect(container.querySelector('.provider-test-failed')?.textContent).toContain('404 Not Found');
    expect(button('Fix with an agent')).not.toBeNull();
  });
});
