// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminPublicPreviewView, SandboxAdminSettings } from '@orbit/shared';
import payloads from '../test/sandboxAdminPayloads.json';
import previewPayloads from '../test/sandboxPreviewPayloads.json';

/**
 * Admin → Sandboxes (docs/sandbox-design.md §5) over the answers of a real apiserver:
 * `src/test/sandboxAdminPayloads.json` is what sandbox-control.pg.spec.ts case 13 wrote from the server's own
 * replies, and that spec holds the file to the server on every run. "Largest sandbox (CPU cores)" shows 16 until an
 * administrator changes it, says the memory that comes with the number in the field, and is saved with one
 * PUT /admin/sandboxes: a number of cores, or null from an empty field for no limit.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
  listAdminPublicPreviews: vi.fn(),
  revokeAdminPreview: vi.fn(),
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));
const { api, ApiError, listAdminPublicPreviews, revokeAdminPreview } = await import('../api');
const { AdminSandboxesPage, LARGEST_SANDBOX_LABEL, largestSandboxText } = await import('./AdminSandboxesPage');

type Refusal = { status: number; body: { message: string } };

/** What the stand-in server answers a GET with, and each PUT in turn. */
let read: SandboxAdminSettings | Refusal;
let answers: Array<SandboxAdminSettings | Refusal>;
let puts: unknown[];
let publicRoutes: AdminPublicPreviewView[];
let revokes: string[];
let container: HTMLDivElement | null = null;
let root: Root | null = null;

const answer = (reply: SandboxAdminSettings | Refusal): SandboxAdminSettings => {
  if ('status' in reply) throw new ApiError(reply.body.message, reply.status, undefined, reply.body);
  return reply;
};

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
      <MemoryRouter initialEntries={['/admin/sandboxes']}>
        <QueryClientProvider client={client}>
          <AdminSandboxesPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}

const field = () => container!.querySelector<HTMLInputElement>('[role="spinbutton"]')!;
const saveButton = () => [...container!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Save')!;
const hint = () => container!.querySelector('.settings-row-description')?.textContent;

async function type(value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}

async function save(): Promise<void> {
  await act(async () => {
    saveButton().click();
  });
  await settle();
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const fn of Object.values(toast)) fn.mockReset();
  read = payloads.settings;
  answers = [];
  puts = [];
  publicRoutes = [];
  revokes = [];
  vi.mocked(listAdminPublicPreviews).mockReset().mockImplementation(async () => ({ previews: publicRoutes }));
  vi.mocked(revokeAdminPreview).mockReset().mockImplementation(async (id: string) => {
    revokes.push(id);
    publicRoutes = publicRoutes.filter((r) => r.id !== id);
    return previewPayloads.revokeReply;
  });
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (path: string, options: { method?: string; body?: unknown } = {}) => {
    const method = options.method ?? 'GET';
    if (path === '/admin/sandboxes/previews' && method === 'GET') {
      return { previews: publicRoutes };
    }
    if (path.startsWith('/admin/sandboxes/previews/') && path.endsWith('/revoke') && method === 'POST') {
      const id = path.slice('/admin/sandboxes/previews/'.length, -'/revoke'.length);
      revokes.push(id);
      publicRoutes = publicRoutes.filter((r) => r.id !== id);
      return previewPayloads.revokeReply;
    }
    if (path !== '/admin/sandboxes') throw new Error(`the stand-in server has no ${method} ${path}`);
    if (method !== 'PUT') return answer(read);
    puts.push(structuredClone(options.body));
    return answer(answers.shift()!);
  });
});

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  container?.remove();
  container = null;
});

