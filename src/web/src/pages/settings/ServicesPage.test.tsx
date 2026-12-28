// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServiceState, ServiceView } from '../../api';
import type { SandboxUsageView } from '@orbit/shared';
import payloads from '../../test/servicePayloads.json';

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  api: vi.fn(),
  listServices: vi.fn(),
  serviceUsage: vi.fn(),
  getServiceLogs: vi.fn(),
  startService: vi.fn(),
  stopService: vi.fn(),
  restartService: vi.fn(),
  rollbackService: vi.fn(),
  deleteService: vi.fn(),
  setServiceVisibility: vi.fn(),
  putServiceSecret: vi.fn(),
  deleteServiceSecret: vi.fn(),
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../../lib/toast', () => ({ useToast: () => toast }));

const {
  api,
  listServices,
  serviceUsage,
  getServiceLogs,
  startService,
  stopService,
  restartService,
  rollbackService,
  deleteService,
  setServiceVisibility,
  putServiceSecret,
  deleteServiceSecret,
} = await import('../../api');
const { ServicesSettingsPage, serviceStateInfo } = await import('./ServicesPage');

let services: ServiceView[] = [];
let preferences = { servicesEnabled: true };
let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function open(initialSelectedId: string | null = null): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={['/settings/services']}>
        <QueryClientProvider client={client}>
          <ServicesSettingsPage initialSelectedId={initialSelectedId} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}

