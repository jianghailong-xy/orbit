// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ManagedRunnerStatus, PlanUsage, RunnerBrowserState, RunnerEngineHealth, RunnerInstallState } from '@orbit/shared';
import type { Runner } from '../TasksSidePanel';
import { openRunnerMenu } from '../RunnerEngines.test-helpers';
import { MachineSettingsPage } from './MachineSettingsPage';

/**
 * A machine's Engines on its own page: the rows of its card in Infrastructure, so an engine is signed
 * in, installed and its accounts managed right where it is listed — nothing sends the reader to
 * another page for it. Above them, the machine's own controls (Refresh models, Update engines, and
 * the update's report); among them, the CLIs those controls update that nothing signs in.
 */

vi.mock('../../api', async (original) => ({ ...(await original<typeof import('../../api')>()), api: vi.fn() }));
const { api, ApiError } = await import('../../api');
const apiMock = vi.mocked(api);

const RUNNER_ID = '33zx0JhRhJo8rd25d3qAM';

/** The shared managed-runner states: the server's capabilities with the feature on, and a READY runner. */
const managedFixture = JSON.parse(
  readFileSync(resolve(process.cwd(), '../shared/src/managed-runner-states.fixture.json'), 'utf8'),
) as {
  capabilities: { name: string; body: unknown }[];
  states: { name: string; status: ManagedRunnerStatus }[];
};
const MANAGED_ON = managedFixture.capabilities.find((c) => c.name === 'switched on')!.body;
const MANAGED_READY = managedFixture.states.find((s) => s.name === 'available')!.status;

const health = (over: Partial<RunnerEngineHealth>): RunnerEngineHealth => ({
  engine: 'claude',
  installed: true,
  auth: 'yes',
  ...over,
});

/** wikova, online: Claude Code signed out, two Codex accounts signed in, Kimi Code not installed, and
 *  OpenCode and DeepSeek Harness, which nothing signs in. */
const machine = (over: Partial<Runner> = {}): Runner =>
  ({
    id: RUNNER_ID,
    name: 'wikova',
    online: true,
    maxConcurrent: 4,
    activeSessions: 0,
    capabilities: ['provider:dsh', 'codex-default-sign-out/v1'],
    engines: [
      health({ engine: 'claude', version: '2.1.291 (Claude Code)', auth: 'no' }),
      health({
        engine: 'codex',
        version: 'codex-cli 0.160.1',
        accounts: [
          { id: 'default', home: '/root/.codex', auth: 'yes' },
          { id: '1fda3f43', name: 'Work', home: '/root/.orbit/codex-accounts/1fda3f43', auth: 'yes' },
        ],
      }),
      health({ engine: 'kimi', installed: false, auth: 'unknown' }),
      health({ engine: 'opencode', version: '1.18.33', auth: 'unknown' }),
      health({ engine: 'dsh', version: '0.2.0-rc.2', auth: 'unknown' }),
    ],
    ...over,
  }) as Runner;

const relay = (over: Partial<RunnerInstallState>): RunnerInstallState => ({
  status: null,
  engine: null,
  command: null,
  message: null,
  mode: null,
  ...over,
});

/** What GET /runners/:id/browser answers: 'off' is the 404 of a server with the browser switch off. */
let browser: RunnerBrowserState | 'off' = 'off';
/** The account's API keys, as GET /providers/mine answers. */
let keys: unknown[] = [];

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let scrolledTo: Element[] = [];

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // No /dl/version.json here: the latest release is the runners' own.
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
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
  // Claude's sign-in parks a tab for its page; a browser that blocks it gets the card's own link.
  vi.stubGlobal('open', () => null);
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolledTo.push(this);
  };
});
afterAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  vi.unstubAllGlobals();
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  apiMock.mockReset();
  scrolledTo = [];
  browser = 'off';
  keys = [];
  document.body.innerHTML = '';
  // A group of accounts opened in one case stays open for the next otherwise (useOpenAccounts).
  localStorage.clear();
});

