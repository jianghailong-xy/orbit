import { CloseOutlined } from '@ant-design/icons';
import { useMemo } from 'react';
import {
  getFocusPathSets,
  normalizeTaskDependencyGraph,
  type TaskDependencyGraphResponse,
} from '../lib/taskDependencyGraph';
import { useLocale } from '../lib/locale';
import { TaskStatusPill } from './TaskStatusPill';
import { Popconfirm } from './ui/Popconfirm';
import { Tooltip } from './ui/Tooltip';

/** Topologically ordered, keyboard-friendly equivalent of the visual dependency graph. */
export function TaskDependencyList({
  graph,
  onOpenTask,
  onRemoveDependency,
  removingTaskId = null,
}: {
  graph: TaskDependencyGraphResponse;
  onOpenTask: (taskId: string) => void;
  onRemoveDependency?: (taskId: string) => void;
  removingTaskId?: string | null;
}) {
  const { t } = useLocale();
  const normalized = useMemo(() => normalizeTaskDependencyGraph(graph), [graph]);
  const direct = useMemo(() => getFocusPathSets(normalized).directPrerequisiteIds, [normalized]);
  return (
    <div className="tdg-list" role="list" aria-label={t('projects.depListLabel')}>
      {normalized.nodes
        .map((node) => {
          const isFocus = node.id === normalized.focusTaskId;
          const prerequisites = (normalized.incomingByTaskId.get(node.id) ?? [])
            .map((id) => normalized.nodeById.get(id)?.title)
            .filter(Boolean)
            .join(', ');
          const targets = (normalized.outgoingByTaskId.get(node.id) ?? [])
            .map((id) => normalized.nodeById.get(id)?.title)
            .filter(Boolean)
            .join(', ');
          const relationships = [
            prerequisites ? t('projects.depListDependsOn', { titles: prerequisites }) : '',
            targets ? t('projects.depListRequiredBy', { titles: targets }) : '',
          ].filter(Boolean).join(' · ');
          return (
            <div
              className={`tdg-list-row${isFocus ? ' is-focus' : ''}`}
              role="listitem"
              key={node.id}
            >
              <button type="button" className="tdg-list-open" onClick={() => onOpenTask(node.id)}>
                <TaskStatusPill
                  status={node.status}
                  running={node.running}
                  queued={node.queued}
                  queuedOnHold={node.queuedOnHold}
                  runReason={node.runReason}
                />
                <span className="tdg-list-copy">
                  <span className="tdg-list-title-row">
                    <Tooltip content={node.title} truncatedOnly>
                      <span className="tdg-list-title">{node.title}</span>
                    </Tooltip>
                    {isFocus && <span className="tdg-current-tag">{t('projects.depListCurrent')}</span>}
                  </span>
                  <Tooltip content={relationships} truncatedOnly>
                    <span className="tdg-list-relation">
                      {relationships || t('projects.depListNoRelations')}
                    </span>
                  </Tooltip>
                </span>
              </button>
              {direct.has(node.id) && onRemoveDependency && (
                <Popconfirm
                  title={t('projects.depRemoveTitle')}
                  description={t('projects.depRemoveDetail')}
                  confirmText={t('projects.taskRemove')}
                  danger
                  onConfirm={() => onRemoveDependency(node.id)}
                  trigger={
                    <button
                      type="button"
                      className="tdg-list-remove"
                      disabled={removingTaskId === node.id}
                      aria-label={t('projects.depRemoveLabel', { title: node.title })}
                    >
                      <CloseOutlined />
                    </button>
                  }
                />
              )}
            </div>
          );
        })}
    </div>
  );
}
