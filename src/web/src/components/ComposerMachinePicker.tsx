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
  if (machines.length < 2) return null;
  const nameOf = (m: typeof machines[number]) => machineName(m.runner, managed?.status.runnerId);
  const auto = recommended ? `Auto · ${nameOf(recommended)}` : 'Auto';
  const label = override ? nameOf(override) : auto;
  const options = [
    { value: 'auto', label: 'Auto (priority order)', title: refusal?.message ?? (recommended && `Recommended: ${nameOf(recommended)}`) },
    ...machines.map(m => {
      const presence = managedRowOf(managed, m.runnerId)?.label ?? (m.runner.online ? 'Online' : 'Offline');
      const clone = m.cloneState === 'FAILED' ? 'Clone failed' : m.cloneState === 'CLONING' ? 'Cloning' : null;
      const reason = reasons?.find(row => row.machineId === m.id)?.reason;
      const detail = [presence, clone, m.schedulingMode === 'MANUAL' ? 'Manual only' : reason].filter(Boolean).join(' · ');
      return { value: m.id, label: nameOf(m), title: detail };
    }),
  ];
  return <span className="composer-pill composer-machine-pill">
    <Select aria-label={`Machine: ${label}`} size="small" variant="borderless" side="top" matchTriggerWidth={false}
      value={override?.id ?? 'auto'} options={options} renderValue={() => label}
      renderOption={option => <span className="composer-machine-option">{option.label}
        <small>{option.title}</small></span>}
      onValueChange={value => onChange(value === 'auto' ? null : value)} />
  </span>;
}
