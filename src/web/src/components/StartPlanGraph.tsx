import { FullscreenOutlined } from '@ant-design/icons';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ProjectDependencyGraphResponse } from '../lib/projectDependencyGraph';
import { useLocale } from '../lib/locale';
import { ProjectDependencyGraph, START_STRIP_CEILING, startPlanGraphFits } from './ProjectDependencyGraph';

/**
 * The start card's Plan as the project page's task graph (docs/design/start-card-system.md §4).
 * Reached only through the card's `lazy()` boundary, like the project page's own graph, so React Flow
 * and dagre cost a conversation nothing until a start card asks for them.
 *
 * A plan that fits the card's width legibly (`startPlanGraphFits`) is drawn whole: top to bottom,
 * fitted, as tall as it needs to be, a picture the wheel scrolls past. One that does not is drawn on
 * its frontier: in the wide start dialog's plan column (`column`) as the project page draws a plan
 * too big to fit, to pan and zoom; in one column as a fixed-height preview that opens the graph full
 * screen when pressed (`StartTaskGraph`). `fallback` — the plan by level — stands only where there is
 * no graph to draw: a folded or truncated read in one column. Whether a graph is on screen is told to
 * the card (`onDrawn`), whose section head and links follow it.
 */
export default function StartPlanGraph({
  projectId,
  data,
  fallback,
  onDrawn,
  column = false,
}: {
  projectId: string;
  data: ProjectDependencyGraphResponse;
  /** What the Plan says when there is no graph to draw: the plan by level. */
  fallback: ReactNode;
  /** The plan has a scrolling column of its own (the wide start dialog). */
  column?: boolean;
  /** A stable function. Told `false` when this goes, too. */
  onDrawn: (drawn: boolean) => void;
}) {
  const { t } = useLocale();
  const box = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => setWidth(node.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // The canvas sits inside a one-pixel border on either side.
  const fits = useMemo(() => startPlanGraphFits(data, width - 2, START_STRIP_CEILING), [data, width]);
  const explorable = !fits && column && width > 0;
  const previewed = !fits && !column && width > 0 && !data.folded && !data.truncated && data.marks.length > 0;
  const drawn = fits || explorable || previewed;
  useEffect(() => {
    onDrawn(drawn);
  }, [drawn, onDrawn]);
  useEffect(() => () => onDrawn(false), [onDrawn]);
  // The wrapper is measured either way; it takes the graph's spacing only around the graph, so the
  // list lies exactly where it lay before this module loaded.
  return (
    <div ref={box} className={explorable ? 'start-card-graph is-explorable' : drawn ? 'start-card-graph' : undefined}>
      {fits ? (
        <ProjectDependencyGraph
          projectId={projectId}
          data={data}
          direction="TB"
          embedded
          stripCeiling={START_STRIP_CEILING}
        />
      ) : explorable ? (
        <ProjectDependencyGraph projectId={projectId} data={data} direction="TB" frontierAtTop />
      ) : previewed ? (
        <div className="start-card-graph-preview">
          {/* Under the press, so its marks are not presses of their own for a keyboard either. */}
          <div inert>
            <ProjectDependencyGraph projectId={projectId} data={data} direction="TB" preview frontierAtTop />
          </div>
          <button type="button" className="start-card-graph-open" onClick={() => setOpen(true)}>
            <span className="tdg-maximize" aria-hidden="true">
              <FullscreenOutlined />
            </span>
            <span className="start-card-graph-open-words">{t('projects.startOpenWholeGraph')}</span>
          </button>
        </div>
      ) : (
        fallback
      )}
      {/* Beside the press, not inside it: the dialog's own presses would bubble back into it. */}
      {open ? <StartTaskGraph projectId={projectId} data={data} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

/** The project page's task graph full screen: from the plan's preview, or from the plan by level. */
export function StartTaskGraph({
  projectId,
  data,
  onClose,
}: {
  projectId: string;
  data: ProjectDependencyGraphResponse;
  onClose: () => void;
}) {
  return <ProjectDependencyGraph projectId={projectId} data={data} fullScreenOnly onClose={onClose} />;
}
