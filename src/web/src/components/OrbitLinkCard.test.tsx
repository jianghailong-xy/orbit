// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LinkPreview } from '@orbit/shared';
import {
  OrbitLinkCard,
  OrbitLinkCardsProvider,
  OrbitLinkGroup,
  orbitLinkLastRun,
  orbitLinkProgressLine,
  orbitLinkRuns,
  orbitLinkStalled,
  orbitLinkTurns,
} from './OrbitLinkCard';
import { Transcript, type RunEvent } from './Transcript';
import { orbitLinkStateWord, statusLabel } from './WorkspaceView';
import { SharedSessionPage } from '../pages/SharedSessionPage';
import type { OrbitLinkKind, OrbitLinkRef } from '../lib/orbitLink';
import { decodeId } from '../lib/idCodec';
import { hoverTooltip } from '../test/tooltipHover';

// The export inlines its stylesheets through Vite's `?raw`, and a worktree cannot read one of them
// (it lives in node_modules, outside this checkout's root). What this case is about is the markup
// the export renders, not the CSS it carries, so the stylesheet is stubbed here rather than the
// export being tested through a copy of itself.
vi.mock('highlight.js/styles/github.css?raw', () => ({ default: '' }));

/**
 * The cards an Orbit link becomes in a conversation — the four contents, the two states with
 * nothing to show, and the two places that must NOT draw one.
 *
 * Which links are read, and where a card stands, is proved in lib/orbitLink.test.ts against the
 * fixture both clients share. What this file is about is what reaches the page: a card per object,
 * its words, its click, and the one request a conversation view makes for every link it is showing
 * — and the shared page and the exported file, where no card is drawn and no card data is asked
 * for at all.
 *
 * `fetch` is stubbed rather than the api module, so what the positive case asserts is the REQUEST
 * that leaves the client: one POST carrying every link of the conversation.
 */

const HOST = 'localhost:3000';
const BASE = `http://${HOST}`;
const TASK = '34TcwNgAIo6tGUiIKjqnQ';
const SESSION = '34TYUP5wb87XfuYCInJRY';
const PROJECT = '34Tcl0kralZrY8opuLJU4';
const LIST = '347en66xizlGSG9a6Nej5';
const WIKI = '34UDFnrgM4q5oGQloG3uq';
const AT = '2026-09-23T12:00:00.000Z';

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

const okJson = (body: unknown) =>
  ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
    json: async () => body,
  }) as unknown as Response;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // Node ships a shadowing `localStorage`, and `api` reads the bearer token off it before every
  // request.
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  fetchMock = vi.fn(async () => okJson({ previews: [] }));
  vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

/** A link as the plugin hands one over: the object it names, and the text it replaced. */
function link(kind: OrbitLinkKind, publicId: string, url: string): OrbitLinkRef {
  return { target: { kind, id: decodeId(publicId) as string }, source: { kind: 'url', url } };
}

