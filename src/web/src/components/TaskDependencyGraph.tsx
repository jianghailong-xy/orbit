import { AimOutlined, CloseOutlined, FullscreenOutlined } from '@ant-design/icons';
import dagre from '@dagrejs/dagre';
import {
  Background,
  ControlButton,
  Controls,
  getViewportForBounds,
  Handle,
  MarkerType,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewportStore,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type FocusEvent,
} from 'react';
import {
  getFocusPathSets,
  getTaskDependencyEdgeState,
  getTaskDependencyVisualState,
  normalizeTaskDependencyGraph,
  projectTaskDependencyGraph,
  taskDependencyEdgeKey,
  viewportAfterDependencyGraphLayout,
  type TaskDependencyBranchAggregate,
  type NormalizedTaskDependencyGraph,
  type TaskDependencyGraphNode,
  type TaskDependencyGraphResponse,
  type TaskDependencyVisualState,
  fitPadding,
} from '../lib/taskDependencyGraph';
import { useLocale } from '../lib/locale';
import { useMediaQuery } from '../lib/useMediaQuery';
import { TaskStatusPill, taskStatusPillText } from './TaskStatusPill';
import { Dialog } from './ui/Dialog';
import { Popconfirm } from './ui/Popconfirm';
import { Tooltip } from './ui/Tooltip';

const NODE_WIDTH = 204;
const NODE_HEIGHT = 76;
const MEASURED_NODE_DIMENSIONS = { width: NODE_WIDTH, height: NODE_HEIGHT } as const;
const MIN_ZOOM = 0.25;
const MAX_FIT_ZOOM = 1;
const MIN_READABLE_ZOOM = 0.75;
// React Flow disables pointer events on wrappers for nodes that are neither selectable nor
// draggable and have no node-level click handler. These nodes deliberately meet all three
// conditions, but their custom contents contain buttons, so opt the wrappers back into hit
// testing. Without this, task links, dependency removal, and progressive expansion only work
// when invoked programmatically, not from a real pointer click.
const INTERACTIVE_NODE_STYLE = { pointerEvents: 'all' } as const;

interface DependencyGraphRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DependencyGraphViewportPlan {
  viewport: { x: number; y: number; zoom: number };
  requiresPanning: boolean;
}

export function dependencyGraphNodeIsVisible(
  viewport: { x: number; y: number; zoom: number },
  nodePosition: { x: number; y: number },
  canvasSize: { width: number; height: number },
  inset = 16,
): boolean {
  const left = viewport.x + nodePosition.x * viewport.zoom;
  const top = viewport.y + nodePosition.y * viewport.zoom;
  return (
    left >= inset &&
    top >= inset &&
    left + NODE_WIDTH * viewport.zoom <= canvasSize.width - inset &&
    top + NODE_HEIGHT * viewport.zoom <= canvasSize.height - inset
  );
}

/** Fit a readable graph in full; otherwise keep the current task readable and centered. */
export function viewportForFocusedDependencyGraph(
  graphBounds: DependencyGraphRect,
  focusPosition: { x: number; y: number },
  canvasSize: { width: number; height: number },
  padding: number,
): DependencyGraphViewportPlan | null {
  if (canvasSize.width <= 0 || canvasSize.height <= 0) return null;
  const fittedViewport = getViewportForBounds(
    graphBounds,
    canvasSize.width,
    canvasSize.height,
    MIN_ZOOM,
    MAX_FIT_ZOOM,
    fitPadding(padding),
  );
  if (fittedViewport.zoom >= MIN_READABLE_ZOOM) {
    return { viewport: fittedViewport, requiresPanning: false };
  }

  return {
    viewport: {
      x: canvasSize.width / 2 - (focusPosition.x + NODE_WIDTH / 2) * MIN_READABLE_ZOOM,
      y: canvasSize.height / 2 - (focusPosition.y + NODE_HEIGHT / 2) * MIN_READABLE_ZOOM,
      zoom: MIN_READABLE_ZOOM,
    },
    requiresPanning: true,
  };
}

interface DependencyNodeData extends Record<string, unknown> {
  task: TaskDependencyGraphNode;
  isFocus: boolean;
  isDirect: boolean;
  hasIncoming: boolean;
  hasOutgoing: boolean;
  vertical: boolean;
  removing: boolean;
  onOpenTask: (taskId: string) => void;
  onRemoveDependency?: (taskId: string) => void;
  onHighlight: (taskId: string | null) => void;
}

