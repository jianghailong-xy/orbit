// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WorkspaceConsole } from './WorkspaceConsole';

const workspaceId = 'workspace1';
const machines = ['Build Box', 'Cloud Host', 'Lab Mac'].map((name, index) => {
  const model = ['primary', 'cloud', 'manual'][index];
  const runnerId = 'runner' + index;
  const runner = {
    id: runnerId, name, online: true, maxConcurrent: 4,
    engines: [{ engine: 'codex', installed: true, auth: 'yes', accounts: [
      { id: 'default', auth: 'yes' }, { id: model, name: name + ' login', auth: 'yes' },
    ] }, { engine: 'claude', installed: true, auth: 'yes' }],
    modelCatalog: { codex: [{ value: model, label: name + ' model' }, { value: 'review', label: 'Review model' }] },
    runtimeDefaultModels: { codex: model },
  };
  return { id: 'attachment' + index, runnerId, runner, cloneState: 'READY', schedulingMode: index === 2 ? 'MANUAL' : 'AUTO' };
});

let root: Root;
let client: QueryClient;
let attached: typeof machines;
let writes: { path: string; body: Record<string, string> }[];
let recommendedId: string | null;
let refusalMessage: string | null;

async function visit() {
  await act(async () => root.render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/workspaces/' + workspaceId + '/new']}><WorkspaceConsole /></MemoryRouter>
  </QueryClientProvider>));
  await until(() => expect(document.querySelector('textarea')).toBeTruthy());
}
const until = async (check: () => void) => {
  await vi.waitFor(async () => {
    await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
    check();
  }, { timeout: 5000 });
};
const modelChip = () => document.querySelector<HTMLButtonElement>('.composer-model-chip')!;
const picker = () => document.querySelector<HTMLButtonElement>('.composer-machine-pill [role="combobox"]')!;
async function click(element: Element) {
  await act(async () => (element as HTMLElement).click());
}
async function machineChoices() {
  await act(async () => picker().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  await until(() => expect(document.querySelector('[role="option"]')).toBeTruthy());
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')];
}
async function send() {
  const box = document.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Check the build guide');
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const button = document.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!;
  expect(button.disabled).toBe(false);
  await click(button);
  await until(() => expect(writes.some(w => w.path === '/sessions')).toBe(true));
  return writes.find(w => w.path === '/sessions')!.body;
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  attached = machines;
  recommendedId = machines[1].id;
  refusalMessage = null;
  writes = [];
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('EventSource', class { addEventListener() {} close() {} });
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(url, 'http://localhost').pathname.replace(/^\/api/, '');
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (init?.method === 'POST') writes.push({ path, body });
    const workspace = { id: workspaceId, name: 'Orbit Docs', source: 'GITHUB', lastProvider: 'codex',
      runnerId: attached[0]?.runnerId ?? null, recommendedMachineId: recommendedId, machines: attached };
    if (path.endsWith('/resolve-machine')) {
      if (refusalMessage) return Response.json({ message: refusalMessage, machines: [] }, { status: 409 });
      const machine = (body.model === 'review' || body.provider === 'claude' ? machines[0] : attached.find(m => m.id === recommendedId)) ?? attached[0];
      return Response.json({ machineId: machine.id, runnerId: machine.runnerId, machines: attached.map(m => ({
        machineId: m.id, reason: m === machines[0] ? 'Waiting for the checkout to clone' : 'Ready to start',
      })) });
    }
    if (path === '/sessions' && init?.method === 'POST') return Response.json({ id: 'session1', assignedRunnerId: machines[0].runnerId });
    if (path === '/sessions/session1') return Response.json({ id: 'session1', assignedRunnerId: machines[0].runnerId,
      workspace, provider: 'codex', status: 'AWAITING_INPUT', createdAt: '2026-12-11T10:00:00Z' });
    if (path.endsWith('/events/page')) return Response.json({ events: [], hasMore: false });
    if (path.endsWith('/created-tasks')) return Response.json({ items: [] });
    if (path === '/tasks/evidence-decisions/pending') return Response.json({ pending: [], waitingOnYou: [] });
    if (path === '/workspaces') return Response.json([workspace]);
    if (path === '/runners') return Response.json(machines.map(m => m.runner));
    if (path === '/users/me') return Response.json({ id: 'owner1', preferences: {} });
    return Response.json([]);
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
  delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
});