const previews = {
  task: (over: Record<string, unknown> = {}): LinkPreview => ({
    kind: 'task',
    id: TASK,
    state: 'ok',
    task: {
      title: 'runner + web：配额按账户归属',
      status: 'DONE',
      running: false,
      queued: false,
      project: { id: PROJECT, title: 'Codex 多账户：一台机器上登录多个 Codex' },
      assignee: { id: 'w', name: 'orbit' },
      runs: 2,
      lastRun: { status: 'SUCCEEDED', runState: 'SUCCEEDED', numTurns: 93, endedAt: AT },
      updatedAt: AT,
      ...over,
    },
  }),
  session: (over: Record<string, unknown> = {}): LinkPreview => ({
    kind: 'session',
    id: SESSION,
    state: 'ok',
    session: {
      id: SESSION,
      title: '执行任务：web 卡片',
      status: 'AWAITING_INPUT',
      runStatus: 'AWAITING_INPUT',
      runState: 'AWAITING_INPUT',
      sessionState: 'AWAITING_INPUT',
      lifecycleState: 'OPEN',
      endReason: null,
      error: null,
      retryAt: null,
      engineTurnActive: false,
      activity: null,
      pendingApprovals: 0,
      waitingKind: null,
      runningBgCount: 0,
      runningBgJobCount: 0,
      watching: null,
      workspace: { id: 'w', name: 'orbit' },
      model: 'Opus 5.5',
      numTurns: 240,
      createdAt: AT,
      lastTurnAt: AT,
      updatedAt: AT,
      projectId: null,
      projectTitle: null,
      ...over,
    },
  }),
  project: (over: Record<string, unknown> = {}): LinkPreview => ({
    kind: 'project',
    id: PROJECT,
    state: 'ok',
    project: {
      title: 'Codex 多账户：一台机器上登录多个 Codex',
      status: 'OPEN',
      total: 8,
      buckets: {
        running: 0,
        ready: 1,
        blocked: 0,
        awaitingVerification: 0,
        done: 7,
        failed: 0,
        cancelled: 0,
      },
      coordinatorSessionId: SESSION,
      coordinator: (previews.session() as { session: unknown }).session,
      ...over,
    },
  }),
  list: (over: Record<string, unknown> = {}): LinkPreview => ({
    kind: 'list',
    id: LIST,
    state: 'ok',
    list: {
      title: 'FineWeb Parquet 文件下载（手动启动）',
      counts: {
        total: 27468,
        open: 27350,
        inProgress: 0,
        done: 117,
        failed: 1,
        cancelled: 0,
        running: 0,
        queued: 0,
        runnable: 27350,
      },
      ...over,
    },
  }),
  wiki: (over: Record<string, unknown> = {}): LinkPreview => ({
    kind: 'wiki',
    id: WIKI,
    state: 'ok',
    wiki: {
      spaceId: '34Tcl0kralZrY8opuLJU4',
      spaceSlug: 'orbit',
      kind: 'principle',
      title: 'A clock never starts agent work',
      summary:
        'Work starts from a committed fact (evidence revised, a receipt written, a turn ended); '
        + 'elapsed time may only reassign an open item to a person.',
      trust: 'owner',
      status: 'active',
      anchorState: 'verified',
      anchorCheckedRef: '4db4f9f0c1a2b3d4e5f60718293a4b5c6d7e8f90',
      anchor: { type: 'path', path: 'open-item-escalation.service.ts' },
      ...over,
    },
  }),
};

const text = (selector: string) =>
  [...container.querySelectorAll(selector)].map((node) => node.textContent ?? '');

/** One card, on its own: the four contents and the two states are each a render of this. */
async function renderCard(linkRef: OrbitLinkRef, preview?: LinkPreview, stateWord = statusLabel, compact = false) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <OrbitLinkCard link={linkRef} preview={preview} host={HOST} stateWord={stateWord} compact={compact} />
      </MemoryRouter>,
    );
  });
  return container.firstElementChild as HTMLElement;
}

