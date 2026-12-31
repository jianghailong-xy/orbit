// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountBillingView, BillingEntryView, OrbitModelsBillingView } from '@orbit/shared';
import states from '../../test/billingStates.json';
import { acme, button, clear, drawIn, ME, MEI, member, OWN, press, text, type, VIV } from '../../test/teamAccount';
import type { Account } from '../../lib/accounts';

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  api: vi.fn(),
  tokenUserId: () => ME,
}));
const { api } = await import('../../api');
const { BillingSettingsPage } = await import('./BillingPage');
const { OrbitModelsStopCard } = await import('../../components/OrbitModelsStopCard');

const STATES = states as unknown as Record<keyof typeof states, { view: AccountBillingView; entries: BillingEntryView[] }>;

let orbitModelsAvailable: boolean;
let billingAvailable: boolean;
let billingView: AccountBillingView;
let entries: BillingEntryView[];
let orbitView: OrbitModelsBillingView;
let putBodies: unknown[];
let putError: Error | null;
const asked = () => vi.mocked(api).mock.calls.map(([path]) => path);

beforeEach(() => {
  orbitModelsAvailable = true;
  billingAvailable = true;
  putError = null;
  billingView = {
    ...STATES.proYuan.view,
    money: { ...STATES.proYuan.view.money!, available: 155.4 },
  };
  entries = [
    { id: 'm1', kind: 'MODEL', at: '2027-01-26T23:59:59.999Z', currency: 'CNY', amount: -7.8, coreHours: null, sessions: 5, reason: null },
    ...STATES.proYuan.entries,
  ];
  orbitView = {
    currency: 'CNY',
    paying: true,
    monthlyLimit: 100,
    continueOnQuota: false,
    used: 18.6,
    periodStartsAt: '2027-01-14T09:20:00.000Z',
    periodEndsAt: '2027-02-14T09:20:00.000Z',
    keptForRenewal: 99,
    spendable: 56.4,
    renewalPlan: 'PRO',
    renewalEndsAt: '2027-02-14T09:20:00.000Z',
    sessions: 12,
    freeCredit: null,
  };
  putBodies = [];
  vi.mocked(api).mockReset().mockImplementation((async (path: string, init?: RequestInit) => {
    if (path === '/users/me') return { id: ME, billingAvailable, orbitModelsAvailable, sandboxesAvailable: true };
    if (path === '/account/billing') return billingView;
    if (path.startsWith('/account/billing/entries')) return { entries, nextBefore: null };
    if (path === '/account/orbit-models' && init?.method === 'PUT') {
      if (putError) throw putError;
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
      putBodies.push(body);
      orbitView = { ...orbitView, ...body };
      return orbitView;
    }
    if (path === '/account/orbit-models') return orbitView;
    if (path === '/account/members') {
      return {
        members: [member(MEI, 'Mei Chen', 'OWNER'), member(VIV, 'Sam Ortiz', 'OWNER'), member(ME, 'Hailong', 'MEMBER')],
        invites: [],
      };
    }
    throw new Error(`unexpected ${path}`);
  }) as never);
});
afterEach(clear);

const drawBilling = async (account: Account = OWN) => {
  await drawIn(account, account === OWN ? [OWN] : [OWN, account], <BillingSettingsPage />);
};
const sections = () => [...document.querySelectorAll('.settings-section')].map((each) => each.querySelector('h2')!.textContent);
const section = (title: string) =>
  [...document.querySelectorAll('.settings-section')].find((each) => each.querySelector('h2')!.textContent === title)?.textContent ?? '';
const history = () => [...document.querySelectorAll('.billing-entry')].map((entry) => [...entry.children].map((cell) => cell.textContent));

