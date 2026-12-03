// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { PROVIDERS_BASE, type ProviderRow } from '../lib/providerAdmin';
import { ProviderConnectPage } from './ProviderConnectPage';

/**
 * The Gemini preset, Google Gemini's key, whose protocol the Antigravity CLI (agy) speaks natively:
 * connecting a key probes the Gemini API on the endpoint agy calls and saves the row on that protocol,
 * and editing a row keeps it there. The form used to know only claude/codex/kimi, and read anything
 * else as Claude — so a Save on a Gemini row would have sent `runtime: 'claude'` back and moved it off
 * agy.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const apiMock = vi.mocked(api);

// What the page says once a key is saved: the toast's words, not its drawing.
const toastSuccess = vi.fn();
const toastWarning = vi.fn();
vi.mock('../lib/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/toast')>();
  return { ...actual, useToast: () => ({ ...actual.useToast(), success: toastSuccess, warning: toastWarning }) };
});

interface Sent {
  method: string;
  path: string;
  body?: unknown;
}

/** A row connected from the Gemini preset, as GET /providers/mine serves it. */
const geminiRow: ProviderRow = {
  id: 'p-gemini',
  slug: 'gemini',
  label: 'Gemini',
  runtime: 'antigravity',
  engines: ['antigravity', 'opencode'] as ProviderRow['engines'],
  baseUrl: 'https://generativelanguage.googleapis.com',
  models: [{ value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', contextWindow: 1_048_576 }],
  defaultModel: 'gemini-3.8-flash',
  presetSlug: 'gemini',
  followsPreset: true,
  enabled: true,
  hasApiKey: true,
};

describe('connecting a Gemini key', { timeout: 30_000 }, () => {
  let container: HTMLDivElement;
  let root: Root;
  let client: QueryClient;
  let rows: ProviderRow[] = [];
  let sent: Sent[] = [];
  let runners: unknown[] = [];
  let probe: Record<string, unknown> = { ok: true, status: 200, message: 'Connected' };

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
              <Route path="/settings/providers/:vendor" element={<div>vendor</div>} />
              <Route path="/settings/providers/new/:slug" element={<ProviderConnectPage />} />
              <Route path="/settings/providers/keys/:id" element={<ProviderConnectPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await settle();
  };

  const text = () => container.textContent ?? '';
  const button = (words: string) =>
    Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (el) => el.textContent?.trim() === words,
    ) ?? null;
  const option = (words: string) =>
    Array.from(container.querySelectorAll<HTMLElement>('[role="radio"]')).find((el) => el.textContent?.trim() === words) ?? null;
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

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    rows = [];
    sent = [];
    runners = [];
    probe = { ok: true, status: 200, message: 'Connected' };
    toastSuccess.mockReset();
    toastWarning.mockReset();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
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
    apiMock.mockReset();
    apiMock.mockImplementation((async (p: string, init?: { method?: string; body?: unknown }) => {
      const method = init?.method ?? 'GET';
      if (method === 'GET') {
        if (p === PROVIDERS_BASE) return rows;
        if (p === '/runners') return runners;
        // No server refresh for this vendor: the form falls back to the shipped preset.
        if (p === '/providers/presets') return {};
        return [];
      }
      sent.push({ method, path: p, body: init?.body });
      if (p === '/providers/test') return probe;
      return {};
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

  it('connects Google Gemini on the Gemini API, says who gets the key and what agy does with it', async () => {
    await mount('/settings/providers/new/gemini');
    expect(container.querySelector('h1')?.textContent).toBe('Connect Google Gemini');
    expect(container.querySelector('.provider-idbar')?.textContent).toBe('Google GeminiRuns on Antigravity CLI · OpenCode');
    expect(text()).toContain(
      'Sessions on the Antigravity CLI and OpenCode hand this key to the CLI in its environment, where commands the agent runs can read it.',
    );
    expect(text()).toContain('usage statistics (not your conversations) to Google');
    expect(text()).not.toMatch(/can't run today|Responses API/);
  });

  it('probes the Gemini API with the model a session would run, then saves the row on agy', async () => {
    await mount('/settings/providers/new/gemini');
    await type(container.querySelector<HTMLInputElement>('input[type="password"]'), 'AIza-test');
    await click(button('Connect'));

    expect(sent[0]).toEqual({
      method: 'POST',
      path: '/providers/test',
      body: {
        baseUrl: 'https://generativelanguage.googleapis.com',
        apiKey: 'AIza-test',
        model: 'gemini-3.8-flash',
        runtime: 'antigravity',
      },
    });
    expect(sent[1].method).toBe('POST');
    expect(sent[1].path).toBe(PROVIDERS_BASE);
    // The list is agy's, read off the runner: nothing of it is sent to be parked on the row.
    // A new key is named after its vendor, as the gallery and this page's title name it.
    expect(sent[1].body).toEqual({
      label: 'Google Gemini',
      runtime: 'antigravity',
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKey: 'AIza-test',
      presetSlug: 'gemini',
      followsPreset: true,
      enabled: true,
    });
  });

  it('keeps an edited row on agy and preserves its stored name unless renamed', async () => {
    rows = [geminiRow];
    await mount('/settings/providers/keys/p-gemini');
    // No new key, so nothing to probe: Save writes straight away.
    await click(button('Save'));

    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe('PATCH');
    expect(sent[0].path).toBe(`${PROVIDERS_BASE}/p-gemini`);
    expect((sent[0].body as { runtime?: string }).runtime).toBe('antigravity');
    expect((sent[0].body as { label?: string }).label).toBe('Gemini');
  });

  it('shows a key Google accepted while its model was busy as Key accepted, and saves it only on Save key', async () => {
    probe = {
      ok: true,
      status: 503,
      message: 'Connected',
      note: 'Google says gemini-3.8-flash is busy right now (HTTP 503), so the test got no answer. Sessions on it may need to retry or use another model.',
    };
    await mount('/settings/providers/new/gemini');
    await type(container.querySelector<HTMLInputElement>('input[type="password"]'), 'AQ.test');
    await click(button('Connect'));

    // Nothing is saved yet: the owner reads why first (docs/mocks/gemini-busy-key-accepted, option A).
    expect(sent.map((s) => s.path)).toEqual(['/providers/test']);
    expect(text()).toContain(`✓ Key accepted. ${probe.note}`);
    expect(button('Save anyway')).toBeNull();
    expect(button('Connect')).toBeNull();

    // The key has been checked: Save key saves it with no second probe.
    await click(button('Save key'));
    expect(sent.map((s) => s.path)).toEqual(['/providers/test', PROVIDERS_BASE]);
    expect(toastSuccess).toHaveBeenCalledWith('Provider created');
    expect(toastWarning).not.toHaveBeenCalled();
  });

  it('drops Key accepted once the key is edited, and asks to Connect again', async () => {
    probe = { ok: true, status: 503, message: 'Connected', note: 'Google says gemini-3.8-flash is busy right now (HTTP 503).' };
    await mount('/settings/providers/new/gemini');
    const input = () => container.querySelector<HTMLInputElement>('input[type="password"]');
    await type(input(), 'AQ.test');
    await click(button('Connect'));
    expect(button('Save key')).not.toBeNull();

    await type(input(), 'AQ.other');
    expect(text()).not.toContain('Key accepted');
    expect(button('Save key')).toBeNull();
    expect(button('Connect')).not.toBeNull();
  });

  it('offers a Google account beside the key, signed in on a machine rather than pasted here', async () => {
    runners = [
      { id: '11111111-1111-4111-8111-111111111111', name: 'workstation', engines: [{ engine: 'antigravity', installed: true, auth: 'yes', authSource: 'google' }] },
      // agy on the machine's own GEMINI_API_KEY answers signed in too, but no Google account is.
      { id: '22222222-2222-4222-8222-222222222222', name: 'mac-mini', engines: [{ engine: 'antigravity', installed: true, auth: 'yes', authSource: 'env_key' }] },
      { id: '33333333-3333-4333-8333-333333333333', name: 'no-agy', engines: [{ engine: 'antigravity', installed: false, auth: 'no' }] },
    ];
    await mount('/settings/providers/new/gemini');
    // The key comes first, as it always has.
    expect(option('API key')?.getAttribute('aria-checked')).toBe('true');
    expect(container.querySelector('input[type="password"]')).not.toBeNull();

    await click(option('Google account'));
    expect(text()).toContain('Use your Google account');
    expect(text()).toContain('A Google account signs in on a machine, not with a key.');
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(button('Connect')).toBeNull();
    const rowsText = Array.from(container.querySelectorAll('.provider-plan-machine')).map((el) => el.textContent);
    expect(rowsText).toEqual(['workstationSigned inManage', 'mac-miniNot signed inSign in with Google']);
    expect(container.querySelector<HTMLAnchorElement>('a[href^="/settings/machines/"][href$="?engine=antigravity"]')).not.toBeNull();
    expect(text()).toContain('restrict personal-account sign-in through third-party tools');
    // What agy does with a key is no concern of a sign-in.
    expect(text()).not.toContain('hand this key to the CLI');

    await click(option('API key'));
    expect(container.querySelector('input[type="password"]')).not.toBeNull();
  });

  it('sends someone with no Antigravity CLI anywhere to Machines', async () => {
    await mount('/settings/providers/new/gemini');
    await click(option('Google account'));
    expect(text()).toContain('None of your machines has the Antigravity CLI yet.');
    expect(container.querySelector<HTMLAnchorElement>('a[href="/settings/machines"]')).not.toBeNull();
  });
});
