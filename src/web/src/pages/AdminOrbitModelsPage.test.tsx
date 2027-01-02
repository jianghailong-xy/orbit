// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrbitModelsAdminUsage } from '@orbit/shared';
import { App } from '../App';
import { resetSettingsReturn } from '../lib/settingsReturn';
import { formatMicros } from './AdminOrbitModelsPage';

vi.mock('../api', async (original) => ({ ...(await original<typeof import('../api')>()), api: vi.fn() }));
const { api } = await import('../api');
const apiMock = vi.mocked(api);

vi.mock('../components/AppShell', async () => {
  const { Outlet } = await import('react-router-dom');
  return {
    AppShell: () => <div data-testid="app-shell"><Outlet /></div>,
    DocView: ({ children }: { children: ReactNode }) => children,
    FlushView: ({ children }: { children: ReactNode }) => children,
    BareView: ({ children }: { children: ReactNode }) => children,
  };
});

let container: HTMLDivElement;
let root: Root | null = null;
let orbitModelsAvailable = true;
let usageAnswer: OrbitModelsAdminUsage | Error = { days: [] };

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem('orbit_token', 'access-token');
  resetSettingsReturn();
  orbitModelsAvailable = true;
  usageAnswer = { days: [] };
  apiMock.mockImplementation((async (path: string) => {
    if (path === '/users/me') return { id: 'u1', role: 'ADMIN', orbitModelsAvailable };
    if (path === '/admin/orbit-models/usage') {
      if (usageAnswer instanceof Error) throw usageAnswer;
      return usageAnswer;
    }
    if (path === '/admin/users') return [{ id: 'u1' }];
    if (path === '/admin/sign-in/google') {
      return { enabled: false, clientId: '', hasSecret: false, secretUnreadable: false, signupPolicy: 'EXISTING_ACCOUNTS', redirectUri: 'x' };
    }
    if (path === '/admin/email') return { on: false };
    if (path === '/admin/model-tiers') return { rows: [], onServer: [] };
    if (path === '/admin/integrations/feishu') return { allowed: false, connectedApps: 0, enabledApps: 0 };
    if (path === '/admin/integrations/dingtalk') return { allowed: false, connectedApps: 0, enabledApps: 0 };
    if (path === '/admin/integrations/github') {
      return { enabled: false, appId: '', slug: '', clientId: '', secretSaved: false, keySaved: false, secretUnreadable: false, callbackUrl: '', connectedUsers: 0, clonedWorkspaces: 0 };
    }
    if (path === '/admin/user-feedback?status=new') return { rows: [], next: null, counts: { new: 0, planned: 0, resolved: 0, declined: 0 } };
    return [];
  }) as typeof api);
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
});

afterEach(async () => {
  if (root) {
    const mounted = root;
    root = null;
    await act(async () => mounted.unmount());
    container.remove();
  }
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  apiMock.mockReset();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function visit(path: string): Promise<void> {
  window.history.replaceState(null, '', path);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
}

describe('Admin → Orbit models', () => {
  it('formats whole millionths exactly without floating point', () => {
    expect(formatMicros('0', 'USD')).toBe('$0.00');
    expect(formatMicros('150000', 'USD')).toBe('$0.15');
    expect(formatMicros('3451', 'USD')).toBe('$0.003451');
    expect(formatMicros('1234500', 'USD')).toBe('$1.2345');
    expect(formatMicros('500000', 'CNY')).toBe('¥0.50');
    expect(formatMicros('-1000', 'USD')).toBe('-$0.001');
  });

  it('shows daily charges per currency without summing across currencies, peak counts, and DeepSeek cost', async () => {
    usageAnswer = {
      days: [
        { day: '2026-12-30', requests: 12, peakRequests: 5, charges: { USD: '123456', CNY: '500000' }, deepseekCostUsd: '246912' },
        { day: '2026-12-29', requests: 3, peakRequests: 0, charges: { USD: '50000' }, deepseekCostUsd: '50000' },
      ],
    };
    await visit('/admin/orbit-models');
    expect(container.querySelector('a[href="/admin/orbit-models"]')).not.toBeNull();
    const rows = [...container.querySelectorAll('tbody tr[data-day]')];
    expect(rows).toHaveLength(2);
    expect([...rows[0].querySelectorAll('td')].map((td) => td.textContent)).toEqual([
      '2026-12-30',
      '12 (5 peak)',
      '¥0.50 · $0.123456',
      '$0.246912',
    ]);
    expect([...rows[1].querySelectorAll('td')].map((td) => td.textContent)).toEqual([
      '2026-12-29',
      '3',
      '$0.05',
      '$0.05',
    ]);
  });

  it('shows empty and error states', async () => {
    await visit('/admin/orbit-models');
    expect(container.textContent).toContain('No settled Orbit models requests yet.');

    await act(async () => root!.unmount());
    root = null;
    container.remove();
    usageAnswer = new Error('boom');
    await visit('/admin/orbit-models');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('boom');
  });

  it('hides the nav item and answers not found when orbitModelsAvailable is false', async () => {
    orbitModelsAvailable = false;
    await visit('/admin/orbit-models');
    expect(container.querySelector('a[href="/admin/orbit-models"]')).toBeNull();
    expect(container.querySelector('table[aria-label="Orbit models"]')).toBeNull();
  });
});
