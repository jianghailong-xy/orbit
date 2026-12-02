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

/** The page's text from its first row on, tags stripped. */
const card = (html: string) => html.slice(html.indexOf('Stored files')).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

describe('Settings → Storage', () => {
  it('is a page of its own, headed Storage, with each ranking a section of rows', () => {
    const html = render(usage());
    expect(html).toMatch(/<h1[^>]*>Storage<\/h1>/);
    const sections = [...html.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1]);
    expect(sections).toEqual(['Largest projects', 'Largest tasks', 'Added each week']);
  });

  it('says what the account keeps, where most of it is, and what each week added', () => {
    const text = card(render(usage()));
    // Every size on the page in binary units (docs/mocks/drive-account-quota/02-storage, D1 A).
    expect(text).toContain('|1.5 GiB · 3,120 files|');
    expect(text).toContain('Largest projects|Drive|1 GiB|');
    expect(text).toContain('Largest tasks|Web evidence card|300 MiB|Retention|12 MiB|');
    expect(text).toContain('Added each week|Week of Nov 2|118 MiB|Week of Oct 26|5 MiB|');
    expect(text).not.toContain(' of 1');
    expect(text).not.toContain('Your storage is full');
  });

  it('shows the Drive against its quota: a blue bar under 90%, amber with the percent from 90%, red and Full at it', () => {
    const drive = { totalBytes: 60 * GB, driveBytes: 12 * GB, trashBytes: GB, otherBytes: 48 * GB };
    const text = (d: DriveUsage) => render(usage(), d).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
    const level = (d: DriveUsage) => /class="storage-drive"(?: data-level="(\w+)")?/.exec(render(usage(), d))?.[1] ?? null;

    expect(level(drive), 'no quota, no bar').toBeNull();
    expect(text(drive)).toContain('|Drive|12 GiB|Files 11 GiB · Trash 1 GiB, older versions included|');
    expect(text(drive)).not.toContain('not limited');

    const under = { ...drive, quotaBytes: 50 * GB };
    expect(level(under)).toBe('blue');
    expect(text(under)).toContain('|Drive|12 GiB| of 50 GiB|');
    expect(text(under)).toContain('earlier file uploads · not limited|');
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

  it('leaves out the rankings an account has nothing in, and counts one file as one', () => {
    const text = card(render(usage({ totalBytes: 10, fileCount: 1, projects: [], tasks: [], weeks: [{ weekStart: '2026-11-02', bytes: 10 }] })));
    expect(text).toContain('|10 B · 1 file|');
    expect(text).not.toContain('Largest projects');
    expect(text).not.toContain('Largest tasks');
    expect(text).toContain('Added each week|Week of Nov 2|10 B|');
  });

  it('holds its place while the answer is on its way', () => {
    const text = card(render());
    expect(text).toContain('|…|');
    expect(text).not.toContain('Added each week');
  });

  it('shows the drive, then everything else, then their total, with Trash inside the drive', () => {
    const text = render(usage(), { totalBytes: 300 * MB, driveBytes: 200 * MB, trashBytes: 20 * MB, otherBytes: 100 * MB })
      .replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
    expect(text).toMatch(/\|Drive\|200 MiB\|Files 180 MiB · Trash 20 MiB, older versions included\|Open Trash ?\|Everything else\|.*\|100 MiB\|Total\|300 MiB\|/);
  });

  it('shows the S3 quota warning from 80% and the drive storage full message from 100%', () => {
    const drive = { totalBytes: 300, driveBytes: 200, trashBytes: 20, otherBytes: 100 };
    const quota = { ...drive, storeQuotaBytes: 1000 };
    expect(render(usage(), drive)).not.toContain('Drive storage');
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
