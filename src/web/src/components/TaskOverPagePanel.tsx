import { useCallback, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { matchPath, useLocation } from 'react-router-dom';
import { deleteTask } from '../lib/taskDeletion';
import { encodeId } from '../lib/idCodec';
import { useLocale } from '../lib/locale';
import { rememberTaskRunSidebar } from '../lib/taskRunSidebar';
import { useCloseTaskOverPage, useOpenTaskOverPage, useTaskPressedOpen } from '../lib/taskInPlace';
import { useRightSlot, useSlotOccupant } from '../lib/rightSlot';
import { useToast } from '../lib/toast';
import { useTaskColumnFit } from '../lib/useMediaQuery';
import { TaskDetailPanel } from './TaskDetailPanel';

/**
 * A task open over whichever page its link was pressed on (`?task=<id>`, lib/taskInPlace) — the
 * project page's panel as it is, lying over the page the same way (`.project-task-panel`). ✕ goes
 * back to the page; a dependency opened from inside the panel opens over the same page.
 *
 * Over a conversation on a wide window it is a column beside it instead (docs/mocks/session-task-column,
 * owner 2026-11-26): the conversation narrows and stays readable, header and all. Docked, the panel is the
 * task run sidebar's compact arrangement (docs/task-run-sidebar-design.md), and closing it in the task's own
 * run conversation is remembered there (lib/taskRunSidebar).
 *
 * Docked, it takes the project column's slot (docs/mocks/right-panel-stack): its head reads "‹ project",
 * which closes the task and the project column comes back; ✕ closes both. It draws inside that
 * column, at the column's width, so nothing beside the conversation moves.
 */
export function TaskOverPagePanel({ taskId }: { taskId: string }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const openTask = useOpenTaskOverPage();
  const close = useCloseTaskOverPage();
  const pressed = useTaskPressedOpen();
  const { pathname } = useLocation();
  const hereSessionId = matchPath('/sessions/:id', pathname)?.params.id ?? null;
  const [shell, setShell] = useState<HTMLElement | null>(null);
  const attach = useCallback((el: HTMLDivElement | null) => setShell(el?.closest<HTMLElement>('.app-shell') ?? null), []);
  const roomy = useTaskColumnFit(shell);
  const docked = hereSessionId != null && roomy;
  const slot = useRightSlot();
  // ✕ in one of the task's own runs is that conversation's choice: it stays closed there until opened again.
  const closePanel = () => {
    const runs = qc.getQueryData<{ sessions?: Array<{ id: string }> }>(['task', taskId])?.sessions ?? [];
    if (hereSessionId && runs.some((run) => encodeId(run.id) === encodeId(hereSessionId))) {
      rememberTaskRunSidebar(hereSessionId, true);
    }
    close();
  };
  const remove = useMutation({
    mutationFn: deleteTask,
    onSuccess: async () => {
      close();
      qc.removeQueries({ queryKey: ['task', taskId], exact: true });
      message.success(t('projects.taskDeleted'));
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['tasks'] }),
        qc.invalidateQueries({ queryKey: ['task'] }),
      ]);
    },
    onError: (e: Error) => message.error(e.message),
  });
  const [helpHost, setHelpHost] = useState<HTMLDivElement | null>(null);
  useSlotOccupant('task', hereSessionId !== null, closePanel, t('sessions.ownerRequestTask'), helpHost ?? undefined);
  if (hereSessionId && slot.top?.id !== 'task') {
    if (docked && slot.below?.id === 'task' && (!slot.top?.host || slot.top.host === helpHost)) {
      return <div ref={setHelpHost} className="project-task-slot" style={{ width: 420, flex: 'none' }} />;
    }
    return null;
  }
  const host = docked && slot.below ? slot.top?.host : undefined;
  const panel = (
    <div ref={attach} className={`project-task-panel${docked ? ' is-docked' : ''}${host ? ' is-in-column' : ''}${host && pressed ? ' is-pressed-open' : ''}`}>
      <TaskDetailPanel
        docked={docked}
        floating={!docked}
        compact={docked}
        hereSessionId={hereSessionId}
        taskId={taskId}
        onOpenTask={openTask}
        onClose={docked ? slot.closeAll : closePanel}
        backTo={docked && slot.below?.backLabel ? { label: slot.below.backLabel, onBack: slot.back } : null}
        onDelete={() => remove.mutate(taskId)}
        deleting={remove.isPending}
      />
    </div>
  );
  return host ? createPortal(panel, host) : panel;
}
