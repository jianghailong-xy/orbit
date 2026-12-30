import { toUuid } from '@orbit/shared';

/**
 * The ids in a request or an answer, and an answer with the work its reader does not see taken out of it
 * (docs/team-design.md §7.1). Read by the door (work-visibility.interceptor.ts) and by the account's stream
 * (realtime/realtime.service.ts).
 */

/** A string that is one id: a uuid, or a public id, which is base62: 21 or 22 characters, and fewer for a uuid that starts with zeros. */
const ID = /^(?:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|[0-9a-z]{16,22})$/i;

/** The uuid a string is one spelling of, or undefined. */
export function idOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || !ID.test(value)) return undefined;
  try {
    return toUuid(value);
  } catch {
    return undefined;
  }
}

/** JSON whose shape is not Orbit's: a tool's input, and a transcript event. It is under the row that carries it. */
const OPAQUE = new Set(['input', 'payload']);

type Row = Record<string, unknown>;

/** Whether a value is an object of fields: no list, and no Date, Decimal or Buffer, which write themselves. */
export const isRow = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && typeof (value as { toJSON?: unknown }).toJSON !== 'function';

/**
 * Every id in `value`, at any depth, as a value or a key. `lists` reads those of a comma-separated string too, as a query
 * has them, and `whole` those inside OPAQUE fields, which in a request are its sender's to answer for.
 */
export function idsIn(value: unknown, { lists = false, whole = false } = {}): string[] {
  const found = new Set<string>();
  const add = (text: string) => {
    for (const part of lists ? text.split(/[\s,]+/) : [text]) {
      const id = idOf(part);
      if (id) found.add(id);
    }
  };
  const rest = [value];
  while (rest.length > 0) {
    const next = rest.pop();
    if (typeof next === 'string') add(next);
    else if (Array.isArray(next)) for (const item of next) rest.push(item);
    else if (isRow(next)) {
      for (const [key, child] of Object.entries(next)) {
        add(key);
        if (whole || !OPAQUE.has(key)) rest.push(child);
      }
    }
  }
  return [...found];
}

/**
 * Whether a row is a piece of hidden work, by its own id, or a link to one: no id of its own, and a title beside the
 * work's. What moves between two projects is under both, whatever id it has.
 */
export function isHiddenRow(row: Row, hidden: ReadonlySet<string>): boolean {
  if ([row.fromProjectId, row.toProjectId].some((project) => hidden.has(idOf(project) ?? ''))) return true;
  const own = idOf(row.id);
  if (own) return hidden.has(own);
  if (!('title' in row || 'name' in row)) return false;
  const named = ['sessionId', 'taskId', 'projectId', 'scheduleId'].flatMap((field) => idOf(row[field]) ?? []);
  return named.length > 0 && named.every((id) => hidden.has(id));
}

/** A row whose own words are in one of these says something besides what it links to. */
const WORDS = ['title', 'name', 'body', 'text'];

/** A row that only joins two others, as a dependency does (`{ dependsOnTask: { … } }`), one of them hidden work. */
const joinsHidden = (row: Row, hidden: ReadonlySet<string>): boolean =>
  !WORDS.some((field) => typeof row[field] === 'string')
  && Object.values(row).some((child) => isRow(child) && isHiddenRow(child, hidden));

/** How the id beside `xTitle` is called: `xId`, or by the kind of work it is of (`fromTitle` and `fromSessionId`). */
const BESIDE = ['Id', 'SessionId', 'TaskId', 'ProjectId', 'ScheduleId'];

/**
 * `value` with the hidden work taken out: a list loses it and what only joins something to it, a field that held it is
 * null, and so is a title beside its id (`parentSessionId` and `parentSessionTitle`). An id alone stays: it opens nothing.
 */
export function without(value: unknown, hidden: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) {
    return value
      .filter((item) => !(isRow(item) ? isHiddenRow(item, hidden) || joinsHidden(item, hidden) : hidden.has(idOf(item) ?? '')))
      .map((item) => without(item, hidden));
  }
  if (!isRow(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !hidden.has(idOf(key) ?? '')).map(([key, child]) => {
    const beside = /^(.+)(?:Title|Name)$/.exec(key)?.[1];
    if (beside && BESIDE.some((id) => hidden.has(idOf(value[`${beside}${id}`]) ?? ''))) return [key, null];
    if (OPAQUE.has(key)) return [key, child];
    return [key, isRow(child) && isHiddenRow(child, hidden) ? null : without(child, hidden)];
  }));
}
