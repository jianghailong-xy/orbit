// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider, UI_LANGUAGE_STORAGE_KEY, useLocale } from './locale';
import { meQuery, type Me } from './queries';
import { settingValueLabel } from './settingsChange';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const { api } = await import('../api');
const apiMock = vi.mocked(api);

const me = (uiLanguage?: 'system' | 'en' | 'zh-Hans'): Me => ({
  id: 'u1',
  email: 'a@b.c',
  name: 'A',
  createdAt: '2026-01-01T00:00:00Z',
  preferences: uiLanguage ? { uiLanguage } : {},
});

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function Probe() {
  const { preference, resolved, ready, t, setPreference } = useLocale();
  return (
    <div>
      <span data-testid="pref">{preference}</span>
      <span data-testid="resolved">{resolved}</span>
      <span data-testid="ready">{String(ready)}</span>
      <span data-testid="label">{t('settings.language')}</span>
      <button data-testid="to-zh" onClick={() => setPreference('zh-Hans')}>zh</button>
      <button data-testid="to-en" onClick={() => setPreference('en')}>en</button>
      <button data-testid="to-sys" onClick={() => setPreference('system')}>sys</button>
    </div>
  );
}

async function mount(initialMe?: Me): Promise<void> {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  if (initialMe) {
    client.setQueryData(meQuery().queryKey, initialMe);
    apiMock.mockResolvedValueOnce(initialMe);
  }
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client!}>
        <LocaleProvider>
          <Probe />
        </LocaleProvider>
      </QueryClientProvider>,
    );
  });
  await settle();
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem('orbit_token', 'tok');
  document.documentElement.lang = 'en';
  apiMock.mockReset();
  apiMock.mockImplementation(((_path: string, opts?: { method?: string; body?: { uiLanguage?: 'system' | 'en' | 'zh-Hans' } }) =>
    opts?.method === 'PATCH' ? Promise.resolve(me(opts.body?.uiLanguage)) : Promise.resolve(me())) as never);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  vi.unstubAllGlobals();
  root = null;
  client?.clear();
  client = null;
  container?.remove();
  container = null;
  localStorage.clear();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe('LocaleProvider and settingValueLabel', () => {
  it('switches immediately between system, en, and zh-Hans and syncs to /users/me/preferences', async () => {
    await mount(me());
    expect(container!.querySelector('[data-testid="pref"]')?.textContent).toBe('system');
    expect(container!.querySelector('[data-testid="label"]')?.textContent).toBe('Language');

    await act(async () => {
      container!.querySelector<HTMLButtonElement>('[data-testid="to-zh"]')!.click();
    });
    await settle();
    // The Chinese catalog is a lazy import; wait for the provider to render it rather than
    // assuming a fixed number of event-loop turns is enough to load the generated module.
    const deadline = Date.now() + 3000;
    while (container!.querySelector('[data-testid="ready"]')?.textContent !== 'true' && Date.now() < deadline) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    }
    expect(container!.querySelector('[data-testid="ready"]')?.textContent).toBe('true');

    expect(container!.querySelector('[data-testid="pref"]')?.textContent).toBe('zh-Hans');
    expect(container!.querySelector('[data-testid="resolved"]')?.textContent).toBe('zh-Hans');
    expect(container!.querySelector('[data-testid="label"]')?.textContent).toBe('语言');
    expect(document.documentElement.lang).toBe('zh-Hans');
    expect(localStorage.getItem(UI_LANGUAGE_STORAGE_KEY)).toBe('zh-Hans');
    expect(apiMock).toHaveBeenCalledWith('/users/me/preferences', { method: 'PATCH', body: { uiLanguage: 'zh-Hans' } });
  });

  it('adopts account uiLanguage updates and cross-tab storage changes live', async () => {
    await mount(me('en'));
    expect(container!.querySelector('[data-testid="pref"]')?.textContent).toBe('en');

    await act(async () => {
      client!.setQueryData(meQuery().queryKey, me('zh-Hans'));
    });
    await settle();
    expect(container!.querySelector('[data-testid="pref"]')?.textContent).toBe('zh-Hans');
    expect(container!.querySelector('[data-testid="label"]')?.textContent).toBe('语言');

    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: UI_LANGUAGE_STORAGE_KEY, newValue: 'en' }));
    });
    await settle();
    expect(container!.querySelector('[data-testid="pref"]')?.textContent).toBe('en');
    expect(container!.querySelector('[data-testid="label"]')?.textContent).toBe('Language');
  });

  it('uses the cached language on offline launch, then follows an account with no explicit preference', async () => {
    localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, 'zh-Hans');
    apiMock.mockRejectedValueOnce(new Error('offline'));
    await mount();
    expect(container!.querySelector('[data-testid="resolved"]')?.textContent).toBe('zh-Hans');
    expect(container!.querySelector('[data-testid="label"]')?.textContent).toBe('语言');
    await act(async () => {
      client!.setQueryData(meQuery().queryKey, me());
    });
    await settle();
    expect(container!.querySelector('[data-testid="pref"]')?.textContent).toBe('system');
  });

  it.each(['orbitd.work', 'www.orbitd.work'])('defaults to Chinese before sign-in on %s', async (host) => {
    vi.stubGlobal('location', new URL(`https://${host}/login`));
    localStorage.removeItem('orbit_token');
    await mount();
    expect(document.documentElement.lang).toBe('zh-Hans');
    expect(localStorage.getItem(UI_LANGUAGE_STORAGE_KEY)).toBe('zh-Hans');
  });

  it.each([
    [undefined, 'zh-Hans'],
    ['en', 'en'],
    ['system', 'system'],
  ] as const)('uses the orbitd.work default unless the account specifies %s', async (choice, expected) => {
    vi.stubGlobal('location', new URL('https://orbitd.work/'));
    await mount(me(choice));
    expect(container!.querySelector('[data-testid="pref"]')?.textContent).toBe(expected);
    expect(document.documentElement.lang).toBe(expected === 'system' ? 'en' : expected);
  });

  it('formats uiLanguage values on SETTINGS_CHANGE cards', () => {
    expect(settingValueLabel('uiLanguage', 'system')).toBe('System');
    expect(settingValueLabel('uiLanguage', 'en')).toBe('English');
    expect(settingValueLabel('uiLanguage', 'zh-Hans')).toBe('简体中文');
  });
});