it('reads the recommended catalog, previews a model change and lets the server assign an Auto submit', async () => {
  await visit();
  await until(() => expect(modelChip().textContent).toContain('Cloud Host model'));
  expect(picker().textContent).toContain('Cloud Host');
  expect(picker().getAttribute('aria-label')).toBe('Runs on Cloud Host, picked automatically');
  await click(modelChip());
  const review = [...document.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.includes('Review model'));
  await click(review!);
  await until(() => expect(picker().textContent).toContain('Build Box'));
  expect(picker().getAttribute('aria-label')).toBe('Runs on Build Box, picked automatically');
  expect(writes).toContainEqual({ path: '/workspaces/workspace1/resolve-machine', body: { engine: 'codex', provider: 'codex', model: 'review' } });
  const body = await send();
  expect(body).toMatchObject({ workspaceId, model: 'review' });
  expect(body).not.toHaveProperty('assignedRunnerId');
});

it('lists availability, switches the catalog and accounts to a manual-only machine and sends its runner ID', async () => {
  await visit();
  const choices = await machineChoices();
  expect(choices.map(el => el.textContent).join(' ')).toContain('Waiting for the checkout to clone');
  const manual = choices.find(el => el.textContent?.includes('Manual only'))!;
  expect(manual.textContent).toContain('Lab Mac');
  await click(manual);
  await until(() => expect(modelChip().textContent).toContain('Lab Mac model'));
  expect(picker().textContent).toBe('Lab Mac');
  expect(picker().getAttribute('aria-label')).toBe('Runs on Lab Mac, pinned');
  await click(modelChip());
  const provider = [...document.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.startsWith('Provider'));
  await click(provider!);
  await until(() => expect(document.querySelector('[role="menu"][data-nested]')?.textContent).toContain('Lab Mac login'));
  await click([...document.querySelectorAll('[role="menu"][data-nested] [role="menuitem"]')].find(el => el.textContent?.includes('Lab Mac login'))!);
  expect(await send()).toMatchObject({ workspaceId, assignedRunnerId: machines[2].runnerId, codexAccount: 'manual' });
});

it('falls back to the primary catalog and hides the machine pill with one attachment', async () => {
  attached = [machines[0]];
  recommendedId = null;
  await visit();
  await until(() => expect(modelChip().textContent).toContain('Build Box model'));
  expect(picker()).toBeNull();
  expect(await send()).not.toHaveProperty('assignedRunnerId');
});

it('previews a provider change and clears an explicit pin when the owner returns to Auto', async () => {
  await visit();
  const manual = (await machineChoices()).find(row => row.textContent?.includes('Manual only'))!;
  await click(manual);
  const auto = (await machineChoices()).find(row => row.textContent?.includes('Pick for me'))!;
  expect(auto.textContent).toContain('Now: Cloud Host · first ready machine in priority order');
  await click(auto);
  await click(document.querySelector('.np-card:not([disabled])')!);
  const claude = [...document.querySelectorAll('.np-list .np-row')].find(row => row.textContent?.startsWith('Claude Code'));
  await click(claude!);
  await until(() => expect(picker().textContent).toContain('Build Box'));
  expect(picker().getAttribute('aria-label')).toBe('Runs on Build Box, picked automatically');
  expect(writes).toContainEqual({ path: '/workspaces/workspace1/resolve-machine', body: { engine: 'claude', provider: 'claude' } });
  const body = await send();
  expect(body).toMatchObject({ engine: 'claude', provider: 'claude' });
  expect(body).not.toHaveProperty('assignedRunnerId');
});

it('warns with No machine ready when placement is refused, and carries the reason in the menu', async () => {
  refusalMessage = 'No listed machine can take this model yet';
  await visit();
  await until(() => expect(picker().textContent).toContain('No machine ready'));
  const pill = picker().closest('.composer-machine-pill')!;
  expect(picker().getAttribute('aria-label')).toBe('No machine ready. Choose a machine');
  expect(pill.classList.contains('is-warning')).toBe(true);
  expect(pill.getAttribute('data-placement')).toBe('refused');
  expect(pill.getAttribute('title')).toBe(refusalMessage);
  const choices = await machineChoices();
  const auto = choices.find(row => row.textContent?.includes('Pick for me'))!;
  expect(auto.textContent).toContain(refusalMessage);
  const manual = choices.find(row => row.textContent?.includes('Lab Mac'))!;
  await click(manual);
  await until(() => expect(picker().textContent).toContain('Lab Mac'));
  expect(picker().getAttribute('aria-label')).toBe('Runs on Lab Mac, pinned');
});

it('keeps a detached GitHub workspace readable and offers attachment recovery with Send disabled', async () => {
  attached = [];
  recommendedId = null;
  await visit();
  expect(document.querySelector('textarea')!.disabled).toBe(true);
  const button = [...document.querySelectorAll('button')].find(el => el.textContent === 'Send')!;
  expect(button.disabled).toBe(true);
  await click(button);
  expect(document.querySelector('.wm-recover a')?.getAttribute('href')).toBe('/settings/workspaces/workspace1?addMachine=1');
  expect(writes).toEqual([]);
});