/** Where the page is: its own address, unless something sent the reader elsewhere. */
function Here() {
  const location = useLocation();
  return <div data-testid="here">{`${location.pathname}${location.search}`}</div>;
}

/** The machine's page over one runner, the account's hosted runner when `managed` is its status. Every request that
 *  changes something is collected. */
async function mount(runner: Runner, managed?: ManagedRunnerStatus) {
  const sent: Array<{ method: string; path: string; body?: unknown }> = [];
  apiMock.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    const method = options?.method ?? 'GET';
    if (method !== 'GET') {
      sent.push({ method, path, ...(options?.body !== undefined ? { body: options.body } : {}) });
      return path.endsWith('/login')
        ? { status: 'pending', engine: 'claude', url: null, userCode: null, message: null, account: null }
        : {};
    }
    if (path === '/runners') return [runner];
    if (path === '/providers/mine') return keys;
    if (managed && path === '/auth/capabilities') return MANAGED_ON;
    if (managed && path === '/managed-runner') return managed;
    if (path === `/runners/${RUNNER_ID}/browser`) {
      if (browser === 'off') throw new ApiError(`Cannot GET /api${path}`, 404);
      return browser;
    }
    if (path.endsWith('/login')) {
      return { status: null, engine: null, url: null, userCode: null, message: null, account: null };
    }
    return [];
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[`/settings/machines/${RUNNER_ID}`]}>
          <Routes>
            <Route path="/settings/machines/:id" element={<MachineSettingsPage />} />
            <Route path="*" element={<div data-testid="elsewhere" />} />
          </Routes>
          <Here />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await settle();
  return { sent };
}

async function settle() {
  for (let i = 0; i < 5; i++) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
}
const $ = <T extends Element = HTMLElement>(selector: string, within: ParentNode = document.body) => {
  const found = within.querySelector<T & Element>(selector);
  if (!found) throw new Error(`nothing matches ${selector}`);
  return found as T;
};
const $$ = (selector: string, within: ParentNode = document.body) => [...within.querySelectorAll<HTMLElement>(selector)];
const text = (el: Element | null | undefined) => el?.textContent?.trim() ?? null;
const click = async (el: HTMLElement) => {
  await act(async () => el.click());
  await settle();
};
const button = (label: string, within: ParentNode = document.body) => {
  const found = $$('button', within).find((b) => text(b) === label);
  if (!found) throw new Error(`no button reading "${label}" in ${text(within as Element)}`);
  return found;
};
/** An engine's row in Engines, and the buttons on it (not the ones in a panel open under it). */
const row = (engine: string) => $(`.machine-section-engines [data-engine="${engine}"]`);
const actions = (el: Element) => $$(':scope > .re-act button', el).map((b) => text(b) || b.getAttribute('aria-label'));
const here = () => text($('[data-testid="here"]'));

