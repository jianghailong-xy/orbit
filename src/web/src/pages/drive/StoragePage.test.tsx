import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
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

  it('with no Drive, the total is everything else: no bar, no Drive card, and one file counts as one', () => {
    const html = render(usage({ totalBytes: 10, fileCount: 1 }));
    const text = card(html);
    expect(text).toMatch(/^>Storage\|10 B\|kept in this account, each file once\|Everything else\|.*\|10 B · 1 file\|$/);
    expect(html).not.toContain('storage-total-bar');
    expect(html).not.toContain('storage-drive');
  });

  it('holds its place while the answer is on its way', () => {
    const text = card(render());
    expect(text).toContain('|…|');
    expect(text).not.toContain('Everything else');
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