describe('Settings → Billing: Orbit models section', () => {
  it('with ORBIT_MODELS_ENABLED off, Billing looks identical to main and never asks for orbit-models', async () => {
    orbitModelsAvailable = false;
    await drawBilling();
    expect(text()).toContain('Your plan, cloud core-hours and balance. AI models are never billed here.');
    expect(text()).not.toContain('Kept for the next renewal');
    expect(sections()).toEqual(['Balance', 'Core-hours', 'History']);
    expect(asked()).not.toContain('/account/orbit-models');
    // Every section is a direct child of .settings-page (no wrapper div breaking section spacing).
    const page = document.querySelector('.settings-page')!;
    const directSections = [...page.children].filter((el) => el.classList.contains('settings-section'));
    expect(directSections).toHaveLength(3);
    expect(document.getElementById('billing-history')).toBeNull();
  });

  it('Pro in yuan, paying on, with truthful renewal info row (no switch) and preserved core-hours legend', async () => {
    await drawBilling();
    expect(text()).toContain('Your plan, cloud core-hours and balance. Your own AI sign-ins and keys are never billed.');
    const bal = section('Balance');
    expect(bal).toContain('about 777 core-hours');
    expect(bal).toContain("¥99.00 kept for Pro on Feb 14 (Orbit models can't spend it)");
    expect(bal).toContain('¥56.40 left for Orbit models');
    expect(bal).toContain('Kept for the next renewal');
    expect(bal).toContain("Orbit models can't spend this part of your balance. Extra cloud core-hours still can.");
    expect(bal).not.toContain('Turn this off to let agents use the whole balance');
    expect(document.querySelector('[aria-label="Kept for the next renewal"]')).toBeNull();
    const models = section('Orbit models');
    expect(models).toContain('Jan 14 to Feb 14 (UTC)');
    expect(models).toContain('¥18.60 of ¥100.00 used');
    expect(models).toContain('Pay from the balance');
    expect(models).toContain('Agents can spend it on Orbit models, up to the monthly limit.');
    expect(models).toContain('Monthly limit');
    expect(models).toContain('¥100.00. Agents stop there, even with money left.');
    expect(models).toContain('Continue when my own quota runs out');
    expect(models).toContain('DeepSeek V4.1 Flash');
    expect(models).toContain('¥1.00 input, ¥0.02 cached input, ¥4.00 output per million tokens, at all hours.');
    expect(models).toContain('12 sessions');
    expect(models).toContain('See usage');
  });

  it('Free account on free use (paying off) uses board wording and hides See usage without MODEL History entries', async () => {
    billingView = {
      ...STATES.free.view,
      money: { currency: 'USD', planPrice: null, coreHourPrice: null, extraCost: 0, available: 0, spendCap: null },
    };
    entries = [];
    orbitView = {
      currency: null,
      paying: false,
      monthlyLimit: null,
      continueOnQuota: false,
      used: 0,
      periodEndsAt: null,
      sessions: 2,
      freeCredit: { currency: 'USD', amount: 0.5, used: 0.18, endsAt: '2028-02-24T00:00:00.000Z' },
    };
    await drawBilling();
    const models = section('Orbit models');
    expect(models).toContain('Free use ends on Feb 24');
    expect(models).toContain('$0.18 of $0.50 free use');
    expect(models).toContain('Off. When the free use is finished, agents stop and nothing is charged.');
    expect(models).not.toContain('real payments');
    expect(models).not.toContain('Monthly limit');
    expect(models).not.toContain('See usage');
    expect(models).toContain('$0.15 input, $0.003 cached input, $0.60 output per million tokens, at all hours.');
    expect(models).toContain('2 sessions');
  });

  it('neither free credit nor balance says paying needs a balance added by an administrator', async () => {
    billingView = STATES.free.view;
    entries = [];
    orbitView = { currency: null, paying: false, monthlyLimit: null, continueOnQuota: false, used: 0, periodEndsAt: null, sessions: 0, freeCredit: null };
    await drawBilling();
    expect(section('Orbit models')).toContain('Off. Paying needs a balance, which an administrator of this Orbit server adds.');
    expect(section('Orbit models')).not.toContain('real payments');
  });

  it('free credit ended and used-up states do not say Free use ends on a past date', async () => {
    billingView = STATES.free.view;
    entries = [];
    orbitView = {
      currency: null, paying: false, monthlyLimit: null, continueOnQuota: false, used: 0, periodEndsAt: null, sessions: 1,
      freeCredit: { currency: 'USD', amount: 0.5, used: 0.2, endsAt: '2025-01-10T00:00:00.000Z' },
    };
    await drawBilling();
    expect(section('Orbit models')).toContain('Free use ended on Jan 10');
    await clear();
    orbitView = {
      ...orbitView,
      freeCredit: { currency: 'USD', amount: 0.5, used: 0.5, endsAt: '2028-02-24T00:00:00.000Z' },
    };
    await drawBilling();
    expect(section('Orbit models')).toContain('Free use finished');
  });

  it('paying off with prior paid use in this period shows that use instead of Not used', async () => {
    billingView = STATES.proDollarsCap.view;
    orbitView = {
      currency: 'USD', paying: false, monthlyLimit: 20, continueOnQuota: true, used: 2.5,
      periodStartsAt: '2027-01-14T09:20:00.000Z', periodEndsAt: '2027-02-14T09:20:00.000Z',
      keptForRenewal: 0, spendable: 8.8, sessions: 3, freeCredit: null,
    };
    await drawBilling();
    const models = section('Orbit models');
    expect(models).toContain('$2.50 used this period');
    expect(models).not.toContain('Not used.');
    expect(models).toContain('On, but paying is off and no free credit is left. Turn on paying from the balance for work to move to Orbit models.');
  });

  it('Continue on while paying is off with active free credit explains free credit use', async () => {
    billingView = STATES.proDollarsCap.view;
    orbitView = {
      currency: 'USD', paying: false, monthlyLimit: null, continueOnQuota: true, used: 0,
      periodStartsAt: '2027-01-14T09:20:00.000Z', periodEndsAt: '2027-02-14T09:20:00.000Z',
      keptForRenewal: 0, spendable: 8.8, sessions: 0,
      freeCredit: { currency: 'USD', amount: 0.5, used: 0.1, endsAt: '2028-02-24T00:00:00.000Z' },
    };
    await drawBilling();
    expect(section('Orbit models')).toContain('On. When your own quota runs out, work uses your remaining free credit and stops when it runs out.');
  });

  it('shows inline error and keeps switch at server state when toggling fails', async () => {
    putError = new Error('Server refused the change');
    await drawBilling();
    const paySwitch = document.querySelector('[aria-label="Pay from the balance"]') as HTMLElement;
    await press(paySwitch);
    expect(section('Orbit models')).toContain('Server refused the change');
    expect(paySwitch.getAttribute('aria-checked')).toBe('true');
  });

  it('Free account paying with daily Orbit models lines in History', async () => {
    billingView = {
      ...STATES.free.view,
      money: { currency: 'USD', planPrice: null, coreHourPrice: null, extraCost: 0, available: 16.58, spendCap: null },
    };
    entries = [
      { id: 'm1', kind: 'MODEL', at: '2027-01-27T23:59:59.999Z', currency: 'USD', amount: -1.31, coreHours: null, sessions: 9, reason: null },
      { id: 'm2', kind: 'MODEL', at: '2027-01-26T23:59:59.999Z', currency: 'USD', amount: -2.11, coreHours: null, sessions: 14, reason: null },
    ];
    orbitView = {
      currency: 'USD',
      paying: true,
      monthlyLimit: 20,
      continueOnQuota: false,
      used: 3.42,
      periodStartsAt: '2027-01-01T00:00:00.000Z',
      periodEndsAt: '2027-02-01T00:00:00.000Z',
      keptForRenewal: 0,
      spendable: 16.58,
      sessions: 21,
      freeCredit: null,
    };
    await drawBilling();
    expect(section('Orbit models')).toContain('$3.42 of $20.00 used');
    expect(history()).toEqual([
      ['Jan 27', 'Orbit models9 sessions', '−$1.31'],
      ['Jan 26', 'Orbit models14 sessions', '−$2.11'],
    ]);
  });

  it('monthly limit reached notice and Change limit dialog', async () => {
    orbitView = { ...orbitView, currency: 'USD', paying: true, monthlyLimit: 20, used: 20, keptForRenewal: 0, spendable: 30, renewalPlan: null, renewalEndsAt: null };
    billingView = { ...STATES.free.view, money: { currency: 'USD', planPrice: null, coreHourPrice: null, extraCost: 0, available: 30, spendCap: null } };
    await drawBilling();
    const alert = document.querySelector('[role="alert"]')?.textContent ?? '';
    expect(alert).toContain('Orbit models reached the limit of $20.00.');
    expect(alert).toContain('They go on when you raise the limit, or on Feb 14.');
    await press(button('Change limit'));
    expect(document.body.textContent).toContain('Change monthly limit');
    const input = document.body.querySelector('input[type="number"]') as HTMLInputElement;
    await type(input, '50');
    await press(button('Save'));
    expect(putBodies).toEqual([{ paying: true, monthlyLimit: 50, continueOnQuota: false }]);
  });

  it('turn on paying dialog names spendable amount and truthful renewal sentence', async () => {
    orbitView = { ...orbitView, paying: false, monthlyLimit: 100, used: 0, keptForRenewal: 99, spendable: 75, renewalPlan: 'PRO', renewalEndsAt: '2027-02-14T09:20:00.000Z' };
    await drawBilling();
    const paySwitch = document.querySelector('[aria-label="Pay from the balance"]') as HTMLElement;
    await press(paySwitch);
    expect(document.body.textContent).toContain('Pay for Orbit models from your balance');
    expect(document.body.textContent).toContain("You have ¥75.00 for Orbit models. Orbit models won't spend the ¥99.00 kept for Pro on Feb 14; extra cloud core-hours still can.");
    expect(document.body.textContent).toContain('Agents can then use Orbit models without asking, up to the limit. Turn it off at any time.');
    await press(button('Turn on'));
    expect(putBodies).toEqual([{ paying: true, monthlyLimit: 100, continueOnQuota: false }]);
  });

  it('someone with their own models sees the section switched off with price', async () => {
    billingView = STATES.proDollarsCap.view;
    entries = [];
    orbitView = {
      currency: 'USD',
      paying: false,
      monthlyLimit: null,
      continueOnQuota: false,
      used: 0,
      periodStartsAt: '2027-01-14T09:20:00.000Z',
      periodEndsAt: '2027-02-14T09:20:00.000Z',
      keptForRenewal: 0,
      spendable: 8.8,
      sessions: 0,
      freeCredit: null,
    };
    await drawBilling();
    const models = section('Orbit models');
    expect(models).toContain('Not used. Your agents run on your own sign-ins and keys, which Orbit never charges for.');
    expect(models).toContain('Off. Agents never use Orbit models unless you turn this on.');
    expect(models).toContain('$0.15 input, $0.003 cached input, $0.60 output per million tokens, at all hours.');
    expect(models).not.toContain('See usage');
  });

  it.each(['MEMBER', 'VIEWER'] as const)('team %s sees no Orbit models section and no amounts of money', async (role) => {
    billingView = STATES.teamMember.view;
    await drawBilling(acme(role));
    expect(sections()).not.toContain('Orbit models');
    expect(sections()).not.toContain('Balance');
    expect(sections()).not.toContain('History');
    expect(text()).not.toMatch(/[$¥]/);
    expect(asked()).not.toContain('/account/orbit-models');
    expect(asked()).not.toContain('/account/billing/entries');
  });
});

