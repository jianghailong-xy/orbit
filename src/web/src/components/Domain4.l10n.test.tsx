// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { createTranslator, englishMessages } from '@orbit/shared';
import { messages as zhMessages } from '@orbit/shared/i18n/zh-Hans';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider, UI_LANGUAGE_STORAGE_KEY } from '../lib/locale';
import { driveActivityDays, driveActivityLineText } from '../lib/driveActivity';
import { driveChatExamples, driveChatScope } from '../lib/driveChat';
import { wikiStartConfirmed, wikiStartFirstCard, wikiStartReadsFrom } from '../lib/wikiStart';
import { lastInvitedLabel } from '../lib/guestSuggestions';
import { orbitLinkNumber } from './OrbitLinkCard';
import { PublicShell } from './PublicShell';
import { PrivacyPage } from '../pages/PrivacyPage';
import { formatReleaseDate } from '../pages/DownloadPage';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));

const { api } = await import('../api');
const { HelpLayout } = await import('../pages/help/HelpLayout');
const { AdminSignInPage } = await import('../pages/AdminSignInPage');

const en = createTranslator('en', englishMessages).t;
const zh = createTranslator('zh-Hans', zhMessages).t;

let container: HTMLDivElement;
let root: Root;

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, 'zh-Hans');
  vi.mocked(api).mockImplementation((async (path: string) => {
    if (path === '/admin/sign-in/google') {
      return {
        enabled: false,
        openSignup: false,
        clientId: '',
        hasClientSecret: false,
        clientSecretUnreadable: false,
        redirectUri: 'https://orbit.example/api/auth/google/callback',
        fromEnv: false,
      };
    }
    if (path === '/admin/sign-in/email') {
      return {
        allowSignup: false,
        emailChannelOn: false,
      };
    }
    if (path.startsWith('/help/index')) {
      return { categories: [], articles: [] };
    }
    if (path === '/auth/me') return null;
    throw new Error(`unserved ${path}`);
  }) as never);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
});

async function mountZh(element: ReactElement, expectedText: string, url = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[url]}>
          <LocaleProvider>{element}</LocaleProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(document.body.textContent).toContain(expectedText);
  });
}

describe('Domain 4 surfaces in zh-Hans', () => {
  it('localizes Drive activity and chat helpers in zh-Hans', () => {
    const now = new Date('2026-11-16T15:00:00.000Z');
    const line = {
      id: 'l1',
      op: 'RENAMED' as const,
      count: 3,
      folderPath: 'Specs',
      held: false,
    };
    const days = driveActivityDays(
      [{ id: 'g1', at: '2026-11-16T12:00:00.000Z', lines: [line] } as never],
      now,
      zh,
      'zh-Hans',
    );
    expect(days[0]?.label).toBe(zh('drive.today'));
    expect(days[0]?.label).not.toBe(en('drive.today'));

    const zhLine = driveActivityLineText(line as never, zh, 'zh-Hans');
    const enLine = driveActivityLineText(line as never, en, 'en');
    expect(zhLine).toContain('Specs');
    expect(zhLine).not.toBe(enLine);

    expect(driveChatExamples(zh)[0]).not.toBe(driveChatExamples(en)[0]);
    const attachments = {
      page: { kind: 'folder', folderId: 'f1', label: 'Specs' },
      files: { ids: ['e1', 'e2'] },
    } as never;
    const zhScope = driveChatScope(attachments, zh);
    const enScope = driveChatScope(attachments, en);
    expect(zhScope).toContain('Specs');
    expect(zhScope).not.toBe(enScope);
  });

  it('localizes Wiki start helpers in zh-Hans', () => {
    const zhCard = wikiStartFirstCard(true, zh);
    const enCard = wikiStartFirstCard(true, en);
    expect(zhCard.title).toBe(zh('wiki.startFirstTitle'));
    expect(zhCard.title).not.toBe(enCard.title);
    expect(wikiStartReadsFrom('orbit-ws01', zh)).not.toBe(wikiStartReadsFrom('orbit-ws01', en));
    expect(wikiStartConfirmed(1, null, 12, zh)).not.toBe(wikiStartConfirmed(1, null, 12, en));
  });

  it('renders Help Center chrome in zh-Hans with the signed-out language picker', async () => {
    await mountZh(
      <Routes>
        <Route path="/help" element={<HelpLayout />}>
          <Route index element={<div>body</div>} />
        </Route>
      </Routes>,
      zh('common.helpTopDocs'),
      '/help',
    );
    expect(container.textContent).toContain(zh('common.helpTopDocs'));
    expect(container.textContent).toContain(zh('common.helpTopSignIn'));
    expect(container.textContent).not.toContain(en('common.helpTopDocs'));
  });

  it('renders PublicShell (/s/:token chrome) in zh-Hans with the signed-out language picker', async () => {
    await mountZh(
      <PublicShell crumbs={[{ label: 'Shared item' }]}>
        <div>viewer</div>
      </PublicShell>,
      zh('common.publicReadOnly'),
      '/s/tok_demo',
    );
    expect(container.textContent).toContain(zh('common.publicReadOnly'));
    expect(container.textContent).toContain(zh('common.publicFooter'));
    expect(container.querySelector('select, button[aria-label]')).not.toBeNull();
  });

  it('renders AdminSignInPage (/admin/*) in zh-Hans', async () => {
    await mountZh(<AdminSignInPage />, zh('admin.signInGoogleTitle'), '/admin/sign-in');
    expect(container.textContent).toContain(zh('admin.signInGoogleTitle'));
    expect(container.textContent).toContain(zh('admin.signInEmailTitle'));
    expect(container.textContent).not.toContain(en('admin.signInGoogleTitle'));
  });

  it('keeps public SEO pages (PrivacyPage, DownloadPage date) English-only even in zh-Hans', async () => {
    await mountZh(<PrivacyPage />, 'Privacy Policy', '/privacy');
    expect(container.textContent).toContain('Privacy Policy');
    expect(formatReleaseDate('2026-11-16T00:00:00.000Z')).toBe('Nov 16, 2026');
  });

  it('formats guest invitation dates and link numbers using the active locale', () => {
    const now = new Date(2026, 10, 16, 15, 0);
    expect(lastInvitedLabel(new Date(2026, 10, 16, 9, 30).toISOString(), now, 'zh-Hans', zh)).toBe(
      zh('sessions.listToday'),
    );
    expect(lastInvitedLabel(new Date(2026, 10, 13, 9, 30).toISOString(), now, 'zh-Hans', zh)).not.toBe('Nov 13');
    expect(orbitLinkNumber(12345, 'en')).toBe('12,345');
  });
});
