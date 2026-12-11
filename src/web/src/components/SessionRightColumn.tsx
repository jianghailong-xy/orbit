import type { ComponentProps, ReactNode } from 'react';
import type { HtmlFileRequest } from '../lib/htmlFilePanel';
import { HtmlFilePanel } from './HtmlFileView';
import { SessionSettingsDrawer, type SessionSettingsDrawerProps } from './SessionSettingsDrawer';
import { SidePanel } from './ui/SidePanel';
import { Spinner } from './ui/Spinner';

export interface SessionRightColumnProps {
  html: {
    shown: boolean;
    file: HtmlFileRequest | null;
    crowds: boolean;
    expanded: boolean;
    onExpandedChange: (expanded: boolean) => void;
    width: number;
    resizing: boolean;
    handleProps: ComponentProps<'div'>;
    back: { label: string; onBack: () => void } | null;
    onClose: () => void;
  };
  settings: {
    shown: boolean;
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
    taskColumnShown: boolean;
    setTaskHost: (el: HTMLDivElement | null) => void;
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
export function SessionRightColumn({ html, settings, project }: SessionRightColumnProps) {
  if (html.shown && html.file) {
    const overlay = html.crowds && !html.expanded;
    return (
      <SidePanel
        mode={overlay ? 'over' : 'docked'}
        onClose={html.onClose}
        resize={html.expanded ? undefined : sessionResize(html, 'Resize HTML preview')}
        className={`session-col session-project-column session-html-column${overlay ? ' session-project-column-over' : ''}${html.expanded ? ' is-expanded' : ''}`}
        width={html.expanded ? undefined : html.width}
        label={html.file.name}
      >
        <HtmlFilePanel
          file={html.file}
          back={html.back}
          onClose={html.onClose}
          expanded={html.expanded}
          onExpandedChange={html.onExpandedChange}
        />
      </SidePanel>
    );
  }

  if (settings.shown && settings.props) {
    return (
      <SessionSettingsDrawer
        {...settings.props}
        resize={sessionResize(settings, 'Resize settings column')}
        variant="column"
        width={settings.width}
        overlay={settings.crowds}
      />
    );
  }

  if (project.open && project.projectId) {
    return (
      <SidePanel
        mode={project.onDemand ? 'over' : 'docked'}
        onClose={project.onClose}
        resize={sessionResize(project, 'Resize project column')}
        className={`session-col session-project-column${project.onDemand ? ' session-project-column-over' : ''}${project.taskColumnShown ? ' is-task-host' : ''}`}
        width={project.width}
        label={project.taskColumnShown ? undefined : project.label}
      >
        {/* A task docked beside the conversation draws here, in the project column's place (TaskOverPagePanel
            portals into it): the column stays, its width and its divider with it, and its head leads back. */}
        {project.taskColumnShown ? (
          <div className="session-project-task-host" ref={project.setTaskHost} />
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
