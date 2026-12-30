// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type CodexRateLimitResetOperationStatus,
  type CodexRateLimitResetOperationView,
  type PlanUsageSnapshot,
  t,
} from '@orbit/shared';
import { api, ApiError } from '../api';
import {
  CODEX_RESET_CLIENT_TIMING,
  CODEX_RESET_UNREFRESHED_SPEND_REASON,
  type CodexResetIntent,
  type CodexResetRunner,
} from '../lib/codexResetCredit';
import {
  OTHER_FINGERPRINT,
  RESET_FINGERPRINT,
  RESET_REQUEST_ID,
  RESET_RUNNER_ID,
  SIDE_SLOT,
  WORK_SLOT,
  resetAccountsRunner,
  resetBlock,
  resetCredit,
  resetOperation,
  resetRunner,
} from '../lib/codexResetCredit.fixtures';
import { PlanUsageIndicator, type PlanUsageAccount, type PlanUsageOtherAccounts } from './PlanUsageIndicator';
import { ToastViewport } from './ToastViewport';
import { clearToasts } from '../lib/toastStore';

/**
 * The Plan usage pill and its Codex reset credit, pressed in a real DOM: the popover's keyboard path,
 * the second confirmation, and what each create and each operation state puts in front of the reader.
 * The operation API is a fake that answers the way the create route does — a clientRequestId it has
 * seen is replayed as the same operation — so "one logical consume" is counted as operations the
 * server inserted, not as calls this file happened to make.
 */
