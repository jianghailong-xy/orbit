// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelTiersResponse, ModelTierTableRow } from '@orbit/shared';

/**
 * Admin → Model tiers (docs/mocks/model-tier-table/admin.html, parts 1-2): GET /admin/model-tiers drawn as the Models
 * table — each size's effort or —, the IDs as chips, Measured, Added by — and On this server now. Rows are dragged
 * into order (PUT /admin/model-tiers/order), added with + Add model (POST), edited and deleted from their ⋯ (PATCH,
 * DELETE), and an offered id with no row of its own is added with Add as model, the dialog holding that id.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));
const { api } = await import('../api');
const { AdminModelTiersPage } = await import('./AdminModelTiersPage');

const row = (over: Partial<ModelTierTableRow> & Pick<ModelTierTableRow, 'id' | 'name' | 'ids' | 'tiers'>): ModelTierTableRow => ({
  position: 0,
  measuredOn: null,
  addedBy: 'initial',
  addedById: null,
  sourceUrl: null,
  updatedAt: '2026-12-01T00:00:00.000Z',
  autoLocked: false,
  lock: null,
  baseTiers: null,
  adjustedBy: null,
  adjustment: null,
  canUndo: false,
  benchedAt: null,
  evidenceSince: null,
  trial: null,
  standing: null,
  ...over,
});

const ASTRA = '01a23a7c-ff00-7000-8000-000000000005';
let table: ModelTiersResponse;
let requests: Array<{ path: string; method: string; body?: unknown }>;
let refuseOrder: string | null;
let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function click(element: Element | null | undefined, what: string): Promise<void> {
  expect(element, `${what} is on screen`).toBeTruthy();
  await act(async () => {
    element!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
}

async function open(): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={['/admin/model-tiers']}>
        <QueryClientProvider client={client}>
          <AdminModelTiersPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}

const button = (within: ParentNode | null | undefined, label: string) =>
  [...(within?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((b) => b.textContent?.trim() === label);
// A model's own row, not the lines under it; a size cell is read by its effort, its standing being the adaptive
// tiers' (AdminModelTiersAdaptive.test.tsx).
const tableRows = (label: string) =>
  [...container!.querySelectorAll<HTMLTableRowElement>(`table[aria-label="${label}"] tbody tr:not(.model-tiers-sub)`)].map((tr) =>
    [...tr.querySelectorAll('td')].map((td) => (td.querySelector('.model-tiers-effort') ?? td).textContent?.trim() ?? ''),
  );
const headers = (label: string) =>
  [...container!.querySelectorAll(`table[aria-label="${label}"] thead th`)].map((th) => th.textContent?.trim() ?? '');
const modelOrder = () => tableRows('Models').map((cells) => cells[1]);
const modelRow = (name: string) =>
  [...container!.querySelectorAll<HTMLTableRowElement>('table[aria-label="Models"] tbody tr')].find(
    (tr) => tr.querySelector('.model-tiers-name')?.textContent === name,
  );
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
const confirmDialog = () => document.body.querySelector<HTMLElement>('.orbit-confirm[data-open]');
const menuItems = () => [...document.body.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')];
const writes = () => requests.filter((r) => r.method !== 'GET');

async function fromMenu(name: string, label: string): Promise<void> {
  await click(modelRow(name)?.querySelector(`button[aria-label="More for ${name}"]`), `${name}'s ⋯`);
  await click(menuItems().find((item) => item.textContent?.trim() === label), `${label} in ${name}'s ⋯`);
}

async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** Types an id into the IDs field and presses Enter, which makes it a chip. */
async function addId(id: string): Promise<void> {
  const input = dialog()!.querySelector<HTMLInputElement>('#model-tier-ids')!;
  await type(input, id);
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  await settle();
}

const idChips = () => [...dialog()!.querySelectorAll('.orbit-multi-chip-label')].map((chip) => chip.textContent);
const sizeBox = (size: string) => dialog()!.querySelector<HTMLElement>(`.model-tiers-size[data-size="${size}"]`)!;
const ticked = () =>
  ['S', 'M', 'L', 'XL'].filter((size) => sizeBox(size).querySelector('[role="checkbox"]')?.getAttribute('aria-checked') === 'true');
