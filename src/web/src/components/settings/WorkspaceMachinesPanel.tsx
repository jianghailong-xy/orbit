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
import { useLocale } from '../../lib/locale';
import type { Runner } from '../TasksSidePanel';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Input } from '../ui/Input';
import { Menu } from '../ui/Menu';
import { Select } from '../ui/Select';
import { SettingsCard, SettingsSection } from './SettingsBlocks';
import { type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];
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

const lastNote = 'projects.machinePanelLastMachine';
const routingTips = {
  AUTO: 'projects.machinePanelAutoHint',
  MANUAL: 'projects.machinePanelManualHint',
} as const;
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
function machineStatus(machine: MachineAttachment, editable: boolean, presence: string, progress: number | null, t: TranslateFn): { label: string; tone: Tone } {
  const { runner, cloneState } = machine;
  if (!runner.online) return { label: presence, tone: 'off' };
  if (editable && cloneState === 'FAILED') return { label: t('sessions.pickerMachineCloneFailed'), tone: 'error' };
  if (editable && cloneState === 'CLONING') return { label: progress != null ? t('projects.machinePanelCloningPercent', { progress: String(progress) }) : t('projects.machinePanelCloning'), tone: 'busy' };
  if (editable && cloneState === 'PENDING') return { label: t('settings.machineSetupCloneWaiting'), tone: 'busy' };
  return { label: presence === t('settings.runnerOnline') ? t('projects.landingPageReady') : presence, tone: 'ready' };
}

function MachineRow({ machine, editable, rank, last, busy, progress, change }: {
  machine: MachineAttachment; editable: boolean; rank: number | null; last: boolean; busy: boolean;
  progress: number | null; change: (request: Change) => void;
}) {
  const { t } = useLocale();
  const { managed } = useManagedRunner();
  const { runner, cloneState } = machine;
  const name = machineName(runner, managed?.status.runnerId, t);
  const presence = managedRowOf(managed, runner.id, t)?.label ?? (runner.online ? t('settings.runnerOnline') : t('settings.runnerOffline'));
  const sort = useSortable({ id: machine.id, disabled: busy || !editable || last });
  const caps = runner.capabilities ?? [];
  const os = caps.find(cap => cap.startsWith('os:'))?.slice(3);
  const providers = caps.filter(cap => cap.startsWith('provider:')).map(cap => providerName(cap.slice(9)));
  const status = machineStatus(machine, editable, presence, progress, t);
  const failed = editable && cloneState === 'FAILED';
  return <div className={sort.isDragging ? 'wm-row wm-dragging' : 'wm-row'} ref={sort.setNodeRef} role="group" aria-label={name}
    style={{ transform: CSS.Transform.toString(sort.transform), transition: sort.transition }}>
    {editable && !last ? <button type="button" className="wm-handle" ref={sort.setActivatorNodeRef}
      {...sort.attributes} {...sort.listeners} aria-label={t('common.reorderItem', { name })}>⠿</button> : <span />}
    {editable && <span className={rank ? 'wm-rank' : 'wm-rank wm-rank-off'}
      title={rank ? t('projects.machinePanelPriority', { rank: String(rank) }) : t('projects.machinePanelManualNever')}>{rank ?? '–'}</span>}
    <div className="wm-info">
      <div className="wm-name"><strong>{name}</strong>{os && <span className="wm-os">{OS_LABEL[os] ?? os}</span>}</div>
      <div className={failed ? 'wm-detail wm-detail-error' : 'wm-detail'}>
        {failed ? <>{machine.cloneError ? t('projects.machinePanelCloneFailedWhy', { error: machine.cloneError }) : t('projects.machinePanelCloneFailed')}{' '}
          <Button size="small" disabled={busy}
            onClick={() => change({ method: 'POST', path: '/' + machine.id + '/clone/retry' })}>{t('common.retry')}</Button></>
          : <><code title={machine.workDir ?? undefined}>{homeShortPath(machine.workDir ?? '')}</code>
            {providers.length > 0 && <span title={providers.join(', ')}> · {providers.join(', ')}</span>}</>}
      </div>
    </div>
    <span className={`wm-status wm-status-${status.tone}`}>{status.label}</span>
    {editable && <>
      <select aria-label={t('projects.machinePanelRouting', { name })} value={machine.schedulingMode} disabled={busy}
        title={t(routingTips[machine.schedulingMode])}
        onChange={e => change({ method: 'PATCH', path: '/' + machine.id, body: { schedulingMode: e.target.value } })}>
        <option value="AUTO" title={t(routingTips.AUTO)}>{t('sessions.pickerModeAuto')}</option>
        <option value="MANUAL" title={t(routingTips.MANUAL)}>{t('sessions.pickerMachineManual')}</option>
      </select>
      <Menu align="end" tooltip={t('projects.startMore')} disabled={busy}
        items={[{ key: 'remove', label: t('projects.machinePanelRemove'), danger: true, disabled: last,
          title: last ? t(lastNote) : undefined, onSelect: () => change({ method: 'DELETE', path: '/' + machine.id }) }]}
        trigger={<Button icon={<MoreOutlined />} aria-label={t('settings.storageFilesMoreFor', { name })} />} />
    </>}
  </div>;
}