describe('an engine on its machine’s page', () => {
  it('signs in from its own row, and the page stays where it is', async () => {
    const { sent } = await mount(machine());
    const claude = row('claude');
    // Signed out with no account in: the row's Sign in is the way to the first, so no Add account.
    expect(actions(claude)).toEqual(['Sign in']);

    await click(button('Sign in', claude));
    // Its sign-in opens under the row, on this page.
    expect(here()).toBe(`/settings/machines/${RUNNER_ID}`);
    expect(document.querySelector('[data-testid="elsewhere"]')).toBeNull();
    // The row's press starts it (docs/runner-browser-engine-sign-in-design.md §2): no second button to press.
    expect(text($('.re-panel', claude))).toContain('Starting sign-in on the runner');
    expect(sent).toEqual([{ method: 'POST', path: `/runners/${RUNNER_ID}/login`, body: { engine: 'claude' } }]);
    expect(here()).toBe(`/settings/machines/${RUNNER_ID}`);
  });

  it('installs one the machine lacks, from its row', async () => {
    const { sent } = await mount(machine());
    const kimi = row('kimi');
    expect(text($('.re-meta', kimi))).toBe('Not installed — Orbit can install it here');
    await click(button('Install', kimi));
    expect(sent).toEqual([{ method: 'POST', path: `/runners/${RUNNER_ID}/install`, body: { engine: 'kimi' } }]);
  });

  it('keeps each account on a row of its own, with its menu, and adds another from the engine’s row', async () => {
    const { sent } = await mount(machine());
    const codex = row('codex');
    expect(text($('.re-meta', codex))).toBe('0.160.1 · 2 of 2 accounts available');
    // Folded at first, as on the machine's card: the head speaks for its accounts until it is opened.
    expect($$('.machine-section-engines .re-acct')).toEqual([]);
    await click($('.re-grp-toggle', codex));
    expect($$('.machine-section-engines .re-acct .re-name-text').map(text)).toEqual(['Default', 'Work']);

    const [first, work] = $$('.machine-section-engines .re-acct');
    const menu = await openRunnerMenu(work);
    expect($$('[role="menuitem"]', menu).map(text)).toEqual(['Rename', 'Re-sign in', 'Pause account…', 'Remove account']);
    // Default's alone offers Sign out…, the runner having declared it.
    const defaultMenu = await openRunnerMenu(first);
    expect($$('[role="menuitem"]', defaultMenu).map(text)).toEqual(['Rename', 'Re-sign in', 'Pause account…', 'Sign out…', 'Remove account']);

    await click(button('Add account', codex));
    expect(text($('.re-add-label', codex))).toBe('Account name');
    // The sign-in starts as the panel opens, under the name it picked.
    expect(sent).toEqual([
      { method: 'POST', path: `/runners/${RUNNER_ID}/login`, body: { engine: 'codex', accountName: 'Account 3' } },
    ]);
  });
});

describe('an engine’s quota on its machine’s page', () => {
  it('says a Kimi login whose plan has no quota limit apart from one whose read found nothing', async () => {
    // The runner read the account and the answer held no window: no quota limit, not a failed
    // read — Codex's windowless snapshot here is what a failed one still reads as.
    await mount(
      machine({
        planUsage: {
          kimi: { provider: 'kimi', fetchedAt: new Date().toISOString() },
          codex: { provider: 'codex', fetchedAt: new Date().toISOString() },
        } as PlanUsage,
        engines: [health({ engine: 'kimi' }), health({ engine: 'codex' })],
      }),
    );
    expect(text($('.re-quota-none', row('kimi')))).toBe('No quota limit');
    expect(text($('.re-quota-none', row('codex')))).toBe('No quota reported');
  });
});

