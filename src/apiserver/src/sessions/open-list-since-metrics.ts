/**
 * How each `GET /sessions?view=open&since=` read was answered (SessionsService.listOpenSince), served at
 * GET /api/metrics as `orbit_open_list_since_total{outcome}`.
 *
 * The snapshots a cursor names live in the process that recorded them (open-list-delta.ts), so a read that reaches
 * another apiserver process is answered with the whole list (~1.5 MB) instead of a delta. This counts how often that
 * happens beside how often it does not, so the hit rate can be read now and after requests are spread over processes.
 *
 * Every answer is counted once, under one outcome from this closed set:
 *  - `unchanged`: the cursor's snapshot stands at the account's data version; an empty delta, nothing built.
 *  - `delta`: answered against the cursor's snapshot (an empty delta included, when the version moved but no row did).
 *  - `full`: the whole list because this process does not hold the cursor — issued by another process, before a
 *    restart, evicted, malformed (any string is looked up as a cursor; one that names nothing lands here), or expired
 *    and already swept (the sweep runs at most once a minute and forgets what it drops).
 *  - `full_expired`: the whole list because the cursor's snapshot is still held here but is past its TTL, not yet swept.
 *  - `full_other_scope`: the whole list because the cursor's snapshot is held here for another filter set (the client
 *    sent a cursor of one list with the filters of another).
 *  - `full_no_cursor`: the whole list because the read carried `since=` empty, which is how a client asks for its first
 *    cursor.
 *
 * No owner, cursor or filter is a label, so the set of series is the six above and never grows.
 */
export const OPEN_LIST_SINCE_OUTCOMES = [
  'unchanged', 'delta', 'full', 'full_expired', 'full_other_scope', 'full_no_cursor',
] as const;
export type OpenListSinceOutcome = (typeof OPEN_LIST_SINCE_OUTCOMES)[number];
/** Why a read would be answered with the whole list (see above). */
export type OpenListSinceMiss = Extract<OpenListSinceOutcome, `full${string}`>;

const NAME = 'orbit_open_list_since_total';
const counts = new Map<OpenListSinceOutcome, number>(OPEN_LIST_SINCE_OUTCOMES.map((outcome) => [outcome, 0]));

export function countOpenListSince(outcome: OpenListSinceOutcome): void {
  counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
}

/** The counter in Prometheus text exposition format, every outcome present from the start (at 0). */
export function renderOpenListSinceMetrics(): string {
  const lines = [
    `# HELP ${NAME} Open list since= reads, by how each was answered: unchanged, delta, or the whole list and why.`,
    `# TYPE ${NAME} counter`,
    ...OPEN_LIST_SINCE_OUTCOMES.map((outcome) => `${NAME}{outcome="${outcome}"} ${counts.get(outcome)}`),
  ];
  return `${lines.join('\n')}\n`;
}

/** Every outcome's count, copied. For tests. */
export function openListSinceMetricsSnapshot(): Record<OpenListSinceOutcome, number> {
  return Object.fromEntries(counts) as Record<OpenListSinceOutcome, number>;
}

/** Zero every outcome. For tests; nothing in the server calls it. */
export function resetOpenListSinceMetrics(): void {
  for (const outcome of OPEN_LIST_SINCE_OUTCOMES) counts.set(outcome, 0);
}
