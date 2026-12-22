import type { Prisma } from '@prisma/client';
import { personOf, SESSION_ASKER, WORK_PEOPLE, askerOf } from '../auth/work-people';

/** A piece of the account's work something waits about, by what it is known by. */
export interface WorkRef {
  projectId?: string | null;
  taskId?: string | null;
  scheduleId?: string | null;
  sessionId?: string | null;
}

type Db = Pick<Prisma.TransactionClient, 'project' | 'task' | 'schedule' | 'session'>;

/**
 * Who each of `refs` answers to in a team (docs/team-design.md §5): the responsible person of the work a decision lands
 * in, which is its project, else its task, its schedule, and at last the conversation. A task in a project and the
 * conversation that coordinates one are the project's, and a task's conversation is the task's. Undefined where nobody
 * is named.
 */
export async function answerersOf(db: Db, ownerId: string, refs: readonly WorkRef[]): Promise<Array<string | undefined>> {
  const ids = (key: keyof WorkRef) => [...new Set(refs.flatMap((ref) => ref[key] ?? []))];
  const read = <T>(key: keyof WorkRef, query: (where: { ownerId: string; id: { in: string[] } }) => Promise<T[]>): Promise<T[]> =>
    ids(key).length === 0 ? Promise.resolve([]) : query({ ownerId, id: { in: ids(key) } });
  const inProject = { ...WORK_PEOPLE, project: { select: WORK_PEOPLE } };
  const [projects, tasks, schedules, sessions] = await Promise.all([
    read('projectId', (where) => db.project.findMany({ where, select: { id: true, ...WORK_PEOPLE } })),
    read('taskId', (where) => db.task.findMany({ where, select: { id: true, ...inProject } })),
    read('scheduleId', (where) => db.schedule.findMany({ where, select: { id: true, ...WORK_PEOPLE } })),
    read('sessionId', (where) => db.session.findMany({
      where, select: { id: true, ...WORK_PEOPLE, coordinatorForProject: { select: WORK_PEOPLE }, task: { select: inProject } },
    })),
  ]);
  const person = new Map<string, string | undefined>([
    ...projects.map((row) => [row.id, personOf(row)] as const),
    ...tasks.map((row) => [row.id, personOf(row.project ?? row)] as const),
    ...schedules.map((row) => [row.id, personOf(row)] as const),
    ...sessions.map((row) => [row.id, personOf(row.coordinatorForProject ?? row.task?.project ?? row.task ?? row)] as const),
  ]);
  return refs.map(({ projectId, taskId, scheduleId, sessionId }) => person.get(projectId ?? taskId ?? scheduleId ?? sessionId ?? ''));
}

/** Whose turn each of these conversations is running: the one its tool permission prompts wait on (§5.1). */
export async function askersOf(db: Pick<Db, 'session'>, ownerId: string, sessionIds: readonly string[]): Promise<Map<string, string | undefined>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await db.session.findMany({ where: { ownerId, id: { in: [...new Set(sessionIds)] } }, select: { id: true, ...SESSION_ASKER } });
  return new Map(rows.map((row) => [row.id, askerOf(row)]));
}
