// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelTierCellStanding, ModelTierEvent, ModelTiersResponse, ModelTierTableRow } from '@orbit/shared';

/**
 * Admin → Model tiers with adaptive tiers (docs/mocks/model-tier-adaptive, parts 1-5): the three switches and the line
 * for each tier, each cell's standing, each row state with Undo, Lock, Unlock and Put back, and the History drawer.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));
const { api } = await import('../api');
const { AdminModelTiersPage } = await import('./AdminModelTiersPage');

const NOW = new Date('2027-03-16T12:00:00.000Z');
const at = (day: string) => `${day}T09:00:00.000Z`;

const row = (over: Partial<ModelTierTableRow> & Pick<ModelTierTableRow, 'id' | 'name' | 'tiers'>): ModelTierTableRow => ({
  position: 0,
  ids: [over.id],
  measuredOn: null,
  addedBy: 'initial',
  addedById: null,
  sourceUrl: null,
  updatedAt: at('2027-03-01'),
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

const cell = (state: ModelTierCellStanding['state'], passes: number, samples: number, over: Partial<ModelTierCellStanding> = {}): ModelTierCellStanding => ({
  state, since: at('2027-03-02'), queue: null, passes, samples, effectivePasses: passes, effectiveSamples: samples, open: 0, ...over,
});

let nextEvent = 0;
const event = (over: Partial<ModelTierEvent> & Pick<ModelTierEvent, 'kind' | 'tierRowId' | 'createdAt'>): ModelTierEvent => ({
  id: `e${(nextEvent += 1)}`,
  rowName: over.tierRowId,
  tier: null,
  tiersBefore: { S: 'low' },
  tiersAfter: { S: 'low' },
  evidence: null,
  actorId: null,
  actorName: null,
  undoneAt: null,
  undoneById: null,
  ...over,
});
const counts = (rowPasses: number, rowRuns: number, barPasses: number, barRuns: number) => ({ rowPasses, rowRuns, barPasses, barRuns });

let table: ModelTiersResponse;
let histories: Record<string, ModelTierEvent[]>;
let requests: Array<{ path: string; method: string; body?: unknown }>;
let refuse: { path: RegExp; message: string } | null;
let container: HTMLDivElement | null = null;
let root: Root | null = null;

const promoted = () =>
  event({
    kind: 'PROMOTE', tierRowId: 'deepseek', tier: 'L', createdAt: at('2027-03-12'),
    tiersBefore: { S: 'low', M: 'medium' }, tiersAfter: { S: 'low', M: 'medium', L: 'high' },
    evidence: {
      ...counts(27, 32, 96, 120),
      row: { rate: 0.84, size: 32, passWeight: 27, weight: 32 },
      bar: { rate: 0.8, size: 120, passWeight: 96, weight: 120 },
      difference: 0.044, lower: -0.064, upper: 0.126, level: 0.9, margin: 0.1,
      window: { from: at('2027-02-20'), to: at('2027-03-12'), decayed: false }, owners: 1,
      strataUsed: ['evidence/hint', 'command/hint'], strataLeftOut: ['evidence/default'],
      split: [{ provider: 'deepseek', engine: 'claude', model: 'deepseek-flash', passes: 19, runs: 22 }],
      ruleVersion: 1,
    },
  });

function build(): void {
  const added = promoted();
  const removedXl = event({
    kind: 'DEMOTE', tierRowId: 'kimi', tier: 'XL', createdAt: at('2027-03-11'),
    tiersBefore: { S: 'low', M: 'high', L: 'high', XL: 'max' }, tiersAfter: { S: 'low', M: 'high', L: 'high' },
    evidence: counts(8, 16, 90, 110),
  });
  const removedL = event({
    kind: 'DEMOTE', tierRowId: 'kimi', tier: 'L', createdAt: at('2027-03-15'),
    tiersBefore: { S: 'low', M: 'high', L: 'high' }, tiersAfter: { S: 'low', M: 'high' }, evidence: counts(9, 19, 90, 110),
  });
  const locked = event({ kind: 'LOCK', tierRowId: 'sonnet', createdAt: at('2027-03-04'), actorId: 'U2', actorName: 'Alex' });
  const bench = event({ kind: 'BENCH', tierRowId: 'haiku', tier: 'S', createdAt: at('2027-03-03'), evidence: counts(6, 21, 250, 300) });
  table = {
    rows: [
      row({ id: 'sonnet', name: 'Claude Sonnet 5.5', tiers: { S: 'low', M: 'medium' }, autoLocked: true, lock: locked, standing: { S: cell('share', 20, 21) } }),
      row({
        id: 'fable', name: 'Claude Fable 5.2', tiers: { L: 'high', XL: 'max' },
        standing: { L: cell('share', 88, 104, { queue: 2 }), XL: cell('below', 3, 3) },
      }),
      row({
        id: 'kimi', name: 'Kimi K3', tiers: { S: 'low', M: 'high' }, baseTiers: { S: 'low', M: 'high', L: 'high', XL: 'max' },
        adjustedBy: 'performance', adjustment: removedL, canUndo: true,
        standing: { S: cell('below', 5, 7, { queue: 1, open: 1 }), M: cell('share', 24, 27) },
      }),
      row({
        id: 'deepseek', name: 'DeepSeek V4.1 Flash', tiers: { S: 'low', M: 'medium', L: 'high' }, baseTiers: { S: 'low', M: 'medium' },
        adjustedBy: 'performance', adjustment: added, canUndo: true,
      }),
      row({
        id: 'hydrogen', name: 'Gemini 4 Hydrogen', tiers: { S: 'low', M: 'medium' }, trial: { tier: 'L', startedAt: at('2027-03-13') },
        standing: {
          S: cell('below', 0, 0, { queue: 3 }),
          M: cell('share', 19, 21, { queue: 1, open: 1, bar: { passes: 250, samples: 300 } }),
          L: cell('below', 9, 12),
        },
      }),
      row({ id: 'flash', name: 'Gemini 3.8 Flash', tiers: { M: 'medium' }, standing: { M: cell('below', 0, 0, { queue: 2, unreached: true }) } }),
      row({
        id: 'carbon', name: 'Gemini 4 Carbon', tiers: { L: 'high', XL: 'max' },
        standing: { L: cell('worse', 7, 16, { bar: { passes: 400, samples: 480 }, since: at('2027-03-10') }), XL: cell('below', 0, 0) },
      }),
      row({ id: 'haiku', name: 'Claude Haiku 5.5', tiers: { S: 'low' }, benchedAt: at('2027-03-03'), adjustedBy: 'performance', adjustment: bench, canUndo: true }),
      row({ id: 'astra', name: 'GPT-6.2 Astra', tiers: { L: 'high' } }),
    ],
    onServer: [],
    adaptive: {
      enabled: true, tierTrials: true, exploration: true, lastEvaluatedAt: '2027-03-16T06:00:00.000Z', ruleVersion: 1,
      eligibleFirstRuns: { S: 8.3, M: 30.8, L: 26.9, XL: 1.2 }, exploredFromRunsADay: 2,
    },
  };
  histories = {
    kimi: [removedL, removedXl],
    deepseek: [
      event({ kind: 'UNLOCK', tierRowId: 'deepseek', createdAt: at('2027-03-15'), actorId: 'U2', actorName: 'Alex' }),
      event({
        kind: 'LOCK', tierRowId: 'deepseek', createdAt: at('2027-03-14'), actorId: 'U2', actorName: 'Alex',
        evidence: { endedTrial: { tier: 'XL', startedAt: at('2027-03-13') } },
      }),
      added,
      event({ kind: 'TRIAL_OPENED', tierRowId: 'deepseek', tier: 'L', createdAt: at('2027-02-20'), evidence: counts(43, 50, 300, 360) }),
      event({
        kind: 'UNDO', tierRowId: 'deepseek', tier: 'M', createdAt: at('2027-01-20'), actorId: 'U2', actorName: 'Alex',
        tiersBefore: { S: 'low' }, tiersAfter: { S: 'low', M: 'medium' },
      }),
      event({
        kind: 'DEMOTE', tierRowId: 'deepseek', tier: 'M', createdAt: at('2027-01-18'), tiersBefore: { S: 'low', M: 'medium' },
        tiersAfter: { S: 'low' }, evidence: counts(7, 16, 250, 300), undoneAt: at('2027-01-20'), undoneById: 'U2',
      }),
      event({
        kind: 'SKIPPED_ENGINES_DISAGREE', tierRowId: 'deepseek', tier: 'M', createdAt: at('2027-01-09'),
        evidence: { engines: [{ engine: 'opencode', passes: 4, runs: 14 }, { engine: 'claude', passes: 31, runs: 36 }] },
      }),
    ],
    carbon: [
      event({
        kind: 'SHOWN_WORSE', tierRowId: 'carbon', tier: 'L', createdAt: at('2027-03-10'), tiersBefore: { L: 'high', XL: 'max' },
        tiersAfter: { L: 'high', XL: 'max' }, evidence: { ...counts(7, 16, 400, 480), presumedTiers: ['XL'] },
      }),
      event({ kind: 'TRIAL_FAILED', tierRowId: 'carbon', tier: 'M', createdAt: at('2027-03-08'), evidence: counts(9, 20, 96, 120) }),
      event({ kind: 'TRIAL_NOT_PROVEN', tierRowId: 'carbon', tier: 'L', createdAt: at('2027-02-19'), evidence: counts(33, 44, 96, 120) }),
      event({ kind: 'TRIAL_NOT_PROVEN', tierRowId: 'carbon', tier: 'L', createdAt: at('2026-12-19'), evidence: { ...counts(38, 46, 96, 120), endedBy: 'runs' } }),
      event({ kind: 'TRIAL_NOT_PROVEN', tierRowId: 'carbon', tier: 'L', createdAt: at('2026-10-19'), evidence: { ...counts(2, 2, 10, 12), endedBy: 'unreached' } }),
      event({
        kind: 'DEMOTE', tierRowId: 'carbon', tier: 'M', createdAt: at('2026-08-19'), tiersBefore: { M: 'medium', L: 'high', XL: 'max' },
        tiersAfter: { L: 'high', XL: 'max' }, evidence: { ...counts(7, 16, 250, 300), endedTrial: { tier: 'XL', startedAt: at('2026-08-10') } },
      }),
    ],
    haiku: [
      bench,
      event({ kind: 'PUT_BACK', tierRowId: 'haiku', tier: 'S', createdAt: at('2027-01-30'), actorId: 'U2', actorName: 'Alex' }),
    ],
  };
}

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

const model = (id: string) => container!.querySelector<HTMLElement>(`tbody[data-id="${id}"]`)!;
const text = (element: Element | null | undefined) => element?.textContent?.trim() ?? '';
/** A model's cells S to XL: what each reads, effort then standing. */
const sizeCells = (id: string) =>
  [...model(id).querySelectorAll('td[data-size]')].map((td) => [...td.querySelectorAll('span.model-tiers-effort, span.model-tiers-standing')].map(text).join(' | '));