describe('the cards, one per kind', () => {
  it('draws a task in two lines: its state, its title, the project it is filed under, and how its run came out', async () => {
    const card = await renderCard(link('task', TASK, `${BASE}/tasks/${TASK}`), previews.task());
    expect(card.dataset.state).toBe('ready');
    expect(card.className).toContain('is-compact');
    // The state's glyph stands where the type's name was.
    expect(text('.olc-kind')).toEqual([]);
    expect(container.querySelector('.olc-glyph')?.className).toContain('is-done');
    expect(container.querySelector('.olc-title a')?.getAttribute('href')).toBe(`/tasks/${TASK}`);
    expect(text('.olc-title')).toEqual(['runner + web：配额按账户归属']);
    expect(text('.olc-word')).toEqual(['Done']);
    // The relative time is `relTime`'s (the transcript's own), so only what precedes it is pinned
    // here; the sentences themselves are asserted whole in their own case below.
    expect(text('.olc-meta')[0]).toContain(
      'Codex 多账户：一台机器上登录多个 Codex · orbit · 2 runs · 93 turns · ',
    );
  });

  it('says a running task in the task list’s word, in the live tone, without repeating Running', async () => {
    await renderCard(
      link('task', TASK, `${BASE}/tasks/${TASK}`),
      previews.task({
        status: 'IN_PROGRESS',
        running: true,
        project: null,
        runs: 1,
        lastRun: { status: 'RUNNING', runState: 'RUNNING', numTurns: 0, endedAt: null },
      }),
    );
    expect(text('.olc-word')).toEqual(['Running']);
    expect(container.querySelector('.olc-word')?.className).toContain('is-live');
    expect(text('.olc-meta')[0]).toMatch(/^orbit · run 1 · /);
    expect(text('.olc-meta')[0]).not.toContain('last Running');

    // Active run with turns shows `run N · M turns`.
    await renderCard(
      link('task', TASK, `${BASE}/tasks/${TASK}`),
      previews.task({
        status: 'IN_PROGRESS',
        running: true,
        project: null,
        runs: 2,
        lastRun: { status: 'RUNNING', runState: 'RUNNING', numTurns: 4, endedAt: null },
      }),
    );
    expect(text('.olc-meta')[0]).toMatch(/^orbit · run 2 · 4 turns · /);
  });

  it('keeps failure reasons concise without repeating Failed, and keeps lastRun for reopened tasks', async () => {
    await renderCard(
      link('task', TASK, `${BASE}/tasks/${TASK}`),
      previews.task({
        status: 'FAILED',
        project: null,
        runs: 1,
        lastRun: { status: 'FAILED', runState: 'FAILED', numTurns: 0, error: 'merge check red', endedAt: AT },
      }),
      orbitLinkStateWord,
    );
    expect(text('.olc-meta')[0]).toMatch(/^orbit · 1 run · merge check red · /);
    expect(text('.olc-meta')[0]).not.toContain('last Failed');

    await renderCard(
      link('task', TASK, `${BASE}/tasks/${TASK}`),
      previews.task({
        status: 'FAILED',
        project: null,
        runs: 1,
        lastRun: { status: 'FAILED', runState: 'FAILED', numTurns: 0, error: null, endedAt: AT },
      }),
      orbitLinkStateWord,
    );
    expect(text('.olc-meta')[0]).toMatch(/^orbit · 1 run · /);
    expect(text('.olc-meta')[0]).not.toContain('Failed');

    // A reopened task whose current status differs from its prior run still reports how that run ended.
    await renderCard(
      link('task', TASK, `${BASE}/tasks/${TASK}`),
      previews.task({
        status: 'OPEN',
        project: null,
        runs: 1,
        lastRun: { status: 'FAILED', runState: 'FAILED', numTurns: 5, error: null, endedAt: AT },
      }),
      orbitLinkStateWord,
    );
    expect(text('.olc-meta')[0]).toContain('orbit · 1 run · last Failed, 5 turns');
  });

  it('draws a session: the page’s own word, and the Coordinator badge it coordinates with', async () => {
    await renderCard(
      link('session', SESSION, `${BASE}/sessions/${SESSION}`),
      previews.session(),
    );
    expect(text('.olc-kind')).toEqual(['Session']);
    expect(text('.olc-state')).toEqual(['Waiting for your reply']);
    expect(container.querySelector('.olc-state')?.className).toContain('is-attention');
    expect(text('.olc-line')[0]).toContain('orbit · Opus 5.5 · 240 turns');
    expect(text('.olc-badge')).toEqual([]);

    // The same session, running and coordinating a project, says so and wears the badge the list
    // rows wear.
    await renderCard(
      link('session', SESSION, `${BASE}/sessions/${SESSION}`),
      previews.session({ projectId: PROJECT, status: 'RUNNING', runState: 'RUNNING' }),
    );
    expect(text('.olc-state')).toEqual(['Running']);
    expect(text('.olc-badge')).toEqual(['Coordinator']);
  });

  it('says what a failed session’s glyph says — its error — as the native card does', async () => {
    const error = 'failed to initialize codex app-server: context deadline exceeded';
    const failed = { status: 'FAILED', runStatus: 'FAILED', runState: 'FAILED', sessionState: 'FAILED', error };
    const sessionLink = link('session', SESSION, `${BASE}/sessions/${SESSION}`);
    await renderCard(sessionLink, previews.session(failed), orbitLinkStateWord);
    expect(text('.olc-state')).toEqual([error]);
    expect(container.querySelector('.olc-state')?.className).toContain('is-failed');
    // The pill truncates where the row runs out, so the whole error is kept for the hover.
    const pill = container.querySelector('.olc-state')!;
    // jsdom lays nothing out: give the label a cut-off box so its tip opens.
    Object.defineProperty(pill, 'scrollWidth', { value: 500, configurable: true });
    Object.defineProperty(pill, 'clientWidth', { value: 200, configurable: true });
    expect(await hoverTooltip(pill)).toBe(error);

    // An armed retry says the glyph's sentence too, and a coordinator's failure reaches the project
    // card's foot in the same words.
    const retryAt = new Date(Date.now() + 30_000).toISOString();
    await renderCard(sessionLink, previews.session({ ...failed, retryAt }), orbitLinkStateWord);
    expect(text('.olc-state')).toEqual(['Retrying — the run resumes on its own']);
    await renderCard(
      link('project', PROJECT, `${BASE}/projects/${PROJECT}`),
      previews.project({ coordinator: (previews.session(failed) as { session: unknown }).session }),
      orbitLinkStateWord,
    );
    expect(text('.olc-foot-text')).toEqual([`Coordinator · ${error}`]);

    // Every other state is still the header's own word.
    await renderCard(sessionLink, previews.session(), orbitLinkStateWord);
    expect(text('.olc-state')).toEqual(['Waiting for your reply']);
  });

  it('draws a project: the meter, the progress line, the stall, and who coordinates it', async () => {
    await renderCard(link('project', PROJECT, `${BASE}/projects/${PROJECT}`), previews.project());
    expect(text('.olc-line')).toEqual([
      'Done 7 / 8 · Open 1',
      '1 task is ready, but nothing is running.',
    ]);
    expect(text('.olc-meter-seg.is-done')).toHaveLength(1);
    expect(text('.olc-meter-seg.is-ready')).toHaveLength(1);
    expect(text('.olc-meter-seg.is-failed')).toHaveLength(0);
    expect(text('.olc-foot-text')).toEqual(['Coordinator · Waiting for your reply']);
    expect(container.querySelector('.olc-foot-arrow')).toBeTruthy();

    // Ready work with something already running is not a stall, and a project with no coordinator
    // session draws no foot at all.
    await renderCard(
      link('project', PROJECT, `${BASE}/projects/${PROJECT}`),
      previews.project({
        total: 4,
        buckets: {
          running: 2,
          ready: 2,
          blocked: 0,
          awaitingVerification: 0,
          done: 0,
          failed: 0,
          cancelled: 0,
        },
        coordinatorSessionId: null,
        coordinator: null,
      }),
    );
    expect(text('.olc-line')).toEqual(['Done 0 / 4 · Open 4 · Running 2']);
    expect(text('.olc-foot-text')).toEqual([]);
  });

  // Under a "Create project" row (docs/mocks/task-create-card, A): the task card's two lines, the
  // coordinator's state where a task's is, and an empty project says so instead of counting zeros.
  it('draws a project in two lines when asked to', async () => {
    const projectLink = link('project', PROJECT, `${BASE}/projects/${PROJECT}`);
    const card = await renderCard(projectLink, previews.project(), statusLabel, true);
    expect(card.className).toContain('is-compact');
    expect(text('.olc-kind')).toEqual([]);
    expect(text('.olc-foot-text')).toEqual([]);
    expect(container.querySelector('.olc-meter')).toBeNull();
    expect(container.querySelector('.olc-title a')?.getAttribute('href')).toBe(`/projects/${PROJECT}`);
    expect(text('.olc-word')).toEqual(['Waiting for your reply']);
    expect(container.querySelector('.olc-glyph')?.className).toContain('is-attention');
    expect(text('.olc-meta')[0]).toContain('Done 7 / 8 · Open 1 · Coordinator · ');
    expect(text('.olc-meta.is-warning')).toEqual(['1 task is ready, but nothing is running.']);

    const empty = { running: 0, ready: 0, blocked: 0, awaitingVerification: 0, done: 0, failed: 0, cancelled: 0 };
    await renderCard(
      projectLink,
      previews.project({ total: 0, buckets: empty, coordinatorSessionId: null, coordinator: null }),
      statusLabel,
      true,
    );
    expect(text('.olc-meta')).toEqual(['No tasks yet']);
    expect(text('.olc-word')).toEqual([]);
  });

  it('draws a task list, counting the way the tasks page counts', async () => {
    await renderCard(link('list', LIST, `${BASE}/lists/${LIST}`), previews.list());
    expect(text('.olc-kind')).toEqual(['Task list']);
    expect(text('.olc-title')).toEqual(['FineWeb Parquet 文件下载（手动启动）']);
    expect(text('.olc-line')).toEqual(['Done 117 / 27,468 · Open 27,350 · Failed 1']);
  });

  it('draws a wiki entry: its kind beside the type, its trust, its anchor, and its page', async () => {
    await renderCard(
      { target: { kind: 'wiki', id: decodeId(WIKI) as string }, source: { kind: 'ref', ref: `orbit-wiki:${WIKI}` } },
      previews.wiki(),
    );
    // "Wiki · Principle", the way the push block's own lines open (`[Principle] …`).
    expect(text('.olc-kind')).toEqual(['Wiki · Principle']);
    // The trust badge the Wiki's own pages wear, in the same word and the same tone.
    expect(text('.olc-state, .tdp-badge')).toContain('Owner');
    expect(container.querySelector('.tdp-badge.tone-owner')).toBeTruthy();
    expect(text('.olc-title')).toEqual(['A clock never starts agent work']);
    expect(text('.olc-line-text')[0]).toContain('Work starts from a committed fact');
    // What the entry stands on: the anchor's own word, then the path itself. The mark is the glyph
    // beside the text (`WikiAnchorMark`), which is why the text is read on its own.
    expect(text('.wk-anchor')).toEqual(['4db4f9f']);
    expect(text('.olc-line-text')[1]).toBe('open-item-escalation.service.ts');
    // An entry's page takes its space as well as its id, so the href is the server's slug plus the
    // id the link named.
    expect(container.querySelector('.olc-title a')?.getAttribute('href')).toBe(`/wiki/orbit/e/${WIKI}`);
  });

  it('says an entry agents no longer get, and one with nothing to check it against', async () => {
    await renderCard(
      { target: { kind: 'wiki', id: decodeId(WIKI) as string }, source: { kind: 'ref', ref: `orbit-wiki:${WIKI}` } },
      previews.wiki({ status: 'retired', anchorState: 'changed', anchor: null }),
    );
    expect(text('.olc-line-text')).toEqual([
      'Work starts from a committed fact (evidence revised, a receipt written, a turn ended); '
        + 'elapsed time may only reassign an open item to a person.',
      'No anchor',
      'no longer sent to agents',
    ]);
    expect(text('.wk-anchor')).toEqual(['Changed']);
  });
});

