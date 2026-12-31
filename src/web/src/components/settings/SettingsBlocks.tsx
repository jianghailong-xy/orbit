import { useContext, useId, type MouseEventHandler, type ReactNode } from 'react';
import { SettingChangedLineSlot } from './SettingChangedLine';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from '../ui/Tooltip';
import './Settings.css';

/** A page's own heading in the right-hand column: its name, a line under it, and an optional action on its right. */
export function SettingsHeader({
  title,
  description,
  action,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className="settings-header">
      <div className="settings-header-text">
        <h1 className="settings-header-title">{title}</h1>
        {description != null && <p className="settings-header-description">{description}</p>}
      </div>
      {action != null && <div className="settings-header-action">{action}</div>}
    </header>
  );
}

/**
 * The pieces every Settings page is drawn from (docs/mocks/settings-redesign): a section with a title
 * (and an optional action on its right), a rounded card under it, and in the card one setting per row —
 * its name and a one-line description on the left, its control on the right.
 */
export const DANGER_ZONE = 'Danger Zone';

export function SettingsSection({
  id,
  title,
  description,
  action,
  danger = false,
  className,
  children,
}: {
  id?: string;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  /** Red section heading for destructive operations (Danger Zone). */
  danger?: boolean;
  /** A page's own name for the section, beside settings-section. */
  className?: string;
  children: ReactNode;
}) {
  const titleId = useId();
  const classes = ['settings-section', danger && 'settings-section--danger', className].filter(Boolean).join(' ');
  return (
    <section id={id} className={classes} aria-labelledby={titleId}>
      <div className="settings-section-head">
        <h2 className="settings-section-title" id={titleId}>
          {title}
        </h2>
        {action != null && <div className="settings-section-action">{action}</div>}
      </div>
      {description != null && <p className="settings-section-description">{description}</p>}
      {children}
    </section>
  );
}

export function SettingsCard({ children }: { children: ReactNode }) {
  return <div className="settings-card">{children}</div>;
}

export function SettingsRow({
  title,
  description,
  control,
  tooltip,
  anchor,
  onClick,
}: {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  /** The full text, where the description is a shortened one: said when the pointer rests on the control. */
  tooltip?: string;
  /** The row's name on its page: Settings' search opens the page at it and flashes it. */
  anchor?: string;
  /** A row that opens something from a press anywhere on it. Keyboard users reach the same place through
   *  the row's own control, so the row itself stays out of the tab order. */
  onClick?: MouseEventHandler<HTMLDivElement>;
}) {
  const ChangedLine = useContext(SettingChangedLineSlot);
  return (
    <div className={onClick ? 'settings-row settings-row--link' : 'settings-row'} data-setting-anchor={anchor} onClick={onClick}>
      <div className="settings-row-text">
        <div className="settings-row-title">{title}</div>
        {description != null && <div className="settings-row-description">{description}</div>}
        {ChangedLine && anchor ? <ChangedLine anchor={anchor} /> : null}
      </div>
      {control != null && (
        <Tooltip content={tooltip} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
          <div className="settings-row-control">
            {control}
          </div>
        </Tooltip>
      )}
    </div>
  );
}
