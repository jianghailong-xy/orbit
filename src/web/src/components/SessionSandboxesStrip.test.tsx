// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SandboxView } from '@orbit/shared';
import payloads from '../test/sandboxPayloads.json';
import { SessionSandboxesStrip } from './SessionSandboxesStrip';

/**
 * The Sandboxes row of the session panel, over the answers of a real apiserver: `src/test/sandboxPayloads.json` is
 * what `GET /sandboxes`, `GET /sandboxes?runsForSessionId=`, `POST /sandboxes/:id/stop` and `DELETE /sandboxes/:id`
 * answered (apiserver managed-runners/sandbox-wire.pg.spec.ts writes it and holds it to the server's shape).
 */
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  listSandboxes: vi.fn(),
  stopSandbox: vi.fn(),
  deleteSandbox: vi.fn(),
}));
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
const { listSandboxes, stopSandbox, deleteSandbox } = await import('../api');

const captured = payloads as unknown as {
  sessions: Record<string, string>;
  accountList: SandboxView[];
  list: SandboxView[];
  idleList: SandboxView[];
  stopReply: SandboxView;
  listAfterStop: SandboxView[];
  deleteReply: SandboxView;
  listAfterDelete: SandboxView[];
};
// The open session (a sandbox running and one stopped), another session (one running) and one with none.
const [sessionId, otherSessionId, idleSessionId] = Object.keys(captured.sessions);
const byImageDisk = (rows: SandboxView[], diskGiB: number) => rows.find((row) => row.diskGiB === diskGiB)!;
const running = byImageDisk(captured.list, 10);
const terminal = byImageDisk(captured.accountList, 5);
const others = byImageDisk(captured.accountList, 15);
const stopped = byImageDisk(captured.list, 20);

let container: HTMLDivElement;
let root: Root;

