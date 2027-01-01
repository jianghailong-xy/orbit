// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { FeedbackUnreadList, HelpAskConversation, HelpAskList, HelpAskMessage, HelpArticleMeta, HelpIndex } from '@orbit/shared';
import { GuideProvider, useGuide, type GuideAt } from '../lib/guide';
import { HelpDrawerProvider } from '../lib/helpDrawer';
import { rightSlot, useSlotOccupant } from '../lib/rightSlot';
import { RunNeverStartedCard } from './RunNeverStartedCard';
import { GuideSession } from './help/HelpLearnMore';
import { AccessTokenTable } from './AccessTokenTable';
import { GuidePanel } from './GuidePanel';
import { HelpDrawer } from './HelpDrawer';

/**
 * The guide's own panel (board docs/mocks/guide-in-ask/04 ④, its header docs/mocks/assistant-history 02): the ✦ mark and
 * "Orbit Assistant" in the header, Share, past conversations (◷) with ＋ in their card; the guide's hello, the composer asking the guide, read-only until the owner
 * approves. The real panel and both providers over a stand-in server answering
 * the Ask doors, which the guide uses unchanged.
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
const ANSWERED: HelpAskConversation = {
  id: 's-ask',
  title: 'Why is build-box offline?',
  page: null,
  status: 'answered',
  messages: [
    said('user', 'Why is build-box offline?'),
    said('assistant', 'It went to sleep [1].\n\nSources:\n[1] [A machine shows Offline](orbit:/help/machines-and-engines/a-machine-shows-offline)'),
  ],
  createdAt: AT,
  checks: [],
  actions: [],
};
let conversation: HelpAskConversation = ANSWERED;
let list: HelpAskList = { questions: [] };
/** Every request the panel made, as `METHOD url`. */
let requests: string[] = [];
let unread: FeedbackUnreadList = { reports: [] };
let container: HTMLDivElement;
let root: Root | null = null;

/** Whether the server holds a DeepSeek key, as `GET /auth/capabilities` says (`helpAsk`). */
let guideKey = true;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem('orbit_token', 'tok');
  conversation = ANSWERED;
  list = { questions: [] };
  requests = [];
  unread = { reports: [] };
  guideKey = true;
  Element.prototype.scrollIntoView = function scrollIntoView() {
    return Promise.resolve();
  } as unknown as Element['scrollIntoView'];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      requests.push(`${init?.method ?? 'GET'} ${url}`);
      const answer: [number, unknown] =
        url === '/api/help'
          ? [200, INDEX]
          : url === '/api/help/articles/a-machine-shows-offline'
            ? [200, { ...INDEX.articles[1], body: 'A machine that sleeps stops beating.' }]
            : url === '/api/help/ask/updates'
              ? [200, unread]
            : url === '/api/help/ask/conversations'
              ? [200, list]
              : url === '/api/help/ask' && init?.method === 'POST'
                ? [201, { id: 's-ask' }]
                : url === '/api/help/ask/s-ask'
                  ? [200, conversation]
                  : url === '/api/auth/capabilities'
                    ? [200, { managedRunners: { enabled: false, contractVersion: 1 }, helpAsk: { enabled: guideKey } }]
                  : url === '/api/users/me'
                    ? [200, { id: 'u1', email: 'mia@example.com', name: 'Mia Chen', createdAt: '', role: 'MEMBER', preferences: {} }]
                    : url === '/api/runners'
                      ? [200, []]
                      : url === '/api/workspaces'
                        ? [200, []]
                        : url.endsWith('/updates/u-1/read')
                          ? [200, {}]
                        : [404, { statusCode: 404, message: `Cannot GET ${url}` }];
      return new Response(JSON.stringify(answer[1]), { status: answer[0], headers: { 'content-type': 'application/json' } });
    }),
  );
});

