// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { meQuery, type Me, type UserPreferences } from '../../lib/queries';
import { subagentTiersQuery } from '../../lib/subagentTiers';
import { hoverTooltip } from '../../test/tooltipHover';

/**
 * Route by tier (once Smart model selection), one switch for the whole account (`preferences.modelRouting`), first on Providers →
 * Model routing. Like the other switches on the page it is ON until turned off: an account that never
 * wrote it reads on. Under it, Optimize For: one for every Agent (`preferences.optimizeFor`, board
 * docs/mocks/routing-mode-account), Balance until the owner picks another.
 */

// The theme control reaches for localStorage and matchMedia, and it is not what these tests are about.
vi.mock('../../lib/theme', () => ({ useThemeMode: () => ({ mode: 'system', setMode: () => {} }) }));
vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  api: vi.fn(),
}));
const { api } = await import('../../api');
const apiMock = vi.mocked(api);
const { ModelRoutingPage } = await import('./ModelRoutingPage');

const LABEL = 'Route by tier';
/** The one line the board shortens it to, and the full text kept as the control's tooltip. */
const HINT = 'Task runs and SubAgents run on a model of the tier their work needs.';
const FULL_HINT =
  "Coordinators suggest a tier for each task, and a SubAgent's size sets its own. Task runs and SubAgents run on a model of that tier from your providers. Off: tasks keep their Agent's model and SubAgents their parent session's.";

const me = (preferences: UserPreferences): Me => ({
  id: 'u1',
  email: 'a@b.c',
  name: 'A',
  createdAt: '2026-01-01T00:00:00Z',
  preferences,
});

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;
/** Answers the PATCH in flight, with the account as the server returns it. */
let reply: ((value: Me) => void) | null = null;

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

