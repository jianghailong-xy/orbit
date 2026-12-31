// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SandboxPreviewView, SandboxView } from '@orbit/shared';
import payloads from '../test/sandboxPayloads.json';
import previewPayloads from '../test/sandboxPreviewPayloads.json';
import androidPayloads from '../test/sandboxAndroidPayloads.json';
import queuePayloads from '../test/sandboxQueuePayloads.json';
import macosPayloads from '../test/sandboxMacosPayloads.json';
import windowsPayloads from '../test/sandboxWindowsPayloads.json';
import { routeId } from '../lib/idCodec';
import { historyTime, imageName, machineLabel, purposeLine, SANDBOX_REVEAL_EVENT, sandboxPreviewsNeedFastRefresh, stateLine, timeLine } from '../lib/sandboxRows';
import { enterAccount, setAccounts } from '../lib/accounts';
import { acme, OWN } from '../test/teamAccount';
import { SessionSandboxesStrip } from './SessionSandboxesStrip';

/**
 * The Sandboxes row of the session panel, over the answers of a real apiserver: `src/test/sandboxPayloads.json` is
 * what `GET /sandboxes`, `GET /sandboxes?runsForSessionId=`, `POST /sandboxes/:id/stop` and `DELETE /sandboxes/:id`
 * answered (apiserver managed-runners/sandbox-wire.pg.spec.ts writes it and holds it to the server's shape). Three of
 * its sandboxes were created with a purpose; the stopped one has none, as a sandbox from before create asked for one.
 */
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  listSandboxes: vi.fn(),
  stopSandbox: vi.fn(),
  exposeSandbox: vi.fn(),
  unexposeSandbox: vi.fn(),
  grantPreview: vi.fn(),
  wakeSandbox: vi.fn(),
}));
vi.mock('../lib/clipboard', () => ({ copyText: vi.fn(async () => true) }));
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
const { listSandboxes, stopSandbox, exposeSandbox, unexposeSandbox, grantPreview, wakeSandbox } = await import('../api');
const { copyText } = await import('../lib/clipboard');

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
// The open session (a sandbox running, with its purpose, and one stopped, from before purposes), another session
// (one running) and one with none.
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
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  setAccounts(null);
  enterAccount(null);
  vi.useRealTimers();
});