function setInput(el: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const fn of Object.values(toast)) fn.mockReset();
  services = structuredClone(payloads.services) as ServiceView[];
  preferences = { servicesEnabled: true };

  vi.mocked(api).mockReset().mockImplementation(async (path, opts) => {
    if (path === '/users/me' && !opts?.method) {
      return { ...payloads.meWithServices, preferences };
    }
    if (path === '/users/me/preferences' && opts?.method === 'PATCH') {
      preferences = { ...preferences, ...(opts.body as Record<string, boolean>) };
      return { ...payloads.meWithServices, preferences };
    }
    throw new Error(`Unexpected api call: ${path}`);
  });

  vi.mocked(listServices).mockReset().mockImplementation(async () => structuredClone(services));
  vi.mocked(serviceUsage).mockReset().mockImplementation(async () => structuredClone(payloads.usage) as SandboxUsageView);
  vi.mocked(getServiceLogs).mockReset().mockImplementation(async () => structuredClone(payloads.logs));
  vi.mocked(startService).mockReset().mockImplementation(async (id) => services.find((s) => s.id === id)!);
  vi.mocked(stopService).mockReset().mockImplementation(async (id) => services.find((s) => s.id === id)!);
  vi.mocked(restartService).mockReset().mockImplementation(async (id) => services.find((s) => s.id === id)!);
  vi.mocked(rollbackService).mockReset().mockImplementation(async (id) => services.find((s) => s.id === id)!);
  vi.mocked(deleteService).mockReset().mockImplementation(async (id) => {
    const found = services.find((s) => s.id === id)!;
    services = services.filter((s) => s.id !== id);
    return found;
  });
  vi.mocked(setServiceVisibility).mockReset().mockImplementation(async (id, visibility) => {
    const found = services.find((s) => s.id === id)!;
    found.visibility = visibility;
    return structuredClone(found);
  });
  vi.mocked(putServiceSecret).mockReset().mockImplementation(async (id, component, name) => {
    const found = services.find((s) => s.id === id)!;
    const existing = found.secrets.find((s) => s.component === component && s.name === name);
    if (existing) existing.set = true;
    else found.secrets.push({ component, name, set: true });
    return { id: 'sec-1', component, name, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  });
  vi.mocked(deleteServiceSecret).mockReset().mockImplementation(async (id, component, name) => {
    const found = services.find((s) => s.id === id)!;
    found.secrets = found.secrets.filter((s) => s.component !== component || s.name !== name);
    return { deleted: true };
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

describe('Settings → Apps', () => {
  it('renders beta limits, core-hour figure, daily chart, and all service states', async () => {
    await open();
    const text = container!.textContent ?? '';
    expect(text).toContain('Beta limits:');
    expect(text).toContain('14.5');
    expect(text).toContain('1 app running (0.5 cores)');
    expect(container!.querySelector('.sandbox-chart')).toBeTruthy();

    expect(text).toContain('Healthy');
    expect(text).toContain('Deploying');
    expect(text).toContain('Awaiting secrets');
    expect(text).toContain('Crash loop');
    expect(text).toContain('Stopped');
  });

  it('describes QUEUED and falls back for a state this client does not know', () => {
    expect(serviceStateInfo('QUEUED')).toEqual({ label: 'Queued', tone: 'deploying' });
    expect(serviceStateInfo('SOMETHING_NEW' as ServiceState)).toEqual({ label: 'Stopped', tone: 'stopped' });
  });

  it('shows a running app that fails its health check as Unhealthy, with since when and why', async () => {
    services = [{
      ...services[0], health: 'UNHEALTHY', unhealthySince: '2026-12-24T11:50:00.000Z', healthDetail: 'http 503',
    }];
    await open(services[0].id);
    const badges = [...document.body.querySelectorAll('.service-state-badge')];
    expect(badges.map((b) => [b.textContent, b.getAttribute('data-tone')])).toEqual([['Unhealthy', 'danger'], ['Unhealthy', 'danger']]);
    expect(container!.querySelector('.service-row-failure')?.textContent).toMatch(/^Unhealthy since .+\. http 503$/);
    expect(document.body.querySelector('.service-drawer-error')?.textContent).toMatch(/^Unhealthy since .+\. http 503$/);
  });

  it('shows an app being brought back as Unhealthy, and when a crash loop is tried again', async () => {
    const crash = services.find((s) => s.state === 'CRASH_LOOP')!;
    services = [
      { ...services[0], state: 'DEPLOYING', health: 'UNHEALTHY', healthDetail: 'The app stopped unexpectedly. Orbit is starting it again.' },
      { ...crash, failure: null, nextRetryAt: '2026-12-24T12:10:00.000Z' },
    ];
    await open();
    expect(container!.querySelector('.service-state-badge[data-service-state="DEPLOYING"]')?.textContent).toBe('Unhealthy');
    const lines = [...container!.querySelectorAll('.service-row-failure')].map((el) => el.textContent);
    expect(lines[0]).toBe('Unhealthy. The app stopped unexpectedly. Orbit is starting it again.');
    expect(lines[1]).toMatch(/^It keeps failing\. Orbit tries again at .+\.$/);
  });

  it('renders a QUEUED service and lets it be stopped from the drawer', async () => {
    services = [{ ...services[0], state: 'QUEUED' }];
    await open(services[0].id);
    const badge = container!.querySelector('.service-state-badge[data-service-state="QUEUED"]');
    expect(badge?.textContent).toBe('Queued');
    const stopBtn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Stop',
    )!;
    expect(stopBtn.disabled).toBe(false);
  });

  it('says which folders a deploy keeps, and that nothing is kept without one', async () => {
    await open('svc-healthy-1');
    const rows = [...document.body.querySelectorAll('[data-folder-name]')].map((el) => el.textContent);
    expect(rows).toEqual(['/app/uploadsuploads', '/app/cachecache · Not mounted, data still on the disk']);
    expect(document.body.textContent).toContain('A deploy replaces everything else in the app.');
    expect(document.body.textContent).not.toContain('Nothing is kept after a deploy');
  });

  it('says nothing is kept when no folder is listed, and offers no return without a previous version', async () => {
    await open('svc-stopped-5');
    expect(document.body.textContent).toContain('Nothing is kept after a deploy.');
    expect(document.body.textContent).not.toContain('Return to this version');
  });

  it('says why the last deploy failed, and returns to the previous version only after saying what it changes', async () => {
    await open('svc-healthy-1');
    expect(document.body.querySelector('.service-drawer-error')?.textContent).toMatch(
      /^The last deploy failed at .+, and the app went back to the version before it\. The app did not become healthy/,
    );
    const press = async (label: string) => {
      await act(async () => {
        [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label)!.click();
      });
      await settle();
    };
    await press('Return to this version');
    expect(document.body.textContent).toContain('Return to version 3?');
    expect(document.body.textContent).toContain('This changes the code and its environment variables.');
    expect(vi.mocked(rollbackService)).not.toHaveBeenCalled();
    await press('Return');
    expect(vi.mocked(rollbackService)).toHaveBeenCalledWith('svc-healthy-1');
  });

  it('says which component of an app has a secret, and removes that one alone', async () => {
    services = [{
      ...services[0], components: [{ name: 'web', hasUrl: true }, { name: 'worker', hasUrl: false }],
      secrets: [{ component: 'web', name: 'API_KEY', set: true }, { component: 'worker', name: 'API_KEY', set: false }],
    }];
    await open('svc-healthy-1');
    const rows = [...document.body.querySelectorAll<HTMLElement>('[data-secret-name]')];
    expect(rows.map((el) => el.querySelector('.service-secret-meta')?.textContent)).toEqual(['API_KEYSet · web', 'API_KEYMissing · worker']);
    expect(document.body.textContent).toContain('A secret added here goes to web.');
    await act(async () => {
      [...rows[1].querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Remove')!.click();
    });
    await settle();
    expect(vi.mocked(deleteServiceSecret)).toHaveBeenCalledWith('svc-healthy-1', 'worker', 'API_KEY');
  });

  it('asks before turning off servicesEnabled and saves on confirm', async () => {
    await open();
    const sw = container!.querySelector<HTMLElement>('[aria-label="Enable hosted apps"]')!;
    await act(async () => {
      sw.click();
    });
    await settle();
    expect(document.body.textContent).toContain('Turn off hosted apps?');
    expect(preferences.servicesEnabled).toBe(true);

    const confirm = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Turn off',
    )!;
    await act(async () => {
      confirm.click();
    });
    await settle();
    expect(preferences.servicesEnabled).toBe(false);
  });

  const button = (label: string) => [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label);
  const press = async (label: string) => {
    await act(async () => { button(label)!.click(); });
    await settle();
  };

  it('keeps an app public until its owner turns it off, only after they confirm', async () => {
    await open('svc-healthy-1');
    await press('Public until I turn it off');
    expect(setServiceVisibility).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('with no end date, and search engines may list it');
    await press('Make public');
    expect(vi.mocked(setServiceVisibility)).toHaveBeenCalledWith('svc-healthy-1', 'public', true);
  });

  it('offers no end date without backups, and nothing at all after an administrator’s revoke', async () => {
    services[0].backup = { state: 'OFF' };
    await open('svc-healthy-1');
    expect(button('Public until I turn it off')!.disabled).toBe(true);
    await act(async () => { root!.unmount(); });
    root = null;
    container!.remove();

    Object.assign(services[0], { visibility: 'owner', publicUntil: null, publicBlocked: true });
    await open('svc-healthy-1');
    expect(document.body.textContent).toContain('An administrator revoked this app’s public access.');
    expect(button('Public until I turn it off')).toBeUndefined();
    expect(document.body.querySelector('[aria-label="Public visibility"]')!.matches('[disabled], [data-disabled], [aria-disabled="true"]')).toBe(true);
  });

  it('opens the per-service drawer with URL, redacted logs, write-only secrets, and lifecycle controls', async () => {
    await open('svc-healthy-1');
    const drawerText = document.body.textContent ?? '';
    expect(drawerText).toContain('https://webhook-relay--owner.orbitd.app');
    expect(drawerText).toContain('token=[REDACTED]');
    expect(drawerText).toContain('API_TOKEN');
    expect(drawerText).toContain('WEBHOOK_SECRET');
    expect(drawerText).not.toContain('super-secret-value');

    // Toggle visibility
    const visSwitch = document.body.querySelector<HTMLElement>('[aria-label="Public visibility"]')!;
    await act(async () => {
      visSwitch.click();
    });
    await settle();
    expect(vi.mocked(setServiceVisibility)).toHaveBeenCalledWith('svc-healthy-1', 'owner', undefined);

    // Restart
    const restartBtn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Restart',
    )!;
    await act(async () => {
      restartBtn.click();
    });
    await settle();
    expect(vi.mocked(restartService)).toHaveBeenCalledWith('svc-healthy-1');

    // Add a write-only secret
    const nameInput = document.body.querySelector<HTMLInputElement>('input[aria-label="Secret name"]')!;
    const valInput = document.body.querySelector<HTMLInputElement>('input[aria-label="Secret value"]')!;
    await act(async () => {
      setInput(nameInput, 'STRIPE_KEY');
      setInput(valInput, 'sk_test_123');
    });
    const addBtn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Add',
    )!;
    await act(async () => {
      addBtn.click();
    });
    await settle();
    expect(vi.mocked(putServiceSecret)).toHaveBeenCalledWith('svc-healthy-1', 'web', 'STRIPE_KEY', 'sk_test_123');

    // Remove a secret
    const removeBtns = [...document.body.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent?.trim() === 'Remove',
    );
    await act(async () => {
      removeBtns[0].click();
    });
    await settle();
    expect(vi.mocked(deleteServiceSecret)).toHaveBeenCalled();

    // Delete asks first
    const deleteBtn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Delete',
    )!;
    await act(async () => {
      deleteBtn.click();
    });
    await settle();
    expect(document.body.textContent).toContain('Delete webhook-relay?');
    expect(document.body.textContent).toContain('the data in every folder it keeps');
    expect(vi.mocked(deleteService)).not.toHaveBeenCalled();

    const confirmDelete = [...document.body.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent?.trim() === 'Delete',
    ).pop()!;
    await act(async () => {
      confirmDelete.click();
    });
    await settle();
    expect(vi.mocked(deleteService)).toHaveBeenCalledWith('svc-healthy-1');
  });
});
