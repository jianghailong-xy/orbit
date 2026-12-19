// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import type { useComposerMachine } from '../lib/composerMachine';
import { machinePlacementStory, waitedDescription, waitedTitle, type SkippedMachine } from '../lib/machinePlacement';
import type { CapacityGate } from '../lib/queuedCapacity';
import { ComposerMachinePicker } from './ComposerMachinePicker';
import { MovedMachineLine, OtherMachines } from './MachinePlacementNotes';
import { CapacityHeldTag } from './WorkspaceView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// docs/mocks/workspace-overflow-reasons: Orbit Cloud (8 slots) full, long's Mac mini short of disk.
const cloud: SkippedMachine = { machineId: 'm-cloud', runnerId: '00000000-0000-4000-8000-000000000001', name: 'Orbit Cloud', reason: 'All of its slots are busy.', fullSlots: 8 };
const mini: SkippedMachine = {
  machineId: 'm-mini', runnerId: '00000000-0000-4000-8000-000000000002', name: "long's Mac mini",
  reason: "The checkout has less free disk space than the runner's Keep Free setting (10240 MiB).",
};

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});
function mount(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  act(() => root!.render(<QueryClientProvider client={client}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>));
  return host;
}

describe('why a new session waits on a full machine, or moved', () => {
  it('reads the record: waited when it sits on the full machine, moved when it started elsewhere', () => {
    expect(machinePlacementStory({ workspaceMachineId: 'm-cloud', skippedMachines: [cloud, mini] }))
      .toEqual({ kind: 'waited', full: cloud, others: [mini] });
    expect(machinePlacementStory({ workspaceMachineId: 'm-mini', skippedMachines: [cloud] }))
      .toEqual({ kind: 'moved', full: cloud, passedOver: [cloud] });
    // A record from before slot counts, or no record, tells no story.
    expect(machinePlacementStory({ workspaceMachineId: 'm-mini', skippedMachines: [mini] })).toBeNull();
    expect(machinePlacementStory({ workspaceMachineId: 'm-cloud', skippedMachines: null })).toBeNull();
  });

  it('names the full machine and lists the other machines with a way to their settings', () => {
    expect(waitedTitle(cloud)).toBe('Waiting for a free slot on Orbit Cloud');
    expect(waitedDescription(cloud as SkippedMachine & { fullSlots: number }))
      .toBe("All 8 of Orbit Cloud's slots were busy, and no other machine in this workspace could start it.");
    const el = mount(<OtherMachines others={[mini]} />);
    expect(el.querySelector('.placement-other-machines-title')?.textContent).toBe('Other machines');
    expect(el.querySelector('.placement-other-machine b')?.textContent).toBe("long's Mac mini");
    expect(el.querySelector('.placement-other-machine')?.textContent).toContain('Keep Free setting (10240 MiB).');
    expect(el.querySelector('a')?.textContent).toBe('Machine settings');
    expect(el.querySelector('a')?.getAttribute('href')).toMatch(/^\/settings\/machines\//);
  });

  it('adds the other machines to the runner-full popover', async () => {
    const gate: CapacityGate = { queuedReason: 'runner_at_capacity', queuedActive: 8, queuedLimit: 8 };
    const el = mount(<CapacityHeldTag gate={gate} machine="Orbit Cloud" otherMachines={[mini]} />);
    await act(async () => (el.querySelector('button.chat-runner-updating-reason') as HTMLButtonElement).click());
    expect(document.querySelector('.runner-updating-pop .placement-other-machine b')?.textContent).toBe("long's Mac mini");
  });

  it('says where a moved session started and why, with every machine passed over on hover', () => {
    const el = mount(<MovedMachineLine story={{ kind: 'moved', full: cloud as SkippedMachine & { fullSlots: number }, passedOver: [cloud] }} machine="long's Mac mini" />);
    const line = el.querySelector('.placement-moved')!;
    expect(line.textContent).toBe("Started on long's Mac mini·Orbit Cloud's slots were all busy");
    expect(line.getAttribute('title')).toBe('Orbit Cloud: All of its slots are busy.');
  });

  it('marks the composer pill Full when the automatic pick would wait for a slot', () => {
    const machine = (id: string, name: string) => ({
      id, runnerId: `r-${id}`, schedulingMode: 'AUTO', cloneState: 'READY', runner: { id: `r-${id}`, name, online: true },
    });
    const machines = [machine('m-cloud', 'Orbit Cloud'), machine('m-mini', 'Mac mini')];
    const placement = {
      machines, override: undefined, recommended: machines[0], refusal: null, runnerId: 'r-m-cloud', choose: () => {},
      reasons: [{ machineId: 'm-mini', reason: mini.reason }], full: { busy: 8, waiting: 9, total: 8 },
    } as unknown as ReturnType<typeof useComposerMachine>;
    const el = mount(<ComposerMachinePicker placement={placement} onChange={() => {}} />);
    const pill = el.querySelector('.composer-machine-pill')!;
    expect(pill.querySelector('.composer-machine-full')?.textContent).toBe('Full');
    expect(pill.getAttribute('title')).toBe(
      'Runs on Orbit Cloud. All 8 slots are busy, so this session waits for one. No other machine can take it; open the menu to see why.',
    );
    // Without `full` the pill reads as before.
    const calm = mount(<ComposerMachinePicker placement={{ ...placement, full: null }} onChange={() => {}} />);
    expect(calm.querySelector('.composer-machine-full')).toBeNull();
  });
});