type DependencyFlowNode = Node<DependencyNodeData, 'taskDependency'>;

interface DependencyAggregateNodeData extends Record<string, unknown> {
  aggregate: TaskDependencyBranchAggregate;
  vertical: boolean;
  expanding: boolean;
  busy: boolean;
  onExpand: (aggregate: TaskDependencyBranchAggregate) => void;
}

type DependencyAggregateFlowNode = Node<DependencyAggregateNodeData, 'taskDependencyAggregate'>;

// `complete` is --success, not --success-solid, on purpose. These edges are bare lines with no
// label or icon, so hue is the only channel unless we add one: against --error-solid the solid
// green collapses under deuteranopia to OKLab dE(x100) 3.6 light / 4.0 dark (31.7 to normal
// vision, which is why review never catches it), where --success reads 8.7 / 7.2. Do not "unify
// on solid" here — --success-solid and --warning-solid sit 2.4 apart under protanopia, which is
// safe only where an icon or text co-encodes the state, and edges have neither. Dark deuteranopia
// still lands under the ~8 discrimination floor, so colour alone is never enough: EDGE_DASH gives
// `failed` a second, colour-independent channel. All of it is measured in statusPalette.test.ts.
export const EDGE_COLORS: Record<TaskDependencyVisualState, string> = {
  complete: 'var(--success)',
  active: 'var(--brand)',
  queued: 'var(--brand-border)',
  failed: 'var(--error-solid)',
  pending: 'var(--text-4)',
};

/**
 * Shape encoding per state, applied on top of EDGE_COLORS. Long enough to stay legible when the
 * graph is zoomed out, and deliberately not the aggregate edge's '5 4' so a failed dependency
 * never reads as a collapsed branch.
 */
const EDGE_DASH: Partial<Record<TaskDependencyVisualState, string>> = {
  failed: '7 4',
};

export function DependencyNode({ data }: NodeProps<DependencyFlowNode>) {
  const { t } = useLocale();
  const state = getTaskDependencyVisualState(data.task);
  const label = taskStatusPillText(data.task, t);
  return (
    <div
      className={`tdg-node state-${state}${data.isFocus ? ' is-focus' : ''}`}
      onMouseEnter={() => data.onHighlight(data.task.id)}
      onMouseLeave={() => data.onHighlight(null)}
    >
      {data.hasIncoming && (
        <Handle type="target" position={data.vertical ? Position.Top : Position.Left} isConnectable={false} />
      )}
      <Tooltip content={t('projects.depOpenTask', { title: data.task.title })}>
        <button
          type="button"
          className="tdg-node-main nodrag nopan"
          onClick={() => data.onOpenTask(data.task.id)}
          onFocus={() => data.onHighlight(data.task.id)}
          onBlur={() => data.onHighlight(null)}
          aria-label={data.isFocus
            ? t('projects.depNodeCurrent', { title: data.task.title, status: label })
            : `${data.task.title}, ${label}`}
        >
          <span className="tdg-node-title-row">
            <span className="tdg-node-title">{data.task.title}</span>
            {data.isFocus && <span className="tdg-current-tag">{t('projects.depListCurrent')}</span>}
          </span>
          <TaskStatusPill
            status={data.task.status}
            running={data.task.running}
            queued={data.task.queued}
            queuedOnHold={data.task.queuedOnHold}
            runReason={data.task.runReason}
          />
        </button>
      </Tooltip>
      {data.isDirect && !data.isFocus && data.onRemoveDependency && (
        <Popconfirm
          title={t('projects.depRemoveTitle')}
          description={t('projects.depRemoveDetail')}
          confirmText={t('projects.taskRemove')}
          danger
          disabled={data.removing}
          onConfirm={() => data.onRemoveDependency?.(data.task.id)}
          trigger={
            <RemovePrerequisiteButton
              type="button"
              className="tdg-node-remove nodrag nopan"
              disabled={data.removing}
              aria-label={t('projects.depRemoveLabel', { title: data.task.title })}
            />
          }
        />
      )}
      {data.hasOutgoing && (
        <Handle type="source" position={data.vertical ? Position.Bottom : Position.Right} isConnectable={false} />
      )}
    </div>
  );
}