describe('task cards in a row, as one list', () => {
  const OTHER = '34TqaiSUMbQfgTGgyTuNK';
  const ref = (id: string): OrbitLinkRef => ({
    target: { kind: 'task', id: decodeId(id) as string },
    source: { kind: 'ref', ref: `orbit-task:${id}` },
  });
  async function renderGroup(answer: (id: string) => LinkPreview | undefined, client = queryClient()) {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <OrbitLinkGroup
              links={[ref(TASK), ref(OTHER)]}
              previewFor={(l) => answer(l.target.id)}
              stateWord={statusLabel}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
  }

  it('offers Run on a row the server would start, Retry on a failed one, and nothing on the rest', async () => {
    await renderGroup((id) =>
      previews.task(id === decodeId(OTHER)
        ? { status: 'FAILED', runnable: true }
        : { status: 'OPEN', runnable: true, lastRun: null, runs: 0 }),
    );
    expect(text('.olc-group-row .olc-run')).toEqual(['Run', 'Retry']);

    // Not runnable, already running, done, or from a server that does not say: no button.
    for (const over of [{ status: 'OPEN', runnable: false }, { status: 'OPEN', runnable: true, running: true },
      { status: 'DONE', runnable: true }, { status: 'OPEN' }]) {
      await renderGroup(() => previews.task(over));
      expect(text('.olc-run'), JSON.stringify(over)).toEqual([]);
    }
  });

  it('a press starts the task, named by the press, and reads the cards again', async () => {
    fetchMock = vi.fn(async (url: string) => okJson(url === '/api/link-previews' ? { previews: [] } : { ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const client = queryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await renderGroup(() => previews.task({ status: 'OPEN', runnable: true }), client);
    await act(async () => (container.querySelector('.olc-group-row .olc-run') as HTMLButtonElement).click());
    await settle();
    const runs = requests().filter(([url]) => url.endsWith('/execute'));
    expect(runs.map(([url]) => url)).toEqual([`/api/tasks/${TASK}/execute`]);
    expect(runs[0][1]).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(runs[0][1].body)).triggerId).toEqual(expect.any(String));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['link-previews'] });
  });

  it('says the project once when every row shares it, and the count', async () => {
    await renderGroup((id) =>
      previews.task(id === decodeId(OTHER) ? { title: 'Second', status: 'FAILED', lastRun: null, runs: 0 } : {}),
    );
    expect(text('.olc-group-project')).toEqual(['Codex 多账户：一台机器上登录多个 Codex']);
    expect(text('.olc-group-count')).toEqual(['2 tasks']);
    expect(text('.olc-group-row .olc-title')).toEqual(['runner + web：配额按账户归属', 'Second']);
    expect(text('.olc-group-row .olc-word')).toEqual(['Done', 'Failed']);
    expect(text('.olc-group-body .olc-meta')).toEqual(['orbit · 2 runs · 93 turns', 'orbit · never run']);
    expect([...container.querySelectorAll('.olc-group-row .olc-title a')].map((a) => a.getAttribute('href'))).toEqual([
      `/tasks/${TASK}`,
      `/tasks/${OTHER}`,
    ]);
  });

  it('puts each row’s own project on it when they differ, and holds a row still being read', async () => {
    await renderGroup((id) => (id === decodeId(OTHER) ? previews.task({ project: null }) : previews.task()));
    expect(text('.olc-group-project')).toEqual([]);
    expect(text('.olc-group-body .olc-meta')[0]).toBe('Codex 多账户：一台机器上登录多个 Codex · orbit · 2 runs · 93 turns');
    expect(text('.olc-group-body .olc-meta')[1]).toBe('orbit · 2 runs · 93 turns');

    await renderGroup((id) => (id === decodeId(OTHER) ? undefined : previews.task()));
    expect(container.querySelectorAll('.olc-group-row.is-loading .olc-skeleton')).toHaveLength(1);
    expect(text('.olc-group-project')).toEqual([]);
  });

  it('is what two task references in a row become in a conversation; one alone stays a card', async () => {
    fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url !== '/api/link-previews') return okJson({});
      const { refs } = JSON.parse(String(init.body)) as { refs: Array<{ kind: string; id: string }> };
      return okJson({ previews: refs.map((r) => ({ ...previews.task(), id: r.id })) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const message = `Watching:\n\n[a](orbit-task:${TASK})\n\n[b](orbit-task:${OTHER})\n\nAnd alone:\n\n[c](orbit-task:${TASK})`;
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient()}>
          <MemoryRouter>
            <OrbitLinkCardsProvider stateWord={statusLabel} host={HOST}>
              <Transcript events={[userTurn(message)]} />
            </OrbitLinkCardsProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await settle();
    expect(container.querySelectorAll('.olc-group')).toHaveLength(1);
    expect(container.querySelectorAll('.olc-group-row')).toHaveLength(2);
    expect(container.querySelectorAll('.orbit-link-card.is-compact')).toHaveLength(1);
    expect(linkRequests()).toHaveLength(1);
  });
});

