// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HelpAskConversation, HelpAskList, HelpAskMessage, HelpArticleMeta, HelpIndex } from '@orbit/shared';
import { GuideProvider, useGuide, type GuideAt } from '../lib/guide';
import { HelpDrawerProvider } from '../lib/helpDrawer';
import { GuidePanel } from './GuidePanel';
import { HelpDrawer } from './HelpDrawer';

/**
 * The guide's own panel (board docs/mocks/guide-in-ask/04 ④): the ✦ mark and "Guide" in the header, new conversation
 * (＋), past conversations (◷), close; the composer asking the guide, read-only until the owner approves; the foot
 * linking to the Help center. The real panel and both providers over a stand-in server answering the Ask doors.
 */

const meta = (slug: string, over: Partial<HelpArticleMeta> = {}): HelpArticleMeta => ({
  slug,
  title: slug,
  summary: `About ${slug}.`,
  category: 'get-started',
  routes: [],
  errors: [],
  platforms: ['web'],
  common: false,
  updated: '2026-11-14',
  ...over,
});

const INDEX: HelpIndex = {
  categories: [
    { slug: 'get-started', title: 'Get started' },
    { slug: 'machines-and-engines', title: 'Machines & engines' },
  ],
  articles: [
    meta('orbit-in-five-minutes', { title: 'Orbit in five minutes' }),
    meta('a-machine-shows-offline', { title: 'A machine shows Offline', category: 'machines-and-engines' }),
  ],
};

const AT = '2026-11-26T10:00:00.000Z';
const said = (role: HelpAskMessage['role'], text: string): HelpAskMessage => ({ role, text, at: AT });
let conversation: HelpAskConversation = { id: 's-ask', title: '', page: null, status: 'answered', messages: [], createdAt: AT };
let list: HelpAskList = { questions: [] };
let container: HTMLDivElement;
let root: Root | null = null;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem('orbit_token', 'tok');
  conversation = { id: 's-ask', title: '', page: null, status: 'answered', messages: [], createdAt: AT };
  list = { questions: [] };
  Element.prototype.scrollIntoView = function scrollIntoView() {
    return Promise.resolve();
  } as unknown as Element['scrollIntoView'];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const answer: [number, unknown] =
        url === '/api/help'
          ? [200, INDEX]
          : url === '/api/help/articles/a-machine-shows-offline'
            ? [200, { ...INDEX.articles[1], body: 'A machine that sleeps stops beating.' }]
            : url === '/api/help/ask/conversations'
              ? [200, list]
              : url === '/api/help/ask' && init?.method === 'POST'
                ? [201, { id: 's-ask' }]
                : url === '/api/help/ask/s-ask'
                  ? [200, conversation]
                  : url === '/api/users/me'
                    ? [200, { id: 'u1', email: 'ada@example.com', name: 'Ada', createdAt: '', role: 'MEMBER', preferences: {} }]
                    : url === '/api/runners'
                      ? [200, []]
                      : url === '/api/workspaces'
                        ? [200, []]
                        : [404, { statusCode: 404, message: `Cannot GET ${url}` }];
      return new Response(JSON.stringify(answer[1]), { status: answer[0], headers: { 'content-type': 'application/json' } });
    }),
  );
});