describe('Admin → Sandboxes', () => {
  it('shows the largest sandbox, 16 cores, with the memory that follows, and nothing to save yet', async () => {
    await open();
    expect(container!.querySelector('.settings-header-title')?.textContent).toBe('Sandboxes');
    const label = container!.querySelector<HTMLLabelElement>('.settings-row-title label')!;
    expect(label.textContent).toBe(LARGEST_SANDBOX_LABEL);
    expect(label.htmlFor).toBe(field().id);
    expect(field().value).toBe('16');
    expect(hint()).toBe(
      'The most CPU one sandbox may ask for, in steps of 0.5. Memory follows CPU at 4 GiB per core, and disk at 10 GiB per core, '
      + 'so a sandbox of 16 cores has 64 GiB of memory and a 160 GiB disk. Leave it empty for no limit.',
    );
    expect(saveButton().disabled).toBe(true);
  });

  it('lowers it with one PUT of the cores, and says the new memory as the number is typed', async () => {
    answers = [payloads.lowered];
    await open();
    await type('4');
    expect(hint()).toContain('a sandbox of 4 cores has 16 GiB of memory and a 40 GiB disk');
    expect(saveButton().disabled).toBe(false);
    await save();
    expect(puts).toEqual([{ largestCpu: 4 }]);
    expect(field().value).toBe('4');
    expect(saveButton().disabled).toBe(true);
    expect(toast.success).toHaveBeenCalledWith('Largest sandbox set to 4 cores');
  });

  it('an empty field is no limit: null is sent, and the page says the cluster is the only bound', async () => {
    answers = [payloads.cleared];
    await open();
    await type('');
    expect(hint()).toBe(
      "No limit: a sandbox may ask for as much CPU as the cluster's quota has room for. Memory follows CPU at 4 GiB per core, and disk at 10 GiB per core.",
    );
    await save();
    expect(puts).toEqual([{ largestCpu: null }]);
    expect(field().value).toBe('');
    expect(field().placeholder).toBe('No limit');
    expect(saveButton().disabled).toBe(true);
    expect(toast.success).toHaveBeenCalledWith('No limit on a sandbox’s size');
  });

  it('opens on a server with no limit, and sets one', async () => {
    read = payloads.cleared;
    answers = [payloads.settings];
    await open();
    expect(field().value).toBe('');
    await type('16');
    await save();
    expect(puts).toEqual([{ largestCpu: 16 }]);
    expect(toast.success).toHaveBeenCalledWith('Largest sandbox set to 16 cores');
  });

  it("says the server's refusal of a number that is not in steps of 0.5, and keeps what was typed", async () => {
    answers = [payloads.invalid];
    await open();
    await type('2.25');
    await save();
    expect(puts).toEqual([{ largestCpu: 2.25 }]);
    expect(toast.error).toHaveBeenCalledWith("Couldn't change the setting", payloads.invalid.body.message);
    expect(field().value).toBe('2.25');
    expect(saveButton().disabled).toBe(false);
  });

  it('says why when the settings cannot be read', async () => {
    read = payloads.forbidden;
    await open();
    expect(container!.querySelector('[role="alert"]')?.textContent).toBe('Couldn’t load the sandbox settings: admin only');
    expect(container!.querySelector('[role="spinbutton"]')).toBeNull();
  });

  it('words the limit for half a core, one core and another ratio', () => {
    expect(largestSandboxText(0.5, 4, 10)).toContain('a sandbox of 0.5 cores has 2 GiB of memory and a 5 GiB disk');
    expect(largestSandboxText(1, 4, 10)).toContain('a sandbox of 1 core has 4 GiB of memory and a 10 GiB disk');
    expect(largestSandboxText(8, 2, 5)).toContain('Memory follows CPU at 2 GiB per core, and disk at 5 GiB per core, so a sandbox of 8 cores has 16 GiB of memory and a 40 GiB disk');
    expect(largestSandboxText(0.5, 4, 5)).toContain('a 3 GiB disk');
  });

  it('toggles Public previews and revokes active public routes from real apiserver payloads', async () => {
    publicRoutes = previewPayloads.adminPreviews.previews as unknown as AdminPublicPreviewView[];
    answers = [previewPayloads.adminSettings];
    await open();

    const toggle = container!.querySelector<HTMLElement>('[role="switch"][aria-label="Public previews"]')!;
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await act(async () => toggle.click());
    await settle();
    expect(saveButton().disabled).toBe(false);
    await save();
    expect(puts).toEqual([{ publicPreviews: true }]);
    expect(toast.success).toHaveBeenCalledWith('Public previews turned on');

    const tableRows = [...container!.querySelectorAll('.admin-previews-table tbody tr')];
    expect(tableRows).toHaveLength(1);
    expect(tableRows[0].textContent).toContain(publicRoutes[0].host);
    expect(tableRows[0].textContent).toContain(publicRoutes[0].ownerEmail);

    const routeId = publicRoutes[0].id;
    const revokeBtn = tableRows[0].querySelector<HTMLButtonElement>('button')!;
    expect(revokeBtn.textContent).toBe('Revoke');
    await act(async () => revokeBtn.click());
    await settle();
    expect(revokes).toEqual([routeId]);
    expect(toast.success).toHaveBeenCalledWith('Public preview revoked');
    expect(container!.textContent).toContain('No active public routes.');
  });
});