const effortOf = (size: string) => sizeBox(size).querySelector('.orbit-select-trigger')?.textContent?.trim();

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  for (const fn of Object.values(toast)) fn.mockReset();
  requests = [];
  refuseOrder = null;
  table = {
    rows: [
      row({ id: 'r1', position: 1, name: 'Claude Sonnet 5.5', ids: ['claude-sonnet-5-5'], tiers: { S: 'low', M: 'medium' } }),
      row({ id: 'r2', position: 2, name: 'Claude Fable 5.2', ids: ['claude-fable-5-2'], tiers: { L: 'high', XL: 'max' }, measuredOn: '2026-11-21' }),
      row({ id: 'r3', position: 3, name: 'Kimi K3', ids: ['kimi-k3', 'kimi-code/k3'], tiers: { S: 'low', M: 'high', L: 'high', XL: 'max' } }),
      row({ id: 'r4', position: 4, name: 'GPT-5.6 Sol', ids: ['gpt-5.6-sol'], tiers: { S: 'low', M: 'medium' }, addedBy: 'admin', addedById: 'U1' }),
      // A UUIDv7 made on Dec 3, as the server's are: when a row was added is read from its id, as updatedAt moves on
      // every reorder.
      row({
        id: ASTRA, position: 5, name: 'GPT-6.2 Astra', ids: ['gpt-6.2-astra'], tiers: { L: 'high', XL: 'max' },
        addedBy: 'schedule', sourceUrl: 'https://openai.com/index/gpt-6-2', updatedAt: '2026-12-05T08:00:00.000Z',
      }),
    ],
    onServer: [
      { model: 'deepseek-flash', offeredBy: [{ slug: 'deepseek', label: 'DeepSeek Harness' }], row: { id: 'r9', name: 'DeepSeek V4.1 Flash' }, inherited: false },
      { model: 'gemini-4-hydrogen', offeredBy: [{ slug: 'antigravity', label: 'Antigravity' }, { slug: 'gemini', label: 'gemini' }], row: null, inherited: false },
      { model: 'gpt-6.2-sol', offeredBy: [{ slug: 'codex', label: 'Codex' }, { slug: 'pool', label: 'codex-pool' }], row: { id: 'r4', name: 'GPT-5.6 Sol' }, inherited: true },
    ],
    adaptive: { enabled: true, tierTrials: true, exploration: true, lastEvaluatedAt: null, ruleVersion: null, eligibleFirstRuns: null, exploredFromRunsADay: 2 },
  };
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (path: string, options: { method?: string; body?: unknown } = {}) => {
    const method = options.method ?? 'GET';
    requests.push({ path, method, body: options.body });
    if (path === '/admin/model-tiers' && method === 'GET') return structuredClone(table);
    if (path === '/admin/users') return [{ id: 'U1', name: 'Ada', email: 'ada@example.test' }];
    if (path === '/users/me') return { id: 'U1', name: 'Ada', email: 'ada@example.test' };
    if (path === '/admin/model-tiers' && method === 'POST') {
      const added = row({ id: 'r6', position: 6, addedBy: 'admin', addedById: 'U1', ...(options.body as Pick<ModelTierTableRow, 'name' | 'ids' | 'tiers'>) });
      table.rows.push(added);
      return added;
    }
    if (path === '/admin/model-tiers/order' && method === 'PUT') {
      if (refuseOrder) throw new Error(refuseOrder);
      const ids = (options.body as { ids: string[] }).ids;
      table.rows = ids.map((id, index) => ({ ...table.rows.find((r) => r.id === id)!, position: index + 1 }));
      return structuredClone(table.rows);
    }
    const one = /^\/admin\/model-tiers\/(r\d)$/.exec(path);
    if (one && method === 'PATCH') {
      const at = table.rows.findIndex((r) => r.id === one[1]);
      table.rows[at] = { ...table.rows[at], ...(options.body as object) };
      return table.rows[at];
    }
    if (one && method === 'DELETE') {
      table.rows = table.rows.filter((r) => r.id !== one[1]);
      return { ok: true };
    }
    throw new Error(`the stand-in server has no ${method} ${path}`);
  });
});

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe('Admin → Model tiers', { timeout: 60_000 }, () => {
  it('lists the models in order: each size’s effort or —, the IDs, Measured and who added it', async () => {
    await open();
    expect(container!.querySelector('.settings-header-title')?.textContent).toBe('Model tiers');
    expect(container!.querySelector('.settings-header-description')?.textContent).toBe(
      'Which model routing picks for each task size. Within a size, models higher in the list go first. A person’s own tiers in Providers come before this table.',
    );
    expect(headers('Models')).toEqual(['', 'Model', 'S', 'M', 'L', 'XL', 'IDs', 'Measured', 'Added by', '']);
    expect(tableRows('Models').map((cells) => cells.slice(1, 9))).toEqual([
      ['Claude Sonnet 5.5', 'low', 'medium', '—', '—', 'claude-sonnet-5-5', '—', 'Initial table'],
      ['Claude Fable 5.2', '—', '—', 'high', 'max', 'claude-fable-5-2', 'Nov 21', 'Initial table'],
      ['Kimi K3', 'low', 'high', 'high', 'max', 'kimi-k3kimi-code/k3', '—', 'Initial table'],
      ['GPT-5.6 Sol', 'low', 'medium', '—', '—', 'gpt-5.6-sol', 'Not measured', 'Ada'],
      ['GPT-6.2 Astra', '—', '—', 'high', 'max', 'gpt-6.2-astra', 'Not measured', 'Daily checkDec 3 · openai.com/…'],
    ]);
    // Each id is its own chip; the daily check's row links to where it read of the model, and is tinted as new.
    expect([...modelRow('Kimi K3')!.querySelectorAll('.model-tiers-chip')].map((chip) => chip.textContent)).toEqual(['kimi-k3', 'kimi-code/k3']);
    expect(modelRow('GPT-6.2 Astra')!.querySelector('a')?.getAttribute('href')).toBe('https://openai.com/index/gpt-6-2');
    expect(modelRow('GPT-6.2 Astra')!.closest('tbody')!.className).toContain('model-tiers-row--new');
    expect(modelRow('Kimi K3')!.querySelector('button[aria-label="Reorder Kimi K3"]')).toBeTruthy();
  });

  it('On this server now lists each offered id, who offers it and the row it uses, with Add as model where it has none of its own', async () => {
    await open();
    expect(headers('On this server now')).toEqual(['ID', 'Offered by', 'Uses', '']);
    expect(tableRows('On this server now')).toEqual([
      ['gpt-6.2-sol', 'Codex, codex-pool', 'Inherits GPT-5.6 Sol · Not measured', 'Add as model'],
      ['gemini-4-hydrogen', 'Antigravity, gemini', 'No tier', 'Add as model'],
      ['deepseek-flash', 'DeepSeek Harness', 'DeepSeek V4.1 Flash', ''],
    ]);
  });

  it('+ Add model opens an empty dialog; Save posts the name, IDs, ticked sizes and Measured', async () => {
    await open();
    await click(button(container, 'Add model'), '+ Add model');
    expect(dialog()?.querySelector('.orbit-overlay-title')?.textContent).toBe('Add model');
    expect(ticked()).toEqual([]);
    expect(button(dialog(), 'Save')?.disabled).toBe(true);
    await type(dialog()!.querySelector<HTMLInputElement>('#model-tier-name')!, 'Gemini 4 Hydrogen');
    await addId('gemini-4-hydrogen');
    await addId('gemini/gemini-4-hydrogen');
    expect(idChips()).toEqual(['gemini-4-hydrogen', 'gemini/gemini-4-hydrogen']);
    await click(sizeBox('L').querySelector('[role="checkbox"]'), 'L');
    await click(sizeBox('XL').querySelector('[role="checkbox"]'), 'XL');
    expect(effortOf('L')).toBe('high');
    expect(effortOf('XL')).toBe('max');
    await click(button(dialog(), 'Save'), 'Save');
    expect(writes()).toEqual([
      {
        path: '/admin/model-tiers',
        method: 'POST',
        body: { name: 'Gemini 4 Hydrogen', ids: ['gemini-4-hydrogen', 'gemini/gemini-4-hydrogen'], tiers: { L: 'high', XL: 'max' }, measuredOn: null },
      },
    ]);
    expect(dialog()).toBeNull();
    await vi.waitFor(() => expect(modelOrder()).toContain('Gemini 4 Hydrogen'));
  });

  it('⋯ → Edit opens the row in the Edit model dialog; Save patches it', async () => {
    await open();
    await fromMenu('Kimi K3', 'Edit');
    expect(dialog()?.querySelector('.orbit-overlay-title')?.textContent).toBe('Edit model');
    expect(dialog()!.querySelector<HTMLInputElement>('#model-tier-name')!.value).toBe('Kimi K3');
    expect(idChips()).toEqual(['kimi-k3', 'kimi-code/k3']);
    expect(ticked()).toEqual(['S', 'M', 'L', 'XL']);
    expect(['S', 'M', 'L', 'XL'].map(effortOf)).toEqual(['low', 'high', 'high', 'max']);
    expect(dialog()!.querySelector('#model-tier-measured')?.textContent).toContain('Not measured');
    // S comes off; the name changes.
    await click(sizeBox('S').querySelector('[role="checkbox"]'), 'S');
    await type(dialog()!.querySelector<HTMLInputElement>('#model-tier-name')!, 'Kimi K3 Turbo');
    await click(button(dialog(), 'Save'), 'Save');
    expect(writes()).toEqual([
      {
        path: '/admin/model-tiers/r3',
        method: 'PATCH',
        body: { name: 'Kimi K3 Turbo', ids: ['kimi-k3', 'kimi-code/k3'], tiers: { M: 'high', L: 'high', XL: 'max' }, measuredOn: null },
      },
    ]);
    await vi.waitFor(() => expect(tableRows('Models')[2].slice(1, 6)).toEqual(['Kimi K3 Turbo', '—', 'high', 'high', 'max']));
  });

  it('a save the server refuses stays open and says why', async () => {
    const answer = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation(async (path, options) => {
      if ((options as { method?: string } | undefined)?.method === 'PATCH') throw new Error('"kimi-k3" is already in "Kimi K2"');
      return answer(path, options);
    });
    await open();
    await fromMenu('Kimi K3', 'Edit');
    await click(button(dialog(), 'Save'), 'Save');
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe('Couldn’t save the model: "kimi-k3" is already in "Kimi K2"');
  });

  it('⋯ → Delete asks first, then deletes the row', async () => {
    await open();
    await fromMenu('Claude Fable 5.2', 'Delete');
    expect(confirmDialog()?.textContent).toContain('Delete Claude Fable 5.2?');
    expect(confirmDialog()?.textContent).toContain('Routing stops using it at once.');
    await click(button(confirmDialog(), 'Cancel'), 'Cancel');
    expect(writes()).toEqual([]);
    await fromMenu('Claude Fable 5.2', 'Delete');
    await click(button(confirmDialog(), 'Delete'), 'Delete in the dialog');
    expect(writes()).toEqual([{ path: '/admin/model-tiers/r2', method: 'DELETE', body: undefined }]);
    await vi.waitFor(() => expect(modelOrder()).toEqual(['Claude Sonnet 5.5', 'Kimi K3', 'GPT-5.6 Sol', 'GPT-6.2 Astra']));
  });

  it('Add as model opens the dialog with that id already in IDs', async () => {
    await open();
    const sol = container!.querySelector('table[aria-label="On this server now"] tr[data-model="gpt-6.2-sol"]');
    await click(button(sol, 'Add as model'), 'Add as model');
    expect(dialog()?.querySelector('.orbit-overlay-title')?.textContent).toBe('Add model');
    expect(idChips()).toEqual(['gpt-6.2-sol']);
    expect(dialog()!.querySelector<HTMLInputElement>('#model-tier-name')!.value).toBe('');
  });

  describe('dragging a row by its handle', () => {
    const ROW_HEIGHT = 40;
    beforeEach(() => {
      // jsdom lays nothing out: each model row is given the box it would have, one under another.
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const model = this.closest('tbody[data-id]');
        const index = model ? [...model.parentElement!.querySelectorAll('tbody[data-id]')].indexOf(model) : 0;
        const top = index * ROW_HEIGHT;
        return { x: 0, y: top, top, left: 0, right: 900, bottom: top + ROW_HEIGHT, width: 900, height: ROW_HEIGHT, toJSON: () => ({}) } as DOMRect;
      });
    });
    afterEach(async () => {
      // The pointer sensor keeps a click guard on the document briefly after it lets go.
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    async function drag(name: string, dy: number): Promise<void> {
      const handle = modelRow(name)!.querySelector('button.model-tiers-handle')!;
      const index = [...container!.querySelectorAll('tbody[data-id]')].indexOf(modelRow(name)!.closest('tbody')!);
      const start = { clientX: 10, clientY: index * ROW_HEIGHT + ROW_HEIGHT / 2 };
      const pointer = (kind: string, x: number, y: number) =>
        new PointerEvent(kind, { bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerType: 'mouse', clientX: x, clientY: y });
      await act(async () => {
        handle.dispatchEvent(pointer('pointerdown', start.clientX, start.clientY));
      });
      for (let step = 1; step <= 4; step += 1) {
        await act(async () => {
          document.dispatchEvent(pointer('pointermove', start.clientX, start.clientY + (dy * step) / 4));
        });
      }
      await act(async () => {
        document.dispatchEvent(pointer('pointerup', start.clientX, start.clientY + dy));
      });
      await settle();
    }

    it('sends the whole new order to PUT /admin/model-tiers/order and shows it', async () => {
      await open();
      await drag('GPT-5.6 Sol', -3 * ROW_HEIGHT);
      expect(writes()).toEqual([
        { path: '/admin/model-tiers/order', method: 'PUT', body: { ids: ['r4', 'r1', 'r2', 'r3', ASTRA] } },
      ]);
      expect(modelOrder()).toEqual(['GPT-5.6 Sol', 'Claude Sonnet 5.5', 'Claude Fable 5.2', 'Kimi K3', 'GPT-6.2 Astra']);
    });

    it('puts the rows back and says so when the server refuses the order', async () => {
      refuseOrder = 'the order must name each of the 5 rows exactly once';
      await open();
      await drag('Claude Sonnet 5.5', 2 * ROW_HEIGHT);
      expect(writes().map((w) => w.path)).toEqual(['/admin/model-tiers/order']);
      await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't reorder the models", 'the order must name each of the 5 rows exactly once'));
      expect(modelOrder()).toEqual(['Claude Sonnet 5.5', 'Claude Fable 5.2', 'Kimi K3', 'GPT-5.6 Sol', 'GPT-6.2 Astra']);
    });
  });
});