/** A component rather than a wrapped element, so the confirmation's trigger props reach the button
 *  through the tooltip. */
function RemovePrerequisiteButton(props: ComponentPropsWithRef<'button'>) {
  const { t } = useLocale();
  return (
    <Tooltip content={t('projects.depRemoveDirect')}>
      <button {...props}>
        <CloseOutlined />
      </button>
    </Tooltip>
  );
}

function DependencyAggregateNode({ data }: NodeProps<DependencyAggregateFlowNode>) {
  const { t } = useLocale();
  const { aggregate } = data;
  const count = String(aggregate.remainingCount);
  const next = String(aggregate.nextBatchCount);
  const isPrerequisiteGroup = aggregate.direction === 'prerequisites';
  const atServerLimit = aggregate.remote && aggregate.loadedRemainingCount === 0 && !aggregate.cursor;
  const actionLabel = data.expanding
    ? t('common.loading')
    : data.busy
      ? t('projects.depAggregateWait')
      : atServerLimit
        ? t('projects.depAggregateLimit')
        : t('projects.depAggregateNext', { count: next });
  return (
    <div className="tdg-aggregate-node">
      {!isPrerequisiteGroup && (
        <Handle type="target" position={data.vertical ? Position.Top : Position.Left} isConnectable={false} />
      )}
      <button
        type="button"
        className="tdg-aggregate-main nodrag nopan"
        onClick={() => data.onExpand(aggregate)}
        disabled={data.busy || atServerLimit}
        aria-label={
          atServerLimit
            ? t(isPrerequisiteGroup ? 'projects.depAggregatePrerequisitesLimit' : 'projects.depAggregateDependentsLimit', { count })
            : t(isPrerequisiteGroup ? 'projects.depAggregatePrerequisitesNext' : 'projects.depAggregateDependentsNext', { next, count })
        }
      >
        <span className="tdg-aggregate-count">
          {t(isPrerequisiteGroup ? 'projects.depAggregatePrerequisites' : 'projects.depAggregateDependents', { count })}
        </span>
        <span className="tdg-aggregate-action">{actionLabel}</span>
      </button>
      {isPrerequisiteGroup && (
        <Handle type="source" position={data.vertical ? Position.Bottom : Position.Right} isConnectable={false} />
      )}
    </div>
  );
}

const NODE_TYPES = {
  taskDependency: DependencyNode,
  taskDependencyAggregate: DependencyAggregateNode,
};

/** Highlight the shortest weak (direction-agnostic) path to the focused task. In a `both`
 * snapshot a hovered node may be downstream or lateral, so walking only outgoing edges would
 * never reach the focus. Edge arrows still retain their prerequisite -> dependent direction. */
export function pathBetweenNodeAndFocus(
  graph: NormalizedTaskDependencyGraph,
  startId: string | null,
): { nodeIds: Set<string>; edgeKeys: Set<string> } | null {
  if (!startId || !graph.nodeById.has(startId)) return null;
  // The current task is already visually anchored. Highlighting every edge when it is hovered
  // causes a full-canvas flash without revealing any additional relationship.
  if (startId === graph.focusTaskId) return null;

  const visited = new Set<string>([startId]);
  const previous = new Map<string, { from: string; edgeKey: string }>();
  const pending = [startId];
  for (let index = 0; index < pending.length && !visited.has(graph.focusTaskId); index += 1) {
    const currentId = pending[index];
    const adjacent = [
      ...(graph.incomingByTaskId.get(currentId) ?? []).map((sourceTaskId) => ({
        id: sourceTaskId,
        edgeKey: taskDependencyEdgeKey({ sourceTaskId, targetTaskId: currentId }),
      })),
      ...(graph.outgoingByTaskId.get(currentId) ?? []).map((targetTaskId) => ({
        id: targetTaskId,
        edgeKey: taskDependencyEdgeKey({ sourceTaskId: currentId, targetTaskId }),
      })),
    ];
    for (const neighbor of adjacent) {
      if (visited.has(neighbor.id)) continue;
      visited.add(neighbor.id);
      previous.set(neighbor.id, { from: currentId, edgeKey: neighbor.edgeKey });
      pending.push(neighbor.id);
    }
  }

  const nodeIds = new Set<string>([startId]);
  const edgeKeys = new Set<string>();
  let cursor = graph.focusTaskId;
  while (cursor !== startId) {
    const step = previous.get(cursor);
    if (!step) return { nodeIds, edgeKeys };
    nodeIds.add(cursor);
    edgeKeys.add(step.edgeKey);
    cursor = step.from;
  }
  return { nodeIds, edgeKeys };
}