describe('Conversation stop cards: Orbit models', () => {
  it('monthly limit card offers Change limit to an owner and opens the dialog', async () => {
    await drawIn(OWN, [OWN], <OrbitModelsStopCard code="ORBIT_MODELS_MONTHLY_LIMIT" live onConnect={() => {}} />);
    expect(button('Change limit')).toBeDefined();
    await press(button('Change limit'));
    expect(document.body.textContent).toContain('Change monthly limit');
    const input = document.body.querySelector('input[type="number"]') as HTMLInputElement;
    await type(input, '120');
    await press(button('Save'));
    expect(putBodies).toEqual([{ paying: true, monthlyLimit: 120, continueOnQuota: false }]);
  });

  it('monthly limit card hides Change limit from a team member', async () => {
    await drawIn(acme('MEMBER'), [OWN, acme('MEMBER')], <OrbitModelsStopCard code="ORBIT_MODELS_MONTHLY_LIMIT" live onConnect={() => {}} />);
    expect(button('Change limit')).toBeUndefined();
    expect(asked()).not.toContain('/account/orbit-models');
  });

  it('free-use-finished card offers Pay from the balance when owner has a balance', async () => {
    orbitView = { ...orbitView, paying: false, currency: 'USD', monthlyLimit: 20, keptForRenewal: 0, spendable: 30 };
    await drawIn(OWN, [OWN], <OrbitModelsStopCard code="ORBIT_MODELS_CREDIT_USED_UP" live onConnect={() => {}} />);
    expect(button('Pay from the balance')).toBeDefined();
    expect(button('Connect your own')).toBeDefined();
    await press(button('Pay from the balance'));
    expect(document.body.textContent).toContain('Pay for Orbit models from your balance');
    await press(button('Turn on'));
    expect(putBodies).toEqual([{ paying: true, monthlyLimit: 20, continueOnQuota: false }]);
  });
});
