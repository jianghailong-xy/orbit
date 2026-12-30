import { lazy } from 'react';
import type { ProjectDependencyGraphResponse } from '../lib/projectDependencyGraph';
import { LazyBoundary } from './ErrorBoundary';
import { Tooltip } from './ui/Tooltip';
import './ui/Typography.css';
import { useLocale } from '../lib/locale';

/**
 * The project's dependency picture, as a section of its page.
 *
 * The panorama header above carries counts that summarize this same graph. The task list — the
 * same tasks as an indented topological plan — is a SEPARATE section further down
 * the page, not the other half of a toggle: 82.5% of tasks in this database have at most one
 * prerequisite, so the list stays the exact reading at any size, while the picture is what makes a
 * mesh legible. Both are worth having, one after the other, and neither is a mode the reader has
 * to select to see.
 *
 * Only tasks tied to another by a dependency are drawn (`linkedProjectGraph`): a scattered task has no
 * place in an ordering, and the list has it.
 *
 * ## No node count is too many to draw
 *
 * This section used to refuse a project over 30 tasks and print the reason instead of the picture.
 * That is no longer a rule: a reader who opens a 118-task project and is told the drawing would be
 * unreadable is given neither the drawing nor a way to judge that for themselves. The graph draws
 * whatever the server serves, and the reading a big plan needs — the whole shape at once, then a
 * part of it up close — is what the canvas's fit-to-view, its full-screen mode and its mini map
 * are for.
 *
 * The one cap that remains is the server's: `GET /projects/:id/dependency-graph` answers with at
 * most `PROJECT_DEPENDENCY_GRAPH_MAX_NODES` (500) tasks and sets `truncated` when it bites, which
 * the graph says on the canvas. Past that size the task list below is the complete reading.
 */

// React Flow + dagre are heavy and the project page is a frequent one. The graph module is behind
// this boundary and nothing on the page's own import path reaches it, so the section costs the
// first paint nothing — the same arrangement TaskDetailPanel uses for the task-rooted graph.
const LazyProjectDependencyGraph = lazy(async () => {
  const module = await import('./ProjectDependencyGraph');
  return { default: module.ProjectDependencyGraph };
});

/** The section: a heading, and the graph under it. `data` draws a graph already in hand (a public
 *  project page's) rather than reading the project's; `footnote` is a line under it. */
export function ProjectTasksGraph({
  projectId,
  data,
  footnote,
}: {
  projectId: string;
  data?: ProjectDependencyGraphResponse;
  footnote?: string;
}) {
  const { t } = useLocale();
  return (
    <div style={{ marginBottom: 24 }}>
      {/* The legend belongs here, at a size a reader can read. It used to be a 10.5px chip pinned
          into the bottom corner of the canvas, permanently, for a fact that is learned once. */}
      <div className="pdg-section-head">
        <h4 className="orbit-typography pdg-section-title" style={{ margin: 0 }}>
          {t('projects.projectTaskGraph')}
        </h4>
        <Tooltip content={t('projects.projectTaskGraphLegend')} truncatedOnly side="bottom">
          <span className="pdg-legend">
            {t('projects.projectTaskGraphLegend')}
          </span>
        </Tooltip>
      </div>

      <LazyBoundary
        fallback={
          <div style={{ padding: 48, textAlign: 'center' }} data-testid="project-graph-loading" />
        }
        failed={null}
      >
        <LazyProjectDependencyGraph projectId={projectId} data={data} linkedOnly />
      </LazyBoundary>
      {footnote ? <div className="pdg-footnote">{footnote}</div> : null}
    </div>
  );
}
