// Sample account for docs/mocks/coordinator-down-project-row. Made-up names and text; the shapes are
// what GET /sessions, /projects/sidebar and /sessions/project-placement answer. The drawn Apple and
// Android frames (board.js) use the same titles, lines and times.
export const NOW = Date.parse('2026-12-03T09:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
export const ago = (ms) => new Date(NOW - ms).toISOString();

export function makeData(uuidToBase62) {
  const sid = (n) => uuidToBase62(`0196e000-0000-7000-8000-${String(n).padStart(12, '0')}`);
  const runner = { id: sid(31), name: 'HPC', online: true, maxConcurrent: 4, activeSessions: 1,
    engines: [{ engine: 'claude', installed: true, auth: 'yes' }], commands: [], skills: [] };
  const ws = { id: sid(21), name: 'orbit-develop', runnerId: runner.id, runner, createdAt: ago(1440 * HOUR),
    lastProvider: 'claude', provider: 'claude', model: null, effort: null };
  const project = (n, title, done, total, running = 0, extra = {}) =>
    ({ id: sid(n), title, status: 'OPEN', counts: { done, failed: 0, total }, running, extra });
  const P = {
    healthy: project(201, 'Billing export', 3, 8, 1),
    failed: project(202, 'Search index migration', 7, 12),
    retrying: project(203, 'Android parity with iOS', 46, 56),
    ended: project(204, 'Open sign-up with Google', 18, 22, 0,
      { pausedAt: ago(2 * HOUR), pausedReason: 'COORDINATOR_ENDED' }),
    waiting: project(205, 'Runner disk cleanup', 2, 6),
  };
  const rows = [];
  const add = (n, title, o = {}) => {
    const at = ago(o.at ?? MIN);
    const run = o.running ? 'RUNNING' : o.failed ? 'FAILED' : o.completed ? 'SUCCEEDED' : 'AWAITING_INPUT';
    const row = {
      id: sid(n), title, workspaceId: ws.id, workspace: { id: ws.id, name: ws.name },
      runnerId: runner.id, assignedRunnerId: runner.id, provider: 'claude', engine: 'claude',
      status: run, runState: run, runStatus: run, sessionState: run,
      phase: o.running ? 'RUNNING' : 'IDLE',
      released: Boolean(o.failed || o.completed),
      lastTurnOutcome: o.failed ? 'FAILED' : o.running ? null : 'SUCCEEDED',
      endReason: o.completed ? 'completed' : null,
      waitingOn: o.waitingOn ?? null,
      retryAt: o.retryIn ? new Date(NOW + o.retryIn).toISOString() : null,
      lifecycleState: o.completed ? 'COMPLETED' : 'OPEN', filingState: o.completed ? 'ARCHIVED' : 'OPEN',
      completedAt: o.completed ? at : null, archivedAt: null, deletedAt: null,
      createdAt: ago(30 * HOUR), updatedAt: at, startedAt: ago(30 * HOUR), engineStartedAt: ago(30 * HOUR),
      lastTurnAt: at, listedAt: at, shareToken: null, folderId: null, pinnedAt: null, projectMembership: null,
      lastAssistantText: o.reply ?? null, lastUserText: null, lastToolUse: o.tool ?? null,
      pendingApprovals: o.approvals ?? 0, prompt: title,
    };
    if (o.project) {
      const p = o.project;
      row.projectMembership = { projectId: p.id, projectTitle: p.title, projectStatus: p.status, role: o.role ?? 'TASK' };
      if (o.role === 'COORDINATOR') { row.projectId = p.id; row.projectTitle = p.title; }
    }
    rows.push(row);
    return row;
  };
  const coordinator = (n, p, o) => add(n, p.title, { project: p, role: 'COORDINATOR', ...o });
  coordinator(910, P.healthy, { at: 1 * MIN, running: true, tool: 'Bash' });
  coordinator(920, P.failed, { at: 4 * MIN, failed: true, reply: 'T6 is on the project line; waiting for the T7 replay.' });
  coordinator(930, P.retrying, { at: 6 * MIN, failed: true, retryIn: 4 * MIN, waitingOn: 'WAKE',
    reply: 'E3 push channel is in review; E4 starts next.' });
  coordinator(940, P.ended, { at: 2 * HOUR, completed: true, reply: 'T3 landed. T4 is running.' });
  add(941, 'T4 Token refresh on sign-up', { project: P.ended, at: 2 * HOUR + 5 * MIN, reply: 'Evidence submitted.' });
  coordinator(950, P.waiting, { at: 12 * MIN, failed: true, reply: 'Two cleanup tasks are running.' });
  add(951, 'T2 Prune old worktrees', { project: P.waiting, at: 14 * MIN, running: true, approvals: 1, tool: 'Bash' });
  add(960, 'Rotate certificates', { at: 20 * MIN, failed: true, reply: 'The script is ready; running the dry run.' });
  add(961, 'Nightly replay', { at: 25 * MIN, failed: true, retryIn: 6 * MIN, waitingOn: 'WAKE', reply: 'Replaying yesterday’s traffic.' });
  add(962, 'Check backup disk headroom', { at: 40 * MIN, reply: '31 GB left on the root disk; tonight’s backup needs 14 GB.' });

  const sidebarDoc = (p) => ({
    id: p.id, title: p.title, status: p.status, createdAt: ago(190 * HOUR), lastActivityAt: ago(MIN), mainBranch: 'main',
    buckets: { running: p.running, ready: 0, blocked: 0, awaitingVerification: 0, done: p.counts.done, failed: 0, cancelled: 0 },
    taskCounts: p.counts,
    attention: { userBlockers: 0, coordinatorBlockers: 0, systemBlockers: 0, maxSeverity: null, ownerItems: [],
      coordinatorItems: null, startRequest: null },
    coordinatorActivity: { working: false, lastTurnAt: ago(MIN) }, startedAt: ago(190 * HOUR), ...p.extra,
  });
  return { sid, runner, ws, P, rows, sidebarDoc };
}
