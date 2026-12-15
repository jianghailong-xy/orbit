// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';

/** Add a machine: the picker lists each unattached machine with its status, and Orbit Cloud, when it can be
 *  added, comes first and is the one chosen. */

vi.mock('../../lib/managedRunner', () => ({
  useManagedRunner: () => ({ managed: null, settled: true }),
  managedRowOf: () => null,
}));

const { WorkspaceMachinesPanel } = await import('./WorkspaceMachinesPanel');

let root: Root;
let container: HTMLDivElement;
afterEach(() => { act(() => root.unmount()); container.remove(); document.body.innerHTML = ''; });

it('puts Orbit Cloud first and picks it', async () => {
  const runners = [
    { id: 'r1', name: 'HPC', online: true, capabilities: ['os:linux'] },
    { id: 'r2', name: 'old-mac', online: false, capabilities: ['os:darwin'] },
    { id: 'r3', name: 'orbit-cloud-xyz', online: true, managed: true },
  ];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<QueryClientProvider client={new QueryClient()}>
      <WorkspaceMachinesPanel id="w" name="orbit" machines={[]} runners={runners as never} editable openAdd />
    </QueryClientProvider>);
  });
  const trigger = document.querySelector<HTMLElement>('[aria-labelledby="wm-machine-label"]')!;
  expect(trigger.textContent).toBe('Orbit CloudOnline');
  expect(document.body.textContent).toContain('Orbit clones the repository onto Orbit Cloud.');
  await act(async () => { trigger.click(); });
  const options = [...document.querySelectorAll('[role="option"]')].map(o => o.textContent);
  expect(options).toEqual(['Orbit CloudOnline', 'HPCLinuxOnline', 'old-macmacOSOffline']);
  expect(document.querySelector('[role="option"] .wm-status-ready')).not.toBeNull();
  expect([...document.querySelectorAll('[role="option"] .wm-choice-dot')].map(d => d.className))
    .toEqual(['wm-choice-dot wm-status-ready', 'wm-choice-dot wm-status-ready', 'wm-choice-dot wm-status-off']);
});
