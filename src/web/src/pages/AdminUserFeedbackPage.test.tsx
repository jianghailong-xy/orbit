// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccounts } from '../lib/accounts';
import { readKeyFixHandoff } from '../lib/keyFixPrompt';
import type { UserFeedbackDetail, UserFeedbackRow, UserFeedbackSession } from '@orbit/shared';

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()), api: vi.fn(), fetchUserFeedbackImageUrl: vi.fn(async () => 'blob:shot'),
  copyUserFeedbackImage: vi.fn(async (_report: string, id: string, name: string) => {
    if (id === 'i2') throw new Error('gone');
    return { id: `copy-${id}`, mime: 'image/png', name: `${name}.png` };
  }),
}));
const { api, fetchUserFeedbackImageUrl } = await import('../api');
const apiMock = vi.mocked(api);
const { AdminUserFeedbackPage } = await import('./AdminUserFeedbackPage');

/** Admin → User feedback (docs/mocks/user-feedback-columns). */

const ROW: UserFeedbackRow = {
  id: 'f1', feedback: 'bug', title: 'Pasting an image does nothing', status: 'new', sender: { name: 'Mia Chen', email: 'mia@example.com' },
  page: 'Sessions', images: 2, sentAt: '2026-12-28T10:00:00.000Z', newReply: false, task: null, sessions: [],
};
let detail: UserFeedbackDetail;
let listed: UserFeedbackRow[];
let calls: Array<{ path: string; method?: string; body?: unknown }>;
let container: HTMLDivElement;
let root: Root;

const NARROW = 1024;
const WIDE = 1440;

beforeEach(() => {
  window.innerWidth = NARROW;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  calls = [];
  listed = [ROW, { ...ROW, id: 'f3', title: 'Dark mode for charts', feedback: 'request', status: 'resolved' }];
  detail = {
    ...ROW, report: '**What happened**\nNothing was pasted.', description: '`Mia Chen` sent this report.', attachmentIds: ['i1', 'i2'], client: 'web/0.2.5',
    updates: [{ id: 'u1', note: 'Found the cause.', status: null, sender: false, by: 'Alex Li', agent: true, mine: true, session: { id: 's9', title: 'Image fix' }, at: '2026-12-29T09:00:00.000Z', read: true }],
  };
  apiMock.mockImplementation((async (path: string, opts?: { method?: string; body?: unknown }) => {
    calls.push({ path, method: opts?.method, body: opts?.body });
    if (path === '/admin/user-feedback/f1') {
      return detail;
    }
    if (path === '/admin/user-feedback/f4') return { ...detail, ...listed[2], updates: [] };
    if (path === '/admin/user-feedback/f3') return { ...detail, ...listed[1], updates: [] };
    if (path === '/admin/user-feedback/f1/updates') {
      const { status = null, note = null } = opts!.body as { status?: 'planned'; note?: string };
      detail = { ...detail, status: status ?? detail.status, updates: [...detail.updates, { id: 'u2', note, status, sender: false, by: 'Alex Li', agent: false, mine: true, session: null, at: '2026-12-29T10:00:00.000Z', read: false }] };
      return detail;
    }
    if (path === '/admin/user-feedback/f1/updates/u1') {
      detail = { ...detail, updates: detail.updates.filter((update) => update.id !== 'u1') };
      return detail;
    }
    if (path.endsWith('/read')) {
      detail = { ...detail, updates: detail.updates.map((update) => (update.sender ? { ...update, read: true } : update)) };
      listed = listed.map((row) => ({ ...row, newReply: false }));
      return undefined;
    }
    if (path === '/workspaces') return [];
    const query = new URLSearchParams(path.split('?')[1]);
    const status = query.get('status') as UserFeedbackRow['status'];
    const rows = query.get('after') ? [{ ...ROW, id: 'f2', title: 'An older one' }] : listed.filter((row) => row.status === status);
    return { waiting: 2, rows, counts: { new: 2, planned: 1, resolved: 0, declined: 0 }, next: status === 'new' && !query.get('after') ? 'f1' : null };
  }) as typeof api);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  apiMock.mockReset();
});

function Where() {
  const { pathname, search } = useLocation();
  return <i data-where={pathname + search} />;
}
const where = () => container.querySelector('[data-where]')?.getAttribute('data-where');
async function settle() {
  for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}
