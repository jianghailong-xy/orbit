import { DesktopOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { encodeId } from '../lib/idCodec';
import './MachineSetupCard.css';
import {
  movedReason,
  passedOverHint,
  type MachinePlacementStory,
  type SkippedMachine,
} from '../lib/machinePlacement';
import { useLocale } from '../lib/locale';

/** Why each other machine could not take a new session that waits on a full one (board workspace-overflow-reasons ②). */
export function OtherMachines({ others }: { others: SkippedMachine[] }) {
  const { t } = useLocale();
  if (others.length === 0) return null;
  return (
    <div className="placement-other-machines">
      <div className="placement-other-machines-title">{t('projects.machineOthers')}</div>
      {others.map((row) => (
        <div className="placement-other-machine" key={row.machineId}>
          <b>{row.name}</b>
          <span>
            {row.reason}{' '}
            <Link to={`/settings/machines/${encodeId(row.runnerId)}`}>{t('projects.machineSettings')}</Link>
          </span>
        </div>
      ))}
    </div>
  );
}

/** The quiet line under a new session's first message when it started on a later machine (board ③). */
export function MovedMachineLine({ story, machine }: { story: Extract<MachinePlacementStory, { kind: 'moved' }>; machine: string }) {
  const { t } = useLocale();
  return (
    <div className="msc-created placement-moved" title={passedOverHint(story.passedOver)}>
      <DesktopOutlined className="msc-created-mark" aria-hidden="true" />
      <span>
        {t('projects.machineStartedOn')} <b>{machine}</b>
      </span>
      <span className="msc-created-sep">·</span>
      <span>{movedReason(story.full, t)}</span>
    </div>
  );
}