const settle = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
const mount = async (openId: string = sessionId) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <SessionSandboxesStrip sessionId={openId} />
      </QueryClientProvider>,
    );
  });
  await settle();
};
const open = async () => {
  await act(async () => container.querySelector<HTMLElement>('.bg-tray-row')!.click());
};
const rows = () => [...container.querySelectorAll<HTMLElement>('.sandbox-row')];
const confirmWith = async (trigger: HTMLElement, label: string) => {
  await act(async () => trigger.click());
  const popup = document.body.querySelector<HTMLElement>('.orbit-popconfirm')!;
  await act(async () => [...popup.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!.click());
  await settle();
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ['Date'] });
  // The capture's own clock: the list's times are read against it, not today's.
  vi.setSystemTime(new Date(Date.parse(running.createdAt) + 60_000));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.mocked(listSandboxes).mockReset().mockResolvedValue(captured.list);
  vi.mocked(stopSandbox).mockReset().mockResolvedValue(captured.stopReply);
  vi.mocked(deleteSandbox).mockReset().mockResolvedValue(captured.deleteReply);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('the Sandboxes row', () => {
  it('lists the session\'s sandboxes, running first, each with its image, digest, disk, state and time', async () => {
    await mount();
    expect(listSandboxes).toHaveBeenCalledWith(sessionId);
    expect(container.querySelector('.bg-tray-count')?.textContent).toBe('2 · 1 running');
    await open();
    const shown = rows();
    expect(shown.map((row) => row.dataset.sandboxState)).toEqual(['RUNNING', 'STOPPED']);
    const [first, last] = shown;
    expect(first.textContent).toContain(running.imageRef);
    expect(first.textContent).toContain(`@${running.imageDigest!.replace('sha256:', '').slice(0, 12)}`);
    expect(first.textContent).toContain('1.2 GB of 10 GB');
    expect(first.textContent).toMatch(/Running/);
    expect(first.textContent).toMatch(/\d+h \d+m left|\d+m left/);
    expect(last.textContent).toContain('Stopped: idle for 15 minutes');
    expect(last.textContent).toContain('4 GB of 20 GB');
    expect(last.textContent).toMatch(/Deleted on [A-Z][a-z]{2} \d+, \d{4}/);
  });

  it('a wake the cluster had no room for reads as stopped, with the sandbox\'s own size and no cluster figure', async () => {
    // The captured stopped sandbox, as the apiserver answers it after the namespace's quota refused its wake
    // (sandbox-lifecycle.ts `noCapacity`): STOPPED, stop reason NO_CAPACITY, its failure the refusal's words.
    const refused: SandboxView = {
      ...stopped,
      stopReason: 'NO_CAPACITY',
      failure: 'SANDBOX_NO_CAPACITY: Orbit Cloud has no room for this sandbox right now. Nothing was stopped to make room.',
    };
    vi.mocked(listSandboxes).mockResolvedValue([refused]);
    await mount();
    await open();
    const [row] = rows();
    expect(row.textContent).toContain('Stopped: no room to wake it right now');
    expect(row.textContent).toContain('4 GB of 20 GB');
    expect(row.textContent).not.toMatch(/quota|budget|pool|remaining|available|cluster/i);
  });

  it('renders only this session\'s rows when the answer holds another session\'s and the owner terminal\'s too', async () => {
    // The whole account's list, as an apiserver that does not narrow it answers.
    expect(captured.accountList.map((row) => row.runsForSessionId).sort()).toEqual([null, otherSessionId, sessionId, sessionId].sort());
    expect([others.runsForSessionId, terminal.runsForSessionId]).toEqual([otherSessionId, null]);
    vi.mocked(listSandboxes).mockResolvedValue(captured.accountList);
    await mount();
    expect(container.querySelector('.bg-tray-count')?.textContent).toBe('2 · 1 running');
    await open();
    expect(rows().map((row) => row.querySelector('.sandbox-facts')!.textContent!.split(' · ')[0])).toEqual(['1.2 GB of 10 GB', '4 GB of 20 GB']);
    expect(container.textContent).not.toMatch(/runs for|another session/);
  });

  it.each([
    ['the narrowed answer, which is empty', 'idleList'],
    ['the whole account\'s answer', 'accountList'],
  ] as const)('draws no Sandboxes section for a session with none: %s', async (_name, key) => {
    vi.mocked(listSandboxes).mockResolvedValue(captured[key]);
    await mount(idleSessionId);
    expect(listSandboxes).toHaveBeenCalledWith(idleSessionId);
    expect(container.innerHTML).toBe('');
  });

  it('offers Stop only on a running sandbox, and Delete on each', async () => {
    await mount();
    await open();
    expect(rows().map((row) => [...row.querySelectorAll('button')].map((b) => b.textContent))).toEqual([
      ['Stop', 'Delete'],
      ['Delete'],
    ]);
  });

  it('Stop asks first, calls the stop route and shows the stopped sandbox with its disk kept and a purge date', async () => {
    await mount();
    await open();
    vi.mocked(listSandboxes).mockResolvedValue(captured.listAfterStop);
    await confirmWith(rows().find((row) => row.textContent?.includes('of 10 GB'))!.querySelector<HTMLElement>('button')!, 'Stop');
    expect(stopSandbox).toHaveBeenCalledWith(running.id);
    expect(deleteSandbox).not.toHaveBeenCalled();
    await open();
    await open();
    const after = rows().find((row) => row.textContent?.includes('of 10 GB'))!;
    expect(after.dataset.sandboxState).toBe('STOPPED');
    expect(after.textContent).toContain('Stopped: stopped by you');
    expect(after.textContent).toContain('1.2 GB of 10 GB');
    expect(after.textContent).toMatch(/Deleted on/);
    expect([...after.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Delete']);
  });

  it('Delete names what is deleted, calls the delete route, and the sandbox leaves the list', async () => {
    await mount();
    await open();
    const row = rows().find((r) => r.dataset.sandboxState === 'STOPPED')!;
    vi.mocked(listSandboxes).mockResolvedValue(captured.listAfterDelete);
    await act(async () => [...row.querySelectorAll('button')].find((b) => b.textContent === 'Delete')!.click());
    const popup = document.body.querySelector<HTMLElement>('.orbit-popconfirm')!;
    expect(popup.querySelector('.orbit-popconfirm-title')?.textContent).toBe(`Delete this sandbox (${stopped.imageRef})?`);
    expect(popup.textContent).toContain('4 GB of 20 GB');
    expect(popup.textContent).toContain('cannot be undone');
    expect(deleteSandbox).not.toHaveBeenCalled();
    await act(async () => [...popup.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Delete')!.click());
    await settle();
    expect(deleteSandbox).toHaveBeenCalledWith(stopped.id);
    // The one the owner stopped before it is the one left; the deleted one is gone.
    expect(rows().map((r) => r.dataset.sandboxState)).toEqual(['STOPPED']);
    expect(rows().some((r) => r.textContent?.includes('of 20 GB'))).toBe(false);
  });
});
