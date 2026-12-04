// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { storageFreshness } from '../../lib/drive';
import { driveUsageQuery, meQuery, storageUsageQuery, type DriveUsage, type StorageUsage } from '../../lib/queries';
import { StorageSettingsPage } from './StoragePage';

const MB = 1024 * 1024;
const GB = 1024 * MB;

function usage(extra: Partial<StorageUsage> = {}): StorageUsage {
  return {
    totalBytes: Math.round(1.5 * GB),
    fileCount: 3120,
    projects: [{ projectId: 'p1', title: 'Drive', bytes: GB, fileCount: 2000 }],
    tasks: [
      { taskId: 't1', title: 'Web evidence card', bytes: 300 * MB, fileCount: 40 },
      { taskId: 't2', title: 'Retention', bytes: 12 * MB, fileCount: 3 },
    ],
    weeks: [
      { weekStart: '2026-10-26', bytes: 5 * MB },
      { weekStart: '2026-11-02', bytes: 118 * MB },
    ],
    ...extra,
  };
}

/** The page with this answer in the cache, or none at all, as while it is being read. */
function render(answer?: StorageUsage, drive?: DriveUsage) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(meQuery().queryKey, { id: 'u1', email: 'a@b.c', name: 'A', preferences: {} });
  if (answer) qc.setQueryData(storageUsageQuery().queryKey, answer);
  if (drive) qc.setQueryData(driveUsageQuery().queryKey, drive);
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <StorageSettingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The page's text from its heading on, tags stripped. */
const card = (html: string) => html.slice(html.indexOf('>Storage<')).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

const drive: DriveUsage = { totalBytes: 60 * GB, driveBytes: 12 * GB, trashBytes: GB, otherBytes: 48 * GB };

describe('Settings → Storage', () => {
  it('is one total, then the Drive, then everything else, with no rankings and no weeks', () => {
    const html = render(usage(), drive);
    expect(html).toMatch(/<h1[^>]*>Storage<\/h1>/);
    expect([...html.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)]).toEqual([]);
    const text = card(html);
    // Every size on the page in binary units (docs/mocks/drive-account-quota/02-storage, D1 A).
    expect(text).toMatch(
      /^>Storage\|60 GiB\|kept in this account, each file once\|Drive files 11 GiB\|Trash 1 GiB\|Everything else 48 GiB\|Drive\|12 GiB\|Files 11 GiB · Trash 1 GiB, older versions included\. Stays until you delete it\.\|Open Trash ?\|Everything else\|Conversation pictures.*\|48 GiB · 3,120 files\|$/,
    );
    for (const gone of ['Stored files', 'Total', 'Largest', 'Web evidence card', 'Added each week', 'Week of']) expect(text).not.toContain(gone);
  });

  it('splits the total bar into the Drive files, Trash and everything else', () => {
    const html = render(usage(), drive);
    const widths = [...html.matchAll(/class="storage-part-(\w+)" style="width:([\d.]+)%"/g)].map((m) => [m[1], Number(m[2]).toFixed(1)]);
    expect(widths).toEqual([['files', '18.3'], ['trash', '1.7'], ['other', '80.0']]);
  });

  it('shows the Drive against its quota: a blue bar under 90%, amber with the percent from 90%, red and Full at it', () => {
    const text = (d: DriveUsage) => render(usage(), d).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
    const level = (d: DriveUsage) => /class="storage-drive"(?: data-level="(\w+)")?/.exec(render(usage(), d))?.[1] ?? null;

    expect(level(drive), 'no quota, no bar').toBeNull();
    expect(text(drive)).not.toContain("Not counted against the Drive's quota");

    const under = { ...drive, quotaBytes: 50 * GB };
    expect(level(under)).toBe('blue');
    expect(text(under)).toContain('|Drive|12 GiB| of 50 GiB|');
    expect(text(under)).toContain("earlier uploads. Not counted against the Drive&#x27;s quota.");
    expect(text(under)).not.toContain('Uploads stop');

    const near = { ...drive, driveBytes: 46 * GB, trashBytes: 2.9 * GB, quotaBytes: 50 * GB };
    expect(level(near)).toBe('amber');
    expect(text(near)).toContain('|46 GiB| of 50 GiB|92%|');
    expect(text(near)).toContain('Uploads stop at 50 GiB. Emptying Trash makes 2.9 GiB of room.');

    const full = { ...drive, driveBytes: Math.round(52.1 * GB), quotaBytes: 50 * GB };
    expect(level(full)).toBe('red');
    expect(text(full)).toContain('|52.1 GiB| of 50 GiB|Full|');
    expect(text(full)).toContain('New uploads are refused until the Drive is under 50 GiB.');
  });

  it('says Reading storage… while the Drive is on its way, with no total and no failure', () => {
    const html = render(usage({ totalBytes: 10, fileCount: 1 }));
    expect(card(html)).toMatch(/^>Storage\|Drive\|Reading storage…\|Everything else\|.*\|10 B · 1 file\|$/);
    expect(html).not.toContain('storage-total-bar');
    expect(html).not.toContain('Retry');
    expect(card(render())).toBe('>Storage|Drive|Reading storage…|');
  });

  it('keeps the store warning under the Drive from 80%, and the full message from 100%', () => {
    const small = { totalBytes: 300, driveBytes: 200, trashBytes: 20, otherBytes: 100 };
    const quota = { ...small, storeQuotaBytes: 1000 };
    expect(render(usage(), small)).not.toContain('Drive storage');
    expect(render(usage(), { ...quota, storeUsedBytes: 799, nearQuota: false })).not.toContain('Drive storage');
    for (const percent of [80, 83]) {
      const html = render(usage(), { ...quota, storeUsedBytes: percent * 10, nearQuota: true });
      expect(html).toContain(`Drive storage is ${percent}% full. Uploads stop at 100%. Ask the operator to raise the limit.`);
    }
    const full = render(usage(), { ...quota, storeUsedBytes: 1000, nearQuota: true });
    expect(full).toContain('The drive&#x27;s storage is full. Ask the operator to raise the limit.');
    expect(full).not.toContain('Drive storage is 100% full');
  });
});