describe('the two states with nothing to show', () => {
  it('draws a link while it is still being read', async () => {
    const card = await renderCard(link('task', TASK, `${BASE}/tasks/${TASK}`));
    expect(card.dataset.state).toBe('loading');
    expect(container.querySelectorAll('.olc-skeleton span')).toHaveLength(2);
    expect(text('.olc-path')).toEqual([`${HOST}/tasks/${TASK}`]);
    expect(text('.olc-title')).toEqual([]);
  });

  it('draws a link the server will not describe, and one whose answer described nothing', async () => {
    await renderCard(link('task', TASK, `${BASE}/tasks/${TASK}`), {
      kind: 'task',
      id: TASK,
      state: 'unavailable',
    });
    expect(text('.olc-title')).toEqual(['Not available']);
    expect(text('.olc-line')).toEqual(['Deleted, or not in this account.']);
    expect(text('.olc-path')).toEqual([`${HOST}/tasks/${TASK}`]);

    // An `ok` answer missing the object it promised is drawn the same way: the server did not
    // describe it, so there is nothing to draw.
    await renderCard(link('project', PROJECT, `${BASE}/projects/${PROJECT}`), {
      kind: 'project',
      id: PROJECT,
      state: 'ok',
    });
    expect(text('.olc-title')).toEqual(['Not available']);
  });

  it('says the id the link wrote, even when the link was a reference', async () => {
    await renderCard({
      target: { kind: 'list', id: decodeId(LIST) as string },
      source: { kind: 'ref', ref: `orbit-list:${LIST}` },
    });
    expect(text('.olc-path')).toEqual([`${HOST}/lists/${LIST}`]);
  });
});

