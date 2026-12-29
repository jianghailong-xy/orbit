import { useRightSlot } from '../lib/rightSlot';
import type { ComponentProps, ReactNode } from 'react';
import type { HtmlFileRequest } from '../lib/htmlFilePanel';
import { HtmlFilePanel } from './HtmlFileView';
import { SessionSettingsDrawer, type SessionSettingsDrawerProps } from './SessionSettingsDrawer';
import { SidePanel } from './ui/SidePanel';
import { Spinner } from './ui/Spinner';

export interface SessionRightColumnProps {
  setDetailHost: (el: HTMLDivElement | null) => void;
  html: {
    file: HtmlFileRequest | null;
    crowds: boolean;
    expanded: boolean;
    onExpandedChange: (expanded: boolean) => void;
    width: number;
    resizing: boolean;
    handleProps: ComponentProps<'div'>;
    onClose: () => void;
  };
  settings: {
    props: SessionSettingsDrawerProps | null;
    width: number;
    resizing: boolean;
    handleProps: ComponentProps<'div'>;
    crowds: boolean;
  };
  project: {
    open: boolean;
    projectId: string | null;
    onDemand: boolean;
    onClose: () => void;
    width: number;
    resizing: boolean;
    handleProps: ComponentProps<'div'>;
    canHostTask: boolean;
    setSlotHost: (el: HTMLDivElement | null) => void;
    label: string;
    renderHead: () => ReactNode;
    renderItems: () => ReactNode;
    loading: boolean;
  };
}

function sessionResize(panel: { handleProps: ComponentProps<'div'>; resizing: boolean }, label: string) {
  return { handleProps: {
    ...panel.handleProps,
    className: `session-resizer${panel.resizing ? ' resizing' : ''}`,
    'aria-label': label,
  } };
}

/**
 * The workspace console's right-hand column slot: one panel at a time beside (or floating over) the
 * session list + conversation panel — HTML preview, session settings, or the project sessions list
 * (which also hosts a docked task panel via portal).
 */
export function SessionRightColumn({ html, settings, project, setDetailHost }: SessionRightColumnProps) {
  const { top, below, returnedFrom, back } = useRightSlot();
  const active = top?.id;
  const showingHtml = active === 'html';
  const suspended = below?.id;
  const settingsWidth = project.open ? project.width : settings.width;
  const settingsResize = project.open ? sessionResize(project, 'Resize project column') : sessionResize(settings, 'Resize settings column');
  const htmlInProject = project.open && !html.expanded;
  const preview = html.file && (
    <HtmlFilePanel file={html.file} onClose={html.onClose}
      expanded={html.expanded} onExpandedChange={html.onExpandedChange} />
  );
  if ((showingHtml || suspended === 'html') && !htmlInProject && html.file) {
    const overlay = html.crowds && !html.expanded;
    return (
      <SidePanel
        mode={overlay ? 'over' : 'docked'}
        onClose={showingHtml ? html.onClose : undefined}
        resize={html.expanded ? undefined : sessionResize(html, 'Resize HTML preview')}
        className={`session-col session-project-column session-html-column${overlay ? ' session-project-column-over' : ''}${html.expanded ? ' is-expanded' : ''}${showingHtml ? '' : ' is-task-host'}`}
        width={html.expanded ? undefined : html.width}
        label={showingHtml ? html.file.name : undefined}
      >
        {showingHtml ? preview : <div className="session-project-task-host" ref={setDetailHost} />}
      </SidePanel>
    );
  }

  if (suspended === 'settings') {
    return <SidePanel mode={settings.crowds ? 'over' : 'docked'} width={settingsWidth}
      className="session-col is-task-host" resize={settingsResize}>
      <div className="session-project-task-host" ref={setDetailHost} />
    </SidePanel>;
  }
  if (active === 'settings' && settings.props) {
    return (
      <SessionSettingsDrawer
        {...settings.props}
        resize={settingsResize}
        variant="column"
        width={settingsWidth}
        overlay={settings.crowds}
      />
    );
  }

  if (project.open && project.projectId && (active !== 'task' || project.canHostTask)) {
    const hosting = active !== 'project';
    return (
      <SidePanel
        mode={project.onDemand ? 'over' : 'docked'}
        onClose={active === 'landing' ? back : hosting ? undefined : project.onClose}
        resize={sessionResize(project, 'Resize project column')}
        className={`session-col session-project-column${project.onDemand ? ' session-project-column-over' : ''}${hosting && !showingHtml ? ' is-task-host' : ''}${!hosting && (returnedFrom === 'landing' || returnedFrom === 'task') ? ' is-back-to-list' : ''}`}
        width={project.width}
        label={hosting ? undefined : project.label}
      >
        {/* A task docked beside the conversation, or a landing's details, draws here, in the project column's
            place (TaskOverPagePanel and LandingDetailsPanel portal into it): the column stays, its width and its divider with it, and its head leads back. */}
        {showingHtml ? preview : hosting ? (
          <div className="session-project-task-host" ref={project.setSlotHost} />
        ) : (
          <>
            {project.renderHead()}
            <div className="workspace-sessions session-col-list autohide-scrollbar">
              {project.renderItems()}
              {project.loading && (
                <div className="session-list-more">
                  <Spinner size="small" />
                </div>
              )}
            </div>
          </>
        )}
      </SidePanel>
    );
  }

  return null;
}