vi.mock('../api', async (importOriginal) => ({
  // ApiError stays real: the refusal branches turn on `instanceof` plus a status and a code.
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const apiMock = vi.mocked(api);

const BASE = `/runners/${RESET_RUNNER_ID}/codex-rate-limit-reset`;
/** The operations read, which names the one account it is about. */
const LIST = `${BASE}?accountFingerprint=`;
const ACTIVE = new Set<CodexRateLimitResetOperationStatus>(['PENDING', 'CONSUMING', 'REFRESHING']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const OTHER_REQUEST_ID = '11111111-1111-4111-8111-111111111111';

/** The user API adds public-id twins to every operation it sends. */
const withTwins = (op: CodexRateLimitResetOperationView | null) =>
  op && { ...op, publicId: op.id, runnerPublicId: op.runnerId };

interface Call {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

class FakeResetApi {
  readonly calls: Call[] = [];
  readonly ops = new Map<string, CodexRateLimitResetOperationView>();
  inserted = 0;
  /** One per create, in order: `lose` drops the response (after committing when `landed`), `hang` never answers. */
  readonly faults: { kind: 'lose' | 'hang'; landed: boolean }[] = [];
  refusal: { code: string; operationId?: string } | null = null;
  /** What the list reports as active, when a test needs it to lag behind the rows. */
  listedActive: CodexRateLimitResetOperationView | null | undefined = undefined;

  constructor() {
    apiMock.mockImplementation(((path: string, options?: { method?: string; body?: unknown }) =>
      this.handle(path, options ?? {})) as never);
  }

  posts(): Call[] {
    return this.calls.filter((call) => call.method === 'POST');
  }

  /** The accounts the operations read has been asked about. */
  listed(): Set<string> {
    return new Set(this.calls.filter((call) => call.path.startsWith(LIST)).map((call) => call.path.slice(LIST.length)));
  }

  reads(id: string): Call[] {
    return this.calls.filter((call) => call.method === 'GET' && call.path === `${BASE}/${id}`);
  }

  advance(id: string, status: CodexRateLimitResetOperationStatus, overrides: Parameters<typeof resetOperation>[1] = {}) {
    const current = this.ops.get(id)!;
    this.ops.set(
      id,
      resetOperation(status, {
        id,
        clientRequestId: current.clientRequestId,
        accountFingerprint: current.accountFingerprint,
        ...overrides,
      }),
    );
  }

  private async handle(path: string, options: { method?: string; body?: unknown }): Promise<unknown> {
    const method = options.method ?? 'GET';
    this.calls.push({ method, path, body: options.body as Record<string, unknown> | undefined });
    if (method === 'POST' && path === BASE) {
      return this.create(options.body as { clientRequestId: string; accountFingerprint: string });
    }
    if (method === 'GET' && path.startsWith(LIST)) {
      const rows = [...this.ops.values()].filter((op) => op.accountFingerprint === path.slice(LIST.length));
      const active =
        this.listedActive !== undefined ? this.listedActive : (rows.find((op) => ACTIVE.has(op.status)) ?? null);
      return { active: withTwins(active), latest: withTwins(rows.at(-1) ?? null) };
    }
    if (method === 'GET' && path.startsWith(`${BASE}/`)) {
      const op = this.ops.get(decodeURIComponent(path.slice(BASE.length + 1)));
      if (!op) throw new ApiError('operation not found', 404);
      return withTwins(op);
    }
    throw new Error(`unexpected ${method} ${path}`);
  }

  private async create(body: { clientRequestId: string; accountFingerprint: string }): Promise<unknown> {
    if (this.refusal) throw new ApiError('Conflict', 409, this.refusal.code, { ...this.refusal });
    const fault = this.faults.shift();
    let op = [...this.ops.values()].find((row) => row.clientRequestId === body.clientRequestId);
    const replayed = op !== undefined;
    if (!op && (!fault || fault.landed)) {
      this.inserted += 1;
      op = resetOperation('PENDING', {
        id: `Op${this.inserted}`,
        clientRequestId: body.clientRequestId,
        accountFingerprint: body.accountFingerprint,
      });
      this.ops.set(op.id, op);
    }
    if (fault?.kind === 'lose') throw new TypeError('Failed to fetch');
    if (fault?.kind === 'hang') return new Promise(() => {});
    return { operation: withTwins(op!), replayed };
  }
}

const TIMING = { ...CODEX_RESET_CLIENT_TIMING, retryDelaysMs: [...CODEX_RESET_CLIENT_TIMING.retryDelaysMs] };
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let client: QueryClient;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  apiMock.mockReset();
  localStorage.clear();
  Object.assign(CODEX_RESET_CLIENT_TIMING, { pollMs: 25, retryDelaysMs: [10, 10], postTimeoutMs: 2_000 });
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
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(async () => {
  await act(async () => clearToasts());
  await unmount();
  document.body.innerHTML = '';
  Object.assign(CODEX_RESET_CLIENT_TIMING, TIMING);
  vi.unstubAllGlobals();
});

async function mount(
  runner: CodexResetRunner,
  reset = true,
  account?: PlanUsageAccount,
  model?: string,
  accountSlot?: string,
  others?: PlanUsageOtherAccounts,
): Promise<void> {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const mounted = root;
  await act(async () => {
    mounted.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <PlanUsageIndicator
            usage={accountSlot ? runner.planUsage!.codex!.accounts![accountSlot]! : runner.planUsage!.codex!}
            model={model}
            reset={reset ? { runner, workspaceId: 'Workspace1', accountSlot } : undefined}
            account={account}
            others={others}
          />
          <ToastViewport />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await pause();
}

/** Unmounting and mounting again is what a reload does to this component: only localStorage survives. */
async function unmount(): Promise<void> {
  if (!root) return;
  const current = root;
  root = null;
  await act(async () => current.unmount());
  container?.remove();
  container = null;
  document.body.innerHTML = '';
}

// A mounted tree in jsdom is slow on a loaded machine. A test that times out keeps running in
// the background and its unmount would clear the next test's page, so the budget is generous and
// every wait gives up well inside it.
vi.setConfig({ testTimeout: 60_000 });

const pause = (ms = 0) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

async function until(what: string, predicate: () => boolean, timeoutMs = 20_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${what}; the page says: ${document.body.textContent}`);
    }
    await pause(10);
  }
}

const pill = () => document.querySelector<HTMLButtonElement>('button.composer-usage')!;
/** A dialog by its accessible name: the text of what it is labelled by. */
const dialogNamed = (name: string) =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).find(
    (each) => document.getElementById(each.getAttribute('aria-labelledby') ?? '')?.textContent === name,
  ) ?? null;
/** The popover's body, where a press puts focus: inside the dialog its "Plan usage" title names. */
const usagePanel = () => dialogNamed('Plan usage')?.querySelector<HTMLElement>('.cu-pop') ?? null;
const panelText = () => usagePanel()?.textContent ?? '';
/** A button by its accessible name: its aria-label where it has one ("Use reset credit" on the row's Use), else its words. */
const button = (name: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
    (each) => (each.getAttribute('aria-label') ?? each.textContent?.trim()) === name,
  ) ?? null;
const toastText = () =>
  Array.from(document.querySelectorAll('.toast-viewport'))
    .map((each) => each.textContent)
    .join(' ');

function confirmation(): HTMLElement | null {
  return dialogNamed('Use reset credit?');
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  await pause();
}

async function keydown(element: Element, key: string, init: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  });
  await pause();
}

/** A press on the pill opens the popover with focus moving into it, a frame later; the next press waits for that,
 *  as a person's does (a press inside that frame would have the popover's focus land after it). */
async function openUsage(): Promise<void> {
  pill().focus();
  await click(pill());
  await until(
    'the Plan usage popover, focus inside it',
    () => usagePanel() !== null && pill().getAttribute('aria-expanded') === 'true' && !!usagePanel()?.contains(document.activeElement),
  );
}

async function confirmReset(): Promise<void> {
  await click(button('Use reset credit')!);
  await until('the confirmation', () => button('Use reset') !== null);
  await click(button('Use reset')!);
}

function stored(): Record<string, unknown> | null {
  const raw = localStorage.getItem(`orbit.codexReset:${RESET_RUNNER_ID}:${RESET_FINGERPRINT}`);
  return raw === null ? null : (JSON.parse(raw) as Record<string, unknown>);
}

function remembered(overrides: Partial<CodexResetIntent>): void {
  const intent: CodexResetIntent = {
    v: 1,
    runnerId: RESET_RUNNER_ID,
    accountFingerprint: RESET_FINGERPRINT,
    confirmedAt: new Date().toISOString(),
    clientRequestId: RESET_REQUEST_ID,
    ...overrides,
  };
  localStorage.setItem(`orbit.codexReset:${RESET_RUNNER_ID}:${intent.accountFingerprint}`, JSON.stringify(intent));
}

describe('the Plan usage pill', () => {
  it('opens as a labelled dialog from a press, keeps Tab inside, and hands focus back on Escape', async () => {
    new FakeResetApi();
    await mount(resetRunner(new Date()));
    const trigger = pill();
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger.getAttribute('aria-label')).toBe('Plan usage 92%');
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    await openUsage();
    await until('focus inside the popover', () => document.activeElement === usagePanel());
    const use = button('Use reset credit')!;
    expect(use.disabled).toBe(false);
    expect(use.getAttribute('aria-haspopup')).toBe('dialog');
    await keydown(usagePanel()!, 'Tab');
    expect(document.activeElement).toBe(use);
    await keydown(use, 'Tab');
    expect(document.activeElement).toBe(use);
    await keydown(use, 'Tab', { shiftKey: true });
    expect(document.activeElement).toBe(use);

    await keydown(use, 'Escape');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it('draws the windows, the authoritative count, what the listed credits say about expiry, and the snapshot age', async () => {
    const now = new Date();
    new FakeResetApi();
    // Codex capped the list at one row while reporting four credits.
    await mount(resetRunner(now, {}, resetBlock(now, { rateLimitResetCredits: { availableCount: 4, credits: [resetCredit()] } })));
    await openUsage();
    const text = panelText();
    expect(text).toContain('5h limit92%');
    expect(text).toContain('Weekly limit68%');
    expect(text).toContain('4 reset credits');
    expect(text).not.toContain('1 reset credit');
    expect(text).toContain('Earliest listed expires');
    expect(text).toContain('partial list');
    expect(text).toContain('Updated 2 min ago');
    const section = usagePanel()!.querySelector('section.cu-rc')!;
    expect(document.getElementById(section.getAttribute('aria-labelledby')!)?.textContent).toBe('4 reset credits');
    // One row: Use beside the count, not a full-width button under a card.
    expect(section.querySelector('.cu-rc-card button')?.textContent).toBe('Use');
  });

  it('names the account the windows belong to above them, and how a new session came to it', async () => {
    new FakeResetApi();
    await mount(resetRunner(new Date()), false, {
      label: 'kxugfvukxczwl@mail.com',
      note: 'Automatic — the account whose quota resets soonest',
    });
    await openUsage();
    const account = usagePanel()!.querySelector('.cu-account')!;
    expect(usagePanel()!.firstElementChild).toBe(account);
    expect(account.querySelector('.cu-head')?.textContent).toBe('Accountkxugfvukxczwl@mail.com');
    expect(account.querySelector('.cu-reset')?.textContent).toBe('Automatic — the account whose quota resets soonest');
    expect(panelText()).toContain('5h limit92%');
    await unmount();

    // A picked account has no note, and a runner with one account (or a session off Codex) no line.
    await mount(resetRunner(new Date()), false, { label: 'Default' });
    await openUsage();
    expect(usagePanel()!.querySelector('.cu-account')?.textContent).toBe('AccountDefault');
    await unmount();
    await mount(resetRunner(new Date()), false);
    await openUsage();
    expect(usagePanel()!.querySelector('.cu-account')).toBeNull();
  });
});

describe("the pill's one number", () => {
  type Reading = { utilization: number; hours: number };
  const usage = (now: Date, primary: Reading, secondary: Reading) => ({
    ...resetRunner(now),
    planUsage: {
      codex: {
        provider: 'codex',
        primary: {
          utilization: primary.utilization,
          windowDurationMins: 300,
          resetsAt: new Date(now.getTime() + primary.hours * 3600_000).toISOString(),
        },
        secondary: {
          utilization: secondary.utilization,
          windowDurationMins: 7 * 24 * 60,
          resetsAt: new Date(now.getTime() + secondary.hours * 3600_000).toISOString(),
        },
      },
    },
  });

  it('is the window that stops the login, not the first one', async () => {
    // 6% of the 5-hour window says nothing of a week that is spent.
    await mount(usage(new Date(), { utilization: 6, hours: 2 }, { utilization: 100, hours: 66 }), false);
    expect(pill().getAttribute('aria-label')).toBe('Plan usage 100%');
    expect(pill().classList.contains('spent')).toBe(true);
  });

  it("draws a spent Antigravity bucket's bar full and red, in the share used like every other window", async () => {
    // agy 1.4.12 on 2026-11-01: four buckets with all left, and Gemini 4 Argon's own weekly one spent.
    const later = new Date(Date.now() + 6 * 24 * 3600_000).toISOString();
    const bucket = (id: string, remainingFraction: number) => ({
      id,
      window: id.endsWith('5h') ? '5h' : 'weekly',
      remainingFraction,
      resetTime: later,
    });
    const runner = resetRunner(new Date());
    await mount(
      {
        ...runner,
        planUsage: {
          codex: {
            provider: 'antigravity',
            buckets: [
              bucket('gemini-weekly', 1),
              bucket('gemini-5h', 1),
              bucket('3p-weekly', 1),
              bucket('3p-5h', 1),
              bucket('gemini-argon-wtu-weekly', 0),
            ],
          },
        },
      } as CodexResetRunner,
      false,
    );
    expect(pill().getAttribute('aria-label')).toBe('Plan usage 100%');
    expect(pill().classList.contains('spent')).toBe(true);
    expect(pill().querySelector<HTMLElement>('.composer-usage-fill')!.style.width).toBe('100%');
    await openUsage();
    const bars = [...usagePanel()!.querySelectorAll<HTMLElement>('.runner-util')];
    expect(bars.map((bar) => bar.classList.contains('spent'))).toEqual([false, false, false, false, true]);
    expect(bars.map((bar) => bar.querySelector<HTMLElement>('.runner-util-fill')!.style.width)).toEqual([
      '0%',
      '0%',
      '0%',
      '0%',
      '100%',
    ]);
    expect(usagePanel()!.querySelectorAll('.cu-row')[4].textContent).toMatch(/^gemini-argon-wtu-weeklyWeekly100%/);
  });

  it("is the Antigravity bucket the session's model spends, while the popover keeps every bucket", async () => {
    // The owner's composer on 2026-11-01: Gemini 3.8 Flash read Gemini 4 Argon's spent week.
    const later = new Date(Date.now() + 6 * 24 * 3600_000).toISOString();
    const bucket = (id: string, remainingFraction: number) => ({
      id,
      window: id.endsWith('5h') ? '5h' : 'weekly',
      remainingFraction,
      resetTime: later,
    });
    const runner = {
      ...resetRunner(new Date()),
      planUsage: {
        codex: {
          provider: 'antigravity',
          buckets: [
            bucket('gemini-weekly', 0.97),
            bucket('gemini-5h', 0.93),
            bucket('3p-weekly', 1),
            bucket('3p-5h', 1),
            bucket('gemini-argon-wtu-weekly', 0),
          ],
        },
      },
    } as CodexResetRunner;
    await mount(runner, false, undefined, 'gemini-3.8-flash');
    expect(pill().getAttribute('aria-label')).toBe('Plan usage 7%');
    expect(pill().classList.contains('spent')).toBe(false);
    await openUsage();
    expect(usagePanel()!.querySelectorAll('.cu-row')).toHaveLength(5);
    expect(usagePanel()!.querySelectorAll('.cu-row')[4].textContent).toMatch(/^gemini-argon-wtu-weeklyWeekly100%/);
    await unmount();
    await mount(runner, false, undefined, 'claude-opus-5-5');
    expect(pill().getAttribute('aria-label')).toBe('Plan usage 0%');
    await unmount();
    await mount(runner, false, undefined, 'gemini-4-argon');
    expect(pill().getAttribute('aria-label')).toBe('Plan usage 100%');
    expect(pill().classList.contains('spent')).toBe(true);
  });

  it("weighs another Antigravity account by the buckets the session's model spends", async () => {
    const bucket = (id: string, remainingFraction: number) => ({ id, window: id.endsWith('5h') ? '5h' : 'weekly', remainingFraction });
    const own = { provider: 'antigravity', buckets: [bucket('gemini-5h', 0.21), bucket('3p-weekly', 1)] };
    const theirs = { provider: 'antigravity', buckets: [bucket('gemini-5h', 0.94), bucket('3p-weekly', 0)] };
    const runner = { ...resetRunner(new Date()), planUsage: { codex: own } } as CodexResetRunner;
    const others = { accounts: [{ id: 'paul', label: 'paul', usage: theirs }], onSwitch: vi.fn() } as PlanUsageOtherAccounts;
    await mount(runner, false, undefined, 'gemini-4-neon', undefined, others);
    await openUsage();
    expect(usagePanel()!.querySelector('.cu-acct-use')?.textContent).toBe('5h 6%');
    expect(button('Switch to paul')!.disabled).toBe(false);
    await unmount();
    await mount(runner, false, undefined, 'claude-opus-5-5', undefined, others);
    await openUsage();
    expect(usagePanel()!.querySelector('.cu-acct-use')?.textContent).toBe('Weekly 100%');
    expect(button('Switch to paul')!.disabled).toBe(true);
  });

  it('reads a window past its reset as the fresh one it now is, on the pill and in the popover', async () => {
    await mount(usage(new Date(), { utilization: 100, hours: -1 }, { utilization: 59, hours: 66 }), false);
    expect(pill().getAttribute('aria-label')).toBe('Plan usage 59%');
    await openUsage();
    const rows = [...usagePanel()!.querySelectorAll('.cu-row')].map((row) => row.textContent);
    expect(rows[0]).toBe('5h limit0%');
    expect(rows[1]).toMatch(/^Weekly limit59%Resets /);
  });
});

describe("a Claude login's popover", () => {
  const hours = (n: number) => new Date(Date.now() + n * 3600_000).toISOString();
  const claude = (planUsage: PlanUsageSnapshot) => ({ planUsage: { codex: planUsage } }) as unknown as CodexResetRunner;

  it('adds the model-scoped weekly limits and extra usage, and points a nearly-used week to claude.ai', async () => {
    await mount(
      claude({
        provider: 'claude',
        sevenDay: { utilization: 95, resetsAt: hours(60) },
        modelLimits: [{ model: 'Fable', utilization: 12, resetsAt: hours(60), active: false }],
        extraUsage: { enabled: false, currency: 'USD', exponent: 2, usedMinor: 0 },
        resetGrants: { eligible: false, ineligibleReason: 'surface', resetsLeft: 0 },
      }),
      false,
    );
    // The scoped limit is display only: the pill still names the all-models week.
    expect(pill().getAttribute('aria-label')).toBe('Plan usage 95%');
    await openUsage();
    const rows = [...usagePanel()!.querySelectorAll('.cu-row')].map((row) => row.textContent);
    expect(rows[0]).toMatch(/^Weekly · all models95%Resets /);
    expect(rows[1]).toMatch(/^Weekly · Fable12%Resets /);
    expect(rows[2]).toBe('Extra usageOff');
    expect(panelText()).toContain('If your plan includes a weekly reset, you can use it on claude.ai.');
    expect(usagePanel()!.querySelector('a')?.getAttribute('href')).toBe('https://claude.ai/settings/usage');
  });

  it('names the usable resets when the endpoint offers them, and says nothing below the line', async () => {
    const grants = { eligible: true, resetsLeft: 2 };
    await mount(claude({ provider: 'claude', sevenDay: { utilization: 91, resetsAt: hours(60) }, resetGrants: grants }), false);
    await openUsage();
    expect(panelText()).toContain('You have 2 weekly resets to use on claude.ai.');
    await unmount();
    await mount(claude({ provider: 'claude', sevenDay: { utilization: 40, resetsAt: hours(60) }, resetGrants: grants }), false);
    await openUsage();
    expect(panelText()).not.toContain('claude.ai');
  });
});

describe('confirming a reset', () => {
  it('asks first with focus on Cancel, and a double press of Use reset sends one create under one clientRequestId', async () => {
    const server = new FakeResetApi();
    await mount(resetRunner(new Date()));
    await openUsage();
    await click(button('Use reset credit')!);
    await until('the confirmation', () => confirmation() !== null);
    const dialog = confirmation()!;
    const labelId = dialog.getAttribute('aria-labelledby')!;
    // Modal: while it is open, the page under it — the pill and the entry in the popover it opened from — is
    // hidden from assistive technology (live regions, such as the card's status line, keep being announced).
    expect(pill().closest('[aria-hidden="true"]')).not.toBeNull();
    expect(button('Use reset credit')?.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(dialog.closest('[aria-hidden="true"]')).toBeNull();
    expect(dialog.querySelector(`[id="${labelId}"]`)?.textContent).toBe('Use reset credit?');
    expect(dialog.textContent).toContain(
      'This consumes 1 earned credit and resets eligible Codex usage windows. This action can’t be undone.',
    );
    expect(dialog.textContent).toContain('Current usage92% → reset');
    expect(dialog.textContent).toContain('Your conversations and their context aren’t affected.');
    await until('focus on Cancel', () => document.activeElement === button('Cancel'));

    await click(button('Cancel')!);
    await until('the confirmation to close', () => confirmation() === null);
    expect(server.posts()).toHaveLength(0);
    expect(stored()).toBeNull();
    await until('focus back on the entry', () => document.activeElement === button('Use reset credit'));
    expect(pill().getAttribute('aria-expanded')).toBe('true');

    await click(button('Use reset credit')!);
    await until('the confirmation', () => button('Use reset') !== null);
    const useReset = button('Use reset')!;
    await act(async () => {
      useReset.click();
      useReset.click();
    });
    await until('the operation to be followed', () => server.reads('Op1').length > 0);
    expect(server.posts()).toHaveLength(1);
    const body = server.posts()[0].body!;
    // The browser sends its own request id and the fingerprint it confirmed against — never a provider key.
    expect(Object.keys(body).sort()).toEqual(['accountFingerprint', 'accountSlot', 'clientRequestId', 'workspaceId']);
    expect(body.clientRequestId).toMatch(UUID);
    expect(body).toMatchObject({
      accountFingerprint: RESET_FINGERPRINT,
      accountSlot: 'default',
      workspaceId: 'Workspace1',
    });
    // One account on the runner: the confirmation needs no line naming it.
    expect(dialog.textContent).not.toContain('Account');
    expect(server.inserted).toBe(1);
    expect(stored()).toMatchObject({ clientRequestId: body.clientRequestId, operationId: 'Op1' });
    await until('focus on the status line', () => document.activeElement?.getAttribute('role') === 'status');
  });

  it('follows the operation through pending, a recoverable error and the refresh to success, then refreshes usage', async () => {
    const server = new FakeResetApi();
    await mount(resetRunner(new Date()));
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await openUsage();
    await confirmReset();
    await until('pending', () => panelText().includes('Starting reset…'));
    expect(panelText()).toContain('No credit has been used yet.');
    expect(pill().getAttribute('aria-label')).toBe('Plan usage 92%, reset in progress');
    expect(button('Use reset credit')).toBeNull();

    server.advance('Op1', 'CONSUMING', { lastErrorCode: 'PROVIDER_TIMEOUT' });
    await until('the recoverable error', () =>
      panelText().includes('Codex took too long to answer. Retrying the same request, so at most 1 credit is used.'),
    );
    server.advance('Op1', 'REFRESHING');
    await until('the refresh', () => panelText().includes('Limits reset — refreshing usage…'));
    server.advance('Op1', 'SUCCEEDED');
    await until('success', () => panelText().includes('Usage limits reset1 credit used. Plan usage has been refreshed.'));
    await until('the announcement', () => toastText().includes('Usage limits reset. 1 credit used. Plan usage has been refreshed.'));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['runners'] });
    expect(pill().getAttribute('aria-label')).toBe('Plan usage 92%');
    expect(stored()).toMatchObject({ operationId: 'Op1', settledAt: expect.any(String) });
    expect(server.posts()).toHaveLength(1);
    expect(server.inserted).toBe(1);

    await click(button('Dismiss')!);
    expect(stored()).toBeNull();
    await until('the entry to come back', () => button('Use reset credit') !== null);
    await until('focus on the entry that replaced Dismiss', () => document.activeElement === button('Use reset credit'));
  });

  it('sends an unanswered create again under the same clientRequestId, and it becomes the one operation', async () => {
    for (const landed of [true, false]) {
      const server = new FakeResetApi();
      server.faults.push({ kind: 'lose', landed });
      await mount(resetRunner(new Date()));
      await openUsage();
      await confirmReset();
      await until('the resend to be answered', () => server.reads('Op1').length > 0);
      const [first, second] = server.posts();
      expect(server.posts()).toHaveLength(2);
      expect(second.body!.clientRequestId).toBe(first.body!.clientRequestId);
      expect(server.inserted).toBe(1);
      await until('pending', () => panelText().includes('Starting reset…'));
      await unmount();
      localStorage.clear();
    }
  });

  it('hands Retry to the user once automatic resends run out, and Retry still reuses the id', async () => {
    const server = new FakeResetApi();
    server.faults.push(
      { kind: 'lose', landed: false },
      { kind: 'lose', landed: false },
      { kind: 'lose', landed: false },
    );
    await mount(resetRunner(new Date()));
    await openUsage();
    await confirmReset();
    await until('the unanswered notice', () => panelText().includes('Couldn’t confirm the reset request'));
    expect(panelText()).toContain('Retry sends the same request, so at most 1 credit is used.');
    expect(panelText()).not.toContain('No credit was used');
    expect(server.posts()).toHaveLength(3);
    expect(server.inserted).toBe(0);

    await click(button('Retry')!);
    await until('the operation', () => server.reads('Op1').length > 0);
    expect(server.posts()).toHaveLength(4);
    expect(new Set(server.posts().map((post) => post.body!.clientRequestId)).size).toBe(1);
    expect(server.inserted).toBe(1);
  });

  it('picks a confirmation back up after a reload: resends while unanswered, and only follows once answered', async () => {
    const server = new FakeResetApi();
    server.faults.push({ kind: 'hang', landed: true });
    const runner = resetRunner(new Date());
    await mount(runner);
    await openUsage();
    await confirmReset();
    await until('the create', () => server.posts().length === 1);
    const requestId = server.posts()[0].body!.clientRequestId;
    expect(stored()).toMatchObject({ clientRequestId: requestId });
    expect(stored()).not.toHaveProperty('operationId');

    await unmount();
    await mount(runner);
    await until('the resend', () => server.posts().length === 2);
    expect(server.posts()[1].body!.clientRequestId).toBe(requestId);
    await until('the stored operation', () => stored()?.operationId === 'Op1');
    expect(server.inserted).toBe(1);

    await unmount();
    const readsBefore = server.reads('Op1').length;
    await mount(runner);
    await until('following the stored operation', () => server.reads('Op1').length > readsBefore);
    expect(server.posts()).toHaveLength(2);
    await openUsage();
    await until('pending', () => panelText().includes('Starting reset…'));
    expect(button('Use reset credit')).toBeNull();
  });

  it('after the consume deadline, looks an unanswered confirmation up instead of sending it again', async () => {
    const server = new FakeResetApi();
    server.ops.set('Op7', resetOperation('SUCCEEDED', { id: 'Op7' }));
    remembered({ confirmedAt: new Date(Date.now() - 11 * 60_000).toISOString() });
    await mount(resetRunner(new Date()));
    await until('the lookup', () => stored()?.operationId === 'Op7');
    expect(server.posts()).toHaveLength(0);
  });

  it('follows the operation in the way when the create is refused as already in flight, creating nothing', async () => {
    const server = new FakeResetApi();
    server.ops.set('Op9', resetOperation('CONSUMING', { id: 'Op9', clientRequestId: OTHER_REQUEST_ID }));
    server.listedActive = null;
    server.refusal = { code: 'OPERATION_IN_FLIGHT', operationId: 'Op9' };
    await mount(resetRunner(new Date()));
    await openUsage();
    await confirmReset();
    await until('the operation in the way', () => panelText().includes('Using reset credit…'));
    expect(server.inserted).toBe(0);
    expect(server.reads('Op9').length).toBeGreaterThan(0);
    expect(stored()).toMatchObject({ operationId: 'Op9' });
    expect(stored()).not.toHaveProperty('clientRequestId');
  });

  it('says a refused create used no credit, and an account override takes the entry away', async () => {
    const server = new FakeResetApi();
    server.refusal = { code: 'NO_CREDIT_AVAILABLE' };
    await mount(resetRunner(new Date()));
    await openUsage();
    await confirmReset();
    await until('the refusal', () => panelText().includes('Couldn’t start the reset'));
    expect(panelText()).toContain('No reset credits available. No credit was used.');
    expect(stored()).toBeNull();
    await click(button('Dismiss')!);
    await until('the entry', () => button('Use reset credit') !== null);

    server.refusal = { code: 'ACCOUNT_OVERRIDE' };
    await confirmReset();
    await until('the override', () => panelText().includes("This workspace doesn't run on the runner's own Codex sign-in"));
    await click(button('Dismiss')!);
    await until('the section to go', () => usagePanel()!.querySelector('.cu-rc') === null);
    expect(button('Use reset credit')).toBeNull();
    // Nothing is left to focus in the section, so focus stays in the popover rather than the page.
    await until('focus back on the popover', () => document.activeElement === usagePanel());
    expect(server.inserted).toBe(0);
  });
});

describe('every result an operation can come to', () => {
  const results: { name: string; op: CodexRateLimitResetOperationView; title: string; says: string }[] = [
    { name: 'reset', op: resetOperation('SUCCEEDED'), title: 'Usage limits reset', says: '1 credit used. Plan usage has been refreshed.' },
    {
      name: 'alreadyRedeemed',
      op: resetOperation('SUCCEEDED', { outcome: 'alreadyRedeemed' }),
      title: 'Usage limits reset',
      says: 'Codex had already applied this reset, so no extra credit was used.',
    },
    { name: 'nothingToReset', op: resetOperation('NOTHING_TO_RESET'), title: 'Nothing to reset', says: 'No credit was used.' },
    { name: 'noCredit', op: resetOperation('NO_CREDIT'), title: 'No reset credit available', says: 'No credit was used.' },
    {
      name: 'a failed refresh after the consume',
      op: resetOperation('REFRESH_FAILED'),
      title: 'Limits reset — usage not refreshed',
      says: "Codex used 1 credit and reset your eligible usage windows, but Orbit couldn't read the updated usage.",
    },
    {
      name: 'a failed refresh after an account change',
      op: resetOperation('REFRESH_FAILED', { outcome: 'alreadyRedeemed', failureCode: 'ACCOUNT_CHANGED' }),
      title: 'Limits reset — usage not refreshed',
      says: "because the runner's Codex account changed",
    },
    {
      name: 'an account change before the consume',
      op: resetOperation('NOT_ATTEMPTED', { failureCode: 'ACCOUNT_CHANGED' }),
      title: 'Codex account changed',
      says: 'No credit was used.',
    },
    {
      name: 'a runner that never picked it up',
      op: resetOperation('NOT_ATTEMPTED', { failureCode: 'CONSUME_EXPIRED' }),
      title: "Reset didn't start",
      says: 'No credit was used.',
    },
    {
      name: 'a lost result',
      op: resetOperation('UNRESOLVED'),
      title: 'Result unknown',
      says: 'A credit may have been used — check the count once usage refreshes.',
    },
  ];
  for (const result of results) {
    it(`draws ${result.name} and announces it once`, async () => {
      const server = new FakeResetApi();
      server.ops.set(result.op.id, result.op);
      remembered({ operationId: result.op.id });
      await mount(resetRunner(new Date()));
      await openUsage();
      await until(result.name, () => panelText().includes(result.title));
      expect(panelText()).toContain(result.says);
      if (result.op.consumeState === 'CONFIRMED' && result.op.refreshState !== 'NOT_REQUIRED') {
        expect(panelText()).not.toContain('No credit was used');
      }
      expect(button('Dismiss')).not.toBeNull();
      expect(button('Use reset credit')).toBeNull();
      await until('the announcement', () => toastText().includes(result.title));
      expect(stored()).toMatchObject({ settledAt: expect.any(String) });
      expect(server.posts()).toHaveLength(0);
    });
  }

  it('keeps a pending reset honest when the runner is offline or its Codex account changed', async () => {
    new FakeResetApi().ops.set('Op1', resetOperation('PENDING'));
    remembered({ operationId: 'Op1' });
    await mount(resetRunner(new Date(), { online: false }));
    await openUsage();
    await until('offline', () =>
      panelText().includes('Waiting for the runner to come back online. No credit has been used yet.'),
    );
    await unmount();

    new FakeResetApi().ops.set('Op1', resetOperation('PENDING'));
    const now = new Date();
    await mount(resetRunner(now, {}, resetBlock(now, { accountFingerprint: OTHER_FINGERPRINT })));
    await openUsage();
    await until('the account change', () =>
      panelText().includes("The runner's Codex account changed, so this reset will stop without using a credit."),
    );
  });
});

describe('the reset entry', () => {
  const at = () => new Date();
  const rules: { name: string; runner: () => CodexResetRunner; reason: string; also?: string }[] = [
    { name: 'the runner is offline', runner: () => resetRunner(at(), { online: false }), reason: 'The runner is offline.' },
    {
      name: 'the snapshot is stale',
      runner: () => {
        const now = at();
        return resetRunner(now, {}, resetBlock(now, { fetchedAt: new Date(now.getTime() - 20 * 60_000).toISOString() }));
      },
      reason: 'Usage is out of date. Waiting for the runner to refresh it.',
      also: 'Updated 20 min ago · out of date',
    },
    {
      name: 'the runner lacks the capability',
      runner: () => resetRunner(at(), { capabilities: [] }),
      reason: 'Update this runner to use reset credits.',
    },
    { name: 'there is no lease', runner: () => resetRunner(at(), { heartbeatLeaseOwner: null }), reason: "The runner hasn't checked in yet." },
    { name: 'the runner is draining', runner: () => resetRunner(at(), { heartbeatDraining: true }), reason: 'The runner is restarting.' },
    {
      name: 'Codex reports no credit summary',
      runner: () => {
        const now = at();
        return resetRunner(now, {}, resetBlock(now, { support: 'CREDITS_UNAVAILABLE', rateLimitResetCredits: null }));
      },
      reason: "Codex isn't reporting reset credits right now.",
      also: 'Reset credits · count unavailable',
    },
  ];
  for (const rule of rules) {
    it(`is disabled with a named reason when ${rule.name}`, async () => {
      const server = new FakeResetApi();
      await mount(rule.runner());
      await openUsage();
      const use = button('Use reset credit')!;
      expect(use.disabled).toBe(true);
      expect(document.getElementById(use.getAttribute('aria-describedby')!)?.textContent).toBe(rule.reason);
      if (rule.also) expect(panelText()).toContain(rule.also);
      await click(use);
      expect(confirmation()).toBeNull();
      expect(server.posts()).toHaveLength(0);
    });
  }

  it('hides the reset section when there are no credits, keeping the usage windows', async () => {
    const server = new FakeResetApi();
    const now = at();
    await mount(resetRunner(now, {}, resetBlock(now, { rateLimitResetCredits: { availableCount: 0, credits: [] } })));
    await openUsage();
    expect(usagePanel()!.querySelector('.cu-rc')).toBeNull();
    expect(button('Use reset credit')).toBeNull();
    expect(panelText()).toContain('5h limit92%');
    expect(panelText()).toContain('Weekly limit68%');
    expect(panelText()).toContain('Resets ');
    expect(server.posts()).toHaveLength(0);
  });

  it('is not drawn for an unsupported sign-in, an older runner, or a session off the built-in Codex', async () => {
    const now = new Date();
    const cases: [CodexResetRunner, boolean][] = [
      [resetRunner(now, {}, resetBlock(now, { support: 'UNSUPPORTED_AUTH', accountFingerprint: undefined, rateLimitResetCredits: null })), true],
      [resetRunner(now, {}, null), true],
      [resetRunner(now), false],
    ];
    for (const [runner, reset] of cases) {
      const server = new FakeResetApi();
      await mount(runner, reset);
      await openUsage();
      expect(panelText()).toContain('5h limit');
      expect(usagePanel()!.querySelector('.cu-rc')).toBeNull();
      expect(server.calls).toHaveLength(0);
      await unmount();
    }
  });

  it('follows a reset already in flight from elsewhere instead of offering a second one', async () => {
    const server = new FakeResetApi();
    server.ops.set('Op5', resetOperation('REFRESHING', { id: 'Op5', clientRequestId: OTHER_REQUEST_ID }));
    await mount(resetRunner(new Date()));
    await openUsage();
    await until('the reset in flight', () => panelText().includes('Limits reset — refreshing usage…'));
    expect(button('Use reset credit')).toBeNull();
    expect(pill().getAttribute('aria-label')).toBe('Plan usage 92%, reset in progress');
    expect(server.posts()).toHaveLength(0);
  });

  it('is disabled with the reason while the latest reset may have used a credit no read since has confirmed', async () => {
    const server = new FakeResetApi();
    const now = new Date();
    // Settled a minute ago; resetRunner's block was read two minutes ago, before it.
    const completedAt = new Date(now.getTime() - 60_000).toISOString();
    server.ops.set('Op1', { ...resetOperation('UNRESOLVED'), updatedAt: completedAt, completedAt });
    await mount(resetRunner(now));
    await openUsage();
    await until('the unrefreshed reset', () => panelText().includes(t(CODEX_RESET_UNREFRESHED_SPEND_REASON)));
    const use = button('Use reset credit')!;
    expect(use.disabled).toBe(true);
    expect(document.getElementById(use.getAttribute('aria-describedby')!)?.textContent).toBe(
      t(CODEX_RESET_UNREFRESHED_SPEND_REASON),
    );
    // The block itself is fresh, so nothing on the card calls it out of date.
    expect(panelText()).toContain('Updated 2 min ago');
    expect(panelText()).not.toContain('out of date');
    await click(use);
    expect(confirmation()).toBeNull();
    expect(server.posts()).toHaveLength(0);
  });
});

describe('the other accounts', () => {
  /** The rows under the windows, each as it reads. */
  const rows = () =>
    Array.from(usagePanel()!.querySelectorAll<HTMLElement>('.cu-acct')).map((row) => row.textContent);
  const accountsOf = (runner: ReturnType<typeof resetAccountsRunner>) => [
    { id: WORK_SLOT, label: 'work@example.com', usage: runner.planUsage!.codex!.accounts![WORK_SLOT]! },
    { id: SIDE_SLOT, label: 'side@example.com', usage: runner.planUsage!.codex!.accounts![SIDE_SLOT]! },
  ];

  it("draws a line each and only the session account's reset, asking about no other account's credits", async () => {
    const server = new FakeResetApi();
    const runner = resetAccountsRunner(new Date());
    await mount(runner, true, { label: 'Default' }, undefined, undefined, { accounts: accountsOf(runner), onSwitch: () => {} });
    await openUsage();
    expect(usagePanel()!.querySelectorAll('section.cu-rc')).toHaveLength(1);
    expect(usagePanel()!.querySelector('.cu-rc-count')?.textContent).toBe('1 reset credit');
    expect(usagePanel()!.querySelector('.cu-accts > .cu-label')?.textContent).toBe('Other accounts');
    // The window that stops each: Work's spent week, Side's week over its 5h.
    expect(rows()).toEqual(['work@example.comWeekly 100%', 'side@example.comWeekly 21%']);
    expect(usagePanel()!.querySelector('.cu-acct-use b.spent')?.textContent).toBe('100%');
    // A spent account would stop the session at once; Switch is an icon-only button so reset times fit.
    const workSwitch = button('Switch to work@example.com')!;
    const sideSwitch = button('Switch to side@example.com')!;
    expect(workSwitch.disabled).toBe(true);
    expect(sideSwitch.disabled).toBe(false);
    expect(workSwitch.classList.contains('orbit-button-icon-only')).toBe(true);
    expect(sideSwitch.classList.contains('orbit-button-icon-only')).toBe(true);
    expect(sideSwitch.querySelector('svg.cu-acct-switch-icon')).not.toBeNull();
    expect(button('Use reset credit')).not.toBeNull();
    await until('the operations read', () => server.listed().size === 1);
    await pause(50);
    expect(server.listed()).toEqual(new Set([RESET_FINGERPRINT]));
  });

  it('hands Switch the account, spins while it moves, and offers Sign in for a signed-out one', async () => {
    new FakeResetApi();
    const runner = resetAccountsRunner(new Date());
    const onSwitch = vi.fn();
    const [work, side] = accountsOf(runner);
    await mount(runner, true, { label: 'Default' }, undefined, undefined, {
      accounts: [{ ...work, signedOut: true }, side],
      onSwitch,
    });
    await openUsage();
    expect(rows()).toEqual(['work@example.comSigned outSign in', 'side@example.comWeekly 21%']);
    await click(button('Switch to side@example.com')!);
    expect(onSwitch).toHaveBeenCalledWith(SIDE_SLOT, false);
    await click(button('Sign in to work@example.com')!);
    expect(onSwitch).toHaveBeenLastCalledWith(WORK_SLOT, true);
    await unmount();

    await mount(runner, true, { label: 'Default' }, undefined, undefined, { accounts: [work, side], onSwitch, switching: SIDE_SLOT });
    await openUsage();
    expect(rows()).toEqual(['work@example.comWeekly 100%', 'side@example.comWeekly 21%']);
    expect(button('Switch to work@example.com')!.disabled).toBe(true);
    const busy = button('Switching to side@example.com')!;
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(busy.getAttribute('data-loading')).toBe('true');
    expect(busy.classList.contains('orbit-button-icon-only')).toBe(true);
  });

  it("reads the time a window resets today, the day otherwise, and offers no Switch where the runner can't move the session", async () => {
    new FakeResetApi();
    const now = new Date();
    const runner = resetAccountsRunner(now);
    const [work, side] = accountsOf(runner);
    const later = new Date(now.getTime() + 60_000);
    const sameDay = later.getDate() === now.getDate();
    const nextWeek = new Date(now.getTime() + 3 * 24 * 3600_000);
    const at = (snapshot: typeof side.usage, iso: string) => ({ ...snapshot, secondary: { ...snapshot.secondary!, resetsAt: iso } });
    await mount(runner, true, { label: 'Default' }, undefined, undefined, {
      accounts: [
        { ...work, usage: { ...work.usage, secondary: { ...work.usage.secondary!, utilization: 50 } } },
        { ...side, usage: at(side.usage, nextWeek.toISOString()) },
      ],
    });
    await openUsage();
    const day = nextWeek.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    expect(rows()).toEqual(['work@example.comWeekly 50%', `side@example.comWeekly 21% · resets ${day}`]);
    expect(usagePanel()!.querySelector('.cu-acct button')).toBeNull();
    await unmount();

    if (!sameDay) return;
    await mount(runner, true, { label: 'Default' }, undefined, undefined, {
      accounts: [{ ...side, usage: at(side.usage, later.toISOString()) }],
    });
    await openUsage();
    expect(rows()[0]).toMatch(/^side@example\.comWeekly 21% · resets \d{1,2}:\d{2} (AM|PM)$/);
  });

  it('names the account in the confirmation where the runner has several', async () => {
    new FakeResetApi();
    await mount(resetAccountsRunner(new Date()), true, { label: 'Default' });
    await openUsage();
    await click(button('Use reset credit')!);
    await until('the confirmation', () => confirmation() !== null);
    expect(confirmation()!.textContent).toContain('AccountDefault');
    expect(confirmation()!.textContent).toContain('Current usage92% → reset');
  });
});