describe('every sentence a card can say', () => {
  it('is the app’s own wording, whole', () => {
    expect(orbitLinkProgressLine({ done: 7, total: 8, open: 1 })).toBe('Done 7 / 8 · Open 1');
    expect(orbitLinkProgressLine({ done: 7, total: 8, open: 1, running: 2, failed: 0 })).toBe(
      'Done 7 / 8 · Open 1 · Running 2',
    );
    expect(orbitLinkProgressLine({ done: 117, total: 27468, open: 27350, failed: 1 })).toBe(
      'Done 117 / 27,468 · Open 27,350 · Failed 1',
    );
    expect(orbitLinkStalled(1)).toBe('1 task is ready, but nothing is running.');
    expect(orbitLinkStalled(3)).toBe('3 tasks are ready, but nothing is running.');
    expect(orbitLinkRuns(0)).toBe('never run');
    expect(orbitLinkRuns(1)).toBe('1 run');
    expect(orbitLinkRuns(2)).toBe('2 runs');
    expect(orbitLinkTurns(1)).toBe('1 turn');
    expect(orbitLinkTurns(240)).toBe('240 turns');
    expect(orbitLinkLastRun('Succeeded', 93)).toBe('last Succeeded, 93 turns');
    expect(orbitLinkLastRun('Failed', 0)).toBe('last Failed');
  });
});

