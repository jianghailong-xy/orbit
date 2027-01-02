// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminBillingAccountView, AdminBillingEntryPage } from '@orbit/shared';
import { ApiError } from '../api';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    api: vi.fn(),
  };
});
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));

const { api } = await import('../api');
const { AdminBillingPage } = await import('./AdminBillingPage');

let accounts: AdminBillingAccountView[];
let entriesByAccount: Record<string, AdminBillingEntryPage>;
let posts: Array<{ path: string; body: unknown }>;
let deletes: Array<{ path: string }>;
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
      <MemoryRouter initialEntries={['/admin/billing']}>
        <QueryClientProvider client={client}>
          <AdminBillingPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}

function dialog(): HTMLElement {
  const el = document.body.querySelector<HTMLElement>('[role="dialog"]');
  if (!el) throw new Error('Expected dialog to be open');
  return el;
}

async function click(el: Element | null): Promise<void> {
  if (!el) throw new Error('Expected element to click');
  await act(async () => {
    (el as HTMLElement).click();
  });
  await settle();
}

async function setInput(el: HTMLInputElement | null, value: string): Promise<void> {
  if (!el) throw new Error('Expected input element');
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const fn of Object.values(toast)) fn.mockReset();
  posts = [];
  deletes = [];
  accounts = [
    { id: 'acc-free-new', kind: 'PERSONAL', name: 'Alice Free', email: 'alice@example.test', plan: 'FREE', currency: null, available: null },
    { id: 'acc-pro-usd', kind: 'PERSONAL', name: 'Bob Pro', email: 'bob@example.test', plan: 'PRO', currency: 'USD', available: 12.5 },
    { id: 'acc-neg', kind: 'PERSONAL', name: 'Carol Neg', email: 'carol@example.test', plan: 'FREE', currency: 'USD', available: -0.6 },
    { id: 'acc-team-unstarted', kind: 'TEAM', name: 'Unstarted Team', email: null, plan: null, currency: null, available: null },
    { id: 'acc-team-cny', kind: 'TEAM', name: 'CNY Team', email: null, plan: 'TEAM', currency: 'CNY', available: 100 },
  ];
  entriesByAccount = {
    'acc-free-new': { entries: [], nextBefore: null },
    'acc-pro-usd': {
      entries: [
        { id: 'e1', kind: 'GRANT', at: '2027-01-01T00:00:00.000Z', currency: 'USD', amount: 20, coreHours: null, reason: 'Trial credit', actor: 'Admin User' },
      ],
      nextBefore: null,
    },
    'acc-neg': { entries: [], nextBefore: null },
    'acc-team-unstarted': { entries: [], nextBefore: null },
    'acc-team-cny': { entries: [], nextBefore: null },
  };

  vi.mocked(api).mockReset().mockImplementation(async (path, opts) => {
    if (path === '/admin/accounts/billing' && !opts?.method) return structuredClone(accounts);
    const match = /^\/admin\/accounts\/([^/]+)\/billing\/entries$/.exec(path);
    if (match && !opts?.method) return structuredClone(entriesByAccount[decodeURIComponent(match[1])] ?? { entries: [], nextBefore: null });
    const grantMatch = /^\/admin\/accounts\/([^/]+)\/grants$/.exec(path);
    if (grantMatch && opts?.method === 'POST') {
      const id = decodeURIComponent(grantMatch[1]);
      const body = opts.body as { amount: number; currency: 'USD' | 'CNY'; reason: string };
      posts.push({ path, body });
      const row = accounts.find((a) => a.id === id);
      if (row) {
        row.currency = body.currency;
        row.available = (row.available ?? 0) + body.amount;
      }
      return { entryId: 'new-entry', currency: body.currency, balance: row?.available ?? body.amount, available: row?.available ?? body.amount };
    }
    const planMatch = /^\/admin\/accounts\/([^/]+)\/plan$/.exec(path);
    if (planMatch && opts?.method === 'POST') {
      const id = decodeURIComponent(planMatch[1]);
      const body = opts.body as { plan: 'PRO' | 'TEAM'; seats?: number; currency: 'USD' | 'CNY' };
      posts.push({ path, body });
      const row = accounts.find((a) => a.id === id);
      if (row) {
        row.plan = body.plan;
        if (row.currency === null) {
          row.currency = body.currency;
          row.available = 0;
        }
      }
      return { plan: body.plan };
    }
    if (planMatch && opts?.method === 'DELETE') {
      const id = decodeURIComponent(planMatch[1]);
      deletes.push({ path });
      const row = accounts.find((a) => a.id === id);
      if (row) {
        row.plan = row.kind === 'PERSONAL' ? 'FREE' : null;
      }
      return { plan: row?.plan ?? null };
    }
    throw new Error(`Unexpected api call: ${opts?.method ?? 'GET'} ${path}`);
  });
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  container?.remove();
  container = null;
});