async function open(at: string) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/" element={<p data-page="home" />} />
          <Route path="/admin/user-feedback/:id?" element={<><Where /><AdminUserFeedbackPage /></>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ));
  await settle();
}
async function press(element: Element | null | undefined) {
  await act(async () => (element as HTMLElement).click());
  await settle();
}
async function type(words: string) {
  const note = container.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note, words);
    note.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const button = (name: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === name);

describe('Admin → User feedback', () => {
  const shown = () => [...container.querySelectorAll('.user-feedback-rows > *')].map((el) => (el.matches('.user-feedback-row') ? el.getAttribute('href') : el.textContent));

  it('groups the reports by status, leaves out a status with none, and says who sent what from where', async () => {
    await open('/admin/user-feedback');
    expect(shown()).toEqual(['New', '/admin/user-feedback/f1', 'Show more', 'Resolved', '/admin/user-feedback/f3']);
    const row = container.querySelector('.user-feedback-row')!;
    for (const words of ['Bug', 'Pasting an image does nothing', 'Mia Chen', 'Sessions', '2 screenshots']) expect(row.textContent).toContain(words);
  });

  it('reads a status past its first page, and says when there are no reports', async () => {
    await open('/admin/user-feedback');
    await press(container.querySelector('.user-feedback-more'));
    expect(shown()).toEqual(['New', '/admin/user-feedback/f1', '/admin/user-feedback/f2', 'Resolved', '/admin/user-feedback/f3']);
    await act(async () => root.unmount());
    container.remove();
    listed = [];
    window.innerWidth = WIDE;
    await open('/admin/user-feedback');
    expect(shown()).toEqual(['Nothing here.']);
    expect(where()).toBe('/admin/user-feedback');
    expect(container.querySelector('textarea')).toBeNull();
  });

  it('shows the report with its screenshots and who sent it', async () => {
    await open('/admin/user-feedback/f1');
    for (const words of ['Nothing was pasted.', 'mia@example.com', 'web/0.2.5', 'Sessions']) expect(container.textContent).toContain(words);
    expect(vi.mocked(fetchUserFeedbackImageUrl).mock.calls).toEqual(expect.arrayContaining([['f1', 'i1'], ['f1', 'i2']]));
  });

  it('lists what the sender was told, and adds an update', async () => {
    await open('/admin/user-feedback/f1');
    for (const words of ['Found the cause.', 'Discussion1', 'Your agent', 'Image fix', 'Mia Chen has read up to here']) expect(container.textContent).toContain(words);
    expect(button('Reply')!.disabled).toBe(true);
    await type('In the next update.');
    await press(button('Reply'));
    expect(calls.find((call) => call.method === 'POST')).toEqual({ path: '/admin/user-feedback/f1/updates', method: 'POST', body: { note: 'In the next update.' } });
    for (const words of ['In the next update.', 'Discussion2', 'Mia Chen has read up to here']) expect(container.textContent).toContain(words);
    expect(container.querySelector('textarea')!.value).toBe('');
    expect(button('Reply')!.disabled).toBe(true);
  });

  it('changes the status by itself, and leaves what is being written alone', async () => {
    await open('/admin/user-feedback/f1');
    await type('Half a sentence');
    await press(container.querySelector('[role="combobox"][aria-label="Status"]'));
    await press([...document.querySelectorAll('[role="option"]')].find((option) => option.textContent === 'Planned'));
    expect(calls.filter((call) => call.method === 'POST')).toEqual([{ path: '/admin/user-feedback/f1/updates', method: 'POST', body: { status: 'planned' } }]);
    expect(container.querySelector('[role="combobox"]')?.textContent).toBe('Planned');
    expect(container.textContent).toContain('YouMarked asPlanned');
    expect(container.querySelector('textarea')!.value).toBe('Half a sentence');
  });

  it('opens the first report beside the list, and keeps a draft while another one is looked at', async () => {
    window.innerWidth = WIDE;
    await open('/admin/user-feedback');
    expect(where()).toBe('/admin/user-feedback/f1');
    const current = () => container.querySelector('.user-feedback-row[aria-current]')?.getAttribute('href');
    expect(current()).toBe('/admin/user-feedback/f1');
    expect(container.querySelector('.user-feedback-back')).toBeNull();
    await type('Half a sentence');
    await press(container.querySelector('a[href="/admin/user-feedback/f3"]'));
    expect(current()).toBe('/admin/user-feedback/f3');
    expect(container.querySelector('textarea')!.value).toBe('');
    await press(container.querySelector('a[href="/admin/user-feedback/f1"]'));
    expect(container.querySelector('textarea')!.value).toBe('Half a sentence');
  });

  const key = (name: string, on: Element = document.body) => on.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));

  it('steps through the reports with Up and Down, across the groups, and stops at the ends', async () => {
    window.innerWidth = WIDE;
    Element.prototype.scrollIntoView = vi.fn();
    listed = [...listed, { ...listed[1], id: 'f4', title: 'Export to PDF', status: 'declined' }];
    await open('/admin/user-feedback/f1');
    const arrow = async (...names: string[]) => { await act(async () => names.forEach((name) => key(name))); await settle(); return where(); };
    expect(await arrow('ArrowDown')).toBe('/admin/user-feedback/f3');
    expect(document.activeElement?.getAttribute('href')).toBe('/admin/user-feedback/f3');
    expect(await arrow('ArrowUp', 'ArrowUp')).toBe('/admin/user-feedback/f1');
    // Two presses before the page has drawn are two steps.
    expect(await arrow('ArrowDown', 'ArrowDown')).toBe('/admin/user-feedback/f4');
    expect(await arrow('ArrowDown')).toBe('/admin/user-feedback/f4');
  });

  it('leaves Up and Down to the reply box and the status menu, and to a narrow window', async () => {
    window.innerWidth = WIDE;
    await open('/admin/user-feedback/f1');
    await act(async () => { key('ArrowDown', container.querySelector('textarea')!); });
    await act(async () => { key('ArrowDown', container.querySelector('[role="combobox"]')!); });
    await settle();
    expect(where()).toBe('/admin/user-feedback/f1');
    await act(async () => root.unmount());
    container.remove();
    window.innerWidth = NARROW;
    await open('/admin/user-feedback');
    await act(async () => { key('ArrowDown'); });
    await settle();
    expect(where()).toBe('/admin/user-feedback');
  });

  it('shows one of the two at a time in a narrow window', async () => {
    await open('/admin/user-feedback');
    expect(where()).toBe('/admin/user-feedback');
    await press(container.querySelector('.user-feedback-row'));
    expect(container.querySelector('.user-feedback-list')).toBeNull();
    await press(container.querySelector('.user-feedback-back'));
    expect(where()).toBe('/admin/user-feedback');
    expect(container.querySelector('.user-feedback-list')).not.toBeNull();
  });

  it('takes an update back once that is confirmed', async () => {
    await open('/admin/user-feedback/f1');
    await press(container.querySelector('[aria-label="Delete this message"]')!);
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    await press([...document.querySelectorAll('button')].find((b) => b.textContent === 'Delete')!);
    expect(calls.find((call) => call.method === 'DELETE')?.path).toBe('/admin/user-feedback/f1/updates/u1');
    expect(container.textContent).not.toContain('Found the cause.');
  });

  it('shows the sender’s reply apart and as new, reads it once for every administrator, and offers no way to delete it', async () => {
    listed = [{ ...ROW, newReply: true }, listed[1]];
    const reply = { status: null, by: 'Mia Chen', agent: false, mine: false, session: null, at: '2026-12-29T11:00:00.000Z', read: false };
    detail = { ...detail, newReply: true, updates: [...detail.updates, { ...reply, id: 'r1', note: 'Still fails.', sender: true }, { ...reply, id: 'u3', note: 'Try now.', sender: false, by: 'Bo Sun' }] };
    window.innerWidth = WIDE;
    await open('/admin/user-feedback/f3');
    expect(container.querySelector('.user-feedback-row')?.textContent).toContain('New reply · Mia Chen');
    await press(container.querySelector('.user-feedback-row'));
    const said = container.querySelector('.feedback-said[data-sender]')!;
    expect(said.textContent).toMatch(/^MMia ChenSender.*NewStill fails\.$/);
    expect(said.querySelector('button')).toBeNull();
    expect(calls.filter((call) => call.method).map((call) => call.path)).toEqual(['/admin/user-feedback/f1/updates/r1/read']);
    expect(container.querySelector('.user-feedback-row')?.textContent).not.toContain('New reply');
    // What was read before the reply needs no word: the sender answered it.
    expect([...container.querySelectorAll('.user-feedback-seen')].map((el) => el.textContent)).toEqual(['Mia Chen hasn’t read it yet']);
  });

  it('opens New Session with the report and the screenshots that are still there, and starts nothing', async () => {
    await open('/admin/user-feedback/f1');
    await press(button('New session'));
    const handed = readKeyFixHandoff()!;
    expect(handed.text).toBe('Find out what causes this bug and fix it.');
    expect(handed.feedback).toEqual({ id: 'f1', title: 'Pasting an image does nothing', kind: 'bug', sender: 'Mia Chen', images: [{ id: 'copy-i1', mime: 'image/png', name: 'screenshot-1.png' }] });
    expect(container.querySelector('[data-page="home"]')).not.toBeNull();
    expect(calls.filter((call) => call.method && call.method !== 'GET')).toEqual([]);
  });

  it('lists the sessions started from it with where each stands, and links only the reader’s own', async () => {
    const at = '2026-12-29T10:00:00.000Z';
    const facts = { phase: 'IDLE', released: false, lastTurnOutcome: 'SUCCEEDED', waitingOn: null, holdReason: null, endReason: null, workFinished: false, failureReason: null } as unknown as UserFeedbackSession['facts'];
    const session = { title: null, workspace: 'orbit', startedBy: 'Alex Li', mine: true, startedAt: at, facts, merged: false, completed: false };
    detail = { ...detail, sessions: [
      { ...session, id: 's1', title: 'Fix pasting', facts: { ...facts!, phase: 'RUNNING' } },
      { ...session, id: 's2', title: 'Which images', facts: { ...facts!, waitingOn: 'PERSON' } },
      { ...session, id: 's3', title: 'First try', merged: true, completed: true },
      { ...session, id: 's4', workspace: null, startedBy: 'Bo Sun', mine: false, facts: { ...facts!, waitingOn: 'PERSON' }, completed: true },
    ] };
    await open('/admin/user-feedback/f1');
    const rows = [...container.querySelectorAll('.user-feedback-work')];
    expect(rows.map((row) => [row.querySelector('.user-feedback-work-title')?.textContent, row.querySelector('.user-feedback-standing')?.textContent, row.tagName])).toEqual([
      ['Fix pasting', 'Running', 'A'], ['Which images', 'Needs you', 'A'], ['First try', 'Merged', 'A'], ['Started by Bo Sun', 'Completed', 'DIV'],
    ]);
    expect(rows[0].getAttribute('href')).toMatch(/^\/sessions\//);
    expect(rows[0].textContent).toContain('You · orbit · ');
  });

  it('says so when no session was started, and offers no task', async () => {
    await open('/admin/user-feedback/f1');
    expect(container.textContent).toContain('None yet. A session you start here is linked to this report.');
    expect(container.textContent).not.toContain('Create task');
  });

  it('links to a task and a session in whichever of the administrator’s accounts has them', async () => {
    const own = { id: 'a-own', kind: 'PERSONAL', name: 'Alex Li', slug: 'a-own', role: 'OWNER', memberCount: 1, waitingCount: 0 } as const;
    setAccounts([own, { ...own, id: 'a-team', kind: 'TEAM', name: 'Acme', slug: 'acme' }]);
    try {
      detail = {
        ...detail,
        task: { id: 't1', title: 'Bug: Pasting', status: 'OPEN', ownerName: 'Alex Li', mine: true },
        sessions: [{ id: 's1', title: 'Fix pasting', workspace: 'orbit', startedBy: 'Alex Li', mine: true, startedAt: '2026-12-29T10:00:00.000Z', facts: null, merged: false, completed: false }],
      };
      await open('/admin/user-feedback/f1');
      // The third is the session an update was written from.
      expect(container.querySelectorAll('a[data-written-link]')).toHaveLength(3);
    } finally {
      setAccounts(null);
    }
  });
});
