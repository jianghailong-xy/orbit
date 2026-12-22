import { DesktopOutlined, PushpinFilled, WarningOutlined } from '@ant-design/icons';
import { machineName } from '../lib/machineSetup';
import { managedRowOf, useManagedRunner } from '../lib/managedRunner';
import type { useComposerMachine } from '../lib/composerMachine';
import { Select } from './ui/Select';

export function ComposerMachinePicker({ placement, onChange }: {
  placement: ReturnType<typeof useComposerMachine>;
  onChange: (machineId: string | null) => void;
}) {
  const { managed } = useManagedRunner();
  const { machines, recommended, override, reasons, refusal } = placement;
  // Full only describes the automatic pick: a pinned session waits on the machine its owner chose.
  const full = override ? null : placement.full;
  if (machines.length < 2) return null;
  const nameOf = (m: typeof machines[number]) => machineName(m.runner, managed?.status.runnerId);
  // The pill names the machine, with an icon for scope: the selection word stays the mode pill's
  // alone (Fable review, 2026-12-15). Pinned and automatic share the name, so the pin glyph tells
  // them apart; with no recommendation (a refusal or before the first read) the pill warns.
  const placementState = override ? 'pinned' : recommended ? 'auto' : 'refused';
  const label = override ? nameOf(override) : recommended ? nameOf(recommended) : 'No machine ready';
  const ariaLabel = override
    ? `Runs on ${label}, pinned`
    : recommended
      ? `Runs on ${label}, picked automatically${full ? ', all slots busy' : ''}`
      : 'No machine ready. Choose a machine';
  const tooltip = override
    ? `Runs on ${label}, pinned to this machine.`
    : recommended && full
      ? `Runs on ${label}. All ${full.total} slots are busy, so this session waits for one. No other machine can take it; open the menu to see why.`
    : recommended
      ? `Runs on ${label}. Orbit picks the first ready machine for this model; choose one to pin it.`
      : (refusal?.message ?? 'No machine ready. Choose a machine to run this session on.');
  const autoDetail = refusal?.message
    ?? (recommended && (full
      ? `Now: ${nameOf(recommended)} · all ${full.total} slots busy, so it waits for one. No other machine can take it.`
      : `Now: ${nameOf(recommended)} · first ready machine in priority order`));
  const options = [
    { value: 'auto', label: 'Pick for me', title: autoDetail || undefined },
    ...machines.map(m => {
      const presence = managedRowOf(managed, m.runnerId)?.label ?? (m.runner.online ? 'Online' : 'Offline');
      const clone = m.cloneState === 'FAILED' ? 'Clone failed' : m.cloneState === 'CLONING' ? 'Cloning' : null;
      const reason = full && m.id === recommended?.id
        ? [`All ${full.total} slots busy`, full.waiting ? `${full.waiting} waiting` : null].filter(Boolean).join(' · ')
        : reasons?.find(row => row.machineId === m.id)?.reason;
      const detail = [presence, clone, m.schedulingMode === 'MANUAL' ? 'Manual only' : reason].filter(Boolean).join(' · ');
      return { value: m.id, label: nameOf(m), title: detail };
    }),
  ];
  return <span className={`composer-pill composer-machine-pill${placementState === 'refused' ? ' is-warning' : ''}`}
    data-placement={placementState} title={tooltip}>
    <Select aria-label={ariaLabel} size="small" variant="borderless" showArrow={false} side="top" matchTriggerWidth={false}
      value={override?.id ?? 'auto'} options={options}
      renderValue={() => <span className="composer-machine-value">
        {placementState === 'refused'
          ? <WarningOutlined aria-hidden className="composer-machine-icon" />
          : <DesktopOutlined aria-hidden className="composer-machine-icon" />}
        <span className="composer-machine-name">{label}</span>
        {override && <PushpinFilled aria-hidden className="composer-machine-pin" />}
        {full && <span className="composer-machine-full">Full</span>}
      </span>}
      renderOption={option => <span className="composer-machine-option">{option.label}
        {option.title && <small>{option.title}</small>}</span>}
      onValueChange={value => onChange(value === 'auto' ? null : value)} />
  </span>;
}