afterEach(async () => {
  await unmountNow();
  rightSlot.closeAll();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 12; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

/** What any caller of the guide's API does: here a button for each hand-off a test makes. */
const tokens = ['first', 'second'].map(id => ({
  id, name: id, tokenHint: 'abcd', state: 'EXPIRED' as const, scopes: [], workspaceIds: [], workspaces: [],
  expiresAt: AT, createdVia: 'WEB' as const, revokedReason: null, revokedAt: null, createdAt: AT,
  lastUsedAt: null, lastUsedIp: null, lastUsedUserAgent: null,
}));

function Opener({ at }: { at?: GuideAt }) {
  const guide = useGuide();
  return (
    <>
      <button type="button" data-testid="open" onClick={() => guide.openGuide(at)} />
      <button type="button" data-testid="hand-article" onClick={() => guide.openGuide({ article: 'a-machine-shows-offline' })} />
    </>
  );
}

/** A page whose chat column comes up later, as one does after a link in an answer is followed. */
function LateChat() {
  const [up, setUp] = useState(false);
  useSlotOccupant('chat', up, () => setUp(false), 'Chat');
  return <button type="button" data-testid="chat-up" data-up={String(up)} onClick={() => setUp(true)} />;
}

async function mount(at?: GuideAt, besideNav = false) {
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
              <AccessTokenTable tokens={tokens} now={Date.parse(AT)} emptyText="" />
              <GuideSession.Provider value="selected-session">
                <RunNeverStartedCard actions={{}} never={{ cause: 'RUNNER_OFFLINE', subject: null,
                  why: 'Machine offline', body: null, detail: 'private upstream detail', next: null, actions: [], foot: '' }} />
              </GuideSession.Provider>
              <LateChat />
              <HelpDrawer />
              <GuidePanel besideNav={besideNav} />
            </GuideProvider>
          </HelpDrawerProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await click(testId('open'));
}

async function unmountNow(): Promise<void> {
  if (!root) return;
  const mounted = root;
  root = null;
  await act(async () => mounted.unmount());
  container.remove();
}

async function click(el: HTMLElement) {
  await act(async () => el.click());
  await settle();
}

const testId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const panel = () => container.querySelector<HTMLElement>('aside.guide-panel');
const drawer = () => container.querySelector<HTMLElement>('aside.help-drawer');
/** Anywhere on the page: the past conversations are a card outside the panel. */
const button = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === name);
const history = () => document.querySelector<HTMLElement>('[data-guide-history]');
const newConversation = async () => {
  await click(button('Past conversations')!);
  await click(button('New conversation', history()!)!);
};
const chip = () => panel()!.querySelector('[data-help-ask-chip]')?.textContent;

describe('unread updates on feedback (board 11)', () => {
  const REPORT = { askId: 's-ask', feedbackId: 'f-1', title: 'Merge spins', count: 1, status: 'resolved' as const, note: 'Fixed. Try again.' };
  const row = () => panel()!.querySelector<HTMLElement>('.guide-unread-row');

  it('is the first line of the panel, opens the report, and is gone once that was shown', async () => {
    unread = { reports: [REPORT] };
    list = { questions: [{ id: 's-ask', title: 'Merge is broken', origin: null, outcome: 'answered', createdAt: AT, sentTo: null }] };
    conversation = {
      ...ANSWERED,
      messages: [said('user', 'Merge is broken'), { ...said('assistant', 'Here.'), card: { kind: 'send-feedback', feedbackId: 'f-1', feedback: 'bug', title: 'Merge spins', report: 'It spins' } }],
      feedback: [{
        id: 'f-1', state: 'sent', feedback: 'bug', title: 'Merge spins', report: 'It spins', attachmentIds: [], receivable: true, sentAt: AT, status: 'resolved',
        updates: [{ id: 'u-1', note: 'Fixed. Try again.', status: 'resolved', sender: false, by: 'Alex Li', agent: true, at: AT, read: false }],
      }],
    };
    await mount();
    expect(row()!.textContent).toContain('Resolved: Merge spins');
    expect(row()!.textContent).toContain('Fixed. Try again.');
    expect(requests.filter((request) => request.startsWith('POST')), 'opening the panel reads nothing').toEqual([]);
    await click(button('Past conversations, 1 unread update', panel()!)!);
    expect(history()!.querySelector('.guide-unread-dot')).not.toBeNull();
    await click(button('Past conversations, 1 unread update', panel()!)!);
    unread = { reports: [] };
    await click(row()!);
    expect(panel()!.querySelector('[data-guide-feedback="sent"]')!.textContent).toContain('Fixed. Try again.');
    expect(requests).toContain('POST /api/help/ask/s-ask/feedback/f-1/updates/u-1/read');
    expect(button('Past conversations', panel()!)).toBeTruthy();
  });
});

describe('the panel (board 04 ④)', () => {
  it('Why? on the second tagged row opens the guide holding that failed token and its cause', async () => {
    await mount();
    await click(button('Close assistant')!);
    const rows = container.querySelectorAll('[data-help-error="token.invalid"]');
    const failure = { objectKind: 'token', objectId: 'second', failureKind: 'token.invalid' } as const;
    conversation = { ...ANSWERED, failure };
    await click([...rows[1].querySelectorAll('button')].find(b => b.textContent === '✦ Why?')!);
    expect(panel()).toBeTruthy();
    expect(chip()).toContain('Token · second');
    const posts = vi.mocked(fetch).mock.calls.filter(([url, init]) => url === '/api/help/ask' && init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0][1]?.body))).toEqual({ content: 'Why?', surface: 'failure-card', failure });
    await click(button('Remove Token · second')!);
    expect(chip()).not.toContain('second');
  });

  it('Why? on a tagged run card attaches the selected session and leaves its upstream detail behind', async () => {
    await mount();
    await click(button('Close assistant')!);
    const card = container.querySelector('[data-run-never-started="RUNNER_OFFLINE"]')!;
    const failure = { objectKind: 'session', objectId: 'selected-session', failureKind: 'runner.offline' } as const;
    conversation = { ...ANSWERED, failure };
    await click([...card.querySelectorAll('button')].find(b => b.textContent === '✦ Why?')!);
    expect(chip()).toContain('Session · selected-session');
    expect(panel()!.querySelector('[data-help-failure-kind]')?.textContent).toContain('runner offline');
    const post = vi.mocked(fetch).mock.calls.find(([url, init]) => url === '/api/help/ask' && init?.method === 'POST')!;
    expect(JSON.parse(String(post[1]?.body))).toEqual({ content: 'Why?', surface: 'failure-card', failure });
  });

  it('Why? that the server refuses says the reason it gave', async () => {
    await mount();
    await click(button('Close assistant')!);
    const message = 'You are viewing Orbit as another user, read-only: nothing can be changed';
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ code: 'IMPERSONATION_READ_ONLY', message }),
      { status: 403, headers: { 'content-type': 'application/json' } }));
    await click([...container.querySelectorAll('button')].find(b => b.textContent === '✦ Why?')!);
    expect(panel()!.textContent).toContain(message);
    expect(panel()!.textContent).not.toContain('could not be loaded');
  });

  it('on a server with no DeepSeek key (§8 Q1 = A), a failure card offers no ✦ Why?', async () => {
    guideKey = false;
    await mount();
    await click(button('Close assistant')!);
    expect(container.querySelectorAll('[data-help-error="token.invalid"]').length).toBeGreaterThan(0);
    expect(container.querySelector('[data-run-never-started="RUNNER_OFFLINE"]')).not.toBeNull();
    expect([...container.querySelectorAll('button')].filter((b) => b.textContent === '✦ Why?')).toEqual([]);
  });

  const headButtons = () => [...panel()!.querySelectorAll('header button')].map((b) => b.getAttribute('aria-label'));

  it('beside the navigation, has the ✦ mark, "Orbit Assistant", Share and past conversations, and no close of its own', async () => {
    await mount({ askSession: 's-ask' }, true);
    expect(panel()!.getAttribute('aria-label')).toBe('Orbit Assistant');
    const head = panel()!.querySelector('header')!;
    expect(head.querySelector('.guide-mark')!.textContent).toBe('✦');
    expect(head.querySelector('h2')!.textContent).toBe('✦Orbit Assistant');
    expect(headButtons()).toEqual(['Share…', 'Past conversations']);
  });

  it('where the navigation and its ✦ are not on screen, has a way back that closes it; a new conversation has no Share', async () => {
    await mount();
    expect(headButtons()).toEqual(['Close assistant', 'Past conversations']);
    await click(button('Close assistant')!);
    expect(panel()).toBeNull();
  });

  it('Share opens the Share dialog for the conversation shown', async () => {
    await mount({ askSession: 's-ask' });
    await click(button('Share…')!);
    expect(document.querySelector('.share-dialog')!.textContent).toContain('Share conversation');
    expect(requests).toContain('GET /api/help/ask/s-ask/share');
  });

  it('is dragged wider by its left edge, and the Help center over it opens at the same width', async () => {
    await mount({ askSession: 's-ask' });
    expect(panel()!.style.width).toBe('380px');
    const handle = container.querySelector<HTMLElement>('[aria-label="Resize Orbit Assistant"]')!;
    const pointer = (type: string, x: number) => act(async () => {
      handle.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true, clientX: x }));
    });
    await pointer('pointerdown', 600);
    await pointer('pointermove', 500);
    await pointer('pointerup', 500);
    expect(panel()!.style.width).toBe('480px');

    await click(panel()!.querySelector<HTMLElement>('.help-ask-answer-body .help-ask-cite')!);
    expect(drawer()!.style.width).toBe('480px');
    const help = container.querySelector<HTMLElement>('[aria-label="Resize Help center"]')!;
    await act(async () => {
      help.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
    });
    await click(button('Back to Orbit Assistant')!);
    expect(panel()!.style.width).toBe('440px');
  });

  it('says what it does, asks with "Ask the assistant", reads only and asks before changing, with no foot under the composer', async () => {
    await mount();
    expect(panel()!.querySelector('.help-ask-hero h3')!.textContent).toBe('Hi Mia. What can I help with?');
    expect(panel()!.querySelector('.help-ask-hero p')!.textContent).toBe(
      "I can set things up with you, or work out what went wrong. I read your account's status and the help center; I change nothing unless you approve.",
    );
    const composer = panel()!.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(composer.getAttribute('placeholder')).toBe('Ask the assistant');
    expect(panel()!.querySelector('.help-ask-readonly')!.textContent).toBe('Reads only · asks before changing');
    expect(chip()).toContain('Settings → Machines');
    expect(panel()!.querySelector('footer')).toBeNull();
  });

  it('asks on the Ask doors, unchanged, and shows the conversation it started', async () => {
    conversation = { ...ANSWERED, status: 'working', messages: [said('user', 'Why is build-box offline?')] };
    await mount();
    const composer = panel()!.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(composer, 'Why is build-box offline?');
      composer.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button('Send')!);
    expect(requests).toContain('POST /api/help/ask');
    expect(panel()!.querySelector('[data-help-ask-session]')?.getAttribute('data-help-ask-session')).toBe('s-ask');
    expect(panel()!.querySelector('.help-ask-question')!.textContent).toBe('Why is build-box offline?');
    // ＋ in the header is the way to a new one: the conversation has no back button of its own.
    expect(button('New question')).toBeUndefined();
    expect(panel()!.querySelector('.help-ask-readonly')!.textContent).toBe('Reads only · asks before changing');
  });

  it('starts from a question handed over, and holds an article handed over as its chip', async () => {
    await mount({ query: 'pool account' });
    expect(panel()!.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('pool account');
    expect(panel()!.querySelector('[data-help-pane="ask"]')!.getAttribute('data-help-query')).toBe('pool account');

    await unmountNow();
    await mount({ article: 'a-machine-shows-offline' });
    expect(chip()).toContain('Article: A machine shows Offline');
  });

  it('＋ starts a new conversation, holding nothing handed over before', async () => {
    await mount({ article: 'a-machine-shows-offline' });
    expect(chip()).toContain('Article: A machine shows Offline');
    await click(button('Remove Article: A machine shows Offline')!);
    expect(chip()).toBeUndefined();

    await newConversation();
    expect(panel()!.querySelector('[data-help-pane="ask"]')!.hasAttribute('data-help-article')).toBe(false);
    expect(chip(), 'back to the page it was opened on').toContain('Settings → Machines');

    // An article handed over again shows as the chip, though a chip was removed before.
    await click(button('Remove Settings → Machines')!);
    await click(testId('hand-article'));
    expect(chip()).toContain('Article: A machine shows Offline');
  });

  it('◷ lists past conversations over the current one and continues the one picked; a hand-off closes the list', async () => {
    // The list adds the year to a date outside the current one: read it a few days after AT, in the same year.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-29T12:00:00.000Z') });
    const row = { id: 's-ask', title: 'Why is build-box offline?', origin: 'Machines', outcome: 'answered' as const, createdAt: AT, sentTo: null };
    list = { questions: [row, { ...row, id: 's-two', title: 'Merge is broken', outcome: 'with-admin' }] };
    // A row says the year once it is not this one, so "Nov 26" holds only while today is in AT's year.
    vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));
    onTestFinished(() => void vi.useRealTimers());
    await mount();
    await click(button('Past conversations')!);
    expect(button('Past conversations')!.getAttribute('aria-expanded')).toBe('true');
    expect(panel()!.querySelector('textarea'), 'the conversation stays under it').not.toBeNull();
    const rows = [...history()!.querySelectorAll<HTMLElement>('[data-help-question]')];
    expect(rows.map((r) => r.textContent)).toEqual(['Why is build-box offline?Nov 26', 'Merge is brokenWith your admin']);
    await click(rows[0]);
    expect(history()).toBeNull();
    expect(document.activeElement, 'its box has the focus, not ◷').toBe(panel()!.querySelector('textarea'));
    expect(panel()!.querySelector('[data-help-ask-session]')?.getAttribute('data-help-ask-session')).toBe('s-ask');

    await click(button('Past conversations')!);
    expect(history()!.querySelector('[aria-current]')!.getAttribute('data-help-question')).toBe('s-ask');
    await click(testId('hand-article'));
    expect(history()).toBeNull();
    expect(chip()).toContain('Article: A machine shows Offline');
  });

  it('says so when there are no past conversations', async () => {
    await mount();
    await click(button('Past conversations')!);
    expect(history()!.textContent).toBe('Past conversationsNo conversations yet.');
  });

  it('Esc closes the past conversations first, then the panel', async () => {
    await mount();
    await click(button('Past conversations')!);
    const escape = async (at: Element) => {
      await act(async () => {
        at.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      await settle();
    };
    await escape(history()!);
    expect(history()).toBeNull();
    expect(panel()).not.toBeNull();
    await escape(document.body);
    expect(panel()).toBeNull();
  });

  it('Esc closes it', async () => {
    await mount();
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await settle();
    expect(panel()).toBeNull();
  });

  it('a chat column that comes up while it is open waits under it', async () => {
    await mount();
    await click(testId('chat-up'));
    expect(panel(), 'still open').toBeTruthy();
    expect(testId('chat-up').dataset.up).toBe('true');

    await click(button('Back to Chat')!);
    expect(panel()).toBeNull();
    expect(testId('chat-up').dataset.up, 'the chat was not closed under it').toBe('true');
  });
});

describe('the panel and the Help center link both ways (board 04 ③④)', () => {
  it('an answer’s citation opens the article in the Help center', async () => {
    await mount({ askSession: 's-ask' });
    expect(panel()!.querySelector('.help-ask-sources')!.textContent).toContain('A machine shows Offline');
    await click(panel()!.querySelector<HTMLElement>('.help-ask-answer-body .help-ask-cite')!);
    expect(drawer()!.querySelector('[data-help-pane="article"]')?.getAttribute('data-help-slug')).toBe('a-machine-shows-offline');
    expect(panel()).toBeNull();

    await click(drawer()!.querySelector<HTMLElement>('[aria-label="Back to Orbit Assistant"]')!);
    expect(panel()!.querySelector('[data-help-ask-session]')?.getAttribute('data-help-ask-session')).toBe('s-ask');
  });
});
