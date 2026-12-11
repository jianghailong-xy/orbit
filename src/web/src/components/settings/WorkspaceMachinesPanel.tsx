import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { api } from '../../api';
import { OS_LABEL } from '../../lib/atMentions';
import { homeShortPath, machineName } from '../../lib/machineSetup';
import { managedRowOf, useManagedRunner } from '../../lib/managedRunner';
import { useCloneHeard } from '../../lib/workspaceClone';
import { reorderedWorkspaceIds } from '../../lib/workspaceOrder';
import type { Runner } from '../TasksSidePanel';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Input } from '../ui/Input';
import { SettingsSection } from './SettingsBlocks';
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

const cloneLabels = { PENDING: 'Pending', CLONING: 'Cloning', FAILED: 'Failed', READY: 'Ready' };
const lastNote = 'Cannot remove the last machine. Delete the workspace instead.';
type Change = { method: 'POST' | 'PATCH' | 'DELETE'; path: string; body?: object };

function MachineRow({ machine, editable, first, last, busy, progress, change }: {
  machine: MachineAttachment; editable: boolean; first: boolean; last: boolean; busy: boolean;
  progress: number | null; change: (request: Change) => void;
}) {
  const { managed } = useManagedRunner();
  const { runner, cloneState } = machine;
  const name = machineName(runner, managed?.status.runnerId);
  const presence = managedRowOf(managed, runner.id)?.label ?? (runner.online ? 'Online' : 'Offline');
  const sort = useSortable({ id: machine.id, disabled: busy || !editable || last });
  const caps = runner.capabilities ?? [];
  const chips = caps.filter(cap => !cap.includes('/v') && !cap.endsWith('-v1'));
  return <article className={sort.isDragging ? 'wm-card wm-dragging' : 'wm-card'} ref={sort.setNodeRef} aria-label={name}
    style={{ transform: CSS.Transform.toString(sort.transform), transition: sort.transition }}>
    {editable && !last && <button type="button" className="wm-handle" ref={sort.setActivatorNodeRef}
      {...sort.attributes} {...sort.listeners} aria-label={`Reorder ${name}`}>⠿</button>}
    <div className="wm-info">
      <div className="wm-line"><strong>{name}</strong>{chips.map(cap =>
        <Badge key={cap}>{cap.startsWith('os:') ? OS_LABEL[cap.slice(3)] ?? cap.slice(3) : cap}</Badge>)}
        {editable && first && <Badge tone="info">1st priority</Badge>}
      </div>
      <code title={machine.workDir ?? undefined}>{homeShortPath(machine.workDir ?? '')}</code>
      <div className="wm-line"><Badge tone={runner.online ? 'success' : 'default'}>{presence}</Badge>
        {editable && cloneState && <Badge tone={cloneState === 'FAILED' ? 'error' : cloneState === 'READY' ? 'success' : 'warning'}>
          {cloneLabels[cloneState]}{cloneState === 'CLONING' && progress != null && ` ${progress}%`}
        </Badge>}
        {editable && cloneState === 'FAILED' && <Button size="small" disabled={busy} title={machine.cloneError ?? undefined}
          onClick={() => change({ method: 'POST', path: '/' + machine.id + '/clone/retry' })}>Retry</Button>}
      </div>
    </div>
    {editable && <div className="wm-line wm-actions">
      <select aria-label={name + ' routing'} value={machine.schedulingMode} disabled={busy}
        onChange={e => change({ method: 'PATCH', path: '/' + machine.id, body: { schedulingMode: e.target.value } })}>
        <option value="AUTO">Auto</option><option value="MANUAL">Manual only</option>
      </select>
      <span title={last ? lastNote : undefined}><Button size="small" disabled={busy || last} aria-describedby={last ? 'wm-last' : undefined}
        onClick={() => change({ method: 'DELETE', path: '/' + machine.id })}>Remove</Button></span>
    </div>}
  </article>;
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
  const available = runners.filter(r => !machines.some(m => m.runnerId === r.id));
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
  return <SettingsSection title="Machines" description={editable && machines.length
    ? 'Drag to reorder. Auto uses the first eligible machine in priority order.' : 'Manage where this workspace runs.'}>
    <div className="wm-stack">
      {editable && <div className="wm-line wm-summary"><strong>{machines.length
        ? `${machines.length} attached machine${machines.length === 1 ? '' : 's'}`
        : 'No machines attached. Add a machine to start new sessions in this workspace.'}</strong>
        <Button variant="primary" onClick={() => { mutation.reset(); select(''); setExisting(false); setFolder(''); setAdding(true); }}>+ Add machine</Button>
      </div>}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({ active, over }) => {
        const machineIds = over && reorderedWorkspaceIds(machines, String(active.id), String(over.id));
        if (editable && !busy && machineIds) mutation.mutate({ method: 'POST', path: '/reorder', body: { machineIds } });
      }}>
        <SortableContext items={machines} strategy={verticalListSortingStrategy}>
          {machines.map((machine, index) => <MachineRow key={machine.id} machine={machine} editable={editable}
            first={!index} last={machines.length === 1} busy={busy} change={mutation.mutate}
            progress={!index && heard?.state === 'CLONING' ? heard.progress : null} />)}
        </SortableContext>
      </DndContext>
      {!editable ? <small>Local-folder workspaces run on one machine.</small> : machines.length === 1
        ? <small id="wm-last">{lastNote}</small> : machines.length > 1 && <small>Manual-only machines run sessions only when explicitly selected.</small>}
      {!adding && error}
    </div>
    <Dialog open={adding} onClose={() => setAdding(false)} busy={busy} title="Add a machine" description={'Attach another machine to ' + name + '.'}
      footer={<><Button disabled={busy} onClick={() => setAdding(false)}>Cancel</Button>
        <Button variant="primary" disabled={!target || (existing && !folder.trim())} loading={busy}
          onClick={() => target && mutation.mutate({ method: 'POST', path: '', body: { runnerId: target.id, ...(existing && { workDir: folder.trim() }) } })}>Add</Button></>}>
      <div className="wm-stack">
        <label className="wm-stack">Machine <select value={target?.id ?? ''} disabled={busy || !target} onChange={e => select(e.target.value)}>
          {!target && <option>No unattached machines</option>}
          {available.map(r => <option key={r.id} value={r.id}>{machineName(r, managed?.status.runnerId)} · {managedRowOf(managed, r.id)?.label ?? (r.online ? 'Online' : 'Offline')}</option>)}
        </select></label>
        <label><input type="radio" name="wm-source" checked={!existing} onChange={() => setExisting(false)} /> Clone automatically</label>
        <label><input type="radio" name="wm-source" checked={existing} onChange={() => setExisting(true)} /> Use existing folder</label>
        {existing ? <label className="wm-stack">Folder<Input value={folder} onChange={e => setFolder(e.target.value)} /><small>Choose a folder under home or the repos root.</small></label>
          : target && <small>Orbit clones the repository onto {machineName(target, managed?.status.runnerId)}.</small>}
        {error}
      </div>
    </Dialog>
  </SettingsSection>;
}
