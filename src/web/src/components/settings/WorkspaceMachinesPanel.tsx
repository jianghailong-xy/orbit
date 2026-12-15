import { useState } from 'react';
import { MoreOutlined } from '@ant-design/icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { api } from '../../api';
import { OS_LABEL } from '../../lib/atMentions';
import { homeShortPath, isManagedRunner, machineName } from '../../lib/machineSetup';
import { managedRowOf, useManagedRunner } from '../../lib/managedRunner';
import { useCloneHeard } from '../../lib/workspaceClone';
import { reorderedWorkspaceIds } from '../../lib/workspaceOrder';
import type { Runner } from '../TasksSidePanel';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Input } from '../ui/Input';
import { Menu } from '../ui/Menu';
import { Select } from '../ui/Select';
import { SettingsCard, SettingsSection } from './SettingsBlocks';
import './WorkspaceMachines.css';

export interface MachineAttachment {
  id: string;
  runnerId: string;
  runner: Runner;
  workDir: string | null;
  schedulingMode: 'AUTO' | 'MANUAL';
  cloneState: 'PENDING' | 'CLONING' | 'FAILED' | 'READY' | null;
  cloneError?: string | null;
}

const lastNote = 'Cannot remove the last machine. Delete the workspace instead.';
const routingTips = {
  AUTO: 'Auto: new sessions can land here, in priority order.',
  MANUAL: 'Manual only: runs sessions only when someone picks this machine.',
};
type Change = { method: 'POST' | 'PATCH' | 'DELETE'; path: string; body?: object };
type Tone = 'ready' | 'off' | 'busy' | 'error';

/** "Claude", "OpenCode": a runner's `provider:` capability as people read it. */
const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity', dsh: 'DeepSeek Harness',
  cursor: 'Cursor', grok: 'Grok', kimi: 'Kimi',
};
const providerName = (slug: string) => PROVIDER_NAMES[slug] ?? slug.charAt(0).toUpperCase() + slug.slice(1);

/** One status for a machine (board docs/mocks/workspace-settings-redesign): its presence when it is not up,
 *  its clone while that is not done, else Ready — a managed runner says its own word instead. */
function machineStatus(machine: MachineAttachment, editable: boolean, presence: string, progress: number | null): { label: string; tone: Tone } {
  const { runner, cloneState } = machine;
  if (!runner.online) return { label: presence, tone: 'off' };
  if (editable && cloneState === 'FAILED') return { label: 'Clone failed', tone: 'error' };
  if (editable && cloneState === 'CLONING') return { label: progress != null ? `Cloning ${progress}%` : 'Cloning…', tone: 'busy' };
  if (editable && cloneState === 'PENDING') return { label: 'Waiting to clone', tone: 'busy' };
  return { label: presence === 'Online' ? 'Ready' : presence, tone: 'ready' };
}