function layoutPositions(
  graph: NormalizedTaskDependencyGraph,
  aggregates: readonly TaskDependencyBranchAggregate[],
  vertical: boolean,
): ReadonlyMap<string, { x: number; y: number }> {
  const layout = new dagre.graphlib.Graph().setDefaultEdgeLabel(() => ({}));
  layout.setGraph({
    rankdir: vertical ? 'TB' : 'LR',
    ranksep: vertical ? 46 : 52,
    nodesep: 24,
    marginx: 24,
    marginy: 24,
  });
  for (const task of graph.nodes) layout.setNode(task.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  for (const aggregate of aggregates) {
    layout.setNode(aggregate.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  }
  for (const edge of graph.edges) layout.setEdge(edge.sourceTaskId, edge.targetTaskId);
  for (const aggregate of aggregates) {
    if (aggregate.direction === 'prerequisites') {
      layout.setEdge(aggregate.id, aggregate.parentTaskId);
    } else {
      layout.setEdge(aggregate.parentTaskId, aggregate.id);
    }
  }
  dagre.layout(layout);
  return new Map(
    [...graph.nodes.map((task) => task.id), ...aggregates.map((aggregate) => aggregate.id)].map(
      (id) => {
        const position = layout.node(id) as { x: number; y: number };
        return [id, { x: position.x - NODE_WIDTH / 2, y: position.y - NODE_HEIGHT / 2 }];
      },
    ),
  );
}

export function buildDependencyFlowElements(
  graph: NormalizedTaskDependencyGraph,
  aggregates: readonly TaskDependencyBranchAggregate[],
  positions: ReadonlyMap<string, { x: number; y: number }>,
  vertical: boolean,
  directPrerequisiteIds: ReadonlySet<string>,
  highlighted: ReturnType<typeof pathBetweenNodeAndFocus>,
  onOpenTask: (taskId: string) => void,
  onRemoveDependency: ((taskId: string) => void) | undefined,
  removingTaskId: string | null,
  onHighlight: (taskId: string | null) => void,
  onExpand: (aggregate: TaskDependencyBranchAggregate) => void,
  expandingBranchKey: string | null,
): { nodes: Array<DependencyFlowNode | DependencyAggregateFlowNode>; edges: Edge[] } {
  const taskNodes: DependencyFlowNode[] = graph.nodes.map((task) => {
    const isFocus = task.id === graph.focusTaskId;
    return {
      id: task.id,
      type: 'taskDependency',
      position: positions.get(task.id) ?? { x: 0, y: 0 },
      // Hover presentation rebuilds the controlled node objects. Preserve their known fixed
      // dimensions so React Flow does not hide and re-measure every node on each update.
      measured: MEASURED_NODE_DIMENSIONS,
      sourcePosition: vertical ? Position.Bottom : Position.Right,
      targetPosition: vertical ? Position.Top : Position.Left,
      draggable: false,
      selectable: false,
      focusable: false,
      style: INTERACTIVE_NODE_STYLE,
      data: {
        task,
        isFocus,
        isDirect: directPrerequisiteIds.has(task.id),
        hasIncoming: (graph.incomingByTaskId.get(task.id)?.length ?? 0) > 0,
        hasOutgoing: (graph.outgoingByTaskId.get(task.id)?.length ?? 0) > 0,
        vertical,
        removing: removingTaskId === task.id,
        onOpenTask,
        onRemoveDependency,
        onHighlight,
      },
    };
  });

  const aggregateNodes: DependencyAggregateFlowNode[] = aggregates.map((aggregate) => ({
    id: aggregate.id,
    type: 'taskDependencyAggregate',
    position: positions.get(aggregate.id) ?? { x: 0, y: 0 },
    measured: MEASURED_NODE_DIMENSIONS,
    sourcePosition: vertical ? Position.Bottom : Position.Right,
    targetPosition: vertical ? Position.Top : Position.Left,
    draggable: false,
    selectable: false,
    focusable: false,
    style: INTERACTIVE_NODE_STYLE,
    data: {
      aggregate,
      vertical,
      expanding: expandingBranchKey === aggregate.branchKey,
      busy: expandingBranchKey !== null,
      onExpand,
    },
  }));

  const taskEdges: Edge[] = graph.edges.map((edge) => {
    const key = taskDependencyEdgeKey(edge);
    const state = getTaskDependencyEdgeState(graph, edge);
    const highlightedEdge = !!highlighted?.edgeKeys.has(key);
    const stroke = EDGE_COLORS[state];
    const dash = EDGE_DASH[state];
    return {
      id: key,
      source: edge.sourceTaskId,
      target: edge.targetTaskId,
      type: 'smoothstep',
      // Hover emphasis must not restart running-edge animation or change the brightness of the
      // rest of the graph; only the relevant path becomes thicker below.
      animated: state === 'active',
      focusable: false,
      selectable: false,
      style: {
        stroke,
        strokeWidth: highlightedEdge ? 2.5 : directPrerequisiteIds.has(edge.sourceTaskId) && edge.targetTaskId === graph.focusTaskId ? 2 : 1.5,
        opacity: state === 'complete' ? 0.55 : 0.9,
        ...(dash ? { strokeDasharray: dash } : {}),
      },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        width: 16,
        height: 16,
        color: stroke,
      },
    };
  });
  const aggregateEdges: Edge[] = aggregates.map((aggregate) => {
    const prerequisiteGroup = aggregate.direction === 'prerequisites';
    return {
      id: `aggregate-edge:${aggregate.id}`,
      source: prerequisiteGroup ? aggregate.id : aggregate.parentTaskId,
      target: prerequisiteGroup ? aggregate.parentTaskId : aggregate.id,
      type: 'smoothstep',
      focusable: false,
      selectable: false,
      style: {
        stroke: 'var(--text-4)',
        strokeWidth: 1.5,
        strokeDasharray: '5 4',
        opacity: 0.75,
      },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        width: 16,
        height: 16,
        color: 'var(--text-4)',
      },
    };
  });
  return { nodes: [...taskNodes, ...aggregateNodes], edges: [...taskEdges, ...aggregateEdges] };
}