afterEach(async () => {
  if (root) {
    const mounted = root;
    root = null;
    await act(async () => mounted.unmount());
    container.remove();
  }
  vi.unstubAllGlobals();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 12; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function Opener({ at }: { at?: GuideAt }) {
  const guide = useGuide();
  return !guide.open ? <button type="button" data-testid="open" onClick={() => guide.openGuide(at)} /> : null;
}

async function mount(at?: GuideAt) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/settings/machines']}>
          <HelpDrawerProvider>
            <GuideProvider>
              <Opener at={at} />
              <HelpDrawer />
              <GuidePanel />
            </GuideProvider>
          </HelpDrawerProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await click(container.querySelector<HTMLElement>('[data-testid="open"]')!);
}

async function click(el: HTMLElement) {
  await act(async () => el.click());
  await settle();
}

const panel = () => container.querySelector<HTMLElement>('aside.guide-panel');
const drawer = () => container.querySelector<HTMLElement>('aside.help-drawer');
const button = (name: string, within: ParentNode = container) =>
  [...within.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === name);

describe('the panel (board 04 ④)', () => {
  it('has the ✦ mark and "Guide" in the header, with new conversation, past conversations and close', async () => {
    await mount();
    const head = panel()!.querySelector('.guide-panel-head')!;
    expect(head.querySelector('.guide-mark')!.textContent).toBe('✦');
    expect(head.querySelector('.guide-panel-title')!.textContent).toBe('✦Guide');
    expect(button('New conversation', head)).toBeTruthy();
    expect(button('Past conversations', head)).toBeTruthy();
    expect(button('Close guide', head)).toBeTruthy();

    await click(button('Close guide', head)!);
    expect(panel()).toBeNull();
  });

  it('introduces itself by what it does, asks with "Ask the guide", and is read-only until you approve', async () => {
    await mount();
    expect(panel()!.querySelector('.help-ask-hero h3')!.textContent).toBe('Hi Ada. What can I help with?');
    expect(panel()!.querySelector('.help-ask-hero p')!.textContent).toContain('I change nothing unless you approve');
    expect(panel()!.querySelector('textarea')!.getAttribute('placeholder')).toBe('Ask the guide');
    expect(panel()!.querySelector('.help-ask-readonly')!.textContent).toBe('Reads only · asks before changing');
  });

  it('starts from a question handed over, and holds an article handed over as its chip', async () => {
    await unmountNow();
    await mount({ query: 'pool account' });
    expect(panel()!.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('pool account');
    expect(panel()!.querySelector('[data-help-pane="ask"]')!.getAttribute('data-help-query')).toBe('pool account');

    await unmountNow();
    await mount({ article: 'a-machine-shows-offline' });
    expect(panel()!.querySelector('[data-help-ask-chip]')!.textContent).toContain('Article: A machine shows Offline');
  });

  it('＋ starts a new conversation; ◷ lists past ones and continues the one picked', async () => {
    conversation = {
      id: 's-ask',
      title: 'Why is build-box offline?',
      page: null,
      status: 'answered',
      messages: [said('user', 'Why is build-box offline?'), said('assistant', 'It went to sleep.')],
      createdAt: AT,
    };
    list = {
      questions: [{ id: 's-ask', title: 'Why is build-box offline?', origin: 'Machines', outcome: 'answered', createdAt: AT, sentTo: null }],
    };
    await mount({ askSession: 's-ask' });
    expect(panel()!.querySelector('[data-help-ask-session]')).toBeTruthy();
    expect(panel()!.querySelector('.help-ask-question')!.textContent).toBe('Why is build-box offline?');

    await click(button('New conversation')!);
    expect(panel()!.querySelector('[data-help-ask-session]')).toBeNull();
    expect(panel()!.querySelector('.help-ask-suggestions')).toBeTruthy();

    await click(button('Past conversations')!);
    const rows = [...panel()!.querySelectorAll<HTMLElement>('[data-help-question]')];
    expect(rows.map((r) => r.dataset.helpQuestion)).toEqual(['s-ask']);
    expect(rows[0].textContent).toContain('Why is build-box offline?');
    await click(rows[0]);
    expect(panel()!.querySelector('[data-help-ask-session]')?.getAttribute('data-help-ask-session')).toBe('s-ask');
  });

  it('Esc closes it', async () => {
    await mount();
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await settle();
    expect(panel()).toBeNull();
  });
});

describe('the panel and the Help center link both ways (board 04 ③④)', () => {
  it('the foot link opens the Help center over the panel, which comes back on ‹', async () => {
    await mount();
    const foot = panel()!.querySelector('.guide-panel-foot')!;
    expect(foot.textContent).toContain('Looking for an article?');
    const toHelp = [...foot.querySelectorAll('button')].find((b) => b.textContent === 'Help center ›')!;
    await click(toHelp);
    expect(drawer()).toBeTruthy();
    expect(panel(), 'the panel waits under the Help center').toBeNull();

    await click(drawer()!.querySelector<HTMLElement>('[aria-label="Back to Guide"]')!);
    expect(drawer()).toBeNull();
    expect(panel()).toBeTruthy();
  });

  it('an answer’s citation opens the article in the Help center', async () => {
    conversation = {
      id: 's-ask',
      title: 'Why is build-box offline?',
      page: null,
      status: 'answered',
      messages: [
        said('user', 'Why is build-box offline?'),
        said('assistant', 'It went to sleep [1].\n\nSources:\n[1] [A machine shows Offline](orbit:/help/machines-and-engines/a-machine-shows-offline)'),
      ],
      createdAt: AT,
    };
    await mount({ askSession: 's-ask' });
    await click(panel()!.querySelector<HTMLElement>('.help-ask-cite')!);
    expect(drawer()!.querySelector('[data-help-pane="article"]')?.getAttribute('data-help-slug')).toBe('a-machine-shows-offline');
    expect(panel()).toBeNull();
  });
});

async function unmountNow(): Promise<void> {
  if (root) {
    const mounted = root;
    root = null;
    await act(async () => mounted.unmount());
    container.remove();
  }
}