function MachineRow({ machine, editable, rank, last, busy, progress, change }: {
  machine: MachineAttachment; editable: boolean; rank: number | null; last: boolean; busy: boolean;
  progress: number | null; change: (request: Change) => void;
}) {
  const { managed } = useManagedRunner();
  const { runner, cloneState } = machine;
  const name = machineName(runner, managed?.status.runnerId);
  const presence = managedRowOf(managed, runner.id)?.label ?? (runner.online ? 'Online' : 'Offline');
  const sort = useSortable({ id: machine.id, disabled: busy || !editable || last });
  const caps = runner.capabilities ?? [];
  const os = caps.find(cap => cap.startsWith('os:'))?.slice(3);
  const providers = caps.filter(cap => cap.startsWith('provider:')).map(cap => providerName(cap.slice(9)));
  const status = machineStatus(machine, editable, presence, progress);
  const failed = editable && cloneState === 'FAILED';
  return <div className={sort.isDragging ? 'wm-row wm-dragging' : 'wm-row'} ref={sort.setNodeRef} role="group" aria-label={name}
    style={{ transform: CSS.Transform.toString(sort.transform), transition: sort.transition }}>
    {editable && !last ? <button type="button" className="wm-handle" ref={sort.setActivatorNodeRef}
      {...sort.attributes} {...sort.listeners} aria-label={`Reorder ${name}`}>⠿</button> : <span />}
    {editable && <span className={rank ? 'wm-rank' : 'wm-rank wm-rank-off'}
      title={rank ? `Priority ${rank}` : 'Manual only: Auto never picks it'}>{rank ?? '–'}</span>}
    <div className="wm-info">
      <div className="wm-name"><strong>{name}</strong>{os && <span className="wm-os">{OS_LABEL[os] ?? os}</span>}</div>
      <div className={failed ? 'wm-detail wm-detail-error' : 'wm-detail'}>
        {failed ? <>{machine.cloneError ? `Couldn't clone: ${machine.cloneError}` : "Couldn't clone the repository."}{' '}
          <Button size="small" disabled={busy}
            onClick={() => change({ method: 'POST', path: '/' + machine.id + '/clone/retry' })}>Retry</Button></>
          : <><code title={machine.workDir ?? undefined}>{homeShortPath(machine.workDir ?? '')}</code>
            {providers.length > 0 && <span title={providers.join(', ')}> · {providers.join(', ')}</span>}</>}
      </div>
    </div>
    <span className={`wm-status wm-status-${status.tone}`}>{status.label}</span>
    {editable && <>
      <select aria-label={name + ' routing'} value={machine.schedulingMode} disabled={busy}
        title={routingTips[machine.schedulingMode]}
        onChange={e => change({ method: 'PATCH', path: '/' + machine.id, body: { schedulingMode: e.target.value } })}>
        <option value="AUTO" title={routingTips.AUTO}>Auto</option>
        <option value="MANUAL" title={routingTips.MANUAL}>Manual only</option>
      </select>
      <Menu align="end" tooltip="More" disabled={busy}
        items={[{ key: 'remove', label: 'Remove from workspace', danger: true, disabled: last,
          title: last ? lastNote : undefined, onSelect: () => change({ method: 'DELETE', path: '/' + machine.id }) }]}
        trigger={<Button icon={<MoreOutlined />} aria-label={`More for ${name}`} />} />
    </>}
  </div>;
}

const MANAGED_TONE: Readonly<Record<string, Tone>> = { ready: 'ready', progress: 'busy', idle: 'off', attention: 'error' };

/** A machine in Add a machine's picker, drawn as the Machines rows are (docs/mocks/workspace-settings-redesign):
 *  its name and OS, its providers under them in the open list, and its status dot and word at the end. */
function MachineChoice({ runner, open }: { runner: Runner | undefined; open?: boolean }) {
  const { managed } = useManagedRunner();
  if (!runner) return null;
  const row = managedRowOf(managed, runner.id);
  const tone = row ? MANAGED_TONE[row.tone] : runner.online ? 'ready' : 'off';
  const caps = runner.capabilities ?? [];
  const os = caps.find(cap => cap.startsWith('os:'))?.slice(3);
  const providers = caps.filter(cap => cap.startsWith('provider:')).map(cap => providerName(cap.slice(9)));
  return <span className="wm-choice">
    <span className="wm-choice-info">
      <span className="wm-name"><span className="wm-choice-name">{machineName(runner, managed?.status.runnerId)}</span>
        {os && <span className="wm-os">{OS_LABEL[os] ?? os}</span>}</span>
      {open && providers.length > 0 && <span className="wm-choice-detail">{providers.join(', ')}</span>}
    </span>
    <span className={`wm-status wm-status-${tone}`}>{row?.label ?? (runner.online ? 'Online' : 'Offline')}</span>
  </span>;
}

