import type { Prisma } from '@prisma/client';
import { personOf, WORK_PEOPLE } from '../auth/work-people';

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
 * conversation that coordinates one are the project's, and a task's conversation is the task's. Null where nobody is
 * named, undefined for work the account does not have.
 */
export async function answerersOf(db: Db, ownerId: string, refs: readonly WorkRef[]): Promise<Array<string | null | undefined>> {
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
  const person = new Map<string, string | null>([
    ...projects.map((row) => [row.id, personOf(row) ?? null] as const),
    ...tasks.map((row) => [row.id, personOf(row.project ?? row) ?? null] as const),
    ...schedules.map((row) => [row.id, personOf(row) ?? null] as const),
    ...sessions.map((row) => [row.id, personOf(row.coordinatorForProject ?? row.task?.project ?? row.task ?? row) ?? null] as const),
  ]);
  return refs.map(({ projectId, taskId, scheduleId, sessionId }) => person.get(projectId ?? taskId ?? scheduleId ?? sessionId ?? ''));
}
