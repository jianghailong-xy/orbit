// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminPublicServiceRouteView, ServiceAdminSettings } from '@orbit/shared';
import payloads from '../test/servicePayloads.json';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
  listAdminServiceRoutes: vi.fn(),
  revokeAdminServiceRoute: vi.fn(),
  allowAdminServiceRoute: vi.fn(),
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));
const { allowAdminServiceRoute, api, listAdminServiceRoutes, revokeAdminServiceRoute } = await import('../api');
const { AdminServicesPage, LARGEST_SERVICE_CPU_LABEL, LARGEST_SERVICE_DISK_LABEL, MAX_SERVICES_PER_ACCOUNT_LABEL } = await import('./AdminServicesPage');

let settings: ServiceAdminSettings;
let puts: unknown[];
let routes: AdminPublicServiceRouteView[];
let revokes: string[];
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
      <MemoryRouter initialEntries={['/admin/services']}>
        <QueryClientProvider client={client}>
          <AdminServicesPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const fn of Object.values(toast)) fn.mockReset();
  settings = structuredClone(payloads.adminSettings);
  puts = [];
  routes = structuredClone(payloads.adminRoutes.routes);
  revokes = [];

  vi.mocked(listAdminServiceRoutes).mockReset().mockImplementation(async () => ({ routes: structuredClone(routes) }));
  vi.mocked(revokeAdminServiceRoute).mockReset().mockImplementation(async (id: string) => {
    revokes.push(id);
    routes = routes.map((r) => (r.id === id ? { ...r, publicUntil: null, untilTurnedOff: false, blockedAt: '2026-12-28T00:00:00.000Z' } : r));
    return { id, revoked: true as const };
  });
  vi.mocked(allowAdminServiceRoute).mockReset().mockImplementation(async (id: string) => {
    routes = routes.filter((r) => r.id !== id);
    return { id, allowed: true as const };
  });
  vi.mocked(api).mockReset().mockImplementation(async (path, opts) => {
    if (path === '/admin/services' && !opts?.method) return structuredClone(settings);
    if (path === '/admin/services' && opts?.method === 'PUT') {
      puts.push(opts.body);
      settings = { ...settings, ...(opts.body as Partial<ServiceAdminSettings>) };
      return structuredClone(settings);
    }
    throw new Error(`Unexpected api call: ${path}`);
  });
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('Admin → Apps', () => {
  it('shows Largest app CPU, Largest app disk, Max apps per account, and saves changes', async () => {
    await open();
    expect(container!.textContent).toContain(LARGEST_SERVICE_CPU_LABEL);
    expect(container!.textContent).toContain(LARGEST_SERVICE_DISK_LABEL);
    expect(container!.textContent).toContain(MAX_SERVICES_PER_ACCOUNT_LABEL);

    const inputs = container!.querySelectorAll<HTMLInputElement>('[role="spinbutton"]');
    expect(Number(inputs[0].value)).toBe(2);
    expect(Number(inputs[1].value)).toBe(32);
    expect(Number(inputs[2].value)).toBe(3);

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(inputs[0], '4');
      inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(inputs[1], '64');
      inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(inputs[2], '5');
      inputs[2].dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();

    const saveBtn = [...container!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Save')!;
    await act(async () => {
      saveBtn.click();
    });
    await settle();

    expect(puts).toEqual([{ largestCpu: 4, largestDiskGiB: 64, maxServicesPerAccount: 5 }]);
  });

  it('lists public apps with their abuse reports, revokes one, and allows it again', async () => {
    Object.assign(routes[0], {
      publicUntil: null, untilTurnedOff: true, reportCount: 1,
      latestReports: [{ at: '2026-12-27T00:00:00.000Z', reason: 'phishing', details: 'asks for a password' }],
    });
    await open();
    expect(container!.textContent).toContain('Its owner turns it off');
    expect(container!.textContent).toContain('phishing (asks for a password)');
    expect(container!.textContent).toContain('webhook-relay--owner.orbitd.app');
    expect(container!.textContent).toContain('webhook-relay');
    expect(container!.textContent).toContain('owner@orbitd.io');
    // The table scrolls in its own focusable box, so a narrow screen does not scroll the page sideways.
    expect(container!.querySelector('.admin-previews-scroll[tabindex="0"] > table')).not.toBeNull();

    const revokeBtn = [...container!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Revoke')!;
    await act(async () => {
      revokeBtn.click();
    });
    await settle();

    expect(revokes).toEqual(['route-svc-1']);
    expect(container!.textContent).toContain('Revoked ');
    const allowBtn = [...container!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Allow again')!;
    await act(async () => {
      allowBtn.click();
    });
    await settle();
    expect(allowAdminServiceRoute).toHaveBeenCalledWith('route-svc-1');
    expect(container!.textContent).toContain('No active public routes.');
  });
});
