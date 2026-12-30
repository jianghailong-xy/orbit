import { Fragment, type JSX } from 'react';
import type { ProjectStartSettingKey, ProjectStartSettings } from '@orbit/shared';
import { runSettingsParts } from '../lib/projectStart';
import { useLocale } from '../lib/locale';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';

/**
 * The settings a start left a project running with, in one line — the receipt of the start and
 * the "Project started" card both carry it — with every setting that is not what the coordinator
 * suggested marked where it stands, so whoever reads the line can tell what the owner changed.
 */
export function RunSettingsSummary({
  settings,
  differs = [],
  className,
}: {
  settings: ProjectStartSettings;
  /** The settings that are not what the start was asked for (`differsFromRequest`). */
  differs?: readonly ProjectStartSettingKey[];
  className: string;
}): JSX.Element {
  const { t } = useLocale();
  const parts = runSettingsParts(settings, differs, t);
  return (
    <div className={className}>
      {parts.map((part, index) => (
        <Fragment key={part.key}>
          {index > 0 ? ' · ' : null}
          {part.differs ? (
            <Tooltip content={t('projects.startRunSettingDiffers')} delay={TEXT_TOOLTIP_DELAY_MS}>
              <b className="run-settings-changed">
                {part.text}
                <span className="sr-only">{` (${t('projects.startRunSettingDiffers')})`}</span>
              </b>
            </Tooltip>
          ) : (
            <span>{part.text}</span>
          )}
        </Fragment>
      ))}
    </div>
  );
}