describe('AdminBillingPage', () => {
  it('lists open accounts with plan, balance or dash, and filters by name or email', async () => {
    await open();
    const rows = () => [...container!.querySelectorAll('.admin-billing-table tbody tr')];
    expect(rows()).toHaveLength(5);
    expect(rows()[0].textContent).toContain('Alice Free');
    expect(rows()[0].textContent).toContain('alice@example.test');
    expect(rows()[0].textContent).toContain('Free');
    expect(rows()[0].textContent).toContain('—');
    expect(rows()[1].textContent).toContain('$12.50');
    expect(rows()[2].textContent).toContain('−$0.60');
    expect(rows()[3].textContent).toContain('Plan not started');

    const search = container!.querySelector<HTMLInputElement>('.admin-billing-search input')!;
    await setInput(search, 'bob@');
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain('Bob Pro');

    await setInput(search, 'Unstarted');
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain('Unstarted Team');

    await setInput(search, 'nobody');
    expect(rows()[0].textContent).toContain('No accounts match');
  });

  it('shows fixed currency and entries for an account with a balance, and updates balance on quick amount grant', async () => {
    await open();
    const bobRow = container!.querySelector('tr[data-account-id="acc-pro-usd"]')!;
    await click(bobRow.querySelector('button'));

    const d = dialog();
    expect(d.querySelector('[data-testid="dialog-balance"]')?.textContent).toContain('$12.50');
    expect(d.querySelector('[data-testid="fixed-currency"]')?.textContent).toBe('USD');
    expect(d.textContent).toContain('Latest balance entries');
    expect(d.textContent).toContain('Added by admin');
    expect(d.textContent).toContain('Trial credit');
    expect(d.textContent).toContain('by Admin User');

    // Pick quick amount 50
    const radio50 = [...d.querySelectorAll('[role="radio"]')].find((el) => el.textContent?.includes('50'))!;
    await click(radio50);
    await setInput(d.querySelector<HTMLInputElement>('input[placeholder*="History"]'), 'Support credit');
    expect(d.textContent).toContain('This will add $50.00 (USD) as a free grant to Bob Pro (bob@example.test).');

    const submit = d.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await click(submit);

    expect(posts).toEqual([{ path: '/admin/accounts/acc-pro-usd/grants', body: { amount: 50, currency: 'USD', reason: 'Support credit' } }]);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(container!.querySelector('tr[data-account-id="acc-pro-usd"]')!.textContent).toContain('$62.50');
  });

  it('shows first-currency and Free-first-balance warnings and lets admin choose USD or CNY', async () => {
    await open();
    await click(container!.querySelector('tr[data-account-id="acc-free-new"] button'));

    const d = dialog();
    expect(d.textContent).toContain('sets USD as its billing currency');
    expect(d.textContent).toContain('beyond the month’s 10 core-hours will be charged');
    expect(d.textContent).toContain('nothing used before is charged');

    const cnyRadio = [...d.querySelectorAll('[role="radio"]')].find((el) => el.textContent?.includes('CNY'))!;
    await click(cnyRadio);
    expect(d.textContent).toContain('sets CNY as its billing currency');

    await setInput(d.querySelector<HTMLInputElement>('input[placeholder*="History"]'), 'Welcome');
    await click(d.querySelector<HTMLButtonElement>('button[type="submit"]'));

    expect(posts).toEqual([{ path: '/admin/accounts/acc-free-new/grants', body: { amount: 20, currency: 'CNY', reason: 'Welcome' } }]);
    expect(container!.querySelector('tr[data-account-id="acc-free-new"]')!.textContent).toContain('¥20.00');
  });

  it('shows team-without-plan warning', async () => {
    await open();
    await click(container!.querySelector('tr[data-account-id="acc-team-unstarted"] button'));
    const d = dialog();
    expect(d.textContent).toContain('The balance pays for nothing until a plan is started.');
  });

  it('accepts Other amount and refuses 0, negative, 3 decimals, and over-limit amounts', async () => {
    await open();
    await click(container!.querySelector('tr[data-account-id="acc-pro-usd"] button'));
    const d = dialog();
    const otherRadio = [...d.querySelectorAll('[role="radio"]')].find((el) => el.textContent === 'Other')!;
    await click(otherRadio);

    const amountInput = () => d.querySelector<HTMLInputElement>('input[inputmode="decimal"]');
    await setInput(d.querySelector<HTMLInputElement>('input[placeholder*="History"]'), 'Custom');

    for (const bad of ['0', '-5', '12.345', '1000001']) {
      await setInput(amountInput(), bad);
      await click(d.querySelector<HTMLButtonElement>('button[type="submit"]'));
      expect(d.textContent).toContain('Enter an amount between 0.01 and 1,000,000 with at most 2 decimals.');
      expect(posts).toHaveLength(0);
    }

    await setInput(amountInput(), '12.34');
    await click(d.querySelector<HTMLButtonElement>('button[type="submit"]'));
    expect(posts).toEqual([{ path: '/admin/accounts/acc-pro-usd/grants', body: { amount: 12.34, currency: 'USD', reason: 'Custom' } }]);
  });

  it('shows server errors in words for another currency, closed account, and billing off', async () => {
    await open();
    await click(container!.querySelector('tr[data-account-id="acc-pro-usd"] button'));
    const d = dialog();
    await setInput(d.querySelector<HTMLInputElement>('input[placeholder*="History"]'), 'Test');

    const failWith = async (err: ApiError, expectedText: string) => {
      vi.mocked(api).mockImplementationOnce(async () => { throw err; });
      await click(d.querySelector<HTMLButtonElement>('button[type="submit"]'));
      expect(d.textContent).toContain(expectedText);
    };

    await failWith(new ApiError("This account's balance is in CNY, not USD.", 409, 'BALANCE_CURRENCY'), 'another currency');
    await failWith(new ApiError('account not found', 404), 'closed and cannot receive a balance');
    await failWith(new ApiError('Billing is not enabled', 404, 'BILLING_DISABLED'), 'Billing is turned off');
  });

  it('prevents double press while sending, and on lost answer does not resend and re-reads balance and entries', async () => {
    await open();
    await click(container!.querySelector('tr[data-account-id="acc-pro-usd"] button'));
    const d = dialog();
    await setInput(d.querySelector<HTMLInputElement>('input[placeholder*="History"]'), 'Network test');

    let rejectGrant!: (err: unknown) => void;
    let grantCalls = 0;
    let listReadsAfter = 0;
    let entriesReadsAfter = 0;

    vi.mocked(api).mockImplementation(async (path, opts) => {
      if (path === '/admin/accounts/billing' && !opts?.method) {
        listReadsAfter += 1;
        return structuredClone(accounts);
      }
      if (path === '/admin/accounts/acc-pro-usd/billing/entries' && !opts?.method) {
        entriesReadsAfter += 1;
        return structuredClone(entriesByAccount['acc-pro-usd']);
      }
      if (path === '/admin/accounts/acc-pro-usd/grants' && opts?.method === 'POST') {
        grantCalls += 1;
        return new Promise((_resolve, reject) => {
          rejectGrant = reject;
        });
      }
      throw new Error(`Unexpected: ${path}`);
    });

    const submit = d.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await act(async () => {
      submit.click();
      submit.click();
    });
    expect(grantCalls).toBe(1);
    expect(submit.disabled).toBe(true);

    // Simulate lost answer (network error)
    await act(async () => {
      rejectGrant(new TypeError('Failed to fetch'));
    });
    await settle();

    expect(grantCalls).toBe(1);
    expect(d.textContent).toContain('It is not known whether the amount was added');
    expect(d.textContent).toContain('have been refreshed');
    expect(listReadsAfter).toBeGreaterThanOrEqual(1);
    expect(entriesReadsAfter).toBeGreaterThanOrEqual(1);
  });

  it('treats 5xx responses as unknown and keeps list and dialog open when re-reads also fail', async () => {
    await open();
    await click(container!.querySelector('tr[data-account-id="acc-pro-usd"] button'));
    const d = dialog();
    await setInput(d.querySelector<HTMLInputElement>('input[placeholder*="History"]'), 'Retry check');

    vi.mocked(api).mockImplementation(async (path, opts) => {
      if (path === '/admin/accounts/pro-err/grants') throw new Error('unexpected');
      if (path === '/admin/accounts/acc-pro-usd/grants' && opts?.method === 'POST') {
        throw new ApiError('Internal Server Error', 500);
      }
      if (path === '/admin/accounts/billing') {
        throw new TypeError('Network still down');
      }
      if (path === '/admin/accounts/acc-pro-usd/billing/entries') {
        throw new TypeError('Network still down');
      }
      throw new Error(`Unexpected: ${path}`);
    });

    await click(d.querySelector<HTMLButtonElement>('button[type="submit"]'));

    expect(container!.querySelector('.admin-billing-table')).not.toBeNull();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(d.textContent).toContain('It is not known whether the amount was added');
    expect(d.textContent).toContain('refreshing the balance and latest entries failed');
  });

  it('offers Start plan only for Free people and unstarted teams, and End plan only for Pro and Team', async () => {
    await open();
    const buttonTexts = (accountId: string) =>
      [...container!.querySelectorAll(`tr[data-account-id="${accountId}"] button`)].map((b) => b.textContent);

    expect(buttonTexts('acc-free-new')).toEqual(['Add balance', 'Start plan…']);
    expect(buttonTexts('acc-pro-usd')).toEqual(['Add balance', 'End plan…']);
    expect(buttonTexts('acc-neg')).toEqual(['Add balance', 'Start plan…']);
    expect(buttonTexts('acc-team-unstarted')).toEqual(['Add balance', 'Start plan…']);
    expect(buttonTexts('acc-team-cny')).toEqual(['Add balance', 'End plan…']);
  });

  it('starts Pro for a person without seats, lets admin choose currency when none, and updates the row', async () => {
    await open();
    const startBtn = [...container!.querySelectorAll('tr[data-account-id="acc-free-new"] button')]
      .find((b) => b.textContent === 'Start plan…')!;
    await click(startBtn);

    const d = dialog();
    expect(d.querySelector('[data-testid="start-plan-name"]')?.textContent).toBe('Pro');
    expect(d.querySelector('input[inputmode="numeric"]')).toBeNull();
    expect(d.textContent).toContain('100 core-hours a month. Usage beyond them is paid from the balance.');
    expect(d.textContent).toContain('Starts now and renews each month until ended');
    expect(d.textContent).toContain('No plan fee is taken from the balance');

    const cnyRadio = [...d.querySelectorAll('[role="radio"]')].find((el) => el.textContent?.includes('CNY'))!;
    await click(cnyRadio);
    await click(d.querySelector<HTMLButtonElement>('button[type="submit"]')!);

    expect(posts).toEqual([{ path: '/admin/accounts/acc-free-new/plan', body: { plan: 'PRO', currency: 'CNY' } }]);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(container!.querySelector('tr[data-account-id="acc-free-new"]')!.textContent).toContain('Pro');
  });

  it('starts Team with typed seats, rejects invalid seats, and fixes currency when the account already has one', async () => {
    await open();
    const startBtn = [...container!.querySelectorAll('tr[data-account-id="acc-team-unstarted"] button')]
      .find((b) => b.textContent === 'Start plan…')!;
    await click(startBtn);

    const d = dialog();
    expect(d.querySelector('[data-testid="start-plan-name"]')?.textContent).toBe('Team');
    expect(d.textContent).toContain('200 core-hours a month per seat. Usage beyond them is paid from the balance.');
    const seatsInput = () => d.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    expect(seatsInput().value).toBe('');

    for (const bad of ['', '0', '-2', '2.5', '10001']) {
      await setInput(seatsInput(), bad);
      await click(d.querySelector<HTMLButtonElement>('button[type="submit"]')!);
      expect(d.textContent).toContain('Enter a whole number from 1 to 10,000.');
      expect(posts).toHaveLength(0);
    }

    await setInput(seatsInput(), '5');
    await click(d.querySelector<HTMLButtonElement>('button[type="submit"]')!);
    expect(posts).toEqual([{ path: '/admin/accounts/acc-team-unstarted/plan', body: { plan: 'TEAM', seats: 5, currency: 'USD' } }]);
    expect(container!.querySelector('tr[data-account-id="acc-team-unstarted"]')!.textContent).toContain('Team');

    // Account with an existing currency fixes currency instead of offering a choice.
    const negStartBtn = [...container!.querySelectorAll('tr[data-account-id="acc-neg"] button')]
      .find((b) => b.textContent === 'Start plan…')!;
    await click(negStartBtn);
    const d2 = dialog();
    expect(d2.querySelector('[data-testid="fixed-currency"]')?.textContent).toBe('USD');
    expect(d2.querySelectorAll('[role="radio"]')).toHaveLength(0);
  });

  it('prevents double press on Start and shows server refusals with dialog open', async () => {
    await open();
    const startBtn = [...container!.querySelectorAll('tr[data-account-id="acc-team-unstarted"] button')]
      .find((b) => b.textContent === 'Start plan…')!;
    await click(startBtn);
    const d = dialog();
    await setInput(d.querySelector<HTMLInputElement>('input[inputmode="numeric"]'), '3');

    let resolvePost!: (v: unknown) => void;
    let postCalls = 0;
    vi.mocked(api).mockImplementationOnce(async (_path, _opts) => {
      postCalls += 1;
      return new Promise((resolve) => {
        resolvePost = resolve;
      });
    });

    const submit = d.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await act(async () => {
      submit.click();
      submit.click();
    });
    expect(postCalls).toBe(1);
    expect(submit.disabled).toBe(true);

    // Finish with a refusal on next attempts
    await act(async () => {
      resolvePost({ plan: 'TEAM' });
    });
    await settle();

    // Reopen on acc-neg to verify PLAN_ALREADY_STARTED, TEAM_SEATS_IN_USE, BALANCE_NOT_EMPTY keep dialog open
    const negStartBtn = [...container!.querySelectorAll('tr[data-account-id="acc-neg"] button')]
      .find((b) => b.textContent === 'Start plan…')!;
    await click(negStartBtn);
    const d2 = dialog();

    const failWith = async (err: ApiError, expectedText: string) => {
      vi.mocked(api).mockImplementationOnce(async () => { throw err; });
      await click(d2.querySelector<HTMLButtonElement>('button[type="submit"]')!);
      expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
      expect(d2.textContent).toContain(expectedText);
    };

    await failWith(new ApiError("This account's plan has already started.", 409, 'PLAN_ALREADY_STARTED'), 'plan has already started');
    await failWith(new ApiError('This team has 4 members taking seats.', 409, 'TEAM_SEATS_IN_USE'), 'Too few seats');
    await failWith(new ApiError("This account's balance is 10 USD.", 409, 'BALANCE_NOT_EMPTY'), 'existing balance to 0');
  });

  it('ends Pro and Team plans, focuses Cancel first, prevents double press, and handles lost answers', async () => {
    await open();
    const endProBtn = [...container!.querySelectorAll('tr[data-account-id="acc-pro-usd"] button')]
      .find((b) => b.textContent === 'End plan…')!;
    await click(endProBtn);

    const d = dialog();
    expect(d.textContent).toContain('Bob Pro (bob@example.test)');
    expect(d.textContent).toContain('end now, not at the end of the period');
    expect(d.textContent).toContain('return to Free (10 core-hours a month), and its balance stays and goes on paying.');

    // Confirming button is not the one focused first.
    const buttons = [...d.querySelectorAll<HTMLButtonElement>('.admin-billing-dialog-footer button')];
    expect(buttons[0].textContent).toBe('Cancel');
    expect(buttons[1].textContent).toBe('End Pro');
    expect(document.activeElement).not.toBe(buttons[1]);

    await click(buttons[1]);
    expect(deletes).toEqual([{ path: '/admin/accounts/acc-pro-usd/plan' }]);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(container!.querySelector('tr[data-account-id="acc-pro-usd"]')!.textContent).toContain('Free');

    // Team End dialog and lost answer handling
    const endTeamBtn = [...container!.querySelectorAll('tr[data-account-id="acc-team-cny"] button')]
      .find((b) => b.textContent === 'End plan…')!;
    await click(endTeamBtn);
    const dTeam = dialog();
    expect(dTeam.textContent).toContain('CNY Team');
    expect(dTeam.textContent).toContain('have no plan, nothing new will start');
    expect(dTeam.textContent).toContain('running sandboxes, hosted services, and Cloud Machines may stop');

    let rejectDelete!: (err: unknown) => void;
    let deleteCalls = 0;
    let listReadsAfter = 0;
    vi.mocked(api).mockImplementation(async (path, opts) => {
      if (path === '/admin/accounts/billing' && !opts?.method) {
        listReadsAfter += 1;
        return structuredClone(accounts);
      }
      if (path === '/admin/accounts/acc-team-cny/plan' && opts?.method === 'DELETE') {
        deleteCalls += 1;
        return new Promise((_resolve, reject) => {
          rejectDelete = reject;
        });
      }
      throw new Error(`Unexpected: ${opts?.method ?? 'GET'} ${path}`);
    });

    const confirmTeam = [...dTeam.querySelectorAll<HTMLButtonElement>('.admin-billing-dialog-footer button')][1];
    await act(async () => {
      confirmTeam.click();
      confirmTeam.click();
    });
    await settle();
    expect(deleteCalls).toBe(1);
    expect(confirmTeam.disabled).toBe(true);

    await act(async () => {
      rejectDelete(new TypeError('Failed to fetch'));
    });
    await settle();

    expect(deleteCalls).toBe(1);
    expect(dTeam.textContent).toContain('It is not known whether the plan was ended');
    expect(listReadsAfter).toBeGreaterThanOrEqual(1);
  });

  it('on Start lost answer shows not known, re-reads the list, and never resends', async () => {
    await open();
    const startBtn = [...container!.querySelectorAll('tr[data-account-id="acc-free-new"] button')]
      .find((b) => b.textContent === 'Start plan…')!;
    await click(startBtn);
    const d = dialog();

    let startCalls = 0;
    let listReadsAfter = 0;
    vi.mocked(api).mockImplementation(async (path, opts) => {
      if (path === '/admin/accounts/billing' && !opts?.method) {
        listReadsAfter += 1;
        return structuredClone(accounts);
      }
      if (path === '/admin/accounts/acc-free-new/plan' && opts?.method === 'POST') {
        startCalls += 1;
        throw new ApiError('Gateway Timeout', 504);
      }
      throw new Error(`Unexpected: ${opts?.method ?? 'GET'} ${path}`);
    });

    await click(d.querySelector<HTMLButtonElement>('button[type="submit"]')!);
    expect(startCalls).toBe(1);
    expect(d.textContent).toContain('It is not known whether the plan was started');
    expect(d.textContent).toContain('account list has been refreshed');
    expect(listReadsAfter).toBeGreaterThanOrEqual(1);
  });

  it('on lost answer when Start or End already took effect, shows current plan, never calls Team Free, and blocks resending', async () => {
    // 1. Start Pro (person): server updates plan to PRO then answer is lost
    await open();
    const startPersonBtn = [...container!.querySelectorAll('tr[data-account-id="acc-free-new"] button')]
      .find((b) => b.textContent === 'Start plan…')!;
    await click(startPersonBtn);
    const dStartP = dialog();
    let startPersonCalls = 0;
    vi.mocked(api).mockImplementation(async (path, opts) => {
      if (path === '/admin/accounts/billing' && !opts?.method) return structuredClone(accounts);
      if (path === '/admin/accounts/acc-free-new/plan' && opts?.method === 'POST') {
        startPersonCalls += 1;
        accounts.find((a) => a.id === 'acc-free-new')!.plan = 'PRO';
        throw new TypeError('Failed to fetch');
      }
      throw new Error(`Unexpected: ${opts?.method ?? 'GET'} ${path}`);
    });
    await click(dStartP.querySelector<HTMLButtonElement>('button[type="submit"]')!);
    expect(startPersonCalls).toBe(1);
    expect(dStartP.textContent).toContain('current plan: Pro');
    expect(dStartP.textContent).toContain('The plan has already started.');
    expect(dStartP.querySelector('button[type="submit"]')).toBeNull();
    await click([...dStartP.querySelectorAll('.admin-billing-dialog-footer button')].find((b) => b.textContent === 'Close')!);

    // 2. Start Team (team): server updates plan to TEAM then answer is lost
    const startTeamBtn = [...container!.querySelectorAll('tr[data-account-id="acc-team-unstarted"] button')]
      .find((b) => b.textContent === 'Start plan…')!;
    await click(startTeamBtn);
    const dStartT = dialog();
    await setInput(dStartT.querySelector<HTMLInputElement>('input[inputmode="numeric"]'), '4');
    let startTeamCalls = 0;
    vi.mocked(api).mockImplementation(async (path, opts) => {
      if (path === '/admin/accounts/billing' && !opts?.method) return structuredClone(accounts);
      if (path === '/admin/accounts/acc-team-unstarted/plan' && opts?.method === 'POST') {
        startTeamCalls += 1;
        accounts.find((a) => a.id === 'acc-team-unstarted')!.plan = 'TEAM';
        throw new TypeError('Failed to fetch');
      }
      throw new Error(`Unexpected: ${opts?.method ?? 'GET'} ${path}`);
    });
    await click(dStartT.querySelector<HTMLButtonElement>('button[type="submit"]')!);
    expect(startTeamCalls).toBe(1);
    expect(dStartT.textContent).toContain('current plan: Team');
    expect(dStartT.textContent).toContain('The plan has already started.');
    expect(dStartT.querySelector('button[type="submit"]')).toBeNull();
    await click([...dStartT.querySelectorAll('.admin-billing-dialog-footer button')].find((b) => b.textContent === 'Close')!);

    // 3. End Pro (person): server updates plan to FREE then answer is lost
    const endPersonBtn = [...container!.querySelectorAll('tr[data-account-id="acc-pro-usd"] button')]
      .find((b) => b.textContent === 'End plan…')!;
    await click(endPersonBtn);
    const dEndP = dialog();
    let endPersonCalls = 0;
    vi.mocked(api).mockImplementation(async (path, opts) => {
      if (path === '/admin/accounts/billing' && !opts?.method) return structuredClone(accounts);
      if (path === '/admin/accounts/acc-pro-usd/plan' && opts?.method === 'DELETE') {
        endPersonCalls += 1;
        accounts.find((a) => a.id === 'acc-pro-usd')!.plan = 'FREE';
        throw new TypeError('Failed to fetch');
      }
      throw new Error(`Unexpected: ${opts?.method ?? 'GET'} ${path}`);
    });
    await click([...dEndP.querySelectorAll('.admin-billing-dialog-footer button')][1]);
    expect(endPersonCalls).toBe(1);
    expect(dEndP.textContent).toContain('current plan: Free');
    expect(dEndP.textContent).toContain('The plan has already ended.');
    expect(dEndP.textContent).not.toContain('will end now');
    expect(dEndP.querySelectorAll('.admin-billing-dialog-footer button')).toHaveLength(1);
    await click(dEndP.querySelector('.admin-billing-dialog-footer button')!);

    // 4. End Team (team): server updates plan to null then answer is lost — must never say Pro or Free!
    const endTeamBtn = [...container!.querySelectorAll('tr[data-account-id="acc-team-cny"] button')]
      .find((b) => b.textContent === 'End plan…')!;
    await click(endTeamBtn);
    const dEndT = dialog();
    let endTeamCalls = 0;
    vi.mocked(api).mockImplementation(async (path, opts) => {
      if (path === '/admin/accounts/billing' && !opts?.method) return structuredClone(accounts);
      if (path === '/admin/accounts/acc-team-cny/plan' && opts?.method === 'DELETE') {
        endTeamCalls += 1;
        accounts.find((a) => a.id === 'acc-team-cny')!.plan = null;
        throw new TypeError('Failed to fetch');
      }
      throw new Error(`Unexpected: ${opts?.method ?? 'GET'} ${path}`);
    });
    await click([...dEndT.querySelectorAll('.admin-billing-dialog-footer button')][1]);
    expect(endTeamCalls).toBe(1);
    expect(dEndT.textContent).toContain('End Team plan');
    expect(dEndT.textContent).toContain('current plan: Plan not started');
    expect(dEndT.textContent).toContain('The plan has already ended.');
    expect(dEndT.textContent).not.toContain('Pro');
    expect(dEndT.textContent).not.toContain('Free');
    expect(dEndT.textContent).not.toContain('will end now');
    expect(dEndT.querySelectorAll('.admin-billing-dialog-footer button')).toHaveLength(1);
  });

  it('disables confirm and sends no second request while re-reading the list after a lost answer', async () => {
    // 1. Start dialog: hold list re-read open
    await open();
    const startBtn = [...container!.querySelectorAll('tr[data-account-id="acc-free-new"] button')]
      .find((b) => b.textContent === 'Start plan…')!;
    await click(startBtn);
    const dStart = dialog();

    let resolveStartRefresh!: (rows: AdminBillingAccountView[]) => void;
    let startCalls = 0;
    vi.mocked(api).mockImplementation(async (path, opts) => {
      if (path === '/admin/accounts/billing' && !opts?.method) {
        return new Promise((resolve) => { resolveStartRefresh = resolve; });
      }
      if (path === '/admin/accounts/acc-free-new/plan' && opts?.method === 'POST') {
        startCalls += 1;
        throw new TypeError('Failed to fetch');
      }
      throw new Error(`Unexpected: ${opts?.method ?? 'GET'} ${path}`);
    });

    const startSubmit = dStart.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await click(startSubmit);
    expect(startCalls).toBe(1);
    expect(startSubmit.disabled).toBe(true);
    await click(startSubmit);
    expect(startCalls).toBe(1);

    await act(async () => { resolveStartRefresh(structuredClone(accounts)); });
    await settle();
    expect(startSubmit.disabled).toBe(false);
    await click([...dStart.querySelectorAll('.admin-billing-dialog-footer button')].find((b) => b.textContent === 'Close')!);

    // 2. End dialog: hold list re-read open
    const endBtn = [...container!.querySelectorAll('tr[data-account-id="acc-pro-usd"] button')]
      .find((b) => b.textContent === 'End plan…')!;
    await click(endBtn);
    const dEnd = dialog();

    let resolveEndRefresh!: (rows: AdminBillingAccountView[]) => void;
    let endCalls = 0;
    vi.mocked(api).mockImplementation(async (path, opts) => {
      if (path === '/admin/accounts/billing' && !opts?.method) {
        return new Promise((resolve) => { resolveEndRefresh = resolve; });
      }
      if (path === '/admin/accounts/acc-pro-usd/plan' && opts?.method === 'DELETE') {
        endCalls += 1;
        throw new TypeError('Failed to fetch');
      }
      throw new Error(`Unexpected: ${opts?.method ?? 'GET'} ${path}`);
    });

    const endConfirm = [...dEnd.querySelectorAll<HTMLButtonElement>('.admin-billing-dialog-footer button')][1];
    await click(endConfirm);
    expect(endCalls).toBe(1);
    expect(endConfirm.disabled).toBe(true);
    await click(endConfirm);
    expect(endCalls).toBe(1);

    await act(async () => { resolveEndRefresh(structuredClone(accounts)); });
    await settle();
    expect(endConfirm.disabled).toBe(false);
  });
});