describe('the Sandboxes row', () => {
  it('lists the session\'s sandboxes, running first, each with its disk, state and time', async () => {
    await mount();
    expect(listSandboxes).toHaveBeenCalledWith(sessionId);
    expect(container.querySelector('.bg-tray-count')?.textContent).toBe('1 running');
    await open();
    const shown = rows();
    expect(shown.map((row) => row.dataset.sandboxState)).toEqual(['RUNNING', 'STOPPED']);
    const [first, last] = shown;
    expect(first.textContent).toContain('1.2 GB of 10 GB');
    expect(first.textContent).toMatch(/Running/);
    expect(first.textContent).toMatch(/\d+h \d+m left|\d+m left/);
    expect(last.textContent).toContain('Stopped: idle for 15 minutes');
    expect(last.textContent).toContain('4 GB of 20 GB');
    expect(last.textContent).toMatch(/Disk kept until [A-Z][a-z]{2} \d+, \d{4}/);
  });

  it('opens on the sandbox a notice\'s Open in Sandboxes asked for, and marks its row for a moment', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    await mount();
    expect(rows()).toHaveLength(0);
    await act(async () => window.dispatchEvent(new CustomEvent(SANDBOX_REVEAL_EVENT, { detail: { id: stopped.id } })));
    const marked = rows().filter((row) => row.classList.contains('is-revealed'));
    expect(marked.map((row) => row.dataset.sandboxId)).toEqual([stopped.id]);
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(scrolled.mock.contexts[0]).toBe(marked[0]);
  });

  it('heads a row with the sandbox\'s purpose, and puts its system and the image\'s short name on the line under it', async () => {
    // As the server answered it: the purpose the create gave, and the default image by its full pinned reference.
    expect(running.purpose).toBe('Run the apiserver pg specs for the canary fix');
    expect(running.imageRef).toBe(`registry.invalid/orbit-sandbox@${running.imageDigest}`);
    await mount();
    await open();
    const row = rows()[0];
    const head = row.querySelector('.bg-shell-head')!;
    expect(head.querySelector('.bg-shell-cmd')!.textContent).toBe('Run the apiserver pg specs for the canary fix');
    expect(head.querySelector('.sandbox-purpose')!.getAttribute('title')).toBe(running.purpose);
    expect(head.querySelector('.sandbox-image')).toBeNull();
    expect(head.textContent).not.toContain('orbit-sandbox');
    // Under it: `Linux · orbit-sandbox`, then its CPU, memory and disk, when its run started and the time left.
    expect(head.querySelector('[data-os="linux"]')).not.toBeNull();
    expect(row.querySelector('.sandbox-facts .sandbox-image')!.textContent).toBe('orbit-sandbox');
    expect(row.querySelector('.sandbox-facts')!.textContent).toMatch(/^Linux · orbit-sandbox · 1 core · 4 GB memory · 1\.2 GB of 10 GB · started \d{1,2}:\d{2} · (\d+h )?\d+m left$/);
    // Not the registry, and not the digest.
    expect(row.textContent).not.toContain('registry.invalid');
    expect(row.textContent).not.toContain('@');
  });

  it('a sandbox with no purpose, made before create asked for one, is headed by its system and image', async () => {
    expect(stopped.purpose).toBeNull();
    expect(stopped.imageRef).toBe('postgres:17');
    await mount();
    await open();
    const row = rows()[1];
    const head = row.querySelector('.bg-shell-head')!;
    expect(head.querySelector('.bg-shell-cmd')!.textContent).toBe('Linux · postgres:17');
    expect(head.querySelector('.sandbox-purpose')).toBeNull();
    // The image is said once: the line under it is its size and how long its disk is kept alone.
    expect(row.querySelector('.sandbox-facts .sandbox-image')).toBeNull();
    expect(row.querySelector('.sandbox-facts')!.textContent).toMatch(/^2 cores · 8 GB memory · 4 GB of 20 GB · Disk kept until [A-Z][a-z]{2} \d+, \d{4}$/);
    expect(row.textContent!.split('postgres:17').length - 1).toBe(1);
    // An apiserver from before the field leaves it out altogether: the same fallback.
    const { purpose: _purpose, ...older } = stopped;
    vi.mocked(listSandboxes).mockResolvedValue([older]);
    act(() => root.unmount());
    root = createRoot(container);
    await mount();
    await open();
    expect(rows()[0].querySelector('.bg-shell-cmd')!.textContent).toBe('Linux · postgres:17');
  });

  it('shortens every captured image to its last name and tag, with no digest', () => {
    const lines = Object.fromEntries(captured.accountList.map((row) => [row.imageRef.split('@')[0], [purposeLine(row), imageName(row)]]));
    expect(lines).toEqual({
      'registry.invalid/orbit-sandbox': ['Run the apiserver pg specs for the canary fix', 'orbit-sandbox'],
      'postgres:17': [null, 'postgres:17'],
      'ubuntu:24.04': ['Try the release build on Ubuntu 24.04', 'ubuntu:24.04'],
      'ghcr.io/acme/web-builder:2': ['Build the web client', 'web-builder:2'],
    });
    // A registry with a port and no path is not taken for a tag.
    expect(imageName({ ...running, imageRef: `10.66.0.1:5000/orbit-sandbox@${running.imageDigest}` })).toBe('orbit-sandbox');
    expect(purposeLine({ ...running, purpose: '   ' })).toBeNull();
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
    expect(container.querySelector('.bg-tray-count')?.textContent).toBe('1 running');
    await open();
    expect(rows().map((row) => row.querySelector('.sandbox-facts')!.textContent!.match(/[\d.]+ GB of \d+ GB/)![0])).toEqual(['1.2 GB of 10 GB', '4 GB of 20 GB']);
    expect(rows().map((row) => row.querySelector('.bg-shell-cmd')!.textContent)).toEqual([running.purpose, 'Linux · postgres:17']);
    expect(container.textContent).not.toContain(others.purpose!);
    expect(container.textContent).not.toContain(terminal.purpose!);
    expect(container.textContent).not.toMatch(/runs for|another session/);
  });

  it('uses the public ID from a sandbox session link in the HTTP query', async () => {
    const api = await vi.importActual<typeof import('../api')>('../api');
    vi.mocked(listSandboxes).mockImplementation(api.listSandboxes);
    // The original account-wide reply also tests the strip's fallback for servers that ignore the query.
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(captured.accountList));
    try {
      await mount(routeId(others.runsForSessionId)!);
      expect(fetch).toHaveBeenCalledWith(
        `/api/sandboxes?runsForSessionId=${otherSessionId}`,
        expect.objectContaining({ method: 'GET' }),
      );
      await open();
      expect(rows().map((row) => row.querySelector('.sandbox-purpose')?.textContent)).toEqual([others.purpose]);
    } finally {
      fetch.mockRestore();
    }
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

  it('offers Stop only on a running sandbox, and Delete on none: a stopped one is deleted by itself later', async () => {
    await mount();
    await open();
    expect(rows().map((row) => [...row.querySelectorAll('button')].map((b) => b.textContent))).toEqual([['Stop'], []]);
    expect(container.textContent).not.toContain('Delete');
  });

  it('Stop asks first, calls the stop route and shows the stopped sandbox with its disk kept and until when', async () => {
    await mount();
    await open();
    vi.mocked(listSandboxes).mockResolvedValue(captured.listAfterStop);
    await confirmWith(rows().find((row) => row.textContent?.includes('of 10 GB'))!.querySelector<HTMLElement>('button')!, 'Stop');
    expect(stopSandbox).toHaveBeenCalledWith(running.id);
    await open();
    await open();
    expect(rows().map((row) => row.dataset.sandboxState)).toEqual(['STOPPED', 'PURGED']);
    const after = rows().find((row) => row.textContent?.includes('of 10 GB'))!;
    expect(after.dataset.sandboxState).toBe('STOPPED');
    expect(after.textContent).toContain('Stopped: stopped by you');
    expect(after.textContent).toContain('1.2 GB of 10 GB');
    expect(after.textContent).toMatch(/Disk kept until/);
    expect(after.querySelector('button')).toBeNull();
  });

  it('a deleted sandbox stays as a muted history row after the running one, with no actions', async () => {
    const deleted = captured.listAfterDelete.find((row) => row.state === 'PURGED')!;
    vi.setSystemTime(new Date(Date.parse(deleted.purgedAt!) + 60_000));
    vi.mocked(listSandboxes).mockResolvedValue(captured.listAfterDelete);
    await mount();
    await open();
    expect(rows().map((r) => r.dataset.sandboxState)).toEqual(['RUNNING', 'PURGED']);
    const [live, history] = rows();
    expect([...live.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Stop']);
    expect(history.classList.contains('sandbox-purged')).toBe(true);
    const state = history.querySelector('.sandbox-state');
    expect(state?.textContent).toBe('Deleted 1m ago');
    expect(state?.getAttribute('title')).toBe(historyTime(deleted.purgedAt!));
    expect(history.querySelector('button, a, [role="button"]')).toBeNull();
  });

  it('folds as the Background row does: the first sandbox named, its mark, and the count only beside others', async () => {
    await mount();
    const head = container.querySelector<HTMLElement>('.bg-tray-row')!;
    expect(head.querySelector('.bg-tray-label')?.textContent).toBe('Sandboxes');
    expect(head.querySelector('.bg-tray-name')?.textContent).toBe(running.purpose);
    expect(head.querySelector('.chat-tool-status.running')).not.toBeNull();
    expect(head.querySelector('.wt-expand')?.getAttribute('aria-label')).toBe('Sandboxes, 1 running');
    await open();
    expect(head.querySelector('.bg-tray-name')).toBeNull();
    expect(head.querySelector('.bg-tray-title')?.textContent).toBe('Sandboxes');
    expect(head.querySelector('.chat-tool-status')).toBeNull();
  });

  it('with several running, the names take turns, newest first, and the count says how many run', async () => {
    const both = [running, { ...others, runsForSessionId: sessionId }];
    vi.mocked(listSandboxes).mockResolvedValue(both);
    await mount();
    const head = container.querySelector<HTMLElement>('.bg-tray-row')!;
    const newest = [...both].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    expect(head.querySelector('.bg-rot')?.textContent).toBe(newest.purpose);
    expect(head.querySelector('.bg-tray-count')?.textContent).toBe('2 running');
    expect(head.querySelector('.chat-tool-status.running')).not.toBeNull();
    expect(head.querySelector('.wt-expand')?.getAttribute('aria-label')).toBe('Sandboxes, 2 running');
  });

  it('with none running, names the sandbox that stopped last, with no mark', async () => {
    vi.mocked(listSandboxes).mockResolvedValue(captured.listAfterStop);
    await mount();
    const head = container.querySelector<HTMLElement>('.bg-tray-row')!;
    const stoppedNow = captured.listAfterStop.find((row) => row.state === 'STOPPED')!;
    expect(head.querySelector('.bg-tray-name')?.textContent).toBe(purposeLine(stoppedNow) ?? machineLabel(stoppedNow));
    expect(head.querySelector('.bg-tray-count')).toBeNull();
    expect(head.querySelector('.chat-tool-status')).toBeNull();
  });

  it('shows the Sandboxes section when only deleted sandboxes remain, named with no count', async () => {
    const deleted = captured.listAfterDelete.filter((row) => row.state === 'PURGED');
    vi.mocked(listSandboxes).mockResolvedValue(deleted);
    await mount();
    expect(container.querySelector('.bg-tray-count')).toBeNull();
    expect(container.textContent).not.toContain('none running');
    expect(container.querySelector('.bg-tray-name')?.textContent).toBe(purposeLine(deleted[0]) ?? machineLabel(deleted[0]));
    expect(container.querySelector('.bg-tray-row .chat-tool-status')).toBeNull();
    await open();
    expect(rows().map((r) => r.dataset.sandboxState)).toEqual(['PURGED']);
  });
});

/**
 * A queued sandbox in the panel (docs/sandbox-design.md §16.8), over `src/test/sandboxQueuePayloads.json`: what a real
 * apiserver answered for sandboxes its lifecycle queued (apiserver managed-runners/sandbox-queue-wire.pg.spec.ts writes
 * it and holds it to the server's shape): a wake and a create both waiting, and then a smaller one running beside the
 * wake.
 */
describe('the Sandboxes row, a sandbox waiting for room', () => {
  const queue = queuePayloads as unknown as {
    sessions: Record<string, string>;
    listQueued: SandboxView[];
    stopWaitingReply: SandboxView;
    listRunningAndQueued: SandboxView[];
  };
  const [queueSession] = Object.keys(queue.sessions);
  const waiting = queue.listRunningAndQueued.find((row) => row.state === 'QUEUED')!;
  const since = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const rowOf = (sandbox: SandboxView) => rows().find((row) => row.textContent!.includes(sandbox.purpose!))!;

  beforeEach(() => {
    vi.setSystemTime(new Date(Date.parse(waiting.queuedAt!) + 6 * 60_000));
    vi.mocked(listSandboxes).mockResolvedValue(queue.listRunningAndQueued);
    vi.mocked(stopSandbox).mockResolvedValue(queue.stopWaitingReply);
  });

  it('says Queued, and where the time left goes, its place and since when in local time, never until; listed with the running one', async () => {
    expect([waiting.queuePosition, 'queueEndsAt' in waiting]).toEqual([2, false]);
    await mount(queueSession);
    await open();
    // The running and the waiting one lead; the four that ended for this session follow.
    expect(rows().map((row) => row.dataset.sandboxState)).toEqual(['RUNNING', 'QUEUED', 'CANCELLED', 'CANCELLED', 'FAILED', 'FAILED']);
    const row = rowOf(waiting);
    expect(row.querySelector('.sandbox-state')!.textContent).toBe('Queued');
    expect(row.querySelector('.sandbox-facts')!.textContent).toMatch(
      new RegExp(`^Linux · postgres:17 · 1 core · 4 GB memory · ${waiting.diskGiB} GB disk · Waiting for room · position 2 · since ${since(waiting.queuedAt!)}$`),
    );
    expect(since(waiting.queuedAt!)).toMatch(/^\d\d:\d\d$/);
  });

  it('counts a waiting one apart from the running in the folded header, spinning only while one runs', async () => {
    const head = () => container.querySelector<HTMLElement>('.bg-tray-row')!;
    const shows = async (list: SandboxView[]) => {
      vi.mocked(listSandboxes).mockResolvedValue(list);
      act(() => root.unmount());
      root = createRoot(container);
      await mount(queueSession);
      const runs = list.some((row) => !['QUEUED', 'STOPPED', 'CANCELLED', 'FAILED', 'PURGED'].includes(row.state));
      // With only queued ones, the session list's Queued clock instead of the spinner.
      expect(head().querySelector('.chat-tool-status.running') !== null).toBe(runs);
      expect(head().querySelector('.chat-tool-status.queued') !== null).toBe(!runs);
      const count = head().querySelector('.bg-tray-count')?.textContent;
      expect(head().querySelector('.wt-expand')?.getAttribute('aria-label')).toBe(`Sandboxes, ${count}`);
      return count;
    };
    expect(await shows(queue.listRunningAndQueued)).toBe('1 running · 1 queued');
    await open();
    expect(head().querySelector('.bg-tray-count')?.textContent).toBe('1 running · 1 queued');
    expect(await shows(queue.listRunningAndQueued.filter((row) => row.state !== 'RUNNING'))).toBe('1 queued');
    expect(await shows([waiting])).toBe('1 queued');
    expect(await shows(queue.listQueued)).toBe('2 queued');
  });

  it('offers Stop waiting in Stop\'s place, which calls the same stop at once, and no Delete', async () => {
    await mount(queueSession);
    await open();
    const row = rowOf(waiting);
    expect([...row.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Stop waiting']);
    await act(async () => row.querySelector('button')!.click());
    await settle();
    expect(document.body.querySelector('.orbit-popconfirm')).toBeNull();
    expect(stopSandbox).toHaveBeenCalledWith(waiting.id);
    expect(vi.mocked(listSandboxes).mock.calls.length).toBeGreaterThan(1);
    expect(container.textContent).not.toContain('Delete');
  });

  it('lists two waiting ones each with its own place, and a create stopped while it waited as cancelled', async () => {
    vi.mocked(listSandboxes).mockResolvedValue(queue.listQueued);
    await mount(queueSession);
    await open();
    const queued = rows().filter((row) => row.dataset.sandboxState === 'QUEUED');
    expect(queued.map((row) => row.querySelector('.sandbox-facts')!.textContent!.match(/position (\d+)/)![1]).sort()).toEqual(['2', '3']);
    expect(queued.map((row) => row.querySelector('button')!.textContent)).toEqual(['Stop waiting', 'Stop waiting']);
    expect(stateLine(queue.stopWaitingReply)).toBe('Cancelled: stopped by you');
    expect(timeLine(queue.stopWaitingReply, Date.now())).toBeNull();
  });
});

describe('Android sandboxes in the session panel', () => {
  async function show(state: 'running' | 'queued' | 'purged') {
    const session = androidPayloads[state].session as SandboxView[];
    vi.mocked(listSandboxes).mockResolvedValue(session);
    vi.setSystemTime(new Date(session[0].purgedAt ?? session[0].createdAt));
    await mount(androidPayloads.sessionId);
    await open();
    expect(rows()).toHaveLength(session.length);
    for (const row of rows()) {
      expect(row.textContent).toContain('Android · api36-phone');
      expect(row.textContent).not.toMatch(/@|GB disk|Disk kept until|Wake/);
    }
    return session;
  }

  it('keeps Stop and explains that stopping discards the Android device', async () => {
    const session = await show('running');
    const row = rows()[0];
    expect(row.dataset.sandboxState).toBe('RUNNING');
    expect(row.textContent).toMatch(/\d+m left/);
    await act(async () => row.querySelector('button')!.click());
    const popup = document.body.querySelector('.orbit-popconfirm')!;
    expect(popup.textContent).toContain('The Android device and its data are discarded.');
    expect(popup.textContent).not.toContain('30 days');
    await act(async () => [...popup.querySelectorAll('button')].find((button) => button.textContent === 'Stop')!.click());
    await settle();
    expect(stopSandbox).toHaveBeenCalledWith(session[0].id);
  });

  it('shows queue position and still lets the owner stop waiting', async () => {
    const session = await show('queued');
    const row = rows()[0];
    expect(row.textContent).toContain(`Waiting for room · position ${session[0].queuePosition}`);
    expect(row.querySelector('button')?.textContent).toBe('Stop waiting');
    await act(async () => row.querySelector('button')!.click());
    expect(stopSandbox).toHaveBeenCalledWith(session[0].id);
  });

  it('keeps purged devices in the session with the stop reason', async () => {
    await show('purged');
    expect(container.textContent).toContain('Stopped: its time ran out · Device discarded');
    expect(rows().every((row) => !row.querySelector('button'))).toBe(true);
  });
});

/**
 * Windows machines, as the apiserver answered for one session (src/test/sandboxWindowsPayloads.json, written by
 * windows-sandbox-wire.pg.spec.ts): win11-dev machines, running and queued, then resetting and stopping, and two
 * discarded with their stop reasons.
 */
describe('Windows sandboxes in the session panel', () => {
  type Scene = keyof Omit<typeof windowsPayloads, 'sessionId'>;
  const byPurpose = (session: SandboxView[], purpose: string) => session.find((row) => row.purpose === purpose)!;
  async function show(scene: Scene) {
    const session = windowsPayloads[scene].session as SandboxView[];
    vi.mocked(listSandboxes).mockResolvedValue(session);
    vi.setSystemTime(new Date(windowsPayloads[scene].usage.asOf));
    await mount(windowsPayloads.sessionId);
    await open();
    expect(rows()).toHaveLength(session.length);
    for (const row of rows()) {
      expect(row.textContent).toMatch(/Windows · win11-dev/);
      expect(row.textContent).not.toMatch(/@|GB disk|Disk kept until|Wake|30 days|windows/);
    }
    return session;
  }
  const rowOf = (sandbox: SandboxView) => rows().find((row) => row.textContent!.startsWith(sandbox.purpose!))!;

  it('labels the profile, keeps Stop, and says stopping deletes its files and installed programs', async () => {
    const session = await show('runningAndQueued');
    const live = byPurpose(session, 'Run the runner-go tests on Windows');
    const row = rowOf(live);
    expect(row.dataset.sandboxState).toBe('RUNNING');
    expect(row.querySelector('.sandbox-facts')!.textContent).toMatch(/^Windows · win11-dev · 2 cores · 8 GB memory · (\d+h )?\d+m left$/);
    await act(async () => row.querySelector('button')!.click());
    const popup = document.body.querySelector('.orbit-popconfirm')!;
    expect(popup.textContent).toContain('Stopping this Windows sandbox deletes its files and installed programs.');
    expect(popup.textContent).not.toMatch(/30 days|woken/);
    await act(async () => [...popup.querySelectorAll('button')].find((button) => button.textContent === 'Stop')!.click());
    await settle();
    expect(stopSandbox).toHaveBeenCalledWith(live.id);
  });

  it('says Queued with its position, behind another account\'s request, and offers Stop waiting', async () => {
    const session = await show('runningAndQueued');
    const queued = byPurpose(session, 'Reproduce the installer crash on Windows 11');
    expect(queued.queuePosition).toBe(2);
    const row = rowOf(queued);
    expect(row.querySelector('.sandbox-state')!.textContent).toBe('Queued');
    expect(row.querySelector('.sandbox-facts')!.textContent).toMatch(/^Windows · win11-dev · 2 cores · 8 GB memory · Waiting for room · position 2 · since \d\d:\d\d$/);
    expect(row.querySelector('button')?.textContent).toBe('Stop waiting');
    expect(container.querySelector('.bg-tray-count')?.textContent).toBe('1 running · 1 queued');
  });

  it('says Resetting for a reset and Stopping for a stop, with no Stop on either', async () => {
    const session = await show('resettingAndStopping');
    const resetting = rowOf(byPurpose(session, 'Reproduce the installer crash on Windows 11'));
    const stopping = rowOf(byPurpose(session, 'Run the runner-go tests on Windows'));
    expect([resetting.dataset.sandboxState, stopping.dataset.sandboxState]).toEqual(['STOPPING', 'STOPPING']);
    expect(resetting.querySelector('.sandbox-state')!.textContent).toBe('Resetting');
    expect(stopping.querySelector('.sandbox-state')!.textContent).toBe('Stopping');
    expect(resetting.querySelector('button')).toBeNull();
    expect(stopping.querySelector('button')).toBeNull();
  });

  it.each(['runningAndQueued', 'resettingAndStopping'] as const)('keeps discarded machines (%s) with their stop reason and that their files were deleted', async (scene) => {
    const session = await show(scene);
    const ttl = rowOf(byPurpose(session, 'Build the installer on Windows'));
    const owner = rowOf(byPurpose(session, 'Check the Edge WebView2 login page'));
    expect(ttl.querySelector('.sandbox-state')!.textContent).toMatch(/^Stopped: its time ran out · Files deleted \d+(m|h) ago$/);
    expect(owner.querySelector('.sandbox-state')!.textContent).toMatch(/^Stopped: stopped by you · Files deleted \d+(m|h) ago$/);
    expect(ttl.querySelector('.sandbox-facts')!.textContent).toBe('Windows · win11-dev · 2 cores · 8 GB memory');
    expect(owner.querySelector('.sandbox-facts')!.textContent).toBe('Windows · win11-dev · 2 cores · 8 GB memory');
    expect([ttl, owner].every((row) => !row.querySelector('button'))).toBe(true);
  });
});

/** macOS machines, as the apiserver answered for one session (src/test/sandboxMacosPayloads.json, written by
 *  macos-sandbox-clients.pg.spec.ts), in the words of docs/mocks/macos-sandbox. */
describe('macOS sandboxes in the session panel', () => {
  async function show(scene: Exclude<keyof typeof macosPayloads, 'sessionId'>) {
    const session = macosPayloads[scene].session as SandboxView[];
    vi.mocked(listSandboxes).mockResolvedValue(session);
    vi.setSystemTime(new Date(macosPayloads[scene].usage.asOf));
    await mount(macosPayloads.sessionId);
    await open();
    expect(rows()).toHaveLength(session.length);
    for (const row of rows()) {
      expect(row.querySelector('[data-os="macos"]')).not.toBeNull();
      expect(row.textContent).not.toMatch(/@|GB disk|Disk kept until|Wake|30 days/);
    }
    return rows().map((row) => [row.querySelector('.sandbox-purpose')!.textContent, row.querySelector('.sandbox-state')!.textContent,
      row.querySelector('.sandbox-facts')!.textContent!.replace(/since \d\d:\d\d/, 'since 17:26').replace(/started \d\d:\d\d · /, ''), row.querySelector('button')?.textContent ?? null]);
  }
  const M = 'macOS · macos26-dev · 4 cores · 6 GB memory';
  const QUEUE = 'Reproduce the launchd restart loop on macOS 26';
  const BUILD = 'Build OrbitKit on macOS 26';
  const SAFARI = ['Check the Safari login page', 'Stopped: stopped by you · Files deleted 45m ago', M, null];
  const GONE = [SAFARI, ['Run the runner-go tests on macOS', 'Stopped: its time ran out · Files deleted 1h ago', M, null], ['Try the pkg postinstall script', 'Stopped · Files deleted 2h ago', M, null]];

  it('lists queued, running and discarded ones as the board does, and asks before Stop', async () => {
    expect(await show('runningAndQueued')).toEqual([
      [QUEUE, 'Queued', `${M} · Waiting for room · position 2 · since 17:26`, 'Stop waiting'],
      [BUILD, 'Running', `${M} · 1h 15m left`, 'Stop'],
      ...GONE,
    ]);
    await act(async () => rows()[1].querySelector('button')!.click());
    expect(document.body.querySelector('.orbit-popconfirm')!.textContent).toContain('Stopping this macOS sandbox deletes its files and installed programs.');
  });

  it('says Resetting for a reset and Stopping for a stop', async () => {
    expect((await show('resettingAndStopping')).slice(0, 2)).toEqual([[QUEUE, 'Resetting', M, null], [BUILD, 'Stopping', M, null]]);
  });

  it('says on a failed one\'s second line why it failed', async () => {
    expect((await show('locked')).slice(0, 3)).toEqual([
      [BUILD, 'Running', `${M} · 1h 15m left`, 'Stop'],
      [QUEUE, 'Failed', `${M} · The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again`, null],
      SAFARI,
    ]);
  });

  it('keeps a failed Windows one to Failed', async () => {
    const failed = (macosPayloads.locked.session as SandboxView[]).find((row) => row.state === 'FAILED')!;
    vi.mocked(listSandboxes).mockResolvedValue([{ ...failed, kind: 'WINDOWS', profile: 'win11-dev' }]);
    await mount(macosPayloads.sessionId);
    await open();
    expect(rows()[0].querySelector('.sandbox-facts')!.textContent).toBe('Windows · win11-dev · 4 cores · 6 GB memory');
  });
});

describe('a payload from an apiserver before kinds', () => {
  it('still renders as Linux: its name, image, disk and its 30 days', async () => {
    const old = captured.list.map(({ kind: _kind, profile: _profile, ...row }) => row as SandboxView);
    expect(old.every((row) => !('kind' in row))).toBe(true);
    vi.mocked(listSandboxes).mockResolvedValue(old);
    await mount();
    await open();
    const [first, last] = rows();
    expect(first.textContent).toContain('Linux · orbit-sandbox');
    expect(first.textContent).toContain('1.2 GB of 10 GB');
    expect(last.textContent).toMatch(/Disk kept until [A-Z][a-z]{2} \d+, \d{4}/);
    expect(container.textContent).not.toMatch(/Windows|Android|Files deleted/);
    await act(async () => first.querySelector('button')!.click());
    expect(document.body.querySelector('.orbit-popconfirm')!.textContent).toContain('Its disk is kept for 30 days');
  });
});

describe('sandbox preview rows (captured apiserver payloads)', () => {
  it('renders owner and public previews with Open, Copy URL, Make public/private, and Remove', async () => {
    const previewSession = previewPayloads.sessionId;
    const previewSandbox = previewPayloads.sessionList[0] as unknown as SandboxView;
    vi.mocked(listSandboxes).mockResolvedValue([previewSandbox]);
    vi.mocked(grantPreview).mockResolvedValue(previewPayloads.grant);
    vi.mocked(exposeSandbox).mockResolvedValue(previewPayloads.exposePublic as never);
    vi.mocked(unexposeSandbox).mockResolvedValue(previewPayloads.unexposeReply as never);
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

    await mount(previewSession);
    await open();

    const previewRows = [...container.querySelectorAll<HTMLElement>('.sandbox-preview-row')];
    expect(previewRows).toHaveLength(2);
    expect(previewRows[0].querySelector('.sandbox-preview-port')?.textContent).toBe(':3000');
    expect(previewRows[0].querySelector('.sandbox-preview-chip')?.textContent).toBe('Only you');
    expect(previewRows[1].querySelector('.sandbox-preview-port')?.textContent).toBe(':8080');
    expect(previewRows[1].querySelector('.sandbox-preview-chip')?.textContent).toMatch(/^Public until /);

    const btn = (row: HTMLElement, label: string) =>
      [...row.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!;

    await act(async () => btn(previewRows[0], 'Open').click());
    await settle();
    expect(grantPreview).toHaveBeenCalledWith(new URL(previewPayloads.exposeOwner.preview.url).host);
    expect(openSpy).toHaveBeenCalledWith(previewPayloads.grant.authorizationUrl, '_blank', 'noopener,noreferrer');

    await act(async () => btn(previewRows[0], 'Copy URL').click());
    await settle();
    expect(copyText).toHaveBeenCalledWith(previewPayloads.exposeOwner.preview.url);

    await act(async () => btn(previewRows[0], 'Make public').click());
    await settle();
    expect(exposeSandbox).toHaveBeenCalledWith(previewSandbox.id, { port: 3000, visibility: 'public' });

    await act(async () => btn(previewRows[1], 'Make private').click());
    await settle();
    expect(exposeSandbox).toHaveBeenCalledWith(previewSandbox.id, { port: 8080, visibility: 'owner' });

    await act(async () => btn(previewRows[0], 'Remove').click());
    await settle();
    expect(unexposeSandbox).toHaveBeenCalledWith(previewSandbox.id, { port: 3000 });
    openSpy.mockRestore();
  });
});

describe('Start again on a stopped preview', () => {
  const live = previewPayloads.sessionList[0] as unknown as SandboxView;
  const COMMAND = 'npx vite preview --port 3000';
  /** The captured sandbox and its owner-only preview, in the states the apiserver gives them on the way from a stop to live. */
  const scene = (
    state: SandboxView['state'], preview: SandboxPreviewView['state'], over: Partial<SandboxPreviewView> = {}, row: Partial<SandboxView> = {},
  ): SandboxView => ({
    ...live, state, stopReason: state === 'STOPPED' ? 'IDLE' : null, ...row,
    previews: [{ ...live.previews![0], state: preview, command: COMMAND, ...over }],
  });
  const previewRow = () => container.querySelector<HTMLElement>('.sandbox-preview-row')!;
  const button = (label: string) => [...previewRow().querySelectorAll('button')].find((b) => b.textContent === label);
  const show = async (row: SandboxView) => {
    vi.mocked(listSandboxes).mockResolvedValue([row]);
    await mount(previewPayloads.sessionId);
    await open();
  };
  beforeEach(() => { vi.mocked(wakeSandbox).mockReset(); });

  it('starts the sandbox again and follows it through the queue and its app\'s start to live', async () => {
    let answer!: (row: SandboxView) => void;
    vi.mocked(wakeSandbox).mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await show(scene('STOPPED', 'STOPPED'));
    expect(previewRow().querySelector('code')?.textContent).toBe(COMMAND);
    expect(previewRow().querySelector('.sandbox-preview-progress')).toBeNull();
    expect(previewRow().textContent).not.toContain('must start its app');

    await act(async () => button('Start again')!.click());
    await settle();
    expect(wakeSandbox).toHaveBeenCalledWith(live.id);
    expect(button('Starting')!.disabled).toBe(true);

    vi.mocked(listSandboxes).mockResolvedValue([scene('QUEUED', 'STARTING', {}, { queuePosition: 1 })]);
    await act(async () => answer(scene('QUEUED', 'STARTING')));
    await settle();
    const progress = () => previewRow().querySelector('[role="status"]')?.textContent?.trim();
    expect(progress()).toBe('Waiting for room, then it starts');
    expect(button('Start again')).toBeUndefined();

    // The sandbox runs before its app answers: the row is read again in seconds, not at the settled half minute.
    act(() => root.unmount());
    root = createRoot(container);
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    vi.mocked(listSandboxes).mockResolvedValue([scene('RUNNING', 'STARTING')]);
    const flush = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => root.render(
      <QueryClientProvider client={client}><SessionSandboxesStrip sessionId={previewPayloads.sessionId} /></QueryClientProvider>,
    ));
    await flush(10);
    await open();
    expect(progress()).toBe('Starting');
    vi.mocked(listSandboxes).mockResolvedValue([scene('RUNNING', 'LIVE')]);
    await flush(3_100);
    expect(progress()).toBeUndefined();
    expect(button('Open')!.disabled).toBe(false);
    expect(button('Start again')).toBeUndefined();
    client.clear();
  });

  it('says why a start was refused, and offers it again', async () => {
    vi.mocked(wakeSandbox).mockRejectedValue(new Error('Sandboxes are turned off for this account in Settings.'));
    await show(scene('STOPPED', 'STOPPED'));
    await act(async () => button('Start again')!.click());
    await settle();
    expect(previewRow().querySelector('[role="alert"]')?.textContent).toBe("Couldn't start it again: Sandboxes are turned off for this account in Settings.");
    expect(button('Start again')!.disabled).toBe(false);
  });

  it('says why a woken sandbox failed, or its app did', async () => {
    await show(scene('FAILED', 'STOPPED', {}, { failure: 'WAKING did not finish within its deadline' }));
    expect(previewRow().querySelector('[role="alert"]')?.textContent).toBe("Couldn't start it again: WAKING did not finish within its deadline");
    expect(button('Start again')).toBeDefined();
    act(() => root.unmount());
    root = createRoot(container);
    await show(scene('RUNNING', 'FAILED', { failure: 'The app exited with code 1.' }));
    expect(previewRow().querySelector('.sandbox-preview-failure')?.textContent).toBe('The app exited with code 1.');
  });

  it('with no saved command, says the agent must start the app', async () => {
    await show(scene('STOPPED', 'STOPPED', { command: null }));
    expect(button('Start again')).toBeDefined();
    expect(previewRow().querySelector('code')).toBeNull();
    expect(previewRow().textContent).toContain('No start command was saved. Start again wakes the sandbox, but the agent must start its app.');
  });

  it('in a session that was ended, says how to reopen it instead of offering a start that would be undone', async () => {
    await show(scene('STOPPED', 'STOPPED', {}, { sessionEnded: true, stopReason: 'SESSION_ENDED' }));
    expect(button('Start again')).toBeUndefined();
    expect(previewRow().textContent).toContain('This session was ended, which stops its sandboxes. Send it a message to reopen it, then start the preview again.');
  });

  it('in a session just ended, says its sandbox is stopping and offers no start, before the sandbox has stopped', async () => {
    await show(scene('RUNNING', 'STOPPED', {}, { sessionEnded: true }));
    expect(container.querySelector('.sandbox-state')?.textContent?.trim()).toBe('Stopping');
    expect(container.querySelector('.chat-job-stop-btn:not(.sandbox-preview-row *)')).toBeNull();
    expect(button('Start again')).toBeUndefined();
    expect(button('Try again')).toBeUndefined();
    expect(button('Open')!.disabled).toBe(true);
    expect(previewRow().textContent).toContain('This session was ended, which stops its sandboxes. Send it a message to reopen it, then start the preview again.');
    expect(sandboxPreviewsNeedFastRefresh([scene('RUNNING', 'STOPPED', {}, { sessionEnded: true })])).toBe(true);
    expect(sandboxPreviewsNeedFastRefresh([scene('STOPPED', 'STOPPED', {}, { sessionEnded: true })])).toBe(false);
  });

  it.each([
    ['a revoked preview', scene('STOPPED', 'REVOKED')],
    ['a sandbox still stopping', scene('STOPPING', 'STOPPED')],
    ['a sandbox that failed before it ran', scene('FAILED', 'STOPPED', {}, { runStartedAt: null })],
    ['a live preview', scene('RUNNING', 'LIVE')],
  ])('does not offer it on %s', async (_what, row) => {
    await show(row);
    expect(button('Start again')).toBeUndefined();
  });

  it('beside Start again, says when the managed runner is asleep', async () => {
    await show(scene('STOPPED', 'STOPPED', { runnerSleeping: true }));
    expect(previewRow().textContent).toContain('Your managed runner is asleep. Start again wakes it.');
  });
});

/** English copy from design.md section 3 (kept in settings.json). */
const PREVIEW_COPY = {
  startQueued: 'Waiting for room, then it starts',
  starting: 'Starting',
  wakingRunner: 'Waking your managed runner',
  runnerWaitingCapacity: 'Your managed runner is waiting for a free place',
  connectingFiles: "Connecting the app's files",
  reconnectingFiles: "Reconnecting the app's files",
  runnerNoAnswer: "Your managed runner did not answer yet, so the app's files are not connected. They are connected when it does.",
  runnerNoCapacity: "There is no free place for your managed runner yet, so the app's files are not connected. They are connected when it gets one.",
  checkoutGone: "This session's files were cleaned up on its runner. Send the session a message to bring them back, then try again.",
  lostTooOften: "The connection to the app's files broke three times in ten minutes.",
  otherMount: 'This sandbox has another connection to files, so the app was not started. Disconnect it, then try again.',
  askAgent: "The app's files are not connected. Ask the agent to connect them.",
  tryAgain: 'Try again',
} as const;

describe('preview step and failure lines (design.md section 3)', () => {
  const live = previewPayloads.sessionList[0] as unknown as SandboxView;
  const basePreview = live.previews![0];
  const row = (sandbox: Partial<SandboxView>, preview: Partial<SandboxPreviewView>): SandboxView => ({
    ...live,
    state: 'RUNNING',
    stopReason: null,
    ...sandbox,
    previews: [{ ...basePreview, state: 'STARTING', ...preview }],
  });
  const previewRow = () => container.querySelector<HTMLElement>('.sandbox-preview-row')!;
  const progress = () => previewRow().querySelector('[role="status"]')?.textContent?.trim();
  const failures = () => [...previewRow().querySelectorAll('.sandbox-preview-failure')].map((el) => el.textContent);
  const show = async (data: SandboxView) => {
    vi.mocked(listSandboxes).mockResolvedValue([data]);
    await mount(previewPayloads.sessionId);
    await open();
  };
  const btn = (label: string) => [...previewRow().querySelectorAll('button')].find((b) => b.textContent === label);

  it.each([
    ['sandbox waits for room', row({ state: 'QUEUED' }, { state: 'STARTING' }), PREVIEW_COPY.startQueued],
    ['sandbox wakes', row({ state: 'WAKING' }, { state: 'STARTING' }), PREVIEW_COPY.starting],
    ['runner wakes', row({ state: 'RUNNING' }, { filesStep: 'WAKING_RUNNER' }), PREVIEW_COPY.wakingRunner],
    ['runner waits for capacity', row({ state: 'RUNNING' }, { filesStep: 'RUNNER_WAITING_CAPACITY' }), PREVIEW_COPY.runnerWaitingCapacity],
    ['files connecting', row({ state: 'RUNNING' }, { filesStep: 'CONNECTING_FILES' }), PREVIEW_COPY.connectingFiles],
    ['app starting after files connected', row({ state: 'RUNNING' }, { state: 'STARTING', filesStep: undefined }), PREVIEW_COPY.starting],
    ['files reconnecting while live', row({ state: 'RUNNING' }, { state: 'LIVE', filesStep: 'RECONNECTING_FILES' }), PREVIEW_COPY.reconnectingFiles],
  ])('step: %s', async (_name, data, words) => {
    await show(data);
    expect(progress()).toBe(words);
  });

  const reasonCases = [
    ['RUNNER_NO_ANSWER', PREVIEW_COPY.runnerNoAnswer],
    ['RUNNER_NO_CAPACITY', PREVIEW_COPY.runnerNoCapacity],
    ['CHECKOUT_GONE', PREVIEW_COPY.checkoutGone],
    ['LOST_TOO_OFTEN', PREVIEW_COPY.lostTooOften],
    ['OTHER_MOUNT', PREVIEW_COPY.otherMount],
    ['ASK_AGENT', PREVIEW_COPY.askAgent],
  ] as const;

  it.each(reasonCases.flatMap(([reason, text]) => [
    [`${reason} while failed`, { filesReason: reason, state: 'FAILED' as const, failure: reason === 'CHECKOUT_GONE' ? 'Exited with code 1' : null }, text],
    [`${reason} while live`, { filesReason: reason, state: 'LIVE' as const }, text],
  ]))('failure line: %s', async (_name, previewOver, reasonText) => {
    await show(row({ state: 'RUNNING' }, previewOver));
    expect(failures()[0]).toBe(reasonText);
    if (previewOver.failure && previewOver.filesReason) expect(failures()[1]).toBe(previewOver.failure);
    expect(btn(PREVIEW_COPY.tryAgain)).toBeDefined();
  });

  it.each([
    ['app failed', { state: 'FAILED' as const, failure: 'The app exited with code 1.' }],
    ['app failed while live', { state: 'LIVE' as const, failure: 'The app exited with code 1.' }],
  ])('failure line: %s', async (_name, previewOver) => {
    await show(row({ state: 'RUNNING' }, previewOver));
    expect(failures()[0]).toBe('The app exited with code 1.');
    expect(btn(PREVIEW_COPY.tryAgain)).toBeDefined();
  });

  it('Try again calls expose with the port only', async () => {
    vi.mocked(exposeSandbox).mockResolvedValue(previewPayloads.exposeOwner as never);
    await show(row({ state: 'RUNNING' }, { state: 'FAILED', failure: 'The app exited with code 1.' }));
    await act(async () => btn(PREVIEW_COPY.tryAgain)!.click());
    await settle();
    expect(exposeSandbox).toHaveBeenCalledWith(live.id, { port: basePreview.port });
  });

  it('says why Try again was refused', async () => {
    vi.mocked(exposeSandbox).mockRejectedValue(new Error('Sandboxes are turned off for this account in Settings.'));
    await show(row({ state: 'RUNNING' }, { state: 'FAILED', failure: 'The app exited with code 1.' }));
    await act(async () => btn(PREVIEW_COPY.tryAgain)!.click());
    await settle();
    expect(previewRow().querySelector('[role="alert"]')?.textContent)
      .toBe("Couldn't try again: Sandboxes are turned off for this account in Settings.");
  });

  it('reads again every three seconds while files are reconnecting on a live preview', async () => {
    act(() => root.unmount());
    root = createRoot(container);
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    vi.mocked(listSandboxes).mockResolvedValue([row({ state: 'RUNNING' }, { state: 'LIVE', filesStep: 'RECONNECTING_FILES' })]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => root.render(
      <QueryClientProvider client={client}><SessionSandboxesStrip sessionId={previewPayloads.sessionId} /></QueryClientProvider>,
    ));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    await open();
    const callsBefore = vi.mocked(listSandboxes).mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
    expect(vi.mocked(listSandboxes).mock.calls.length).toBeGreaterThan(callsBefore);
    client.clear();
  });
});

/** What changes a sandbox needs a MEMBER, and opening a preview an ADMIN (apiserver auth/team-role-cases.ts). */
describe('what each role is offered', () => {
  const live = previewPayloads.sessionList[0] as unknown as SandboxView;
  const preview = { ...live.previews![0], command: null };
  const ALL = {
    RUNNING: ['Stop', 'Open', 'Copy URL', 'Make public', 'Remove'],
    QUEUED: ['Stop waiting', 'Open', 'Copy URL', 'Make public', 'Remove'],
    STOPPED: ['Start again', 'Open', 'Copy URL', 'Make public', 'Remove'],
    FAILED: ['Stop', 'Try again', 'Open', 'Copy URL', 'Make public', 'Remove'],
  };
  const without = (...labels: string[]) => (label: string) => !labels.includes(label);

  it.each([
    ['a personal account', OWN, () => true],
    ['an OWNER', acme('OWNER'), () => true],
    ['an ADMIN', acme('ADMIN'), () => true],
    ['a MEMBER', acme('MEMBER'), without('Open')],
    ['a VIEWER', acme('VIEWER'), (label: string) => label === 'Copy URL'],
  ] as const)('%s', async (_who, account, offered) => {
    setAccounts([OWN, acme(account.role)]);
    enterAccount(account);
    for (const state of ['RUNNING', 'QUEUED', 'STOPPED', 'FAILED'] as const) {
      vi.mocked(listSandboxes).mockResolvedValue([{
        // FAILED is the preview's: its sandbox runs on.
        ...live, state: state === 'FAILED' ? 'RUNNING' : state, stopReason: state === 'STOPPED' ? 'IDLE' : null,
        previews: [{
          ...preview, state: state === 'RUNNING' ? 'LIVE' : state === 'QUEUED' ? 'STARTING' : state,
          failure: state === 'FAILED' ? 'The app stopped.' : null, runnerSleeping: state === 'STOPPED',
        }],
      }]);
      await mount(previewPayloads.sessionId);
      await open();
      expect([...rows()[0].querySelectorAll('button')].map((b) => b.textContent), state).toEqual(ALL[state].filter(offered));
      // The sentence about Start again goes with the button.
      expect(rows()[0].textContent!.includes('Start again')).toBe(state === 'STOPPED' && offered('Start again'));
      act(() => root.unmount());
      root = createRoot(container);
    }
  });
});