function DependencyFlow({
  graph,
  fullScreen,
  vertical,
  expandedByBranch,
  onExpand,
  expandingBranchKey,
  onOpenTask,
  onRemoveDependency,
  removingTaskId,
}: {
  graph: TaskDependencyGraphResponse;
  fullScreen: boolean;
  vertical: boolean;
  expandedByBranch: ReadonlyMap<string, number>;
  onExpand: (aggregate: TaskDependencyBranchAggregate) => void;
  expandingBranchKey: string | null;
  onOpenTask: (taskId: string) => void;
  onRemoveDependency?: (taskId: string) => void;
  removingTaskId: string | null;
}) {
  const { t } = useLocale();
  const normalized = useMemo(() => normalizeTaskDependencyGraph(graph), [graph]);
  const projection = useMemo(
    () => projectTaskDependencyGraph(normalized, expandedByBranch, { collapsedGroups: graph.collapsedGroups }),
    [normalized, expandedByBranch, graph.collapsedGroups],
  );
  const visibleGraph = projection.graph;
  const direct = useMemo(() => getFocusPathSets(normalized).directPrerequisiteIds, [normalized]);
  const { getViewport, setCenter, setViewport } = useReactFlow();
  const flowWidth = useViewportStore((state) => state.width);
  const flowHeight = useViewportStore((state) => state.height);
  const canPan = !vertical || fullScreen;
  const reduceMotion =
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const structureKey = useMemo(
    () =>
      `${vertical ? 'TB' : 'LR'}|${visibleGraph.topologicalNodeIds.join(',')}|${visibleGraph.edges
        .map(taskDependencyEdgeKey)
        .join(',')}|${projection.aggregates.map((aggregate) => aggregate.id).join(',')}`,
    [projection.aggregates, visibleGraph, vertical],
  );
  // Dagre is the expensive part. Status/path hover only changes presentation, so keep positions
  // stable and avoid recomputing the layout as the pointer moves between nodes.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- structureKey captures every layout input
  const positions = useMemo(
    () => layoutPositions(visibleGraph, projection.aggregates, vertical),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- structureKey captures every layout input
    [structureKey],
  );
  const graphBounds = useMemo(() => {
    const points = [...positions.values()];
    if (points.length === 0) return { x: 0, y: 0, width: NODE_WIDTH, height: NODE_HEIGHT };
    const minX = Math.min(...points.map((point) => point.x));
    const minY = Math.min(...points.map((point) => point.y));
    const maxX = Math.max(...points.map((point) => point.x + NODE_WIDTH));
    const maxY = Math.max(...points.map((point) => point.y + NODE_HEIGHT));
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }, [positions]);
  const focusPosition = positions.get(visibleGraph.focusTaskId);
  const viewportPlan = useMemo(
    () =>
      focusPosition
        ? viewportForFocusedDependencyGraph(
            graphBounds,
            focusPosition,
            { width: flowWidth, height: flowHeight },
            fullScreen ? 0.2 : 0.12,
          )
        : null,
    [flowHeight, flowWidth, focusPosition, fullScreen, graphBounds],
  );
  const previousFocusPositionRef = useRef<{
    id: string;
    position: { x: number; y: number };
  } | null>(null);
  const fitContextKey = `${graph.focusTaskId}|${vertical ? 'TB' : 'LR'}|${fullScreen ? 'full' : 'inline'}`;
  const positionedModeRef = useRef<string | null>(null);
  const [panHintDismissed, setPanHintDismissed] = useState(false);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const highlighted = useMemo(
    () => pathBetweenNodeAndFocus(visibleGraph, highlightedId),
    [visibleGraph, highlightedId],
  );
  const elements = useMemo(
    () =>
      buildDependencyFlowElements(
        visibleGraph,
        projection.aggregates,
        positions,
        vertical,
        direct,
        highlighted,
        onOpenTask,
        onRemoveDependency,
        removingTaskId,
        setHighlightedId,
        onExpand,
        expandingBranchKey,
      ),
    [
      visibleGraph,
      projection.aggregates,
      positions,
      vertical,
      direct,
      highlighted,
      onOpenTask,
      onRemoveDependency,
      removingTaskId,
      onExpand,
      expandingBranchKey,
    ],
  );
  useLayoutEffect(() => {
    const previousFocusPosition = previousFocusPositionRef.current;
    const nextFocusPosition = positions.get(visibleGraph.focusTaskId);
    const anchor = previousFocusPosition?.id === visibleGraph.focusTaskId
      ? previousFocusPosition
      : null;
    if (anchor) {
      const nextPosition = positions.get(anchor.id);
      if (nextPosition) {
        const viewport = getViewport();
        void setViewport(
          viewportAfterDependencyGraphLayout(viewport, anchor.position, nextPosition),
          { duration: 0 },
        );
      }
    }
    previousFocusPositionRef.current = nextFocusPosition
      ? { id: visibleGraph.focusTaskId, position: nextFocusPosition }
      : null;
  }, [getViewport, positions, setViewport, structureKey, visibleGraph.focusTaskId]);
  useEffect(() => setPanHintDismissed(false), [fitContextKey]);
  useLayoutEffect(() => {
    if (!viewportPlan) return;
    const modeKey = `${fitContextKey}|${viewportPlan.requiresPanning ? 'focus' : 'fit'}`;
    if (positionedModeRef.current === modeKey) return;
    positionedModeRef.current = modeKey;
    void setViewport(viewportPlan.viewport, { duration: 0 });
  }, [fitContextKey, setViewport, viewportPlan]);

  const centerCurrentTask = useCallback(() => {
    const focusPosition = positions.get(visibleGraph.focusTaskId);
    if (!focusPosition) return;
    void setCenter(
      focusPosition.x + NODE_WIDTH / 2,
      focusPosition.y + NODE_HEIGHT / 2,
      {
        zoom: Math.max(getViewport().zoom, MIN_READABLE_ZOOM),
        duration: reduceMotion ? 0 : 180,
      },
    );
  }, [getViewport, positions, reduceMotion, setCenter, visibleGraph.focusTaskId]);

  const ensureFocusedNodeVisible = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      const nodeElement = (event.target as HTMLElement).closest<HTMLElement>('.react-flow__node');
      const nodeId = nodeElement?.dataset.id;
      const position = nodeId ? positions.get(nodeId) : undefined;
      if (!position) return;
      const viewport = getViewport();
      if (
        dependencyGraphNodeIsVisible(
          viewport,
          position,
          { width: flowWidth, height: flowHeight },
          24,
        )
      ) {
        return;
      }
      void setCenter(
        position.x + NODE_WIDTH / 2,
        position.y + NODE_HEIGHT / 2,
        {
          zoom: Math.max(viewport.zoom, MIN_READABLE_ZOOM),
          duration: reduceMotion ? 0 : 180,
        },
      );
    },
    [flowHeight, flowWidth, getViewport, positions, reduceMotion, setCenter],
  );

  if (!normalized.focusNode || normalized.hasCycle) {
    return (
      <div className="tdg-error" role="alert">
        {t('projects.depGraphError')}
      </div>
    );
  }

  return (
    <ReactFlow
      nodes={elements.nodes}
      edges={elements.edges}
      nodeTypes={NODE_TYPES}
      minZoom={MIN_ZOOM}
      maxZoom={1.5}
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable={false}
      edgesFocusable={false}
      zoomOnScroll={false}
      zoomOnDoubleClick={false}
      panOnScroll={false}
      // Inline narrow graphs prioritize scrolling the detail panel. Full-screen and wide
      // layouts retain canvas panning; zoom/fit controls remain available in every mode.
      panOnDrag={canPan}
      preventScrolling={false}
      onMove={(event) => {
        if (event) setPanHintDismissed(true);
      }}
      onPointerDownCapture={(event) => {
        if ((event.target as Element).closest('.react-flow__minimap')) setPanHintDismissed(true);
      }}
      onWheelCapture={(event) => {
        if ((event.target as Element).closest('.react-flow__minimap')) setPanHintDismissed(true);
      }}
      onFocusCapture={ensureFocusedNodeVisible}
      proOptions={{ hideAttribution: true }}
      ariaLabelConfig={{
        'controls.ariaLabel': t('projects.depGraphControls'),
        'controls.zoomIn.ariaLabel': t('projects.depGraphZoomIn'),
        'controls.zoomOut.ariaLabel': t('projects.depGraphZoomOut'),
        'controls.fitView.ariaLabel': t('projects.depGraphFit'),
      }}
    >
      <Background gap={18} size={1} color="var(--border-subtle)" />
      {projection.collapsed && (
        <Panel position="top-left" className="tdg-visible-count">
          {t('projects.depGraphShowing', {
            tasks: String(projection.visibleNodeCount),
            connections: String(projection.aggregates.reduce((sum, aggregate) => sum + aggregate.remainingCount, 0)),
          })}
        </Panel>
      )}
      <Controls
        showInteractive={false}
        orientation="horizontal"
        position="bottom-left"
        fitViewOptions={{ padding: fitPadding(fullScreen ? 0.2 : 0.12), maxZoom: MAX_FIT_ZOOM }}
        onFitView={() => setPanHintDismissed(true)}
      >
        <ControlButton
          onClick={centerCurrentTask}
          title={t('projects.depGraphCenter')}
          aria-label={t('projects.depGraphCenter')}
        >
          <AimOutlined />
        </ControlButton>
      </Controls>
      {canPan && viewportPlan?.requiresPanning && !panHintDismissed && (
        <Panel position="bottom-center" className="tdg-pan-hint">
          {t('projects.depGraphPanHint')}
        </Panel>
      )}
      {fullScreen && visibleGraph.nodes.length > 20 && (
        <MiniMap
          pannable
          zoomable
          position="bottom-right"
          ariaLabel={t('projects.depGraphMiniMap')}
          nodeColor={(node) => {
            const task = (node.data as DependencyNodeData).task;
            return task ? EDGE_COLORS[getTaskDependencyVisualState(task)] : 'var(--brand-border)';
          }}
        />
      )}
    </ReactFlow>
  );
}

