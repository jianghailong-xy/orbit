import type { ComponentProps, ReactNode } from 'react';
import type { HtmlFileRequest } from '../lib/htmlFilePanel';
import { HtmlFilePanel } from './HtmlFileView';
import { SessionSettingsDrawer, type SessionSettingsDrawerProps } from './SessionSettingsDrawer';
import { PanelResizer } from './ui/PanelResizer';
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

/**
 * The workspace console's right-hand column slot: one panel at a time beside (or floating over) the
 * session list + conversation panel — HTML preview, session settings, or the project sessions list
 * (which also hosts a docked task panel via portal).
 */
export function SessionRightColumn({ html, settings, project }: SessionRightColumnProps) {
  if (html.shown && html.file) {
    const overlay = html.crowds && !html.expanded;
    return (
      <>
        {!html.crowds && !html.expanded && (
          <PanelResizer
            {...html.handleProps}
            aria-label="Resize HTML preview"
            className={`session-resizer${html.resizing ? ' resizing' : ''}`}
          />
        )}
        {/* An HTML file a reply linked (docs/mocks/html-preview-panel): the project column's card, in its slot.
            Over the project page it reads "‹ project", which closes the file and the page comes back; ✕ closes both. */}
        <aside
          className={`session-col session-project-column session-html-column${overlay ? ' session-project-column-over panel--float' : ' panel'}${html.expanded ? ' is-expanded' : ''}`}
          style={html.expanded ? undefined : { width: html.width }}
          aria-label={html.file.name}
        >
          <HtmlFilePanel
            file={html.file}
            back={html.back}
            onClose={html.onClose}
            expanded={html.expanded}
            onExpandedChange={html.onExpandedChange}
          />
        </aside>
      </>
    );
  }

  if (settings.shown && settings.props) {
    return (
      <>
        {!settings.crowds && (
          <PanelResizer
            {...settings.handleProps}
            aria-label="Resize settings column"
            className={`session-resizer${settings.resizing ? ' resizing' : ''}`}
          />
        )}
        <SessionSettingsDrawer
          {...settings.props}
          variant="column"
          width={settings.width}
          overlay={settings.crowds}
        />
      </>
    );
  }

  if (project.open && project.projectId) {
    return (
      <>
        {!project.onDemand && (
          <PanelResizer
            {...project.handleProps}
            aria-label="Resize project column"
            className={`session-resizer${project.resizing ? ' resizing' : ''}`}
          />
        )}
        {/* The project's sessions page, moved beside the conversation as it is (owner 2026-11-11,
            docs/mocks/project-sessions-column board 2): the row of the open conversation is the
            selected one, and ✕ folds the column (the button in the title bar brings it back). */}
        <aside
          className={`session-col session-project-column${project.onDemand ? ' session-project-column-over panel--float' : ' panel'}${project.taskColumnShown ? ' is-task-host' : ''}`}
          style={{ width: project.width }}
          aria-label={project.taskColumnShown ? undefined : project.label}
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
        </aside>
      </>
    );
  }

  return null;
}
