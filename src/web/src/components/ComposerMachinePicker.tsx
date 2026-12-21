import { DesktopOutlined, PushpinFilled, WarningOutlined } from '@ant-design/icons';
import { machineName } from '../lib/machineSetup';
import { useLocale } from '../lib/locale';
import { managedRowOf, useManagedRunner } from '../lib/managedRunner';
import type { useComposerMachine } from '../lib/composerMachine';
import { Select } from './ui/Select';

export function ComposerMachinePicker({ placement, onChange }: {
  placement: ReturnType<typeof useComposerMachine>;
  onChange: (machineId: string | null) => void;
}) {
  const { t } = useLocale();
  const { managed } = useManagedRunner();
  const { machines, recommended, override, reasons, refusal } = placement;
  // Full only describes the automatic pick: a pinned session waits on the machine its owner chose.
  const full = override ? null : placement.full;
  if (machines.length < 2) return null;
  const nameOf = (m: typeof machines[number]) => machineName(m.runner, managed?.status.runnerId, t);
  // The pill names the machine, with an icon for scope: the selection word stays the mode pill's
  // alone (Fable review, 2026-12-15). Pinned and automatic share the name, so the pin glyph tells
  // them apart; with no recommendation (a refusal or before the first read) the pill warns.
  const placementState = override ? 'pinned' : recommended ? 'auto' : 'refused';
  const label = override ? nameOf(override) : recommended ? nameOf(recommended) : t('sessions.pickerMachineNone');
  const ariaLabel = override
    ? t('sessions.pickerMachinePinned', { machine: label })
    : recommended
      ? t(full ? 'sessions.pickerMachineAutoFull' : 'sessions.pickerMachineAuto', { machine: label })
      : t('sessions.pickerMachineChoose');
  const tooltip = override
    ? t('sessions.pickerMachinePinnedTip', { machine: label })
    : recommended && full
      ? t('sessions.pickerMachineFullTip', { machine: label, total: String(full.total) })
    : recommended
      ? t('sessions.pickerMachineAutoTip', { machine: label })
      : (refusal?.message ?? t('sessions.pickerMachineNoneTip'));
  const autoDetail = refusal?.message
    ?? (recommended && (full
      ? t('sessions.pickerMachineNowFull', { machine: nameOf(recommended), total: String(full.total) })
      : t('sessions.pickerMachineNowFirst', { machine: nameOf(recommended) })));
  const options = [
    { value: 'auto', label: t('sessions.pickerMachineForMe'), title: autoDetail || undefined },
    ...machines.map(m => {
      const presence = managedRowOf(managed, m.runnerId, t)?.label ?? t(m.runner.online ? 'common.online' : 'common.offline');
      const clone = m.cloneState === 'FAILED' ? t('sessions.pickerMachineCloneFailed') : m.cloneState === 'CLONING' ? t('sessions.pickerMachineCloning') : null;
      const reason = full && m.id === recommended?.id
        ? [t('sessions.pickerMachineAllBusy', { total: String(full.total) }), full.waiting ? t('sessions.pickerMachineWaiting', { count: String(full.waiting) }) : null].filter(Boolean).join(' · ')
        : reasons?.find(row => row.machineId === m.id)?.reason;
      const detail = [presence, clone, m.schedulingMode === 'MANUAL' ? t('sessions.pickerMachineManual') : reason].filter(Boolean).join(' · ');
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
        {full && <span className="composer-machine-full">{t('sessions.pickerMachineFull')}</span>}
      </span>}
      renderOption={option => <span className="composer-machine-option">{option.label}
        {option.title && <small>{option.title}</small>}</span>}
      onValueChange={value => onChange(value === 'auto' ? null : value)} />
  </span>;
}