// MARK: - where a card is drawn, and where it is not

/** A `user` turn as ingest stores it: the person's own message, a link and all. */
function userTurn(message: string, seq = 1): RunEvent {
  return { seq, type: 'user', turnId: `turn-${seq}`, ts: AT, payload: { text: message } };
}

/** The wire answers: one preview per ref, in the order asked, as the endpoint does. */
function answers() {
  return vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url === '/api/link-previews') {
      const { refs } = JSON.parse(String(init.body)) as {
        refs: Array<{ kind: string; id: string }>;
      };
      return okJson({
        previews: refs.map((ref) =>
          ref.kind === 'task'
            ? previews.task()
            : ref.kind === 'session'
              ? previews.session()
              : ref.kind === 'project'
                ? previews.project()
                : ref.kind === 'wiki'
                  ? previews.wiki()
                  : previews.list(),
        ),
      });
    }
    return okJson({});
  });
}

const requests = () => fetchMock.mock.calls.map(([url, init]) => [String(url), init as RequestInit]);
const linkRequests = () => requests().filter(([url]) => url === '/api/link-previews');

/** Let react-query answer: it resolves on a macrotask, and cards ask for their link on mount. */
async function settle() {
  for (let tick = 0; tick < 3; tick += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
}

function queryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
}

describe('a conversation page', () => {
  const view = (events: RunEvent[], refreshKey: number, client: QueryClient) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <OrbitLinkCardsProvider stateWord={statusLabel} host={HOST} refreshKey={refreshKey}>
          <Transcript events={events} />
        </OrbitLinkCardsProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );

  it('draws a card where the link was written, reading every link of the view in one request', async () => {
    fetchMock = answers();
    vi.stubGlobal('fetch', fetchMock);
    const taskUrl = `${BASE}/tasks/${TASK}`;
    const sessionUrl = `${BASE}/sessions/${SESSION}`;
    await act(async () => {
      root.render(view([userTurn(`看看这个 ${taskUrl}`), userTurn(`还有 ${sessionUrl}`, 2)], 1, queryClient()));
    });
    await settle();

    expect(container.querySelectorAll('.orbit-link-card')).toHaveLength(2);
    expect(text('.olc-title')).toEqual([
      'runner + web：配额按账户归属',
      '执行任务：web 卡片',
    ]);
    // The URL is gone from the message: the card stands where it was written.
    expect(container.querySelector('.chat-user')?.textContent).not.toContain(taskUrl);

    // One request for both links, canonicalised — the public id above, the uuid on the wire.
    const sent = linkRequests();
    expect(sent).toHaveLength(1);
    expect(sent[0][1]).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(sent[0][1].body))).toEqual({
      refs: [
        { kind: 'task', id: decodeId(TASK) },
        { kind: 'session', id: decodeId(SESSION) },
      ],
    });
  });

  it('asks again when the conversation’s own data is re-read, and never on a timer', async () => {
    fetchMock = answers();
    vi.stubGlobal('fetch', fetchMock);
    const client = queryClient();
    const events = [userTurn(`看看这个 ${BASE}/tasks/${TASK}`)];
    await act(async () => root.render(view(events, 1, client)));
    await settle();
    expect(linkRequests()).toHaveLength(1);

    // Time passing changes nothing: the query carries no interval of its own.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 60)));
    expect(linkRequests()).toHaveLength(1);

    // The conversation re-read its data; the links are read once more, together.
    await act(async () => root.render(view(events, 2, client)));
    await settle();
    expect(linkRequests()).toHaveLength(2);
  });
});

