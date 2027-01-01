import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

export const TASK_LISTS_REMOVED = 'TASK_LISTS_REMOVED';

const LISTS = /^\/api\/(?:runner\/)?task-lists(\/|$)/;
const TASKS = /^\/api\/(?:runner\/)?tasks(\/|$)/;
const logger = new Logger('TaskListsRemoved');

/**
 * Task lists are gone (docs/task-list-removal-design.md §6), and apps and runners released before that still ask for
 * them. The index answers that there are none, which they draw as an empty page; every other list route, and a task
 * write that names a list, is refused with what to use instead. A filter by list on a task read still works: no task
 * is in one.
 *
 * In front of the routes rather than in each: the handlers behind it go with the tables (§7, step 4), once the line
 * it logs has not been written for 14 days. Installed after the body parser, which it reads.
 */
export function taskListsRemoved(req: Request, res: Response, next: NextFunction): void {
  const { method, path } = req;
  if (method === 'OPTIONS') return next();
  const lists = LISTS.exec(path);
  if (lists) {
    if (method === 'GET' && /task-lists\/?$/.test(path)) {
      res.json([]);
      return;
    }
  } else if (method === 'GET' || !TASKS.test(path) || !namesList(req.body)) {
    return next();
  }
  logger.warn(`${TASK_LISTS_REMOVED} ${method} ${lists ? 'task-lists' : 'tasks with a listId'}`);
  res.status(410).json({
    statusCode: 410,
    code: TASK_LISTS_REMOVED,
    kind: 'REFUSAL',
    message: 'Task lists have been removed, and nothing was changed. Group tasks with a project (projectId) or with '
      + 'labels, and leave listId out. Updating Orbit removes this.',
  });
}

/** A list named by the write itself, or by one of a batch's tasks. `null` takes a task out of its list: still fine. */
function namesList(body: unknown): boolean {
  if (body === null || typeof body !== 'object') return false;
  const { listId, tasks } = body as { listId?: unknown; tasks?: unknown };
  return listId != null || (Array.isArray(tasks) && tasks.some((task) => task?.listId != null));
}
