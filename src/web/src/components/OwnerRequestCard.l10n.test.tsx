// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { createTranslator, t as en } from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider, UI_LANGUAGE_STORAGE_KEY } from '../lib/locale';
import { askedText, expiryText, resetSnoozesForTest, resolutionTurnLabel, type OwnerRequest } from '../lib/ownerRequests';
import { OwnerAnswerLine } from './OwnerAnswerLine';
import { OwnerRequestCard, OwnerRequestResolved } from './OwnerRequestCard';

/** The owner-request cards and the owner-answer line in Simplified Chinese: the catalog's words, a system request's title
 * derived from its kind and payload, and an agent's title and the reasons sent to the agent left as they are. */

vi.mock('../api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../api')>()), api: vi.fn() }));
const { api } = await import('../api');
const apiMock = vi.mocked(api);
const zh = createTranslator('zh-Hans', messages).t;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const RUNNER = '0196e300-0000-7000-8000-0000000000e1';
const request = (over: Partial<OwnerRequest>): OwnerRequest => ({
  id: 'req', kind: 'DECISION', state: 'PENDING', title: 'Pick a database', why: 'Because',
  blocksTaskIds: [], ifUnanswered: null, options: null, recommendedOption: null, steps: null, secretSpec: null,
  secretGrant: null, verifyHint: null, expiresAt: null, askedBySessionId: 's1', projectId: null, resolvedAt: null,
  resolvedByUserId: null, resolvedBySessionId: null, resolutionNote: null, answer: null,
  createdAt: new Date(Date.now() - 120_000).toISOString(),
  ...over,
});
const signIn = (over: Partial<OwnerRequest> = {}) => request({
  kind: 'BROWSER_SIGN_IN', title: 'Sign in to github.com', browserSite: 'github.com', browserRunnerId: RUNNER, ...over,
});

let root: Root | null = null;
let host: HTMLElement;
let writes: Array<{ path: string; body: unknown }> = [];

async function mountZh(node: ReactElement, until: string): Promise<string> {
  localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, 'zh-Hans');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => {
    root!.render(<QueryClientProvider client={client}><MemoryRouter><LocaleProvider>{node}</LocaleProvider></MemoryRouter></QueryClientProvider>);
  });
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
    expect(host.textContent).toContain(until);
  });
  return host.textContent ?? '';
}
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!;

beforeEach(() => {
  writes = [];
  localStorage.clear();
  resetSnoozesForTest();
  apiMock.mockReset();
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    if (init?.method === 'POST') { writes.push({ path, body: init.body }); return signIn({ state: 'DECLINED' }) as never; }
    if (path === '/runners') return [{ id: RUNNER, name: 'hpc', online: true }] as never;
    if (path.startsWith('/owner-requests?')) return { requests: [] } as never;
    if (path === '/account-secrets') return { secrets: [] } as never;
    throw new Error(`unexpected ${path}`);
  });
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  localStorage.clear();
});

describe('owner request cards in Chinese', () => {
  it('derives a system request’s title and sends its decline reason in English', async () => {
    const text = await mountZh(<OwnerRequestCard request={signIn()} />, zh('sessions.ownerRequestImSignedIn'));
    expect(host.querySelector('.owner-request-title')!.textContent).toBe('登录 github.com');
    expect(text).toContain(zh('sessions.ownerRequestWaitingOnYou'));
    expect(text).not.toContain('Sign in to');
    await act(async () => { button(zh('sessions.ownerRequestNotNow')).click(); });
    expect(writes.map(({ body }) => body)).toEqual([{ reason: 'Not now' }]);
  });

  it('derives it on the ended line too', async () => {
    const text = await mountZh(<OwnerRequestResolved request={request({
      kind: 'GIT_IDENTITY', state: 'DONE', title: 'Git on hpc needs a name and email for orbit',
      payload: { runnerName: 'hpc', root: '/src/orbit' }, resolvedByUserId: 'u', resolvedAt: new Date().toISOString(),
    })} />, zh('sessions.ownerRequestByYou'));
    expect(text).toContain('hpc 上的 Git 需要为 orbit 设置姓名和邮箱');
    expect(text).toContain(zh('sessions.ownerRequestSaved'));
  });

  it('keeps an agent’s own title, with the card’s words around it', async () => {
    const text = await mountZh(<OwnerRequestCard request={request({})} />, zh('sessions.ownerRequestSendAnswer'));
    expect(text).toContain('Pick a database');
    expect(text).toContain(zh('sessions.ownerRequestRemindLater'));
  });

  it('says where a key goes', async () => {
    const text = await mountZh(<OwnerRequestCard request={request({
      kind: 'SECRET', title: 'Stripe key', secretSpec: { name: 'Stripe', runnerId: RUNNER, envVar: 'STRIPE_API_KEY' },
    })} />, '运行器 hpc');
    expect(text).toContain('环境变量 STRIPE_API_KEY');
    expect(text).toContain(zh('sessions.ownerRequestSecretNotice', { runner: 'hpc' }));
  });
});

describe('the owner’s answer line in Chinese', () => {
  it('draws the catalog’s words', async () => {
    const text = await mountZh(<OwnerAnswerLine text="told" undelivered card={{
      itemId: 'i', kind: 'DONE_REQUEST', sessionId: 's', deliveredAt: '2026-10-09T00:29:37.104Z',
    }} />, zh('sessions.ownerAnswerTold'));
    expect(text).toContain('已发送给协调者 · ');
    expect(text).toContain(zh('sessions.ownerAnswerUndelivered'));
  });
});

describe('the words the lib builds', () => {
  const now = Date.parse('2026-11-24T09:00:00.000Z');
  const asked = { createdAt: '2026-11-24T05:40:00.000Z', expiresAt: '2026-11-26T13:00:00.000Z' };
  it('says spans in each language', () => {
    expect(askedText(asked, now, en)).toBe('Asked 3h 20m ago');
    expect(expiryText(asked, now, en)).toBe('expires in 2d 4h');
    expect(askedText({ createdAt: '2026-11-24T08:58:00.000Z' }, now, zh)).toBe('2 分钟前提出');
  });
  it('names the turn an ended request starts, matching the server’s English mark', () => {
    const turn = 'Orbit owner request r1 (DECISION) ended DONE: x. This turn was queued by Orbit when the request ended, not typed by a person.';
    expect(resolutionTurnLabel(turn)).toBe('Owner action resolved · turn started automatically');
    expect(resolutionTurnLabel(turn, zh)).toBe(zh('sessions.ownerRequestTurnDone'));
  });
});