describe('storageFreshness: the table OrbitKit and the Android core test (docs/mocks/drive-usage-states)', () => {
  // Local times, so the words are the same in every zone the suite runs in.
  const now = new Date(2026, 10, 24, 15, 0);
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  it.each([
    ['stale, 1 min old', { stale: true, asOf: ago(1) }, false, 'Updating…'],
    ['stale, no asOf', { stale: true }, false, 'Updating…'],
    ['11 min old', { stale: false, asOf: ago(11) }, false, 'as of 14:49'],
    ['exactly 10 min', { stale: false, asOf: ago(10) }, false, null],
    ['9 min', { stale: false, asOf: ago(9) }, false, null],
    ['neither field', {}, false, null],
    ['stale and 11 min old', { stale: true, asOf: ago(11) }, false, 'as of 14:49 · Updating…'],
    ['another day', { asOf: new Date(2026, 10, 23, 14, 2).toISOString() }, false, 'as of Nov 23, 14:02'],
    ['refresh failed over a young figure', { stale: false, asOf: ago(1) }, true, 'as of 14:59'],
    ['refresh failed, no asOf', {}, true, null],
  ])('%s', (_name, fields, refreshFailed, note) => {
    expect(storageFreshness(fields, now, refreshFailed)).toBe(note);
  });
});

describe('Settings → Storage: how fresh the Drive figure is, and a read that fails', () => {
  const now = new Date(2026, 10, 24, 15, 0);
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  const answer = (fields: Partial<DriveUsage> = {}): DriveUsage => ({ ...drive, ...fields });
  /** What GET /drive/usage does next: answer, fail, or never come back. */
  let next: () => Promise<DriveUsage>;
  let reads: number;
  let root: Root;
  let host: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers({ now });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (!String(url).endsWith('/drive/usage')) return Response.json(usage());
      reads += 1;
      return Response.json(await next());
    }));
    reads = 0;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  async function open() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(meQuery().queryKey, { id: 'u1', email: 'a@b.c', name: 'A', preferences: {} });
    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <StorageSettingsPage />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await pass();
    return qc;
  }
  const head = () => host.querySelector('.storage-drive-head')!.textContent;
  const note = () => host.querySelector('.storage-drive-freshness')?.textContent ?? null;
  const retry = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Retry');
  const failing = () => Promise.reject(new Error('down'));

  it('stale: Updating… beside the figure, read again every 15 s until it clears', async () => {
    next = async () => answer({ stale: true, asOf: ago(1) });
    await open();
    expect(head()).toBe('DriveUpdating…12 GiB');
    expect(host.querySelector('.storage-drive-freshness .orbit-spinner')).not.toBeNull();
    await pass(14_000);
    expect(reads).toBe(1);
    next = async () => answer({ stale: false, asOf: ago(0), driveBytes: 13 * GB });
    await pass(1_000);
    await pass(10);
    expect(reads).toBe(2);
    expect(head()).toBe('Drive13 GiB');
    await pass(60_000);
    expect(reads).toBe(2);
  });

  it('asOf 11 minutes old: as of HH:MM, with no spinner', async () => {
    next = async () => answer({ stale: false, asOf: ago(11) });
    await open();
    expect(head()).toBe('Driveas of 14:4912 GiB');
    expect(host.querySelector('.orbit-spinner')).toBeNull();
  });

  it('asOf 9 minutes old: nothing, until the page has been open long enough for it to pass 10', async () => {
    next = async () => answer({ stale: false, asOf: ago(9) });
    await open();
    expect(note()).toBeNull();
    await pass(75_000);
    expect(note()).toBe('as of 14:51');
    expect(reads).toBe(1);
  });

  it('neither field, as from an older server: the page as before, read once', async () => {
    next = async () => answer();
    await open();
    expect(head()).toBe('Drive12 GiB');
    expect(note()).toBeNull();
    await pass(60_000);
    expect(reads).toBe(1);
  });

  it('pending: Reading storage…', async () => {
    next = () => new Promise(() => {});
    await open();
    expect(host.textContent).toContain('Reading storage…');
    expect(retry()).toBeUndefined();
  });

  it("a failed read: Couldn't read storage, and Retry reads again", async () => {
    next = failing;
    await open();
    expect(host.querySelector('[role="alert"]')!.textContent?.trim()).toBe("Couldn't read storage");
    expect(host.textContent).not.toContain('Reading storage…');
    expect(host.querySelector('.storage-total-bytes')).toBeNull();
    expect(host.textContent).toContain('Everything else');
    next = async () => answer();
    await act(async () => retry()!.click());
    await pass();
    expect(reads).toBe(2);
    expect(head()).toBe('Drive12 GiB');
    expect(retry()).toBeUndefined();
  });

  it('a failed refresh keeps the figure and says as of, even a young one', async () => {
    next = async () => answer({ stale: false, asOf: ago(1) });
    const qc = await open();
    next = failing;
    await act(async () => { await qc.refetchQueries({ queryKey: driveUsageQuery().queryKey }); });
    await pass();
    expect(head()).toBe('Driveas of 14:5912 GiB');
    expect(host.textContent).not.toContain("Couldn't read storage");
    expect(retry()).toBeUndefined();
  });
});
