// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WikiSpaceRow } from '../lib/wiki';
import { wikiTrashHolds } from '../lib/wikiReviewMode';
import { WikiTrashLink } from './WikiTrashDialog';

/**
 * Wiki Trash (docs/mocks/wiki-trash/02-trash-entry): it has no row in the sidebar and opens from Wiki settings' line,
 * where a wiki is restored or deleted permanently.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
  fetchAvatarDataUrl: vi.fn(),
  getSession: vi.fn(),
}));
vi.mock('../lib/theme', () => ({ useThemeMode: () => ({ mode: 'system', setMode: () => {} }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../lib/toast', () => ({ useToast: () => toast }));
const { api } = await import('../api');

const space = (slug: string, over: Partial<WikiSpaceRow> = {}): WikiSpaceRow =>
  ({
    id: `id-${slug}`,
    slug,
    title: slug,
    repoUrlNorm: `github.com/jianghailong-xy/${slug}`,
    pendingOps: 0,
    planWaiting: 0,
    workspaceIds: [],
    docs: null,
    ...over,
  }) as WikiSpaceRow;

const PREVIEW = space('orbit-vllm-preview', { title: 'orbit · vLLM preview', repoUrlNorm: null });
const TAKEN = 'A newer wiki for github.com/jianghailong-xy/orbit is in your wikis now. Move it to Trash first, then restore this one.';

let wikis: WikiSpaceRow[] = [];
let trashed: WikiSpaceRow[] = [];
let deletes: string[] = [];
let restores: string[] = [];
let restoreTaken = false;
let container: HTMLDivElement | null = null;
let root: Root | null = null;
let location = '';

function RouterProbe() {
  location = useLocation().pathname;
  return null;
}

function serve() {
  vi.mocked(api).mockImplementation((async (path: string, options?: { method?: string }) => {
    if (options?.method === 'DELETE') {
      deletes.push(path);
      if (path.endsWith('/purge')) {
        trashed = trashed.filter((one) => path !== `/wiki/spaces/${one.id}/purge`);
        return { spaceId: path };
      }
      trashed = [...wikis.filter((one) => path === `/wiki/spaces/${one.id}`), ...trashed];
      wikis = wikis.filter((one) => path !== `/wiki/spaces/${one.id}`);
      return { spaceId: path };
    }
    if (options?.method === 'POST' && path.endsWith('/restore')) {
      restores.push(path);
      if (restoreTaken) throw new Error(TAKEN);
      const back = trashed.filter((one) => path === `/wiki/spaces/${one.id}/restore`);
      trashed = trashed.filter((one) => !back.includes(one));
      wikis = [...wikis, ...back];
      return back[0];
    }
    if (path === '/wiki/spaces') return wikis;
    if (path === '/wiki/trash') {
      return {
        spaces: trashed.map((one) => ({
          id: one.id,
          slug: one.slug,
          title: one.title,
          repoUrlNorm: one.repoUrlNorm,
          deletedAt: '2026-11-07T12:00:00.000Z',
          purgeAt: '2027-11-07T12:00:00.000Z',
          entries: one.id.includes('preview') ? 11138 : 1,
        })),
      };
    }
    if (path === '/runners' || path === '/workspaces' || path === '/projects/sidebar' || path === '/sessions/counts') return [];
    if (path === '/users/me') return { id: 'me', name: 'Me', email: 'me@example.com', role: 'USER' };
    throw new Error(`unstubbed ${path}`);
  }) as never);
}

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function visit(path: string): Promise<void> {
  serve();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  const next = createRoot(container);
  root = next;
  await act(async () => {
    next.render(
      <MemoryRouter initialEntries={[path]}>
        <QueryClientProvider client={client}>
          <WikiTrashLink sentence={wikiTrashHolds} />
          <RouterProbe />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}

const text = (el: Element | null | undefined) => el?.textContent?.trim() ?? null;
const dialog = () => document.body.querySelector<HTMLElement>('[role="alertdialog"]');
const titleOf = (el: Element) => text(document.getElementById(el.getAttribute('aria-labelledby') ?? ''));
const trashLink = () => container!.querySelector<HTMLElement>('.wk-trash-open');
const trashDialog = () => document.body.querySelector<HTMLElement>('.wk-trash-dialog');
const trashRows = () => [...trashDialog()!.querySelectorAll<HTMLElement>('.wk-trash-row')];
const trashRowNamed = (name: string) => trashRows().find((one) => text(one.querySelector('.wk-trash-name')) === name)!;
const button = (label: string, within: ParentNode) =>
  [...within.querySelectorAll<HTMLElement>('button')].find((one) => text(one) === label)!;

async function click(element: HTMLElement): Promise<void> {
  await act(async () => element.click());
  await settle();
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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
  wikis = [space('orbit', { docs: { written: 30, total: 35 } }), PREVIEW];
  trashed = [];
  deletes = [];
  restores = [];
  restoreTaken = false;
  toast.success.mockClear();
});

afterEach(async () => {
  if (root) {
    const mounted = root;
    await act(async () => mounted.unmount());
  }
  container?.remove();
  container = null;
  root = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.mocked(api).mockReset();
});

describe('Trash', () => {
  beforeEach(() => {
    trashed = [PREVIEW];
    wikis = [space('orbit', { docs: { written: 30, total: 35 } })];
  });

  it('opens from Wiki settings’ line without leaving the page', async () => {
    await visit('/tasks');
    await click(trashLink()!);
    expect(location).toBe('/tasks');
    expect(text(trashDialog()!.querySelector('.wk-trash-lead'))).toBe(
      'A wiki stays here for 365 days after it was moved, then it is deleted for good.',
    );
    expect(trashRows().map((one) => [text(one.querySelector('.wk-trash-name')), text(one.querySelector('.wk-trash-line'))])).toEqual([
      ['orbit · vLLM preview', 'Moved to Trash Nov 7, 2026 · 11,138 entries · deleted for good Nov 7, 2027'],
    ]);
  });

  it('restores a wiki: it leaves Trash', async () => {
    await visit('/tasks');
    await click(trashLink()!);
    await click(button('Restore', trashRowNamed('orbit · vLLM preview')));
    expect(restores).toEqual(['/wiki/spaces/id-orbit-vllm-preview/restore']);
    expect(toast.success).toHaveBeenCalledWith('Restored wiki “orbit · vLLM preview”');
    expect(text(trashDialog()!.querySelector('.wk-trash-empty'))).toBe('Trash is empty.');
  });

  it('says under the row why a restore was refused, in the server’s words, and keeps the wiki in Trash', async () => {
    restoreTaken = true;
    await visit('/tasks');
    await click(trashLink()!);
    await click(button('Restore', trashRowNamed('orbit · vLLM preview')));
    expect(text(trashRowNamed('orbit · vLLM preview').querySelector('[role="alert"]'))).toBe(TAKEN);
  });

  it('asks before deleting a wiki permanently, and Cancel deletes nothing', async () => {
    await visit('/tasks');
    await click(trashLink()!);
    await click(button('Delete permanently…', trashRowNamed('orbit · vLLM preview')));
    const confirm = dialog()!;
    expect(titleOf(confirm)).toBe('Delete permanently?');
    expect(text(document.getElementById(confirm.getAttribute('aria-describedby') ?? ''))).toBe(
      'Its 11,138 entries and their history will be permanently deleted. This cannot be undone.',
    );
    await click(button('Cancel', confirm));
    expect(deletes).toEqual([]);
    expect(trashRows()).toHaveLength(1);
  });

  it('deletes a wiki permanently: it leaves Trash, and the line goes once Trash is empty', async () => {
    await visit('/tasks');
    await click(trashLink()!);
    await click(button('Delete permanently…', trashRowNamed('orbit · vLLM preview')));
    await click(button('Delete permanently', dialog()!));
    expect(deletes).toEqual(['/wiki/spaces/id-orbit-vllm-preview/purge']);
    expect(text(trashDialog()!.querySelector('.wk-trash-empty'))).toBe('Trash is empty.');
    await click(button('Close', trashDialog()!));
    expect(trashDialog()).toBeNull();
    expect(trashLink()).toBeNull();
  });
});