/** A model's lines under its row: each as its parts. */
const lines = (id: string) => [...model(id).querySelectorAll('.model-tiers-state')].map((line) => [...line.children].map(text));
const labelled = (within: ParentNode, label: string) => within.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const button = (within: ParentNode | null | undefined, label: string) =>
  [...(within?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((b) => text(b) === label);
const standings = (id: string) => {
  const list = model(id).querySelector('dl.model-tiers-standings');
  return list ? [...list.querySelectorAll('dt')].map((dt) => {
    const dd = dt.nextElementSibling!;
    const more = text(dd.querySelector('small'));
    return [text(dt), text(dd).slice(0, text(dd).length - more.length), more];
  }) : null;
};
const switches = () => [...container!.querySelectorAll<HTMLElement>('[role="switch"]')];
const flip = (title: string) => switches().find((s) => s.getAttribute('aria-label') === title)!;
const checked = () => switches().map((s) => s.getAttribute('aria-checked'));
const tierLines = () => [...container!.querySelectorAll('.model-tiers-line')].map((line) => [text(line.querySelector('b')), text(line.querySelector('span'))]);
const writes = () => requests.filter((r) => r.method !== 'GET');
const drawer = () => document.body.querySelector<HTMLElement>('.model-tiers-history');
const entries = () => [...drawer()!.querySelectorAll<HTMLElement>('.model-tiers-entry')];
const entry = (kind: string) => entries().find((e) => e.dataset.kind === kind)!;
const entryParts = (e: HTMLElement) => ({
  label: text(e.querySelector('.model-tiers-badge')),
  when: text(e.querySelector('time')),
  say: text(e.querySelector('p')),
  tiers: text(e.querySelector('.model-tiers-entry-tiers')),
});
const menuItems = () => [...document.body.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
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
  refuse = null;
  nextEvent = 0;
  build();
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (path: string, options: { method?: string; body?: unknown } = {}) => {
    const method = options.method ?? 'GET';
    requests.push({ path, method, body: options.body });
    if (refuse && method !== 'GET' && refuse.path.test(path)) throw new Error(refuse.message);
    if (path === '/admin/model-tiers' && method === 'GET') return structuredClone(table);
    if (path === '/admin/users') return [];
    if (path === '/users/me') return { id: 'U1', name: 'Ada', email: 'ada@example.test' };
    if (path === '/admin/model-tiers/adaptive' && method === 'PATCH') {
      table.adaptive = { ...table.adaptive, ...(options.body as object) };
      return table.adaptive;
    }
    const history = /^\/admin\/model-tiers\/(\w+)\/history$/.exec(path);
    if (history) return structuredClone(histories[history[1]] ?? []);
    const action = /^\/admin\/model-tiers\/(\w+)\/(undo|lock|unlock|put-back)$/.exec(path);
    if (action && method === 'POST') {
      const index = table.rows.findIndex((r) => r.id === action[1]);
      const before = table.rows[index];
      const after: ModelTierTableRow = { ...before };
      if (action[2] === 'lock') {
        after.autoLocked = true;
        after.lock = event({ kind: 'LOCK', tierRowId: before.id, createdAt: NOW.toISOString(), actorId: 'U1', actorName: 'Ada' });
      } else if (action[2] === 'unlock') {
        Object.assign(after, { autoLocked: false, lock: null });
      } else {
        Object.assign(after, { tiers: before.adjustment!.tiersBefore, baseTiers: null, adjustedBy: null, adjustment: null, canUndo: false, benchedAt: null });
      }
      table.rows[index] = after;
      return structuredClone(after);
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe('Admin → Model tiers, adaptive tiers', { timeout: 60_000 }, () => {
  describe('the switches and the tier lines', () => {
    it('shows the three switches, when Orbit last checked, and each tier’s line', async () => {
      await open();
      expect([...container!.querySelectorAll('.settings-row-title')].map(text)).toEqual(['Adaptive tiers', 'Tier trials', 'Own-tier exploration']);
      expect(text(container!.querySelector('.settings-row-description'))).toBe(
        'Judges each model by how its first runs go and changes this table. Off: nothing is judged or drawn, and routing uses the table as it stands.',
      );
      expect(checked()).toEqual(['true', 'true', 'true']);
      expect(text(container!.querySelector('.model-tiers-checked'))).toBe('Checked once a day · last checked 6 hours ago');
      expect(tierLines()).toEqual([
        ['Tier S: 8.3 eligible first runs a day; explored', 'No model is being tried at S'],
        ['Tier M: 30.8 eligible first runs a day; explored', 'No model is being tried at M'],
        ['Tier L: 26.9 eligible first runs a day; explored', 'Trying Gemini 4 Hydrogen at L'],
        ['Tier XL: 1.2 eligible first runs a day; not explored below 2', 'No model is being tried at XL'],
      ]);
    });

    it('before the first check says so, with no count made up', async () => {
      table.adaptive = { ...table.adaptive, lastEvaluatedAt: null, ruleVersion: null, eligibleFirstRuns: null };
      await open();
      expect(text(container!.querySelector('.model-tiers-checked'))).toBe('Checked once a day · not checked yet');
      expect(tierLines()[0]).toEqual(['Tier S: eligible first runs not counted yet', 'No model is being tried at S']);
      expect(sizeCells('astra')[2]).toBe('high | Not judged yet');
    });

    it('a flip sends that switch alone and says what it did', async () => {
      await open();
      await click(flip('Tier trials'), 'Tier trials');
      expect(writes()).toEqual([{ path: '/admin/model-tiers/adaptive', method: 'PATCH', body: { tierTrials: false } }]);
      expect(checked()).toEqual(['true', 'false', 'true']);
      expect(toast.success).toHaveBeenCalledWith('Tier trials is off', 'No new trial runs. What the evidence already supports is still applied.');
      expect(tierLines().map((line) => line[1])).toEqual(['Tier trials is off', 'Tier trials is off', 'Tier trials is off: no new trial runs', 'Tier trials is off']);
      await click(flip('Own-tier exploration'), 'Own-tier exploration');
      expect(tierLines().map((line) => line[0])).toEqual([
        'Tier S: 8.3 eligible first runs a day; exploration is off',
        'Tier M: 30.8 eligible first runs a day; exploration is off',
        'Tier L: 26.9 eligible first runs a day; exploration is off',
        'Tier XL: 1.2 eligible first runs a day; not explored below 2',
      ]);
    });

    it('a switch the server does not save goes back, and says so', async () => {
      refuse = { path: /adaptive/, message: 'The server didn’t answer.' };
      await open();
      await click(flip('Tier trials'), 'Tier trials');
      expect(checked()).toEqual(['true', 'true', 'true']);
      expect(toast.error).toHaveBeenCalledWith('Couldn’t change Tier trials', 'The server didn’t answer. It is still on.');
    });

    it('with Adaptive tiers off the other two are disabled and keep their value; counts, tier lines and trial go; marks and Undo stay', async () => {
      await open();
      await click(flip('Adaptive tiers'), 'Adaptive tiers');
      expect(toast.success).toHaveBeenCalledWith('Adaptive tiers is off', 'Routing uses the table as it stands.');
      expect(checked()).toEqual(['false', 'true', 'true']);
      expect(switches().map((s) => s.hasAttribute('data-disabled'))).toEqual([false, true, true]);
      expect(tierLines()).toEqual([]);
      expect(text(container!.querySelector('.model-tiers-notice'))).toBe('Adaptive tiers is off. Orbit isn’t judging runs; routing uses the table as it stands.');
      expect(container!.querySelectorAll('.model-tiers-standing')).toHaveLength(0);
      expect(lines('hydrogen')).toEqual([]);
      expect(lines('carbon')).toEqual([]);
      expect(sizeCells('hydrogen')).toEqual(['low', 'medium', '—', '—']);
      expect(lines('deepseek')[0][0]).toBe('L · by performance, 27 of 32');
      expect(button(model('deepseek'), 'Undo')).toBeTruthy();
      expect(button(model('haiku'), 'Put back')).toBeTruthy();
    });
  });

  describe('cell standings', () => {
    it('draws each cell’s short form: below, in the share, worse, ranked last, not reached, being tried and not judged', async () => {
      await open();
      expect(sizeCells('fable')).toEqual(['—', '—', 'high | 88 of 104', 'max | 3 of 20']);
      expect(sizeCells('kimi')).toEqual(['low | 7 of 20', 'high | 24 of 27', 'high', 'max']);
      expect(sizeCells('hydrogen')).toEqual(['low | 0 of 20', 'medium | 19 of 21', 'high | trial', '—']);
      expect(sizeCells('flash')[1]).toBe('medium | Not reached');
      expect(sizeCells('carbon').slice(2)).toEqual(['high | 7 of 16', 'max | 0 of 20 · last']);
      expect(sizeCells('astra')[2]).toBe('high | Not judged yet');
      const tones = [...model('carbon').querySelectorAll('.model-tiers-standing')].map((s) => s.className.split('--')[1]);
      expect(tones).toEqual(['worse', 'worse']);
    });

    it('the arrow opens a row’s standings in words, with the counts behind them', async () => {
      await open();
      expect(standings('hydrogen')).toBeNull();
      await click(labelled(model('hydrogen'), 'Show standings of Gemini 4 Hydrogen'), 'the arrow');
      expect(standings('hydrogen')).toEqual([
        ['S · low', '0 of the 20 first runs it needs', '0 passed · 3rd in tier S’s queue · since Mar 2'],
        ['M · medium', 'Holds its own: 19 of 21 first runs passed', 'against 83 % for the other tier M models (250 of 300) · in the share since Mar 2 · 1 run still open · 1st in tier M’s queue'],
      ]);
      await click(labelled(model('hydrogen'), 'Hide standings of Gemini 4 Hydrogen'), 'the arrow again');
      expect(standings('hydrogen')).toBeNull();
    });

    it('says why a cell ranks last, was not reached, or is in a tier that is not explored', async () => {
      await open();
      await click(labelled(model('carbon'), 'Show standings of Gemini 4 Carbon'), 'Carbon’s arrow');
      expect(standings('carbon')).toEqual([
        ['L · high', 'Below the other tier L models: 7 of 16 first runs passed', 'against 83 % for the other tier L models (400 of 480) · not in the queue · since Mar 10'],
        ['XL · max', '0 of the 20 first runs it needs', 'Ranks last at XL because it is below the others at L'],
      ]);
      await click(labelled(model('flash'), 'Show standings of Gemini 3.8 Flash'), 'Flash’s arrow');
      expect(standings('flash')).toEqual([
        ['M · medium', 'No eligible task could run on it in 14 days', '0 of the 20 first runs it needs · no runner with eligible work offers it at M'],
      ]);
      await click(labelled(model('fable'), 'Show standings of Claude Fable 5.2'), 'Fable’s arrow');
      expect(standings('fable')![1]).toEqual(['XL · max', '3 of the 20 first runs it needs', 'Tier XL: 1.2 eligible first runs a day; not explored below 2']);
      await click(labelled(model('kimi'), 'Show standings of Kimi K3'), 'Kimi’s arrow');
      expect(standings('kimi')![0]).toEqual(['S · low', '7 of the 20 first runs it needs', '5 passed · 1 run still open · 1st in tier S’s queue · since Mar 2']);
    });

    it('a locked or benched row has no standings, and its arrow opens nothing', async () => {
      await open();
      expect(sizeCells('sonnet')).toEqual(['low', 'medium', '—', '—']);
      expect(sizeCells('haiku')).toEqual(['low', '—', '—', '—']);
      expect(labelled(model('sonnet'), 'Show standings of Claude Sonnet 5.5')!.disabled).toBe(true);
      expect(labelled(model('haiku'), 'Show standings of Claude Haiku 5.5')!.disabled).toBe(true);
    });
  });

  describe('row states', () => {
    it('a tier the job added is ringed and named under the row, with Undo', async () => {
      await open();
      expect(model('deepseek').querySelector('td[data-size="L"] .model-tiers-effort')!.className).toContain('model-tiers-effort--added');
      expect(lines('deepseek')).toEqual([['L · by performance, 27 of 32', 'Mar 12', 'Undo']]);
    });

    it('removed tiers stay struck in their cells; only the newest change has Undo, the older one is named from the history', async () => {
      await open();
      expect(sizeCells('kimi').slice(2)).toEqual(['high', 'max']);
      for (const size of ['L', 'XL']) {
        expect(model('kimi').querySelector(`td[data-size="${size}"] .model-tiers-effort`)!.className).toContain('model-tiers-effort--removed');
      }
      expect(lines('kimi')).toEqual([
        ['L· removed by performance, 9 of 19', 'Mar 15', 'Undo'],
        ['XL· removed by performance, 8 of 16', 'Mar 11 · change it by editing the row’s tiers'],
      ]);
      // Only the row that needs it reads its history.
      expect(requests.filter((r) => r.path.endsWith('/history')).map((r) => r.path)).toEqual(['/admin/model-tiers/kimi/history']);
    });

    it('a locked row says who locked it, with Unlock and its padlock on', async () => {
      await open();
      expect(lines('sonnet')).toEqual([['Locked', 'Locked by Alex on Mar 4. Orbit neither tries nor moves it.', 'Unlock']]);
      expect(labelled(model('sonnet'), 'Unlock Claude Sonnet 5.5')!.className).toContain('model-tiers-lock-on');
      expect(labelled(model('fable'), 'Lock Claude Fable 5.2')).toBeTruthy();
      expect(labelled(model('fable'), 'History of Claude Fable 5.2')).toBeTruthy();
    });

    it('a benched row is greyed, keeps its tiers and offers Put back, not Undo', async () => {
      await open();
      expect(model('haiku').className).toContain('model-tiers-row--benched');
      expect(lines('haiku')).toEqual([['Not routed: below the other tier S models', '6 of 21 first runs passed · Mar 3. Can still be chosen by name.', 'Put back']]);
    });

    it('a row being tried says how far the trial is, with nothing to undo', async () => {
      await open();
      expect(lines('hydrogen')).toEqual([['Tried at tier L: 12 runs, 30 to 50 needed', '9 passed so far · opened Mar 13, ends by May 12']]);
    });

    it('a row below its peers under its top tier is flagged, its tiers left alone', async () => {
      await open();
      expect(lines('carbon')).toEqual([
        ['Below the other tier L models: 7 of 16 first runs passed', 'Ranks last at L and XL. Only a model’s top tier is changed automatically.'],
      ]);
    });
  });

  describe('actions', () => {
    it('Undo takes one press, with no confirm, and answers with a toast', async () => {
      await open();
      await click(button(model('deepseek'), 'Undo'), 'Undo');
      expect(writes()).toEqual([{ path: '/admin/model-tiers/deepseek/undo', method: 'POST', body: undefined }]);
      expect(toast.success).toHaveBeenCalledWith('Undid the promotion of DeepSeek V4.1 Flash', 'It serves S and M again. Orbit won’t change it for 30 days.');
      expect(lines('deepseek')).toEqual([]);
      expect(sizeCells('deepseek').map((c) => c.split(' | ')[0])).toEqual(['low', 'medium', '—', '—']);
    });

    it('an Undo the server refuses says why', async () => {
      refuse = { path: /undo/, message: '"Kimi K3" has no automatic change to undo: its tiers are as a person set them' };
      await open();
      await click(button(model('kimi'), 'Undo'), 'Undo');
      expect(toast.error).toHaveBeenCalledWith('Couldn’t undo the change', '"Kimi K3" has no automatic change to undo: its tiers are as a person set them');
    });

    it('Lock from the padlock and from ⋯; Unlock from the row’s line', async () => {
      await open();
      await click(labelled(model('fable'), 'Lock Claude Fable 5.2'), 'the padlock');
      expect(toast.success).toHaveBeenLastCalledWith('Locked Claude Fable 5.2', 'Orbit won’t try or move it until you unlock it.');
      expect(lines('fable')).toEqual([['Locked', 'Locked by you just now. Orbit neither tries nor moves it.', 'Unlock']]);
      expect(sizeCells('fable')).toEqual(['—', '—', 'high', 'max']);
      await click(button(model('fable'), 'Unlock'), 'Unlock');
      expect(toast.success).toHaveBeenLastCalledWith('Unlocked Claude Fable 5.2', 'Orbit judges it again, with the runs gathered meanwhile.');
      await click(labelled(model('fable'), 'More for Claude Fable 5.2'), '⋯');
      expect(menuItems().map(text)).toEqual(['Edit', 'Lock', 'History', 'Delete']);
      await click(menuItems()[1], 'Lock in ⋯');
      await click(labelled(model('sonnet'), 'More for Claude Sonnet 5.5'), 'a locked row’s ⋯');
      expect(menuItems().map(text)).toEqual(['Edit', 'Unlock', 'History', 'Delete']);
      expect(writes().map((w) => w.path)).toEqual([
        '/admin/model-tiers/fable/lock', '/admin/model-tiers/fable/unlock', '/admin/model-tiers/fable/lock',
      ]);
    });

    it('a lock the server refuses says so', async () => {
      refuse = { path: /lock/, message: 'no such model tier row' };
      await open();
      await click(labelled(model('fable'), 'Lock Claude Fable 5.2'), 'the padlock');
      expect(toast.error).toHaveBeenCalledWith('Couldn’t lock Claude Fable 5.2', 'no such model tier row');
    });

    it('Put back routes a benched row again', async () => {
      await open();
      await click(button(model('haiku'), 'Put back'), 'Put back');
      expect(writes()).toEqual([{ path: '/admin/model-tiers/haiku/put-back', method: 'POST', body: undefined }]);
      expect(toast.success).toHaveBeenCalledWith('Put back Claude Haiku 5.5', 'It is routed again. Orbit counts only new runs and waits 30 days.');
      expect(lines('haiku')).toEqual([]);
      expect(model('haiku').className).not.toContain('model-tiers-row--benched');
    });
  });

  describe('History', () => {
    const openHistory = async (id: string, name: string) => click(labelled(model(id), `History of ${name}`), `History of ${name}`);

    it('lists a row’s entries newest first, each with who did it, its sentence and the tiers on each side', async () => {
      await open();
      await openHistory('deepseek', 'DeepSeek V4.1 Flash');
      expect(text(drawer()!.querySelector('.orbit-overlay-title'))).toBe('History · DeepSeek V4.1 Flash');
      expect(entries().map(entryParts)).toEqual([
        { label: 'Unlocked', when: 'Mar 15 · Alex', say: 'Orbit judges it again, with the runs gathered meanwhile.', tiers: '' },
        { label: 'Locked', when: 'Mar 14 · Alex', say: 'Orbit neither tries nor moves it. The open trial at tier XL ended.', tiers: '' },
        {
          label: 'Promoted', when: 'Mar 12 · Orbit',
          say: 'Now also serves tier L. In its tier trial, 27 of 32 tier L tasks passed first time (84 %), against 80 % for the other models on the same kind of task (96 of 120).',
          tiers: 'Before: S low · M medium — After: S low · M medium · L high',
        },
        {
          label: 'Trial opened', when: 'Feb 20 · Orbit',
          say: 'Tried at tier L. At tier M, 43 of 50 first runs passed, against 83 % for the other tier M models (300 of 360).', tiers: '',
        },
        { label: 'Undone', when: 'Jan 20 · Alex', say: 'Undid the demotion of Jan 18. Orbit waits 30 days and counts only new runs.', tiers: 'Before: S low — After: S low · M medium' },
        {
          label: 'Demoted', when: 'Jan 18 · Orbit',
          say: 'Stopped serving tier M. 7 of 16 first runs at tier M passed (44 %), against 83 % for the other tier M models (250 of 300).',
          tiers: 'Before: S low · M medium — After: S low',
        },
        { label: 'Skipped: engines disagree', when: 'Jan 9 · Orbit', say: 'Not moved: its results differ by engine. At tier M, 4 of 14 first runs passed on opencode and 31 of 36 on claude.', tiers: '' },
      ]);
      expect(text(entry('DEMOTE').querySelector('.model-tiers-note'))).toBe('Undone by Alex on Jan 20');
      // Undo only on the change it reverses now.
      expect(entries().filter((e) => button(e, 'Undo')).map((e) => e.dataset.kind)).toEqual(['PROMOTE']);
    });

    it('Numbers opens the figures the decision used', async () => {
      await open();
      await openHistory('deepseek', 'DeepSeek V4.1 Flash');
      expect(entry('LOCK').querySelector('.model-tiers-numbers-toggle')).toBeNull();
      await click(button(entry('PROMOTE'), 'Numbers'), 'Numbers');
      const numbers = entry('PROMOTE').querySelector('.model-tiers-numbers')!;
      expect([...numbers.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map(text))).toEqual([
        ['This model, trial runs', '27 of 32', '27 of 32', '32', '84 %'],
        ['Control arm', '96 of 120', '96 of 120', '120', '80 %'],
      ]);
      expect([...numbers.querySelectorAll('dl > div')].map((d) => [text(d.querySelector('dt')), text(d.querySelector('dd'))])).toEqual([
        ['Difference', '+4.4 points · one-sided 90 % bounds −6.4 to +12.6 · margin 10 points'],
        ['Window', 'This trial, Feb 20 – Mar 12 (no decay) · 1 owner'],
        ['Strata', 'Used: evidence judgment × coordinator’s hint, acceptance command × coordinator’s hint. Left out: evidence judgment × mode minimum.'],
        ['By engine and ID', 'claude · deepseek · deepseek-flash 19 of 22'],
        ['Rules', 'version 1'],
      ]);
      await click(button(entry('PROMOTE'), 'Numbers'), 'Numbers again');
      expect(entry('PROMOTE').querySelector('.model-tiers-numbers')).toBeNull();
    });

    it('words the other kinds: shown worse, the trials that ended, benched and put back', async () => {
      await open();
      await openHistory('carbon', 'Gemini 4 Carbon');
      expect(entries().map((e) => [entryParts(e).label, entryParts(e).say])).toEqual([
        ['Shown worse', 'Below the other tier L models: 7 of 16 first runs passed (44 %), against 83 % (400 of 480). It keeps L and XL, ranks last at both and gets no more exploration runs at L.'],
        ['Trial failed', 'Trial at tier M ended: 9 of 20 passed, against 96 of 120 in the control arm. Nothing changed. Not tried at M again before May 7.'],
        ['Trial not proven', 'Trial at tier L ended after 60 days: 33 of 44 passed, neither shown no worse nor worse. Nothing changed. Not tried at L again before Apr 20.'],
        ['Trial not proven', 'Trial at tier L ended after 50 runs: 38 of 46 passed, neither shown no worse nor worse. Nothing changed. Not tried at L again before Feb 17.'],
        ['Trial not proven', 'Trial at tier L ended: fewer than 5 trial runs started in its first 14 days. Nothing changed. Not tried at L again before Dec 18.'],
        ['Demoted', 'Stopped serving tier M. 7 of 16 first runs at tier M passed (44 %), against 83 % for the other tier M models (250 of 300). The open trial at tier XL ended.'],
      ]);
      await click(drawer()!.querySelector('button[aria-label="Close"]'), 'Close');
      await openHistory('haiku', 'Claude Haiku 5.5');
      expect(entries().map(entryParts)).toEqual([
        {
          label: 'Benched', when: 'Mar 3 · Orbit',
          say: 'No longer routed automatically. At tier S, its only tier, 6 of 21 first runs passed (29 %), against 83 % for the other tier S models (250 of 300).',
          tiers: 'Tiers kept: S low',
        },
        { label: 'Put back', when: 'Jan 30 · Alex', say: 'Routed automatically again. Orbit waits 30 days and counts only new runs.', tiers: '' },
      ]);
      await click(button(entry('BENCH'), 'Put back'), 'Put back in the drawer');
      expect(writes().map((w) => w.path)).toEqual(['/admin/model-tiers/haiku/put-back']);
    });

    it('opens from ⋯ too, and says when a model has no entry', async () => {
      await open();
      await click(labelled(model('astra'), 'More for GPT-6.2 Astra'), '⋯');
      await click(menuItems().find((item) => text(item) === 'History'), 'History in ⋯');
      expect(text(drawer()!.querySelector('.orbit-overlay-body'))).toBe('No changes yet. Orbit checks once a day.');
    });
  });
});
