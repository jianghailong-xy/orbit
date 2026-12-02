// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { driveUsageQuery, type DriveUsage } from '../../lib/queries';
import { DriveStoragePill, DriveTrashLink } from './DriveStorage';

const GB = 1000 * 1000 * 1000;
const GIB = 1024 ** 3;

/** Shaped as GET /drive/usage answers; driveBytes includes Trash, and is what the account's Drive quota counts. */
const drive = (extra: Partial<DriveUsage> = {}): DriveUsage => ({
  totalBytes: 47.1 * GB, driveBytes: 44.7 * GB, trashBytes: 3.1 * GB, otherBytes: 2.4 * GB, ...extra,
});

let root: Root;
let host: HTMLElement;
const where = { path: '' };
function Where() {
  where.path = useLocation().pathname;
  return null;
}

/** The pill and both Trash links over this Drive usage, with the account's Drive quota where it has one. */
async function render(usage: DriveUsage, quotaBytes: number | null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(driveUsageQuery().queryKey, quotaBytes === null ? usage : { ...usage, quotaBytes });
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/drive']}>
          <DriveStoragePill />
          <DriveTrashLink />
          <DriveTrashLink compact />
          <Where />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

const pill = () => document.querySelector<HTMLButtonElement>('.drive-storage-pill');
const pillOf = () => (pill() ? [pill()!.dataset.level, pill()!.textContent] : null);

describe('Drive storage pill (docs/mocks/drive-settings-to-settings ④)', () => {
  it('no quota: nothing', async () => {
    await render(drive(), null);
    expect(pillOf()).toBeNull();
  });

  it('the Drive at 42% of its quota: nothing', async () => {
    await render(drive({ driveBytes: 21 * GIB }), 50 * GIB);
    expect(pillOf()).toBeNull();
  });

  it('the Drive at 92%: amber, with the percent', async () => {
    await render(drive({ driveBytes: 46 * GIB }), 50 * GIB);
    expect(pillOf()).toEqual(['amber', 'Drive 92% full']);
  });

  it('the Drive full: red, uploads stopped', async () => {
    await render(drive({ driveBytes: Math.round(52.1 * GIB) }), 50 * GIB);
    expect(pillOf()).toEqual(['red', 'Drive full · uploads stopped']);
  });

  it('attachments are never limited: much other data with no Drive quota is nothing', async () => {
    await render(drive({ otherBytes: 900 * GB }), null);
    expect(pillOf()).toBeNull();
  });

  it("the server store near full: amber with the store's percent", async () => {
    await render(drive({ nearQuota: true, storeUsedBytes: 94 * GB, storeQuotaBytes: 100 * GB }), null);
    expect(pillOf()).toEqual(['amber', 'Drive storage 94% full']);
  });

  it('the server store full: red even with the Drive well under its quota', async () => {
    await render(drive({ nearQuota: true, storeUsedBytes: 100 * GB, storeQuotaBytes: 100 * GB }), 500 * GIB);
    expect(pillOf()).toEqual(['red', 'Drive full · uploads stopped']);
  });

  it('opens Settings → Storage', async () => {
    await render(drive({ driveBytes: 46 * GIB }), 50 * GIB);
    await act(async () => pill()!.click());
    expect(where.path).toBe('/settings/storage');
  });
});

describe('Drive Trash links (docs/mocks/drive-settings-to-settings ③)', () => {
  it('the tree row shows what Trash holds and opens /drive/trash', async () => {
    await render(drive(), null);
    const row = document.querySelector<HTMLButtonElement>('.drive-trash-row')!;
    expect(row.textContent).toBe('Trash3.1 GB');
    await act(async () => row.click());
    expect(where.path).toBe('/drive/trash');
  });

  it('the header icon opens /drive/trash', async () => {
    await render(drive(), null);
    await act(async () => document.querySelector<HTMLButtonElement>('button.drive-trash-icon[aria-label="Trash"]')!.click());
    expect(where.path).toBe('/drive/trash');
  });
});