describe('the shared page and the export', () => {
  it('draws no card and asks for no card data on a shared session', async () => {
    fetchMock = vi.fn(async (url: string) =>
      url.startsWith('/api/shared/token-1?')
        ? okJson({
            title: 'x',
            workspaceName: 'orbit',
            createdAt: AT,
            events: [userTurn(`看看这个 ${BASE}/tasks/${TASK}`)],
          })
        : okJson({ previews: [] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient()}>
          <MemoryRouter initialEntries={['/s/token-1']}>
            <Routes>
              <Route path="/s/:token" element={<SharedSessionPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await settle();

    expect(container.querySelectorAll('.orbit-link-card')).toHaveLength(0);
    // The page read the session it was pointed at, and nothing else asked anything: a visitor here
    // may not be signed in at all, so a card is not a thing this page may try to draw.
    expect(requests().map(([url]) => url)).toEqual(['/api/shared/token-1?limit=200&maxPayload=2048']);
    // The address stays in the text, but not as a link: to a signed-out reader an app page is a
    // sign-in page, so a public page draws it as its words (PublicLinkResolverCtx).
    expect(container.querySelector(`a[href="/tasks/${TASK}"]`)).toBeNull();
    expect(container.textContent).toContain(`${BASE}/tasks/${TASK}`);
  });

  it('draws no card and asks for no card data in an exported file', async () => {
    const { buildSessionHtml } = await import('../lib/sessionExport');
    const html = buildSessionHtml(
      { id: TASK, title: 'x', workspace: { name: 'orbit' } },
      [userTurn(`看看这个 ${BASE}/tasks/${TASK}`)],
      new Map(),
      '',
    );
    expect(html).not.toContain('orbit-link-card');
    expect(fetchMock).not.toHaveBeenCalled();
    // A file has no request behind it, so the link stays a link — its address still in the text
    // where the card would have stood.
    expect(html).toContain(`${BASE}/tasks/${TASK}`);
  });
});