const MANAGED_TONE: Readonly<Record<string, Tone>> = { ready: 'ready', progress: 'busy', idle: 'off', attention: 'error' };

/** A machine in Add a machine's picker and Create workspace's Run on, drawn as the Machines rows are (docs/mocks/workspace-settings-redesign):
 *  its name and OS, its providers under them in the open list, and its status dot and word at the end. */
export function MachineChoice({ runner, open }: { runner: Runner | undefined; open?: boolean }) {
  const { t } = useLocale();
  const { managed } = useManagedRunner();
  if (!runner) return null;
  const row = managedRowOf(managed, runner.id, t);
  const tone = row ? MANAGED_TONE[row.tone] : runner.online ? 'ready' : 'off';
  const caps = runner.capabilities ?? [];
  const os = caps.find(cap => cap.startsWith('os:'))?.slice(3);
  const providers = caps.filter(cap => cap.startsWith('provider:')).map(cap => providerName(cap.slice(9)));
  return <span className="wm-choice">
    <span className="wm-choice-info">
      <span className="wm-name"><span className="wm-choice-name">{machineName(runner, managed?.status.runnerId, t)}</span>
        {os && <span className="wm-os">{OS_LABEL[os] ?? os}</span>}</span>
      {open && providers.length > 0 && <span className="wm-choice-detail">{providers.join(', ')}</span>}
    </span>
    <span className={`wm-status wm-status-${tone}`}>{row?.label ?? (runner.online ? t('settings.runnerOnline') : t('settings.runnerOffline'))}</span>
  </span>;
}

export function WorkspaceMachinesPanel({ id, name, machines, runners, editable, openAdd = false }: {
  id: string; name: string; machines: MachineAttachment[]; runners: Runner[]; editable: boolean; openAdd?: boolean;
}) {
  const { t } = useLocale();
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
  return <SettingsSection title={t('settings.groupMachines')} className="workspace-section-machines"
    action={editable && <Button size="small" onClick={openAdding}>{t('projects.machinePanelAdd')}</Button>}
    description={editable && machines.length > 1
      ? t('projects.machinePanelDragHint') : !editable ? t('projects.machinePanelManageHint') : undefined}>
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
    </SettingsCard> : editable && <p className="settings-section-description">{t('sessions.consoleMachinesNone')}</p>}
    {!editable && <small className="wm-note">{t('projects.machinePanelLocalOne')}</small>}
    {!adding && error}
    <Dialog open={adding} onClose={() => setAdding(false)} busy={busy} title={t('settings.addMachine')} description={t('projects.machinePanelAttachTo', { workspace: name })}
      footer={<><Button disabled={busy} onClick={() => setAdding(false)}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={!target || (existing && !folder.trim())} loading={busy}
          onClick={() => target && mutation.mutate({ method: 'POST', path: '', body: { runnerId: target.id, ...(existing && { workDir: folder.trim() }) } })}>{t('sessions.composerAdd')}</Button></>}>
      <div className="wm-stack">
        <div className="wm-stack"><span id="wm-machine-label">{t('settings.secretsColMachine')}</span>
        <Select aria-labelledby="wm-machine-label" className="wm-machine-select" value={target?.id ?? null} disabled={busy || !target}
          placeholder={t('projects.machinePanelNoneLeft')} onValueChange={value => value && select(value)}
          options={available.map(r => ({ value: r.id, label: machineName(r, managed?.status.runnerId, t) }))}
          renderValue={value => <MachineChoice runner={available.find(r => r.id === value)} />}
          renderOption={option => <MachineChoice open runner={available.find(r => r.id === option.value)} />} /></div>
        <label><input type="radio" name="wm-source" checked={!existing} onChange={() => setExisting(false)} /> {t('projects.machinePanelCloneAuto')}</label>
        <label><input type="radio" name="wm-source" checked={existing} onChange={() => setExisting(true)} /> {t('projects.machinePanelUseFolder')}</label>
        {existing ? <label className="wm-stack">{t('settings.machineSetupFolder')}<Input value={folder} onChange={e => setFolder(e.target.value)} /><small>{t('projects.machinePanelFolderHint')}</small></label>
          : target && <small>{t('projects.machinePanelClonesOnto', { machine: machineName(target, managed?.status.runnerId, t) })}</small>}
        {error}
      </div>
    </Dialog>
  </SettingsSection>;
}