export function TaskDependencyGraph({
  graph,
  title,
  onOpenTask,
  onRemoveDependency,
  onExpandBranch,
  expandingBranchKey = null,
  removingTaskId = null,
}: {
  graph: TaskDependencyGraphResponse;
  title: string;
  onOpenTask: (taskId: string) => void;
  onRemoveDependency?: (taskId: string) => void;
  onExpandBranch?: (aggregate: TaskDependencyBranchAggregate) => void | Promise<void>;
  expandingBranchKey?: string | null;
  removingTaskId?: string | null;
}) {
  const { t } = useLocale();
  const [fullScreen, setFullScreen] = useState(false);
  // The inline graph already turns vertically when its panel is narrow. Keep that space-efficient
  // reading in the phone modal too instead of forcing the desktop left-to-right layout back on.
  const phoneGraph = useMediaQuery('(max-width: 640px)');
  const [expansionState, setExpansionState] = useState<{
    focusTaskId: string;
    counts: ReadonlyMap<string, number>;
  }>(() => ({ focusTaskId: graph.focusTaskId, counts: new Map() }));
  const expandedByBranch =
    expansionState.focusTaskId === graph.focusTaskId ? expansionState.counts : new Map<string, number>();
  const handleExpand = useCallback(
    (aggregate: TaskDependencyBranchAggregate) => {
      const revealNextBatch = () => {
        setExpansionState((previous) => {
          const counts = new Map(
            previous.focusTaskId === graph.focusTaskId ? previous.counts : undefined,
          );
          const revealed = Math.max(aggregate.revealedCount, counts.get(aggregate.branchKey) ?? 0);
          counts.set(aggregate.branchKey, revealed + aggregate.nextBatchCount);
          return { focusTaskId: graph.focusTaskId, counts };
        });
      };
      if (aggregate.remote && aggregate.loadedRemainingCount === 0 && onExpandBranch) {
        void Promise.resolve(onExpandBranch(aggregate)).then(revealNextBatch).catch(() => undefined);
        return;
      }
      revealNextBatch();
    },
    [graph.focusTaskId, onExpandBranch],
  );
  const inlineCanvasRef = useRef<HTMLDivElement>(null);
  // The default detail width is 600px, so start in the narrow TB layout and avoid a visible
  // first-paint LR→TB flip for the common case. ResizeObserver corrects wider saved panels.
  const [inlineVertical, setInlineVertical] = useState(true);
  useEffect(() => {
    const element = inlineCanvasRef.current;
    if (!element) return;
    const update = (width: number) => setInlineVertical(width < 640);
    update(element.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => update(entries[0]?.contentRect.width ?? 0));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <>
      <div
        ref={inlineCanvasRef}
        className={`tdg-canvas${inlineVertical ? ' is-vertical' : ''}`}
        aria-label={t('projects.depGraphFor', { title })}
      >
        <Tooltip content={t('projects.depGraphOpenFull')}>
          <button
            type="button"
            className="tdg-maximize"
            onClick={() => setFullScreen(true)}
            aria-label={t('projects.depGraphOpenFullLabel')}
          >
            <FullscreenOutlined />
          </button>
        </Tooltip>
        {!fullScreen && (
          <ReactFlowProvider>
            <DependencyFlow
              graph={graph}
              fullScreen={false}
              vertical={inlineVertical}
              expandedByBranch={expandedByBranch}
              onExpand={handleExpand}
              expandingBranchKey={expandingBranchKey}
              onOpenTask={onOpenTask}
              onRemoveDependency={onRemoveDependency}
              removingTaskId={removingTaskId}
            />
          </ReactFlowProvider>
        )}
        <div className="tdg-direction">{t('projects.depGraphDirection')}</div>
      </div>
      <Dialog
        className="tdg-modal"
        open={fullScreen}
        onClose={() => setFullScreen(false)}
        width={phoneGraph ? '100vw' : 'calc(100vw - 48px)'}
        title={t('projects.depGraphTitle', { title })}
      >
        <div className="tdg-full-canvas">
          <ReactFlowProvider>
            <DependencyFlow
              graph={graph}
              fullScreen
              vertical={phoneGraph}
              expandedByBranch={expandedByBranch}
              onExpand={handleExpand}
              expandingBranchKey={expandingBranchKey}
              onOpenTask={onOpenTask}
              onRemoveDependency={onRemoveDependency}
              removingTaskId={removingTaskId}
            />
          </ReactFlowProvider>
        </div>
      </Dialog>
    </>
  );
}
