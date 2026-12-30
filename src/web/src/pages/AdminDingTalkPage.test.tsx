// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DingTalkAdminSettings } from '@orbit/shared';

/**
 * Admin → Integrations → DingTalk bots: the one switch, "Allow accounts to connect DingTalk bots", off by default and saved the
 * moment it is switched with PUT /admin/integrations/dingtalk, beside how many apps accounts have connected.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));
const { api } = await import('../api');
const { ALLOW_DINGTALK_LABEL, AdminDingTalkPage } = await import('./AdminDingTalkPage');

let settings: DingTalkAdminSettings;
let puts: unknown[];
let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function open(): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={['/admin/integrations/dingtalk']}>
        <QueryClientProvider client={client}>
          <AdminDingTalkPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const fn of Object.values(toast)) fn.mockReset();
  settings = { allowed: false, connectedApps: 2, enabledApps: 1 };
  puts = [];
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (path: string, options: { method?: string; body?: unknown } = {}) => {
    const method = options.method ?? 'GET';
    if (path !== '/admin/integrations/dingtalk') throw new Error(`the stand-in server has no ${method} ${path}`);
    if (method === 'PUT') {
      puts.push(structuredClone(options.body));
      settings = { ...settings, allowed: (options.body as { allowed: boolean }).allowed };
    }
    return settings;
  });
});

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  container?.remove();
  container = null;
});

describe('Admin → Integrations → DingTalk bots', () => {
  it('shows the switch, off, with how many apps accounts connected, and switches it on with one PUT', async () => {
    await open();
    expect(container!.querySelector('.settings-header-title')?.textContent).toBe('DingTalk bots');
    const card = container!.querySelector('.settings-card')!;
    expect(card.textContent).toContain(ALLOW_DINGTALK_LABEL);
    expect(card.textContent).toContain('2 apps connected, 1 of them switched on.');
    const control = card.querySelector<HTMLElement>('[role="switch"]');
    expect(control?.getAttribute('aria-checked')).toBe('false');
    expect(control?.getAttribute('aria-labelledby')).toBe(
      [...card.querySelectorAll<HTMLElement>('[id]')].find((e) => e.textContent === ALLOW_DINGTALK_LABEL)?.id,
    );

    await act(async () => {
      control!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(puts).toEqual([{ allowed: true }]);
    expect(card.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');
    expect(toast.success).toHaveBeenCalledWith('DingTalk bots allowed');
  });
});