/** The page with the query it reads seeded, so nothing has to be fetched. */
async function mount(preferences: UserPreferences): Promise<void> {
  const next = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  next.setQueryData(meQuery().queryKey, me(preferences));
  client = next;
  container = document.createElement('div');
  document.body.appendChild(container);
  const created = createRoot(container);
  root = created;
  await act(async () => {
    created.render(
      <QueryClientProvider client={next}>
        <MemoryRouter>
          <ModelRoutingPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
}

/** The row that names it: its label, its hint and its switch. */
const label = (): HTMLElement => {
  const found = [...container!.querySelectorAll<HTMLElement>('div')].find(
    (el) => el.children.length === 0 && el.textContent === LABEL,
  );
  if (!found) throw new Error(`no "${LABEL}" row`);
  return found;
};
const smartSwitch = (): HTMLElement => label().parentElement!.parentElement!.querySelector<HTMLElement>('[role="switch"]')!;
const checked = () => smartSwitch().getAttribute('aria-checked');

/** The PATCHes the page sent to the account's preferences, as their bodies. */
const patches = () =>
  apiMock.mock.calls
    .filter(([path, options]) => path === '/users/me/preferences' && options?.method === 'PATCH')
    .map(([, options]) => options?.body);

async function toggle(): Promise<void> {
  await act(async () => {
    smartSwitch().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  await settle();
}

/** Optimize For's segment that reads `text`, and the one that is on. */
const segment = (text: string) =>
  [...container!.querySelectorAll<HTMLElement>('[aria-label="Optimize For"] [role="radio"]')].find((el) => el.textContent === text)!;
const selectedMode = () =>
  container!.querySelector('[aria-label="Optimize For"] [aria-checked="true"]')?.textContent;

// A segment needs the browser's full pointer sequence to commit a choice.
async function press(el: HTMLElement): Promise<void> {
  await act(async () => {
    const init = { bubbles: true, cancelable: true, button: 0, buttons: 1, detail: 1 };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', init));
    el.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
    el.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0 }));
  });
  await settle();
}

async function answer(value: Me): Promise<void> {
  expect(reply, 'a PATCH is in flight').toBeTruthy();
  await act(async () => reply!(value));
  await settle();
}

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
  apiMock.mockReset();
  reply = null;
  // A PATCH waits for the test to answer it; a read stays in flight, so the page shows the account
  // as seeded or as the PATCH returned it, and nothing else.
  apiMock.mockImplementation(((_path: string, options?: { method?: string }) =>
    options?.method === 'PATCH'
      ? new Promise<Me>((resolve) => {
          reply = resolve;
        })
      : new Promise(() => {})) as never);
});

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  client?.clear();
  client = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe('smart model selection, one switch for the whole account', () => {
  it('Optimize For sits right under it, for every Agent, Balance until another is picked', async () => {
    await mount({ modelRouting: true });
    const titles = [...container!.querySelectorAll('.settings-row-title')].map((el) => el.textContent);
    expect(titles.indexOf('Optimize For')).toBe(titles.indexOf(LABEL) + 1);
    expect([...container!.querySelectorAll('[aria-label="Optimize For"] [role="radio"]')].map((el) => el.textContent))
      .toEqual(['Cost', 'Balance', 'Intelligence']);
    expect(selectedMode()).toBe('Balance');
    expect(checked()).toBe('true');
    expect(patches()).toEqual([]);
  });

  it('Optimize For shows only while the switch is on, and comes back with the mode the account kept', async () => {
    await mount({ modelRouting: false, optimizeFor: 'intelligence' });
    expect(container!.querySelector('[aria-label="Optimize For"]')).toBeNull();
    expect(container!.textContent).not.toContain('Optimize For');
    await toggle();
    await answer(me({ modelRouting: true, optimizeFor: 'intelligence' }));
    expect(selectedMode()).toBe('Intelligence');
    // Turning it off hides the row and writes only the switch: the mode is kept.
    await toggle();
    expect(patches()).toEqual([{ modelRouting: true }, { modelRouting: false }]);
    await answer(me({ modelRouting: false, optimizeFor: 'intelligence' }));
    expect(container!.querySelector('[aria-label="Optimize For"]')).toBeNull();
  });

  it('shows the stored mode, and saves a new one to the account at once', async () => {
    await mount({ optimizeFor: 'cost' });
    expect(selectedMode()).toBe('Cost');
    await press(segment('Intelligence'));
    expect(patches()).toEqual([{ optimizeFor: 'intelligence' }]);
    await answer(me({ optimizeFor: 'intelligence' }));
    expect(selectedMode()).toBe('Intelligence');
  });

  it('opens the page in Routing, above the models, saying what it does in one line and in full on hover', async () => {
    await mount({});
    expect(label().nextElementSibling?.textContent).toBe(HINT);
    expect(await hoverTooltip(smartSwitch().closest('.settings-row-control')!)).toBe(FULL_HINT);
    // The section it sits in is a region named by its title, the page's first.
    const sections = [...container!.querySelectorAll<HTMLElement>('section[aria-labelledby]')];
    const title = (section: HTMLElement) => document.getElementById(section.getAttribute('aria-labelledby')!)?.textContent;
    expect(sections.map(title)).toEqual(['Routing', 'Models']);
    expect(label().closest('section')).toBe(sections[0]);
  });

  it('is on for an account that never said otherwise', async () => {
    // Absent means ON: only turning it off has to be written.
    await mount({});
    expect(checked()).toBe('true');
  });

  it('reads off when the account turned it off, and on when it turned it on', async () => {
    await mount({ modelRouting: false });
    expect(checked()).toBe('false');
    await act(async () => root!.unmount());
    root = null;
    container!.remove();

    await mount({ modelRouting: true });
    expect(checked()).toBe('true');
  });

  it('turning it on sends modelRouting: true, and then reads as the saved account says', async () => {
    await mount({ modelRouting: false });
    await toggle();
    expect(patches()).toEqual([{ modelRouting: true }]);

    await answer(me({ modelRouting: true }));
    expect(checked()).toBe('true');
    expect(client!.getQueryData<Me>(meQuery().queryKey)?.preferences).toEqual({ modelRouting: true });
  });

  it('turning it off sends modelRouting: false, and then reads as the saved account says', async () => {
    await mount({ modelRouting: true });
    await toggle();
    expect(patches()).toEqual([{ modelRouting: false }]);

    await answer(me({ modelRouting: false }));
    expect(checked()).toBe('false');
  });

  it('shows what the server saved, not what was asked for', async () => {
    await mount({});
    await toggle();
    expect(patches()).toEqual([{ modelRouting: false }]);

    // The account as returned is the account: an answer without the switch written reads on.
    await answer(me({}));
    expect(checked()).toBe('true');
  });

  it('mounts SubAgent providers with data-setting-anchor and opens the provider blocklist modal', async () => {
    const next = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    next.setQueryData(meQuery().queryKey, me({ subagentBlockedProviders: ['kimi'] }));
    next.setQueryData(subagentTiersQuery().queryKey, {
      providers: [
        { slug: 'claude', label: 'Claude Code', kind: 'builtin', providerId: null, billing: 'subscription', models: [] },
        { slug: 'kimi', label: 'Kimi Code', kind: 'builtin', providerId: null, billing: 'subscription', models: [] },
      ],
    });
    client = next;
    container = document.createElement('div');
    document.body.appendChild(container);
    const created = createRoot(container);
    root = created;
    await act(async () => {
      created.render(
        <QueryClientProvider client={next}>
          <MemoryRouter>
            <ModelRoutingPage />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await settle();

    const row = container.querySelector<HTMLElement>('[data-setting-anchor="subagentBlockedProviders"]')!;
    expect(row).toBeTruthy();
    expect(row.closest('section')?.querySelector('h2, .settings-section-title')?.textContent).toBe('Routing');
    expect(row.querySelector('.settings-row-title')?.textContent).toBe('SubAgent providers');
    expect(row.querySelector('.settings-row-description')?.textContent).toContain('1 of 2 enabled providers.');

    const editBtn = row.querySelector<HTMLButtonElement>('button')!;
    expect(editBtn.disabled).toBe(false);
    await act(async () => {
      editBtn.click();
    });
    await settle();

    const modal = document.body.querySelector('.subagents-providers-list');
    expect(modal).toBeTruthy();
    const claudeSwitch = modal!.querySelector<HTMLElement>('[aria-label="Claude Code"]')!;
    expect(claudeSwitch.getAttribute('aria-checked')).toBe('true');
    expect(modal!.querySelector('[aria-label="Kimi Code"]')?.getAttribute('aria-checked')).toBe('false');

    await act(async () => {
      claudeSwitch.click();
    });
    await settle();
    expect(patches()).toEqual([{ subagentBlockedProviders: ['kimi', 'claude'] }]);
  });
});