describe('the machine’s own controls over its engines', () => {
  it('re-reads the model lists and updates every CLI, from the header’s ⋯', async () => {
    const { sent } = await mount(machine());
    const menu = async () => {
      await click($('.machine-more'));
      return $$('[role="menu"] [role="menuitem"]');
    };
    const items = await menu();
    expect(items.map(text).filter((label) => label === 'Refresh models' || label === 'Update engines')).toEqual([
      'Update engines',
      'Refresh models',
    ]);
    await click(items.find((item) => text(item) === 'Refresh models')!);
    await click((await menu()).find((item) => text(item) === 'Update engines')!);
    expect(sent).toEqual([
      { method: 'POST', path: `/runners/${RUNNER_ID}/refresh-models` },
      { method: 'POST', path: `/runners/${RUNNER_ID}/engine-update` },
    ]);
  });

  it('says only that nothing needs attention when no engine does, until it is dismissed', async () => {
    const { sent } = await mount(
      machine({
        install: relay({
          status: 'done',
          mode: 'update',
          command: 'orbit engine-update',
          message: [
            'Claude Code updated 2.1.290 → 2.1.291',
            "Codex — 5 sessions running, it'll update once they finish",
            "Kimi Code — updater finished, but its version couldn't be read",
            'OpenCode — already up to date (1.18.33)',
            'Antigravity — not reached, the update pass ran out of time',
            'DeepSeek Harness — fixed supported version 0.2.0-rc.2',
            'Cursor CLI — pinned version 2026.10.14-941492e',
          ].join('\n'),
        }),
      }),
    );
    const report = $('.machine-section-engines .rd-engine-relay');
    expect($$('.rd-engine-relay-row', report).map(text)).toEqual(['Nothing here needs your attention.']);
    expect(text($('code', report))).toBe('orbit engine-update');
    await click(button('Dismiss', report));
    expect(sent).toEqual([{ method: 'DELETE', path: `/runners/${RUNNER_ID}/install` }]);
  });

  it('lists only the engines that need someone, and marks the failed ones', async () => {
    await mount(
      machine({
        install: relay({
          status: 'failed',
          mode: 'update',
          command: 'orbit engine-update',
          message: [
            'Claude Code — installed but does not run: signal: killed',
            "Codex — 5 sessions running, it'll update once they finish",
            "Kimi Code — updater finished, but its version couldn't be read",
            'OpenCode — update timed out after 5m0s',
            'Antigravity — already up to date (1.5.7)',
            'Gemini — owned by another user, left alone',
            'Cursor CLI — update failed: npm error code EACCES',
          ].join('\n'),
        }),
      }),
    );
    const report = $('.machine-section-engines .rd-engine-relay');
    expect(report.classList.contains('bad')).toBe(false);
    expect($$('.rd-engine-relay-row', report).map(text)).toEqual([
      'Claude Code — installed but does not run: signal: killed',
      'OpenCode — update timed out after 5m0s',
      'Gemini — owned by another user, left alone',
      'Cursor CLI — update failed: npm error code EACCES',
    ]);
    expect($$('.rd-engine-relay-row.bad', report).map(text)).toEqual([
      'Claude Code — installed but does not run: signal: killed',
      'OpenCode — update timed out after 5m0s',
      'Cursor CLI — update failed: npm error code EACCES',
    ]);
  });

  it('leaves an engine’s own install to its row', async () => {
    await mount(
      machine({ install: relay({ status: 'failed', mode: 'install', engine: 'kimi', message: 'curl: (6) could not resolve host' }) }),
    );
    expect(document.querySelector('.machine-section-engines .rd-engine-relay')).toBeNull();
    expect(text($('.re-panel.bad .re-panel-row', row('kimi')))).toBe('curl: (6) could not resolve host');
  });

  it('lists the CLIs it updates that nothing signs in, after the ones that sign in', async () => {
    await mount(machine());
    expect($$('.machine-section-engines .re-row:not(.re-acct)').map((el) => el.dataset.engine)).toEqual([
      'claude',
      'codex',
      'antigravity',
      'kimi',
      'grok',
      'opencode',
      'dsh',
    ]);
    // OpenCode has its card's row here too. It signs in per provider, on the machine, so its one action is
    // Add key, which opens Providers.
    expect([
      text($('.re-name', row('opencode'))),
      text($('.re-meta', row('opencode'))),
      text($('.re-status', row('opencode'))),
    ]).toEqual([
      'OpenCode',
      '1.18.33',
      'Couldn’t check',
    ]);
    expect(text($('.re-login-note', row('opencode')))).toMatch(/^Add a provider API key, or run opencode auth login on that machine/);
    expect([text($('.re-name', row('dsh'))), text($('.re-status', row('dsh')))]).toEqual(['DeepSeek Harness', 'Uses API keys']);
    expect(actions(row('opencode'))).toEqual(['Add key']);
  });

  it('says under DeepSeek Harness why it uses keys, and ends the card with keys as the other way to run every engine', async () => {
    await mount(machine());
    expect(text($('.re-login-note', row('dsh')))).toBe('Runs only on a DeepSeek key — it has no sign-in of its own.');
    // The foot is the card's, after every row, and is no engine row of its own.
    const foot = $('.machine-section-engines .re-card > .re-keys-foot');
    expect(foot.matches('.re-row, [data-engine]')).toBe(false);
    expect(foot.parentElement!.lastElementChild).toBe(foot);
    expect(text(foot)).toBe(
      'OrRun any engine above on an API key instead of a sign-in: keys are on your account, work on every machine, and are billed per token.Connect a provider',
    );
    // Shares .re-act with the engine rows above so its button aligns with the action column.
    expect(actions(foot)).toEqual(['Connect a provider']);
    await click(button('Connect a provider', foot));
    expect(here()).toBe('/settings/providers/new');
  });

  it('with keys on the account, says how many, whose, and which engines installed here they run', async () => {
    const key = (over: object) => ({ id: 'k', slug: 'k', label: 'k', runtime: 'claude', engines: [], baseUrl: '', models: [], defaultModel: null, presetSlug: null, followsPreset: true, enabled: true, hasApiKey: true, ...over });
    keys = [
      key({ id: 'a', presetSlug: 'anthropic', engines: ['claude', 'opencode'] }),
      key({ id: 'd', presetSlug: 'deepseek', engines: ['claude', 'dsh', 'opencode'] }),
      // Kimi Code isn't installed on wikova, and a key that's switched off runs nothing.
      key({ id: 'm', presetSlug: 'moonshot', runtime: 'kimi', engines: ['kimi', 'opencode'] }),
      key({ id: 'o', presetSlug: 'openai', runtime: 'codex', engines: ['codex', 'opencode'], enabled: false }),
    ];
    await mount(machine());
    const foot = $('.machine-section-engines .re-keys-foot');
    expect(text(foot)).toBe(
      'Keys3 API keys (Anthropic, DeepSeek, Moonshot (Kimi)) also run Claude Code, OpenCode and DeepSeek Harness here.Manage',
    );
    expect(actions(foot)).toEqual(['Manage']);
    await click(button('Manage', foot));
    expect(here()).toBe('/settings/providers');
  });

  it('says on a row that is not keeping current why, and points at nothing but this page’s Update engines', async () => {
    const days = (n: number) => new Date(Date.now() - n * 86400_000).toISOString();
    await mount(
      machine({
        engines: [
          health({
            engine: 'claude',
            version: '2.1.226 (Claude Code)',
            update: {
              status: 'failed',
              at: days(1 / 24),
              okAt: days(2),
              latest: '2.1.228',
              behindSince: days(9),
              message: '2.1.226 → 2.1.228: `claude update` was still running after 5m1s and was stopped.',
            },
          }),
        ],
      }),
    );
    const claude = row('claude');
    expect(text($('.re-upd.warn', claude))).toBe('· 9d behind 2.1.228');
    expect(text($('.re-panel.warn .re-panel-row', claude))).toBe(
      '2.1.226 → 2.1.228: `claude update` was still running after 5m1s and was stopped.',
    );
    expect(text($('.re-panel.warn .re-panel-hint', claude))).toBe('Orbit tries every 30 min. Dismiss');
    expect($$('.machine-section-engines a[href^="/runners/"]')).toEqual([]);
    expect(text($('.machine-section-engines > .rd-hint'))).toBe(
      'Orbit keeps these CLIs updated every 30 min. Sign-ins live on this machine — a session spends that subscription, nothing to paste.',
    );
  });

  it('has no Browser section on the Orbit Cloud runner while the server reports the browser off (404)', async () => {
    await mount(machine(), { ...MANAGED_READY, runnerId: RUNNER_ID });
    expect($$('.machine-section-engines')).toHaveLength(1);
    expect(apiMock.mock.calls.map(([path]) => path)).toContain(`/runners/${RUNNER_ID}/browser`);
    expect($$('.machine-section-browser')).toEqual([]);
    expect($$('button').map(text)).not.toContain('Open browser');
    expect(document.body.textContent).not.toContain('Clear saved logins');
  });

  it('has the Browser section on the Orbit Cloud runner once the server reports a browser', async () => {
    browser = {
      runnerId: RUNNER_ID,
      state: 'IDLE',
      holderSessionId: null,
      holderTitle: null,
      viewers: 0,
      reportedAt: '2026-11-18T05:00:00.000Z',
      clearRequestedAt: null,
      profileClearedAt: null,
      savedLogins: null,
    };
    await mount(machine(), { ...MANAGED_READY, runnerId: RUNNER_ID });
    expect($$('.machine-section-browser')).toHaveLength(1);
    expect($$('button').map(text)).toContain('Open browser');
  });

  it('says on a hosted runner that its CLIs move with each Orbit release, not every 30 min', async () => {
    await mount(machine(), { ...MANAGED_READY, runnerId: RUNNER_ID });
    expect(text($('.machine-section-engines > .rd-hint'))).toBe(
      'Orbit updates these CLIs with each Orbit release. Sign-ins live on this runner — a session spends that subscription, nothing to paste.',
    );
  });

  describe('dismissing an engine’s update warning until its next release', () => {
    const days = (n: number) => new Date(Date.now() - n * 86400_000).toISOString();
    /** orbit@austin's Codex: 0.159.2, 13 days behind `latest`, its update failing. */
    const codexBehind = (latest: string) =>
      health({
        engine: 'codex',
        version: 'codex-cli 0.159.2',
        update: {
          status: 'failed',
          at: days(1 / 24),
          okAt: days(14),
          latest,
          behindSince: days(13.2),
          message: `0.159.2 → ${latest}: Codex updates itself with npm, and npm isn't on this runner's PATH.`,
        },
      });
    const cards = () => $$('.machine-attention .rd-attention-card').map((card) => text($('.rd-attention-title', card)));
    const attentionLinks = () => $$('.machine-attention .rd-attention-action .re-link').map((b) => text(b));

    for (const where of ['card', 'row'] as const) {
      it(`hides the card and the row's panel together, dismissed from the ${where}`, async () => {
        const runner = machine({ engines: [codexBehind('0.169.0')] });
        const { sent } = await mount(runner);
        expect(cards()).toEqual(['Codex update failed']);
        expect(attentionLinks()).toEqual(['Dismiss until next Codex release']);
        expect(text($('.re-panel.warn .re-panel-hint', row('codex')))).toBe('Orbit tries every 30 min. Dismiss');
        expect(text($('.re-upd.warn', row('codex')))).toBe('· 13d behind 0.169.0');

        // The server records the engine's current latest; the next read of the runner carries it.
        const served = apiMock.getMockImplementation()!;
        apiMock.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) =>
          path === '/runners' && !options?.method
            ? [{ ...runner, engineUpdateDismissals: { codex: '0.169.0' } }]
            : served(path, options),
        );
        await click(
          where === 'card'
            ? button('Dismiss until next Codex release', $('.machine-attention'))
            : button('Dismiss', $('.re-panel.warn', row('codex'))),
        );
        expect(sent).toEqual([{ method: 'POST', path: `/runners/${RUNNER_ID}/engines/codex/update-warning/dismiss` }]);

        // Card and orange panel gone, the machine out of Needs Attention, the drift kept in grey.
        expect(document.querySelector('.machine-attention')).toBeNull();
        expect(row('codex').querySelector('.re-panel.warn')).toBeNull();
        expect(row('codex').querySelector('.re-upd.warn')).toBeNull();
        expect(text($('.re-upd', row('codex')))).toBe('· 13d behind 0.169.0 · warning dismissed');
      });
    }

    it('comes back, card and panel, once a release newer than the one dismissed is out', async () => {
      await mount(machine({ engines: [codexBehind('0.170.0')], engineUpdateDismissals: { codex: '0.169.0' } }));
      expect(cards()).toEqual(['Codex update failed']);
      expect(attentionLinks()).toEqual(['Dismiss until next Codex release']);
      expect(text($('.re-upd.warn', row('codex')))).toBe('· 13d behind 0.170.0');
      expect(row('codex').querySelector('.re-panel.warn')).not.toBeNull();
    });
  });

  it('never reads a runner that has not reported its engines as an empty machine', async () => {
    await mount(machine({ engines: null }));
    expect(text($('.machine-section-engines .re-unreported'))).toMatch(/^This runner hasn't reported its engines yet\./);
    expect(document.querySelector('.machine-section-engines > .rd-hint')).toBeNull();
  });
});