export function WorkspaceMachinesPanel({ id, name, machines, runners, editable, openAdd = false }: {
  id: string; name: string; machines: MachineAttachment[]; runners: Runner[]; editable: boolean; openAdd?: boolean;
}) {
  const qc = useQueryClient();
  const { managed } = useManagedRunner();
  const heard = useCloneHeard(id);
  const [adding, setAdding] = useState(openAdd && editable);
  const [selected, select] = useState('');
  const [existing, setExisting] = useState(false);
  const [folder, setFolder] = useState('');
  // Orbit Cloud leads when it can be added; the rest keep the order the machines list gives them.
  const available = runners.filter(r => !machines.some(m => m.runnerId === r.id))
    .sort((a, b) => Number(!isManagedRunner(a, managed?.status.runnerId)) - Number(!isManagedRunner(b, managed?.status.runnerId)));
  const target = available.find(r => r.id === selected) ?? available[0];
  const mutation = useMutation({
    mutationFn: ({ method, path, body }: Change) => api('/workspaces/' + id + '/machines' + path, { method, body }),
    onSuccess: (_, request) => { if (!request.path) setAdding(false); },
    onSettled: () => qc.invalidateQueries({ queryKey: ['workspaces'] }),
  });
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const busy = mutation.isPending;
  const error = mutation.error && <p role="alert">{mutation.error.message}</p>;
  const openAdding = () => { mutation.reset(); select(''); setExisting(false); setFolder(''); setAdding(true); };
  let rank = 0;
  return <SettingsSection title="Machines" className="workspace-section-machines"
    action={editable && <Button size="small" onClick={openAdding}>+ Add machine</Button>}
    description={editable && machines.length > 1
      ? 'Drag to reorder. Auto uses the first eligible machine in priority order.' : !editable ? 'Manage where this workspace runs.' : undefined}>
    {machines.length > 0 ? <SettingsCard>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({ active, over }) => {
        const machineIds = over && reorderedWorkspaceIds(machines, String(active.id), String(over.id));
        if (editable && !busy && machineIds) mutation.mutate({ method: 'POST', path: '/reorder', body: { machineIds } });
      }}>
        <SortableContext items={machines} strategy={verticalListSortingStrategy}>
          {machines.map((machine, index) => <MachineRow key={machine.id} machine={machine} editable={editable}
            rank={machine.schedulingMode === 'AUTO' ? ++rank : null} last={machines.length === 1} busy={busy} change={mutation.mutate}
            progress={!index && heard?.state === 'CLONING' ? heard.progress : null} />)}
        </SortableContext>
      </DndContext>
    </SettingsCard> : editable && <p className="settings-section-description">No machines attached. Add a machine to start new sessions in this workspace.</p>}
    {!editable && <small className="wm-note">Local-folder workspaces run on one machine.</small>}
    {!adding && error}
    <Dialog open={adding} onClose={() => setAdding(false)} busy={busy} title="Add a machine" description={'Attach another machine to ' + name + '.'}
      footer={<><Button disabled={busy} onClick={() => setAdding(false)}>Cancel</Button>
        <Button variant="primary" disabled={!target || (existing && !folder.trim())} loading={busy}
          onClick={() => target && mutation.mutate({ method: 'POST', path: '', body: { runnerId: target.id, ...(existing && { workDir: folder.trim() }) } })}>Add</Button></>}>
      <div className="wm-stack">
        <div className="wm-stack"><span id="wm-machine-label">Machine</span>
        <Select aria-labelledby="wm-machine-label" className="wm-machine-select" value={target?.id ?? null} disabled={busy || !target}
          placeholder="No unattached machines" onValueChange={value => value && select(value)}
          options={available.map(r => ({ value: r.id, label: machineName(r, managed?.status.runnerId) }))}
          renderValue={value => <MachineChoice runner={available.find(r => r.id === value)} />}
          renderOption={option => <MachineChoice open runner={available.find(r => r.id === option.value)} />} /></div>
        <label><input type="radio" name="wm-source" checked={!existing} onChange={() => setExisting(false)} /> Clone automatically</label>
        <label><input type="radio" name="wm-source" checked={existing} onChange={() => setExisting(true)} /> Use existing folder</label>
        {existing ? <label className="wm-stack">Folder<Input value={folder} onChange={e => setFolder(e.target.value)} /><small>Choose a folder under home or the repos root.</small></label>
          : target && <small>Orbit clones the repository onto {machineName(target, managed?.status.runnerId)}.</small>}
        {error}
      </div>
    </Dialog>
  </SettingsSection>;
}
