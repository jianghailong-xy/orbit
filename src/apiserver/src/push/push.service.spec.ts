import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { SessionEndReason, uuidToBase62 } from '@orbit/shared';
import { test } from 'node:test';
import { ConfigService } from '@nestjs/config';
import { RunStatus } from '@orbit/shared';
import { PushService } from './push.service';
import { releaseFactsOf } from '../common/session-release-shapes.fixture';
import { findingCollapseId, findingCopy } from '../schedules/schedule-attention';
import { turnStateFilter } from '../sessions/session-turn-state';

function enabledConfig(): ConfigService {
  const values: Record<string, string> = {
    APNS_KEY_ID: 'key-id',
    APNS_TEAM_ID: 'team-id',
    APNS_KEY: Buffer.from('test-key').toString('base64'),
  };
  return { get: (key: string) => values[key] } as ConfigService;
}

test('needs-you includes only canonical Open, non-ending sessions', async () => {
  const calls: any[] = [];
  const prisma = {
    session: {
      findMany: async (args: any) => {
        calls.push(args);
        return [{ id: 's-open', approvals: [{ id: 'approval-open', toolName: 'Bash' }] }];
      },
    },
    // The owner-item half of the count reads its own rows (see the two tests below); none here.
    // The open owner requests and waiting task moves the same row counts (none here).
    ownerRequest: { findMany: async () => [] },
    projectHandoffApproval: { findMany: async () => [] },
    scheduleChangeRequest: { findMany: async () => [] },
    projectOpenItem: { findMany: async () => [] },
    // The decision cards (push/owner-cards.ts) the same count reads: no project, task or confirmation, so none.
    project: { findMany: async () => [] },
    task: { findMany: async () => [] },
    taskOwnerConfirmationRequest: { findMany: async () => [] },
  };
  const service = new PushService(prisma as any, enabledConfig());

  assert.deepEqual(await service.needsYouSessions('owner-1'), ['s-open']);
  assert.deepEqual(calls[0].where, {
    ownerId: 'owner-1',
    // A turn in flight (sessions/session-turn-state.ts).
    ...turnStateFilter(['IN_FLIGHT']),
    sessionKind: 'CONVERSATION',
    completedAt: null,
    archivedAt: null,
    deletedAt: null,
    cancelRequestedAt: null,
    approvals: { some: { status: 'PENDING' } },
  });
});

// ── the four in the badge count (§7.6 V13) ─────────────────────────────────
//
// The badge is one of the places the four have to be counted, and it is the one that cannot read
// them off a session summary: it is computed server-side for a phone that is not running the app.

/** The badge's other half: one RUNNING session stopped on a tool call. */
function approvalPrisma() {
  return {
    session: { findMany: async () => [{ id: 's-blocked', approvals: [{ id: 'approval-blocked', toolName: 'Bash' }] }] },
    // Overridden per test with the rows that half should or should not count.
    // The open owner requests and waiting task moves the same row counts (none here).
    ownerRequest: { findMany: async () => [] },
    projectHandoffApproval: { findMany: async () => [] },
    scheduleChangeRequest: { findMany: async () => [] },
    projectOpenItem: { findMany: async (): Promise<any[]> => [] },
    // The decision cards (push/owner-cards.ts) the same count reads: no project, task or confirmation, so none.
    project: { findMany: async () => [] },
    task: { findMany: async () => [] },
    taskOwnerConfirmationRequest: { findMany: async () => [] },
    // Which of those rows nobody owes any more (`openItemsNoLongerOwed`): none, here.
    $queryRaw: async (): Promise<Array<{ id: string }>> => [],
  };
}

/** One `project_open_item` row, as `readOwnerItemSignals` selects it: which of the four it is is
 *  decided by `ownerItemKind` from exactly these three columns. */
function ownerItemRow(id: string, coordinatorSessionId: string, over: Record<string, unknown> = {}) {
  return {
    id,
    kind: 'COORDINATOR_QUESTION',
    assignee: 'OWNER',
    assigneeReason: 'DEFAULT',
    title: 'Coordinator asks: Take the slower fix?',
    waitingSince: new Date('2026-09-13T10:00:00Z'),
    projectId: 'project-1',
    project: { coordinatorSessionId, codebases: [] },
    ...over,
  };
}

test('needs-you counts the coordinator conversation carrying one of the four', async () => {
  const prisma = approvalPrisma();
  const service = new PushService(prisma as any, enabledConfig());
  // A project stopped on a person, in the conversation its card is drawn in. PARKED, which is the
  // normal state of a coordinator waiting for an answer — so the approval query above can never
  // reach it, and this is the half that has to.
  prisma.projectOpenItem.findMany = async () => [ownerItemRow('item-1', 'c-coordinator')];

  assert.deepEqual(await service.needsYouSessions('owner-1'), ['s-blocked', 'c-coordinator']);
});

test('needs-you counts work that reached main without the owner\'s confirmation (owner 2026-10-28)', async () => {
  const prisma = approvalPrisma();
  const service = new PushService(prisma as any, enabledConfig());
  // §10.7: the owner's from birth (DEFAULT), never escalated — and counted like a merge approval.
  prisma.projectOpenItem.findMany = async () => [
    ownerItemRow('item-3', 'c-coordinator', {
      kind: 'LANDED_WITHOUT_CONFIRMATION',
      title: 'Reached main without your confirmation: Add the landing receipt',
    }),
  ];

  assert.deepEqual(await service.needsYouSessions('owner-1'), ['s-blocked', 'c-coordinator']);
});

test('needs-you does not count an item the coordinator is still working on', async () => {
  const prisma = approvalPrisma();
  const service = new PushService(prisma as any, enabledConfig());
  // Owner-assigned rows that are NOT one of the four: the ownerItemKind predicate rejects them, so
  // pushing or badging them would interrupt somebody about work already being done (decision 10).
  prisma.projectOpenItem.findMany = async () => [
    ownerItemRow('item-2', 'c-coordinator', { kind: 'INTEGRATION_CONFLICT' }),
  ];

  assert.deepEqual(await service.needsYouSessions('owner-1'), ['s-blocked']);
});

test('approval push is suppressed when completion wins the race', async () => {
  let tokenQueries = 0;
  let deliveries = 0;
  const prisma = {
    session: {
      findFirst: async () => ({ title: 'Session', ownerId: 'owner-1' }),
    },
    deviceToken: {
      findMany: async () => {
        tokenQueries += 1;
        return [{ token: 'device', environment: 'sandbox' }];
      },
    },
  };
  const service = new PushService(prisma as any, enabledConfig());
  (service as any).needsYouSessions = async () => [];
  let claims = 0;
  (service as any).claimApprovalAlert = async () => {
    claims += 1;
    return true;
  };
  (service as any).deliver = async () => {
    deliveries += 1;
  };

  await service.notifyApprovalRequest('s-completed', 'a-1', 'Bash');

  assert.equal(tokenQueries, 0);
  assert.equal(claims, 0, 'a session that no longer needs you takes no edge');
  assert.equal(deliveries, 0);
});

test('an approval alerts only when its session row claims the 0 → pending edge', async () => {
  const bodies: string[] = [];
  const prisma = {
    session: {
      findFirst: async () => ({ title: 'Session', ownerId: 'owner-1' }),
    },
    deviceToken: {
      findMany: async () => [{ token: 'device', environment: 'sandbox' }],
    },
  };
  const service = new PushService(prisma as any, enabledConfig());
  (service as any).needsYouSessions = async () => ['s-1'];
  // The fixture key isn't a real ES256 key, so signing a provider JWT would throw.
  (service as any).authToken = () => 'auth-token';
  (service as any).deliver = async (_t: unknown, body: string) => {
    bodies.push(body);
  };
  // The edge is the session row's, held against PostgreSQL in push-claims.pg.spec.ts; modelled here
  // as a stretch the first of its approvals claims and the rest find taken.
  const claims: string[][] = [];
  const rung = new Set<string>();
  (service as any).claimApprovalAlert = async (sessionId: string, approvalId: string) => {
    claims.push([sessionId, approvalId]);
    if (rung.has(sessionId)) return false;
    rung.add(sessionId);
    return true;
  };

  // Parallel tool calls in one turn: an approval apiece, all on the same session.
  await service.notifyApprovalRequest('s-1', 'a-1', 'Bash');
  await service.notifyApprovalRequest('s-1', 'a-2', 'Write');
  await service.notifyApprovalRequest('s-1', 'a-3', 'Edit');

  assert.deepEqual(claims, [['s-1', 'a-1'], ['s-1', 'a-2'], ['s-1', 'a-3']], 'each approval asks the row');
  assert.equal(bodies.length, 1);
  assert.match(bodies[0], /Needs your reply · Bash/);

  // A different session needing you is its own interruption and still alerts.
  (service as any).needsYouSessions = async () => ['s-1', 's-2'];
  await service.notifyApprovalRequest('s-2', 'b-1', 'Bash');
  assert.equal(bodies.length, 2);
  assert.equal(JSON.parse(bodies[1]).aps.badge, 2);
});

function settledSession(over: Record<string, unknown> = {}) {
  return {
    title: 'Fix the login bug',
    ownerId: 'owner-1',
    // Released having finished the work, as its writer stores it beside SUCCEEDED: the alert reads these (plan step 4.8).
    ...releaseFactsOf('finished work'),
    status: RunStatus.SUCCEEDED,
    retryAt: null,
    completedAt: null,
    deletedAt: null,
    error: null,
    owner: { preferences: {} },
    ...over,
  };
}

function settleHarness(session: Record<string, unknown> | null) {
  const sent: { body: string; collapseId?: string }[] = [];
  const lookups: any[] = [];
  const prisma = {
    session: {
      findUnique: async (args: any) => {
        lookups.push(args);
        return session;
      },
    },
    deviceToken: { findMany: async () => [{ token: 'device', environment: 'sandbox' }] },
  };
  const service = new PushService(prisma as any, enabledConfig());
  (service as any).authToken = () => 'auth-token';
  (service as any).deliver = async (
    _t: unknown,
    body: string,
    _p: unknown,
    _pr: unknown,
    collapseId?: string,
  ) => {
    sent.push({ body, collapseId });
  };
  return { service, sent, lookups };
}

test('a settled session alerts its owner, collapsing on the session', async () => {
  const { service, sent } = settleHarness(settledSession());

  await service.notifySessionSettled('s-1');

  assert.equal(sent.length, 1);
  const payload = JSON.parse(sent[0].body);
  assert.equal(payload.aps.alert.title, 'Fix the login bug');
  assert.equal(payload.aps.alert.body, 'Finished');
  assert.equal(payload.aps.category, 'ORBIT_SESSION');
  assert.equal(payload.sessionID, 's-1');
  assert.equal(payload.kind, 'finished');
  // A settled session is not one "needing your reply", so it must not move that count.
  assert.equal(payload.aps.badge, undefined);
  assert.equal(sent[0].collapseId, 'settled-s-1');
});

test('a failure carries its first error line', async () => {
  const { service, sent } = settleHarness(
    settledSession({ ...releaseFactsOf('failed'), status: RunStatus.FAILED, error: 'API Error: 529 overloaded_error' }),
  );

  await service.notifySessionSettled('s-1');

  const payload = JSON.parse(sent[0].body);
  assert.equal(payload.kind, 'failed');
  assert.equal(payload.aps.alert.body, 'Failed · API Error: 529 overloaded_error');
});

test('an ending not worth an interruption sends nothing', async () => {
  const { service, sent } = settleHarness(settledSession({ ...releaseFactsOf('ended'), status: RunStatus.CANCELLED }));
  await service.notifySessionSettled('s-1');
  assert.equal(sent.length, 0);
});

test('the owner can turn settle alerts off', async () => {
  const off = settleHarness(settledSession({ owner: { preferences: { notifySessionFinished: false } } }));
  await off.service.notifySessionSettled('s-1');
  assert.equal(off.sent.length, 0);

  // Absent (and explicit true) means on — the switch only has to be written to opt out.
  const on = settleHarness(settledSession({ owner: { preferences: { notifySessionFinished: true } } }));
  await on.service.notifySessionSettled('s-1');
  assert.equal(on.sent.length, 1);
});

test('a vanished session is not an error', async () => {
  const { service, sent } = settleHarness(null);
  await service.notifySessionSettled('s-gone');
  assert.equal(sent.length, 0);
});

// ── the settle body prefers the recap ──────────────────────────────────────

test('a settled session with a recap says the recap', async () => {
  const { service, sent, lookups } = settleHarness(
    settledSession({ recapText: 'Fixed the redirect; tests pass. Next: ship it.' }),
  );

  await service.notifySessionSettled('s-1');

  const payload = JSON.parse(sent[0].body);
  assert.equal(payload.kind, 'finished');
  assert.equal(payload.aps.alert.body, 'Fixed the redirect; tests pass. Next: ship it.');
  // The recap has to be read off the row — a select that forgets it is silently back to rules.
  assert.equal(lookups[0].select.recapText, true);
});

test('a settled session with no recap keeps the rules line', async () => {
  const { service, sent } = settleHarness(settledSession());

  await service.notifySessionSettled('s-1');

  assert.equal(JSON.parse(sent[0].body).aps.alert.body, 'Finished');
});

test('a recap too long for a notification is cut', async () => {
  const { service, sent } = settleHarness(settledSession({ recapText: 'y'.repeat(300) }));

  await service.notifySessionSettled('s-1');

  const body = JSON.parse(sent[0].body).aps.alert.body as string;
  assert.equal(body.length, 200);
  assert.ok(body.endsWith('…'));
});

// RUNNING, or with a SubAgent in flight: a running SubAgent asks after its parent's turn ended (docs/subagent-design.md
// §5.3), and needsYouSessions then decides whether the card is one.
test('approval push initially requires a canonical Open, non-ending RUNNING session, or one with a SubAgent running', async () => {
  const calls: any[] = [];
  const prisma = {
    session: {
      findFirst: async (args: any) => {
        calls.push(args);
        return null;
      },
    },
  };
  const service = new PushService(prisma as any, enabledConfig());

  await service.notifyApprovalRequest('s-completed', 'a-1', 'Bash');

  assert.deepEqual(calls[0].where, {
    id: 's-completed',
    OR: [turnStateFilter(['IN_FLIGHT']), { runningSubagents: { isEmpty: false } }],
    completedAt: null,
    archivedAt: null,
    deletedAt: null,
    cancelRequestedAt: null,
  });
});

// ── notifyAgentMessage ─────────────────────────────────────────────────────

/**
 * A PushService whose delivery is captured, wired to one session with one registered device. The
 * once-a-minute limit lives on the rows (a session's agentNotifiedAt, the account's for a headless
 * call), modelled here with the compare-and-set `claimAgentNotify` sends; `beforeClaim` runs between
 * the service's read and its claim, where a call on another apiserver can land.
 */
function agentNotifyHarness(opts: {
  session?: Record<string, unknown> | null;
  preferences?: Record<string, unknown>;
  tokens?: { token: string; environment: string }[];
  devices?: number;
  moduleRef?: any;
} = {}) {
  const sent: string[] = [];
  const rang = { sessions: new Map<string, Date>(), account: null as Date | null, beforeClaim: () => {} };
  // The statement's own predicate: never rang, or rang at least the interval before the claim's clock.
  const free = (last: Date | null | undefined, where: any) => !last || last <= where.OR[1].agentNotifiedAt.lte;
  const prisma = {
    session: {
      findFirst: async (q: any) => (opts.session === undefined
        ? { title: 'Fix the login bug', agentNotifiedAt: rang.sessions.get(q.where.id) ?? null }
        : opts.session),
      updateMany: async ({ where, data }: any) => {
        rang.beforeClaim();
        if (!free(rang.sessions.get(where.id), where)) return { count: 0 };
        rang.sessions.set(where.id, data.agentNotifiedAt);
        return { count: 1 };
      },
    },
    user: {
      findUnique: async () => ({ preferences: opts.preferences ?? {}, agentNotifiedAt: rang.account }),
      updateMany: async ({ where, data }: any) => {
        rang.beforeClaim();
        if (!free(rang.account, where)) return { count: 0 };
        rang.account = data.agentNotifiedAt;
        return { count: 1 };
      },
    },
    deviceToken: {
      findMany: async () => opts.tokens ?? [{ token: 'device', environment: 'sandbox' }],
    },
  };
  const service = new PushService(prisma as any, enabledConfig(), undefined, opts.moduleRef);
  (service as any).authToken = () => 'auth-token';
  (service as any).deliver = async (_t: unknown, body: string) => {
    sent.push(body);
    return opts.devices ?? 1;
  };
  return { service, sent, rang, prisma };
}

const agentInput = { ownerId: 'owner-1', sessionId: 's-1', fallbackTitle: 'runner-a', message: 'x' };

test('M6 delayed fallback bypasses the already-consumed notify rate limit', async () => {
  const { service, sent, rang } = agentNotifyHarness();
  rang.sessions.set('s-1', new Date());
  rang.beforeClaim = () => { assert.fail('a delayed fallback must not claim twice'); };
  assert.equal((await service.notifyAgentMessage({
    ...agentInput, message: 'Not reviewed by the coordinator · Please decide',
  }, true)).delivered, true);
  assert.equal(sent.length, 1);
  assert.match(JSON.parse(sent[0]).aps.alert.body, /^Not reviewed by the coordinator · /);
});

test('R10 delayed question bypasses the approval stretch claim and labels push and Feishu', async () => {
  const bodies: string[] = [];
  const cards: unknown[][] = [];
  const feishu = {
    approvalCard: (...args: unknown[]) => { cards.push(args); return {}; },
    post: async () => true,
  };
  const service = new PushService({ session: { findFirst: async () => ({ title: 'Run', ownerId: 'owner-1' }) } } as any, enabledConfig(), feishu as any);
  (service as any).needsYouSessions = async () => ['s-1'];
  (service as any).channels = async () => ({ tokens: [], feishu: { ownerId: 'owner-1' } });
  (service as any).claimApprovalAlert = () => { assert.fail('fallback is claimed by owner_alerted_at'); };
  (service as any).deliver = async (_tokens: unknown, body: string) => { bodies.push(body); };
  await service.notifyApprovalRequest('s-1', 'question-1', 'AskUserQuestion', true);
  assert.match(JSON.parse(bodies[0]).aps.alert.body, /^Not reviewed by the coordinator · /);
  assert.equal(cards[0][3], true, 'Feishu card gets the fallback label as well');
});

test("an agent's message is titled with its session and replyable from the banner", async () => {
  const { service, sent } = agentNotifyHarness();

  const result = await service.notifyAgentMessage({
    ...agentInput,
    message: 'Need the staging DB password to continue',
  });

  assert.deepEqual(result, { delivered: true, devices: 1 });
  const payload = JSON.parse(sent[0]);
  assert.equal(payload.aps.alert.title, 'Fix the login bug');
  assert.equal(payload.aps.alert.body, 'Need the staging DB password to continue');
  // The category the clients register a Reply action on: an agent's question is answerable
  // without opening the app, which is most of the reason to ask this way at all.
  assert.equal(payload.aps.category, 'ORBIT_SESSION');
  assert.equal(payload.sessionID, 's-1');
  assert.equal(payload.kind, 'agent-message');
  // "Needs your reply" is what the badge counts, and an agent talking is not that.
  assert.equal(payload.aps.badge, undefined);
});

test('a headless notify is titled with the runner and routes nowhere', async () => {
  const { service, sent } = agentNotifyHarness();

  const result = await service.notifyAgentMessage({
    ownerId: 'owner-1',
    fallbackTitle: 'runner-a',
    message: 'Nightly backup finished',
  });

  assert.equal(result.delivered, true);
  const payload = JSON.parse(sent[0]);
  assert.equal(payload.aps.alert.title, 'runner-a');
  // No session to reply into, so no category and no route — the clients ignore a payload
  // that names no session, which is exactly right for an alert about the machine.
  assert.equal(payload.aps.category, undefined);
  assert.equal(payload.sessionID, undefined);
});

test('one session cannot ring the same phone twice in a minute', async () => {
  const { service, sent } = agentNotifyHarness();

  assert.equal((await service.notifyAgentMessage(agentInput)).delivered, true);
  const second = await service.notifyAgentMessage(agentInput);

  assert.equal(second.delivered, false);
  assert.match(second.reason ?? '', /rate limited/);
  assert.equal(sent.length, 1);
});

test('a different session is not blocked by another session having just alerted', async () => {
  const { service, sent } = agentNotifyHarness();

  await service.notifyAgentMessage(agentInput);
  const other = await service.notifyAgentMessage({ ...agentInput, sessionId: 's-2' });

  // The limit protects the person from one runaway run, not from having several runs.
  assert.equal(other.delivered, true);
  assert.equal(sent.length, 2);
});

test('a ring recorded since the read, on another apiserver or through the other door, refuses this one', async () => {
  const { service, sent, rang } = agentNotifyHarness();
  // Another call for the same session lands between this one's read and its claim.
  rang.beforeClaim = () => {
    if (!rang.sessions.has('s-1')) rang.sessions.set('s-1', new Date(Date.now() - 15_500));
  };

  const result = await service.notifyAgentMessage(agentInput);

  assert.deepEqual(result, { delivered: false, reason: 'rate limited — try again in 45s' });
  assert.equal(sent.length, 0, 'the call that lost the claim rings nobody');
});

test('a headless notify has the account\'s own once-a-minute turn, apart from every session\'s', async () => {
  const { service, sent, rang } = agentNotifyHarness();
  const headless = { ownerId: 'owner-1', fallbackTitle: 'runner-a', message: 'Nightly backup finished' };

  assert.equal((await service.notifyAgentMessage(headless)).delivered, true);
  assert.ok(rang.account instanceof Date, 'kept on the account row');
  const again = await service.notifyAgentMessage(headless);
  assert.equal(again.delivered, false);
  assert.match(again.reason ?? '', /rate limited/);
  assert.equal((await service.notifyAgentMessage(agentInput)).delivered, true, 'a session is not held by it');
  assert.equal(sent.length, 2);
});

test('a session that rang a minute ago or more may ring again', async () => {
  const { service, sent, rang } = agentNotifyHarness();
  rang.sessions.set('s-1', new Date(Date.now() - 60_000));

  assert.equal((await service.notifyAgentMessage(agentInput)).delivered, true);
  assert.equal(sent.length, 1);
});

test('the owner can turn agent notifications off on their own', async () => {
  const off = agentNotifyHarness({ preferences: { notifyAgentMessage: false } });
  const refused = await off.service.notifyAgentMessage(agentInput);
  assert.equal(refused.delivered, false);
  assert.equal(off.sent.length, 0);

  // Its own switch: someone who wants Orbit's settle alert does not necessarily want a model
  // deciding to interrupt them, so turning that one off must not turn this one off.
  const on = agentNotifyHarness({ preferences: { notifySessionFinished: false } });
  assert.equal((await on.service.notifyAgentMessage(agentInput)).delivered, true);
});

test('a session belonging to another account is not found', async () => {
  const { service, sent } = agentNotifyHarness({ session: null });

  const result = await service.notifyAgentMessage(agentInput);

  assert.deepEqual(result, { delivered: false, reason: 'session not found' });
  assert.equal(sent.length, 0);
});

test('nothing to deliver to is reported, not swallowed', async () => {
  const { service } = agentNotifyHarness({ tokens: [] });
  const result = await service.notifyAgentMessage(agentInput);
  // The agent has to be able to tell "they were told" from "nobody was told" — otherwise it
  // waits for a reply that was never going to come.
  assert.equal(result.delivered, false);
  assert.match(result.reason ?? '', /no devices/);
});

test('a message APNs accepted for nobody is not reported as delivered', async () => {
  const { service } = agentNotifyHarness({ devices: 0 });
  const result = await service.notifyAgentMessage(agentInput);
  assert.equal(result.delivered, false);
});

test('an over-long message is delivered cut, and says so', async () => {
  const { service, sent } = agentNotifyHarness();

  const result = await service.notifyAgentMessage({ ...agentInput, message: 'y'.repeat(400) });

  assert.equal(result.delivered, true);
  assert.equal(result.truncated, true);
  assert.equal(JSON.parse(sent[0]).aps.alert.body.length, 200);
});

test('an empty message is refused before anything is looked up', async () => {
  const { service, sent } = agentNotifyHarness();
  const result = await service.notifyAgentMessage({ ...agentInput, message: '  \n ' });
  assert.equal(result.delivered, false);
  assert.equal(sent.length, 0);
});

// ── notifyOwnerItem ────────────────────────────────────────────────────────
//
// Contract §7.6 V12: four owner items ring a phone, and an exception the coordinator is still
// working on does not. The cases below are the two that section names, plus the one that keeps the
// five "now yours" headings agreeing with the card the banner opens.

/** One `project_open_item` row, as the push's own select reads it. */
function openItem(over: Record<string, unknown> = {}) {
  return {
    kind: 'COORDINATOR_QUESTION',
    state: 'OPEN',
    assignee: 'OWNER',
    assigneeReason: 'DEFAULT',
    title: 'Coordinator asks: Take the slower fix?',
    payload: {
      question: 'Take the slower fix?',
      options: [],
      recommendedOption: null,
      blocksTaskIds: [],
      ifUnanswered: null,
    },
    waitingSince: new Date('2026-09-13T10:00:00Z'),
    escalatedAt: null,
    ownerId: 'owner-1',
    projectId: 'project-1',
    promotionId: null,
    project: {
      title: 'Integration line',
      coordinatorEnabled: true,
      coordinatorSessionId: 'coordinator',
    },
    ...over,
  };
}

function ownerItemHarness(
  item: Record<string, unknown> | null,
  promotion: Record<string, unknown> | null = null,
) {
  const sent: { body: string; collapseId?: string }[] = [];
  const prisma = {
    // The open owner requests and waiting task moves the same row counts (none here).
    ownerRequest: { findMany: async () => [] },
    projectHandoffApproval: { findMany: async () => [] },
    scheduleChangeRequest: { findMany: async () => [] },
    projectOpenItem: { findUnique: async () => item },
    // Whether the item is one nobody owes any more (`openItemsNoLongerOwed`): it is still owed.
    $queryRaw: async (): Promise<Array<{ id: string }>> => [],
    projectPromotion: { findUnique: async () => promotion },
    deviceToken: { findMany: async () => [{ token: 'device', environment: 'sandbox' }] },
  };
  const service = new PushService(prisma as any, enabledConfig());
  (service as any).authToken = () => 'auth-token';
  (service as any).deliver = async (
    _t: unknown,
    body: string,
    _p: unknown,
    _pr: unknown,
    collapseId?: string,
  ) => {
    sent.push({ body, collapseId });
  };
  return { service, sent };
}

test('the five owner item kinds push', async () => {
  const cases: Array<{
    what: string;
    item: Record<string, unknown>;
    promotion?: Record<string, unknown>;
    kind: string;
    title: string;
    body: string;
  }> = [
    {
      what: 'a merge waiting to be confirmed',
      item: openItem({ kind: 'PROMOTION_APPROVAL', title: 'Merge 3 tasks into main?', payload: {}, promotionId: 'promotion-1' }),
      promotion: {
        sourceRef: 'refs/heads/orbit/project-integration',
        upstreamRef: 'refs/heads/main',
        includedTaskIds: ['t1', 't2', 't3'],
      },
      kind: 'approve-merge-to-main',
      title: 'Merge orbit/project-integration into main?',
      body: '3 tasks passed checks on the combined tree · Integration line',
    },
    {
      what: 'a question the coordinator asked',
      item: openItem(),
      kind: 'coordinator-question',
      title: 'The coordinator has a question',
      body: 'Take the slower fix? · Integration line',
    },
    {
      what: 'an exception nobody acted on',
      item: openItem({
        kind: 'TASK_FAILED',
        assigneeReason: 'ESCALATED',
        title: 'Task failed: Add the landing receipt',
        payload: {},
        escalatedAt: new Date('2026-09-13T12:00:00Z'),
      }),
      kind: 'escalated-to-you',
      title: 'Now yours — no one acted on this for 2h',
      body: 'Task failed: Add the landing receipt · Integration line',
    },
    {
      what: 'a coordinator that paused itself',
      item: openItem({
        kind: 'FUSE_PAUSED',
        title: 'The coordinator paused itself',
        payload: {
          dimension: 'SELF_STARTED_TURNS',
          observed: 41,
          limit: 40,
          spendToday: { selfStartedTurns: 41, sessionsOpened: 2, successorRetries: 0 },
          heldCount: 1,
        },
      }),
      kind: 'fuse-paused',
      title: 'The coordinator paused itself',
      body: 'It started 41 turns on its own today — the limit is 40 · Integration line',
    },
    {
      what: 'work that reached main without the owner\'s confirmation (§10.7, owner 2026-10-28)',
      item: openItem({
        kind: 'LANDED_WITHOUT_CONFIRMATION',
        title: 'Reached main without your confirmation: Add the landing receipt',
        payload: {
          receiptId: 'receipt-1', recordedBy: 'RUNNER', targetBranch: 'main', sourceSha: 'a'.repeat(40), observed: true,
        },
      }),
      kind: 'landed-without-confirmation',
      title: 'Landed without your confirmation',
      body: 'Reached main without your confirmation: Add the landing receipt · Integration line',
    },
    {
      what: 'the deploy-time pass\'s one item for the project (§10.9 UL:backfill)',
      item: openItem({
        kind: 'LANDED_WITHOUT_CONFIRMATION',
        title: 'Reached main without your confirmation: 3 tasks',
        payload: { backfill: true, jobId: 'job-1', targetBranch: 'main', receipts: [] },
      }),
      kind: 'landed-without-confirmation',
      title: 'Landed without your confirmation',
      body: 'Reached main without your confirmation: 3 tasks · Integration line',
    },
  ];

  for (const c of cases) {
    const { service, sent } = ownerItemHarness(c.item, c.promotion ?? null);
    await service.notifyOwnerItem('item-1');

    assert.equal(sent.length, 1, c.what);
    const payload = JSON.parse(sent[0].body);
    assert.equal(payload.kind, c.kind, c.what);
    assert.equal(payload.aps.alert.title, c.title, c.what);
    assert.equal(payload.aps.alert.body, c.body, c.what);
    // Its own category, and the coordinator conversation the card is drawn in: a tap has to land on
    // the card itself, which the item id in the payload names.
    assert.equal(payload.aps.category, 'ORBIT_OWNER_ITEM', c.what);
    assert.equal(payload.sessionID, 'coordinator', c.what);
    assert.equal(payload.projectID, 'project-1', c.what);
    assert.equal(payload.openItemID, 'item-1', c.what);
    assert.equal(payload.aps['thread-id'], 'project-1', c.what);
    assert.equal(sent[0].collapseId, 'owner-item-item-1', c.what);
    // The badge counts conversations needing a reply; these are counted there by the coordinator's
    // own row, so an item's push must not set a second opinion of it.
    assert.equal(payload.aps.badge, undefined, c.what);
  }
});

test('a switched-off coordinator still routes the tap to the conversation the card is drawn in', async () => {
  // The account owner's report, 2026-09-22: a project confirmed but never started — a bound
  // coordinator conversation, `coordinatorEnabled` false, and its exceptions handed to the owner
  // because `deliver()` had nowhere to put them. The card is drawn in that conversation (the
  // client's read is the binding, never the switch), so the tap has to land on it.
  const off = ownerItemHarness(
    openItem({
      kind: 'TASK_FAILED',
      assigneeReason: 'NO_COORDINATOR',
      title: 'Task failed: [WARC] 000_00022 的 WARC 依赖',
      payload: {},
      project: {
        title: 'FineWeb × Common Crawl → RocksDB 语料库',
        coordinatorEnabled: false,
        coordinatorSessionId: 'coordinator',
      },
    }),
  );
  await off.service.notifyOwnerItem('item-1');
  assert.equal(JSON.parse(off.sent[0].body).sessionID, 'coordinator');

  // And a project that genuinely has no conversation to open still routes nowhere: the card lives
  // on its page, and the clients ignore a payload naming no session.
  const unbound = ownerItemHarness(
    openItem({
      kind: 'TASK_FAILED',
      assigneeReason: 'NO_COORDINATOR',
      title: 'Task failed: [WARC] 000_00022 的 WARC 依赖',
      payload: {},
      project: { title: 'FineWeb × Common Crawl → RocksDB 语料库', coordinatorSessionId: null },
    }),
  );
  await unbound.service.notifyOwnerItem('item-1');
  assert.equal(JSON.parse(unbound.sent[0].body).sessionID, undefined);
});

test('an item still with the coordinator does not push', async () => {
  // A merge conflict on its way to the coordinator: somebody is on it, and the owner is not them.
  const conflict = openItem({
    kind: 'INTEGRATION_CONFLICT',
    assignee: 'COORDINATOR',
    assigneeReason: 'DEFAULT',
    title: 'Merge conflict — needs a fix on the task branch',
    payload: {},
  });
  const withCoordinator = ownerItemHarness(conflict);
  await withCoordinator.service.notifyOwnerItem('item-1');
  assert.equal(withCoordinator.sent.length, 0);

  // The same item once the clock hands it over IS the owner's, so the fixture is witnessing the
  // assignee and not the kind.
  const escalated = ownerItemHarness({
    ...conflict,
    assignee: 'OWNER',
    assigneeReason: 'ESCALATED',
    escalatedAt: new Date('2026-09-13T12:00:00Z'),
  });
  await escalated.service.notifyOwnerItem('item-1');
  assert.equal(escalated.sent.length, 1);

  // And an item that was answered while this call was on its way is nobody's to be told about.
  const answered = ownerItemHarness(openItem({ state: 'RESOLVED' }));
  await answered.service.notifyOwnerItem('item-1');
  assert.equal(answered.sent.length, 0);
});

test('an escalated item says which way it became yours', async () => {
  const headings: Array<[string, string]> = [
    ['COORDINATOR_ENDED', 'Now yours — the coordinator conversation ended'],
    ['CHAIN_LIMIT', 'Now yours — the 3rd failure in this chain'],
    ['HANDED_OVER', 'Now yours — the coordinator handed it over'],
    ['NO_COORDINATOR', 'Now yours — this project has no coordinator'],
  ];
  for (const [reason, title] of headings) {
    const { service, sent } = ownerItemHarness(
      openItem({ kind: 'TASK_FAILED', assigneeReason: reason, title: 'Task failed: Add the receipt', payload: {} }),
    );
    await service.notifyOwnerItem('item-1');
    assert.equal(JSON.parse(sent[0].body).aps.alert.title, title, reason);
  }
});

test('X-E5’s lease item tells how long the runner has been silent, not the escalation formula', async () => {
  // The item is escalated at birth, so "no one acted on this for …" would only ever say 1s: the
  // contract (revision 23) gives this kind its own heading, counted from the last report the claim
  // made — ten minutes of lease plus X-E5's fifteen, at the earliest. The body is §4.2's own title,
  // so the banner names the landing the silence belongs to.
  const { service, sent } = ownerItemHarness(openItem({
    kind: 'LANDING_LEASE_EXPIRED',
    assignee: 'OWNER',
    assigneeReason: 'ESCALATED',
    title: 'No word from the runner: Add the landing receipt',
    payload: { lastReportAt: '2026-09-13T12:00:00.000Z' },
    waitingSince: new Date('2026-09-13T12:27:00Z'),
    escalatedAt: new Date('2026-09-13T12:27:00Z'),
  }));
  await service.notifyOwnerItem('item-1');
  assert.equal(sent.length, 1);
  const payload = JSON.parse(sent[0].body);
  assert.equal(payload.kind, 'escalated-to-you');
  assert.equal(payload.aps.alert.title, 'Now yours — no report from the runner for 27m');
  assert.equal(payload.aps.alert.body, 'No word from the runner: Add the landing receipt · Integration line');
});

test('an Antigravity sign-out is announced under the name the Providers page gives it', async () => {
  const prisma = {
    runner: { findUnique: async () => ({ name: 'hpc-01', displayName: 'HPC', ownerId: 'owner-1' }) },
    deviceToken: { findMany: async () => [{ token: 'device-1', userId: 'owner-1' }] },
  };
  const service = new PushService(prisma as any, enabledConfig());
  (service as any).authToken = () => 'auth-token';
  const sent: any[] = [];
  (service as any).deliver = async (_tokens: unknown, body: string) => {
    sent.push(JSON.parse(body));
  };

  await service.notifyEngineSignedOut('runner-1', 'antigravity');

  assert.equal(sent.length, 1);
  assert.equal(sent[0].aps.alert.title, 'HPC');
  assert.match(sent[0].aps.alert.body, /^Antigravity signed out — sessions on this runner won't start until you sign in again\.$/);
  assert.deepEqual([sent[0].engine, sent[0].kind, sent[0].runnerID], ['antigravity', 'engine-signed-out', 'runner-1']);
});

/** The Claude region push (docs/claude-region-check-contract.md §10, board 04 "push (flip)"), sent for runner `runnerId`. */
async function claudeRegionPush(runnerId: string, runner: { name: string; displayName: string | null } | null) {
  const prisma = {
    runner: { findUnique: async () => (runner ? { ...runner, ownerId: 'owner-1' } : null) },
    deviceToken: { findMany: async () => [{ token: 'device-1', userId: 'owner-1' }] },
  };
  const service = new PushService(prisma as any, enabledConfig());
  (service as any).authToken = () => 'auth-token';
  const sent: { body: string; type: unknown; collapseId?: string }[] = [];
  (service as any).deliver = async (_tokens: unknown, body: string, type: unknown, _priority: unknown, collapseId?: string) => {
    sent.push({ body, type, collapseId });
  };
  await service.notifyClaudeRegionBlocked(runnerId, 'mainland China');
  return sent;
}

test('a confirmed Claude region flip is announced about the machine, in board 04’s words', async () => {
  const sent = await claudeRegionPush('runner-1', { name: 'workstation-gpu', displayName: 'HPC' });
  assert.equal(sent.length, 1);
  const payload = JSON.parse(sent[0].body);
  assert.equal(payload.aps.alert.title, 'HPC');
  assert.equal(
    payload.aps.alert.body,
    'Claude Code can’t use Anthropic on HPC — its connection is now in mainland China. Sessions on Anthropic accounts or keys there wait until you switch provider or move them.',
  );
  // About the machine: no badge, no session; a tap opens the runner.
  assert.equal(payload.aps.badge, undefined);
  assert.equal(payload.sessionID, undefined);
  assert.deepEqual([payload.kind, payload.runnerID, payload.engine], ['claude-region-blocked', 'runner-1', 'claude']);
  // A runner known by its registered name alone is named so; one gone sends nothing.
  const plain = await claudeRegionPush('runner-2', { name: 'workstation-gpu', displayName: null });
  assert.match(JSON.parse(plain[0].body).aps.alert.body, /^Claude Code can’t use Anthropic on workstation-gpu — /);
  assert.equal((await claudeRegionPush('runner-3', null)).length, 0);
});

// The shared Android fixture's sample is this send: fcm-transport.spec converts it to the FCM data it holds, and
// Android's PushAuthorityTest parses that data, so the wire shape is pinned on both sides.
test('the shared Android fixture carries what notifyClaudeRegionBlocked sends, key for key', async () => {
  const fixture = JSON.parse(readFileSync(path.resolve(__dirname, '../../../shared/src/android-push.fixture.json'), 'utf8'));
  const sample = fixture.samples.find((candidate: { name: string }) => candidate.name === 'claude-region-blocked');
  assert.ok(sample, 'the shared Android fixture has no claude-region-blocked sample');
  const sent = await claudeRegionPush(sample.source.runnerID, { name: 'workstation-gpu', displayName: 'HPC' });
  assert.equal(sent[0].body, JSON.stringify(sample.source));
  assert.deepEqual([sample.pushType, sample.collapseId], [sent[0].type, sent[0].collapseId]);
});

/** The runner presence push (ReaperService.alertRunnerPresence), sent for runner `runnerId`. */
async function runnerPresencePush(runnerId: string, runner: { name: string; displayName: string | null } | null, presence: 'offline' | 'online') {
  const prisma = {
    runner: { findUnique: async () => (runner ? { ...runner, ownerId: 'owner-1' } : null) },
    deviceToken: { findMany: async () => [{ token: 'device-1', userId: 'owner-1' }] },
  };
  const service = new PushService(prisma as any, enabledConfig());
  (service as any).authToken = () => 'auth-token';
  const sent: { body: string; type: unknown; collapseId?: string }[] = [];
  (service as any).deliver = async (_tokens: unknown, body: string, type: unknown, _priority: unknown, collapseId?: string) => {
    sent.push({ body, type, collapseId });
  };
  await service.notifyRunnerPresence(runnerId, presence);
  return sent;
}

test('a runner gone offline, and back, is announced about the machine under one collapse id', async () => {
  const [offline] = await runnerPresencePush('runner-1', { name: 'studio-mac', displayName: 'Studio' }, 'offline');
  const payload = JSON.parse(offline.body);
  assert.equal(payload.aps.alert.title, 'Studio');
  assert.equal(payload.aps.alert.body,
    "Studio is offline: Orbit hasn't heard from it for 5 minutes. Sessions on it can't run until it's back.");
  assert.equal(payload.aps.badge, undefined);
  assert.equal(payload.sessionID, undefined);
  assert.deepEqual([payload.kind, payload.runnerID, offline.type, offline.collapseId],
    ['runner-offline', 'runner-1', 'alert', 'runner-presence-runner-1']);
  const [online] = await runnerPresencePush('runner-1', { name: 'studio-mac', displayName: null }, 'online');
  const back = JSON.parse(online.body);
  assert.equal(back.aps.alert.body, 'studio-mac is back online.');
  assert.deepEqual([back.kind, online.collapseId], ['runner-online', 'runner-presence-runner-1']);
  assert.equal((await runnerPresencePush('runner-3', null, 'offline')).length, 0);
});

test('the shared Android fixture carries what notifyRunnerPresence sends, key for key', async () => {
  const fixture = JSON.parse(readFileSync(path.resolve(__dirname, '../../../shared/src/android-push.fixture.json'), 'utf8'));
  for (const presence of ['offline', 'online'] as const) {
    const sample = fixture.samples.find((candidate: { name: string }) => candidate.name === `runner-${presence}`);
    assert.ok(sample, `the shared Android fixture has no runner-${presence} sample`);
    const [sent] = await runnerPresencePush(sample.source.runnerID, { name: 'studio-mac', displayName: null }, presence);
    assert.equal(sent.body, JSON.stringify(sample.source));
    assert.deepEqual([sample.pushType, sample.collapseId], [sent.type, sent.collapseId]);
  }
});

/** The owner's devices, as the alerts below reach them: one registered token, each send recorded. */
function deviceAlertHarness(deliver?: () => Promise<void>) {
  const prisma = { deviceToken: { findMany: async () => [{ token: 'device-1', userId: 'owner-1' }] } };
  const service = new PushService(prisma as any, enabledConfig());
  (service as any).authToken = () => 'auth-token';
  const sent: { payload: any; collapseId?: string }[] = [];
  (service as any).deliver = async (_tokens: unknown, body: string, _p: unknown, _pr: unknown, collapseId?: string) => {
    if (deliver) await deliver();
    sent.push({ payload: JSON.parse(body), collapseId });
  };
  return { service, sent };
}

/** A wakeup that failed is Orbit's own housekeeping: it goes to Feishu when one is bound, never to a device. */
function wakeupMissedHarness() {
  const service = new PushService({} as any, enabledConfig());
  const devices: unknown[] = [];
  const cards: any[] = [];
  (service as any).channels = async () => ({ tokens: [{ token: 'device-1' }], feishu: { appId: 'app-1' } });
  (service as any).deliver = async (...args: unknown[]) => { devices.push(args); };
  (service as any).feishuOther = async (_feishu: unknown, input: unknown) => { cards.push(input); return true; };
  return { service, devices, cards };
}

test('a silent wakeup loop reaches Feishu under its session, collapsing on that one silence, and no device', async () => {
  const { service, devices, cards } = wakeupMissedHarness();
  const alertedAt = new Date('2026-11-01T10:20:00.000Z');

  await service.notifyLoopMissed({
    ownerId: 'owner-1',
    sessionId: 's-1',
    title: 'Migrate the archive',
    missed: { loopId: 'loop-1', ticks: 3, alertedAt },
    reason: 'RUNNER_OFFLINE',
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(devices.length, 0);
  assert.deepEqual(cards, [{
    kind: 'loop-missed', title: 'Migrate the archive', body: 'Wakeup loop missed 3 ticks: the runner is offline.',
    collapseId: `loop-loop-1-${alertedAt.getTime()}`, sessionId: 's-1',
  }]);
});

test('each reason a loop is silent reads as English, and one tick is not "1 ticks"', async () => {
  const { service, cards } = wakeupMissedHarness();
  for (const reason of ['SESSION_FAILED', 'TURN_QUEUED'] as const) {
    await service.notifyLoopMissed({
      ownerId: 'owner-1', sessionId: 's-1', title: null, missed: { loopId: 'loop-1', ticks: 1, alertedAt: new Date() }, reason,
    });
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(cards.map((c) => [c.title, c.body]), [
    ['Orbit', 'Wakeup loop missed 1 tick: the session failed.'],
    ['Orbit', 'Wakeup loop missed 1 tick: its turn is queued and has not started.'],
  ]);
});

test('a one-shot wakeup dropped with its FAILED session reaches Feishu once, under the wakeup, and no device', async () => {
  const { service, devices, cards } = wakeupMissedHarness();

  await service.notifyLoopMissed({
    ownerId: 'owner-1', sessionId: 's-1', title: 'Watch the deploy', missed: { wakeupId: 'wakeup-1' }, reason: 'SESSION_FAILED',
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(devices.length, 0);
  assert.deepEqual(cards.map((c) => [c.title, c.body, c.kind, c.sessionId, c.collapseId]), [
    ['Watch the deploy', 'Scheduled wakeup dropped: the session failed.', 'wakeup-dropped', 's-1', 'wakeup-wakeup-1'],
  ]);
});

// A terminal asking to be approved (docs/terminal-session-design.md): the owner's devices ring with the machine and the
// code, collapsed per request. The shared Android fixture's `terminal-login` sample is this send, so Android's
// PushMessage parses exactly what is sent (PushAuthorityTest) and fcm-transport.spec converts it to the data it holds.
function terminalLoginHarness(status = 'PENDING') {
  const { service, sent } = deviceAlertHarness();
  (service as any).prisma.terminalLogin = {
    findUnique: async () => ({
      ownerId: 'owner-1', runnerId: '019a0000-0000-7000-8000-00000000000c', machineName: 'dev-laptop', userCode: '7KQ-4MZ', status,
    }),
  };
  return { service, sent };
}

test('a terminal asking to be approved rings with its machine and code, and the shared Android fixture is that send', async () => {
  const fixture = JSON.parse(readFileSync(path.resolve(__dirname, '../../../shared/src/android-push.fixture.json'), 'utf8'));
  const { service, sent } = terminalLoginHarness();
  await service.notifyTerminalLogin('019a0000-0000-7000-8000-00000000000b');
  assert.equal(sent.length, 1);
  const { payload, collapseId } = sent[0];
  assert.deepEqual(payload.aps.alert, { title: 'Approve a terminal?', body: 'Terminal on dev-laptop · code 7KQ-4MZ' });
  assert.deepEqual([payload.kind, payload.terminalLoginID, payload.runnerID],
    ['terminal-login', '019a0000-0000-7000-8000-00000000000b', '019a0000-0000-7000-8000-00000000000c']);
  assert.equal(payload.aps.badge, undefined);
  assert.equal(collapseId, 'terminal-login-019a0000-0000-7000-8000-00000000000b');
  const sample = fixture.samples.find((candidate: { name: string }) => candidate.name === 'terminal-login');
  assert.ok(sample, 'the shared Android fixture has no terminal-login sample');
  assert.equal(JSON.stringify(payload), JSON.stringify(sample.source));
  assert.deepEqual([sample.pushType, sample.collapseId], ['alert', collapseId]);
});

test('a terminal request already decided rings nothing', async () => {
  const { service, sent } = terminalLoginHarness('APPROVED');
  await service.notifyTerminalLogin('019a0000-0000-7000-8000-00000000000b');
  assert.equal(sent.length, 0);
});

// The orphan sweep's push to an owner with no coordinator to tell (docs/evidence-always-has-an-addressee-design.md §4):
// the shared Android fixture's `project-orphan` sample is this send, so Android's parser is held to what the server sends.
test('the orphan push names its project, task and session, collapses on its one notice, and is the shared Android fixture key for key', async () => {
  const fixture = JSON.parse(readFileSync(path.resolve(__dirname, '../../../shared/src/android-push.fixture.json'), 'utf8'));
  const { service, sent } = deviceAlertHarness();
  await service.notifyProjectOrphan({
    ownerId: 'owner-1',
    projectId: '019a0000-0000-7000-8000-000000000004',
    noticeId: '019a0000-0000-5000-8000-00000000000b',
    title: 'Session translation: nobody has this',
    body: 'Task “task D” has a running session. Nobody can move it now.',
    taskId: '019a0000-0000-7000-8000-000000000027',
    sessionId: '019a0000-0000-7000-8000-000000000028',
  });
  assert.equal(sent.length, 1);
  const { payload, collapseId } = sent[0];
  assert.deepEqual([payload.kind, payload.projectID, payload.aps['thread-id']],
    ['project-orphan', '019a0000-0000-7000-8000-000000000004', '019a0000-0000-7000-8000-000000000004']);
  // It names what it is about, so a tap opens the quiet run's session rather than the project page.
  assert.deepEqual([payload.taskID, payload.sessionID],
    ['019a0000-0000-7000-8000-000000000027', '019a0000-0000-7000-8000-000000000028']);
  assert.equal(payload.aps.badge, undefined);
  assert.equal(collapseId, 'project-orphan-019a0000-0000-5000-8000-00000000000b');
  const sample = fixture.samples.find((candidate: { name: string }) => candidate.name === 'project-orphan');
  assert.ok(sample, 'the shared Android fixture has no project-orphan sample');
  assert.equal(JSON.stringify(payload), JSON.stringify(sample.source));
  assert.deepEqual([sample.pushType, sample.collapseId], ['alert', collapseId]);
});

test('a wakeup-missed alert that fails is logged, never thrown at the worker', async () => {
  const { service, cards } = wakeupMissedHarness();
  (service as any).channels = async () => { throw new Error('the database went away'); };

  await service.notifyLoopMissed({
    ownerId: 'owner-1', sessionId: 's-1', title: 'Migrate the archive', missed: { loopId: 'loop-1', ticks: 2, alertedAt: new Date() }, reason: 'TURN_QUEUED',
  });

  assert.equal(cards.length, 0);
});


test('notify from an Automatic task run reaches the coordinator without alerting owner devices', async () => {
  const run = randomUUID(), coordinator = randomUUID(), taskId = randomUUID();
  const requests: any[] = [], turns: any[] = [];
  const harness = agentNotifyHarness({
    preferences: { notifyAgentMessage: false },
    moduleRef: { get: () => ({ createTurn: async (...args: any[]) => {
      turns.push(args);
      await args[3].coalesce({ session: harness.prisma.session, $queryRaw: async () => [] });
      await args[3].onTurnWritten({ sessionRequest: { create: async (q: any) => requests.push(q.data) } }, { id: randomUUID() });
      return { placement: 'queued' };
    } }) },
  });
  const live = { turnState: 'IN_FLIGHT', finishedAt: null, status: 'RUNNING', endReason: null, completedAt: null, archivedAt: null,
    deletedAt: null, cancelRequestedAt: null, retryAt: null };
  (harness.prisma as any).$queryRaw = async () => [];
  harness.prisma.session.findFirst = async (q: any) => {
    assert.equal(q.where.ownerId, 'owner-1');
    if (q.select.task) return { title: 'Run', agentNotifiedAt: harness.rang.sessions.get(run) ?? null, task: { id: taskId, title: 'Build', project: {
      id: randomUUID(), coordinatorEnabled: true, coordinatorSessionId: coordinator, exceptionEscalationSeconds: 7200,
    } } };
    if (q.select.turnState) return live;
    return { id: q.where.id, title: 'Run', taskId, workspace: null, permissionMode: 'default', engine: 'codex', owner: { preferences: {} } };
  };
  const result = await harness.service.notifyAgentMessage({ ...agentInput, sessionId: run, message: 'Ready to review' });
  assert.deepEqual(result, { delivered: true, recipient: 'coordinator', recipientSessionId: uuidToBase62(coordinator), placement: 'queued' });
  assert.equal(harness.sent.length, 0);
  assert.equal(turns[0][1], coordinator);
  assert.match(turns[0][2].clientTurnId, /^run-notify:v1:/);
  assert.equal(turns[0][2].content, '');
  assert.equal(requests[0].kind, 'RUN_NOTIFY');
  assert.equal(requests[0].fromSessionId, run);
  assert.equal(requests[0].toSessionId, coordinator);
  assert.equal(requests[0].requestPreview, 'Ready to review');
  assert.equal(requests[0].replyBy.getTime() - harness.rang.sessions.get(run)!.getTime(), 7200000);
  assert.equal(harness.rang.sessions.size, 1);
  const again = await harness.service.notifyAgentMessage({ ...agentInput, sessionId: run });
  assert.equal(again.delivered, false);
  assert.match(again.reason!, /rate limited/);
  assert.equal(turns.length, 1);
  assert.equal(harness.sent.length, 0);
});

for (const project of [null, { coordinatorEnabled: false }]) {
  test(`notify from a task run ${project ? 'with Automatic off' : 'in no project'} alerts owner devices as before`, async () => {
    const { service, sent } = agentNotifyHarness({ session: { title: 'Run', task: { project } } });
    assert.deepEqual(await service.notifyAgentMessage(agentInput), { delivered: true, devices: 1 });
    assert.equal(sent.length, 1);
    assert.equal(JSON.parse(sent[0]).sessionID, agentInput.sessionId);
  });
}

for (const unavailable of ['missing', 'ended', 'paused', 'fused', 'refused']) {
  test(`Automatic run notify falls back once when coordinator is ${unavailable}`, async () => {
    const coordinator = randomUUID();
    const harness = agentNotifyHarness({ moduleRef: { get: () => ({ createTurn: async () => { throw new Error('refused'); } }) } });
    let claims = 0;
    const claim = harness.prisma.session.updateMany;
    harness.prisma.session.updateMany = async (q: any) => { claims++; return claim(q); };
    (harness.prisma as any).$queryRaw = async () => unavailable === 'fused' ? [{ id: 'fuse' }] : [];
    harness.prisma.session.findFirst = async (q: any) => {
      if (q.select.task) return { title: 'Run', task: { id: randomUUID(), title: 'Build', project: {
        id: randomUUID(), coordinatorEnabled: true, coordinatorSessionId: unavailable === 'missing' ? null : coordinator, exceptionEscalationSeconds: 7200,
      } } };
      if (q.select.turnState) return { status: unavailable === 'ended' ? 'COMPLETED' : 'RUNNING', turnState: 'IN_FLIGHT', finishedAt: null, endReason: null,
        completedAt: unavailable === 'ended' ? new Date() : null, archivedAt: null, deletedAt: null,
        cancelRequestedAt: null, retryAt: unavailable === 'paused' ? new Date() : null };
      return null;
    };
    const result = await harness.service.notifyAgentMessage(agentInput);
    assert.equal(result.delivered, true);
    assert.equal(result.recipient, 'owner');
    assert.equal(result.fallback, unavailable === 'missing' ? 'NO_COORDINATOR' : unavailable === 'fused' ? 'COORDINATOR_PAUSED' : unavailable === 'refused' ? 'UNREACHABLE' : 'REVIEWER_ENDED');
    assert.equal(claims, 1);
    assert.equal(harness.sent.length, 1);
    assert.match(JSON.parse(harness.sent[0]).aps.alert.body, /^Not reviewed by the coordinator · /);
  });
}

// ── the session's own notification switches (Settings → Notifications) ────
//
// notifyTurnFinished / notifyNeedsYou: null inherits, 'on' or 'off' overrides; notificationsMuted silences every push of
// the session, on every transport.

test('a finished push follows the session: inherit reads the account, on and off override it, muted silences it', async () => {
  const cases: Array<[string | null, boolean, boolean | undefined, number]> = [
    // [notifyTurnFinished, muted, account notifySessionFinished, pushes]
    [null, false, undefined, 1],
    [null, false, false, 0],
    ['on', false, false, 1],
    ['on', false, undefined, 1],
    ['off', false, undefined, 0],
    ['off', false, true, 0],
    [null, true, undefined, 0],
    ['on', true, true, 0],
  ];
  for (const [notifyTurnFinished, notificationsMuted, notifySessionFinished, pushes] of cases) {
    const preferences = notifySessionFinished === undefined ? {} : { notifySessionFinished };
    const { service, sent, lookups } = settleHarness(settledSession({ notifyTurnFinished, notificationsMuted, owner: { preferences } }));
    await service.notifySessionSettled('s-1');
    assert.equal(sent.length, pushes, JSON.stringify({ notifyTurnFinished, notificationsMuted, notifySessionFinished }));
    assert.equal(lookups[0].select.notifyTurnFinished, true);
    assert.equal(lookups[0].select.notificationsMuted, true);
  }
});

test('a muted or off finished push sends no Feishu card either', async () => {
  for (const over of [{ notificationsMuted: true }, { notifyTurnFinished: 'off' }]) {
    const { service } = settleHarness(settledSession(over));
    let channels = 0;
    (service as any).channels = async () => { channels += 1; return { tokens: [], feishu: { ownerId: 'owner-1' } }; };
    await service.notifySessionSettled('s-1');
    assert.equal(channels, 0, 'decided before any transport is looked up');
  }
});

/** An approval push harness whose session row carries the given switches; claims and deliveries are counted. */
function approvalSwitchHarness(row: Record<string, unknown>, opts: { claim?: boolean } = {}) {
  const bodies: string[] = [];
  const cards: unknown[] = [];
  const joined: unknown[] = [];
  const claims: string[] = [];
  const lookups: any[] = [];
  const feishu = {
    approvalCard: (...args: unknown[]) => ({ args }),
    post: async (_target: unknown, card: unknown) => { cards.push(card); return true; },
    joinApprovalStretch: async (...args: unknown[]) => { joined.push(args); return true; },
  };
  const prisma = {
    session: { findFirst: async (args: any) => { lookups.push(args); return { title: 'Session', ownerId: 'owner-1', ...row }; } },
  };
  const service = new PushService(prisma as any, enabledConfig(), feishu as any);
  (service as any).needsYouSessions = async () => ['s-1'];
  (service as any).channels = async () => ({ tokens: [{ token: 'device', environment: 'sandbox' }], feishu: { ownerId: 'owner-1' } });
  (service as any).claimApprovalAlert = async (_s: string, approvalId: string) => { claims.push(approvalId); return opts.claim ?? true; };
  (service as any).deliver = async (_t: unknown, body: string) => { bodies.push(body); };
  return { service, bodies, cards, joined, claims, lookups };
}

test('an approval or question push follows the session: inherit and on ring, off and muted do not', async () => {
  const cases: Array<[Record<string, unknown>, boolean]> = [
    [{ notifyNeedsYou: null, notificationsMuted: false }, true],
    [{ notifyNeedsYou: 'on', notificationsMuted: false }, true],
    [{ notifyNeedsYou: 'off', notificationsMuted: false }, false],
    [{ notifyNeedsYou: null, notificationsMuted: true }, false],
    [{ notifyNeedsYou: 'on', notificationsMuted: true }, false],
  ];
  for (const [row, rings] of cases) {
    for (const tool of ['Bash', 'AskUserQuestion']) {
      for (const coordinatorFallback of [false, true]) {
        const h = approvalSwitchHarness(row);
        await h.service.notifyApprovalRequest('s-1', 'a-1', tool, coordinatorFallback);
        const label = JSON.stringify({ row, tool, coordinatorFallback });
        assert.equal(h.bodies.length, rings ? 1 : 0, label);
        assert.equal(h.cards.length, rings ? 1 : 0, `Feishu: ${label}`);
        assert.equal(h.lookups[0].select.notifyNeedsYou, true);
        assert.equal(h.lookups[0].select.notificationsMuted, true);
        // A silenced alert takes no edge, so it leaves alerted_approval_at where it was.
        if (!rings) assert.deepEqual(h.claims, [], `no claim: ${label}`);
      }
    }
  }
});

test('a silenced approval does not join a Feishu stretch, and does not block the next one once unmuted', async () => {
  const muted = approvalSwitchHarness({ notificationsMuted: true }, { claim: false });
  await muted.service.notifyApprovalRequest('s-1', 'a-1', 'Bash');
  assert.deepEqual(muted.joined, []);
  assert.deepEqual(muted.claims, []);

  // The row the claim reads was not moved while muted, so the next stretch's opener claims and rings.
  const unmuted = approvalSwitchHarness({ notificationsMuted: false });
  await unmuted.service.notifyApprovalRequest('s-1', 'a-2', 'Bash');
  assert.deepEqual(unmuted.claims, ['a-2']);
  assert.equal(unmuted.bodies.length, 1);
});

test('an agent message to a muted session is refused before it takes the once-a-minute turn', async () => {
  const muted = agentNotifyHarness({ session: { title: 'Fix the login bug', agentNotifiedAt: null, notificationsMuted: true } });
  muted.rang.beforeClaim = () => { assert.fail('a muted session must not spend its turn'); };
  assert.deepEqual(await muted.service.notifyAgentMessage(agentInput), {
    delivered: false, reason: 'notifications are muted for this session',
  });
  assert.equal(muted.sent.length, 0);
  assert.equal(muted.rang.sessions.has('s-1'), false, 'agentNotifiedAt left unset');

  // Not muted rings as today, and an unmuted session is not held by the refused call.
  const on = agentNotifyHarness({ session: { title: 'Fix the login bug', agentNotifiedAt: null, notificationsMuted: false } });
  assert.equal((await on.service.notifyAgentMessage(agentInput)).delivered, true);
  assert.equal(on.sent.length, 1);
});

test('the turn-finished and needs-you switches do not touch agent messages', async () => {
  const { service, sent } = agentNotifyHarness({
    session: { title: 'Fix the login bug', agentNotifiedAt: null, notificationsMuted: false, notifyTurnFinished: 'off', notifyNeedsYou: 'off' },
  });
  assert.equal((await service.notifyAgentMessage(agentInput)).delivered, true);
  assert.equal(sent.length, 1);
});

// ── only sessions the owner started ring when they settle ─────────────────

test('a session an agent, a task list or a coordinator started settles without ringing', async () => {
  for (const over of [
    { parentSessionId: 'parent-1' },
    { runSource: 'TASK_LIST_AUTO' },
    { runSource: 'PROJECT_COORDINATOR' },
    { coordinatorForProject: { id: 'project-1' } },
    { task: { project: { coordinatorEnabled: true } } },
  ]) {
    const { service, sent } = settleHarness(settledSession(over));
    await service.notifySessionSettled('s-1');
    assert.equal(sent.length, 0, JSON.stringify(over));
  }
});

test('a session the owner started rings, and a session switched on rings whoever started it', async () => {
  const mine = settleHarness(settledSession({ runSource: 'MANUAL', task: { project: { coordinatorEnabled: false } } }));
  await mine.service.notifySessionSettled('s-1');
  assert.equal(mine.sent.length, 1);

  const askedFor = settleHarness(settledSession({ parentSessionId: 'parent-1', notifyTurnFinished: 'on' }));
  await askedFor.service.notifySessionSettled('s-1');
  assert.equal(askedFor.sent.length, 1);
});

test('an escalated item whose coordinator cannot be reached says so, not "no one acted on this"', async () => {
  // 2026-11-15: the banner and the card said nobody acted while the card's own doors could not
  // reach the coordinator. The push reads the project page's own answer (`readCoordinatorReach`).
  const escalated = (session: Record<string, unknown>) => openItem({
    kind: 'INTEGRATION_CONFLICT',
    assigneeReason: 'ESCALATED',
    title: 'Merge conflict: Add the landing receipt',
    payload: {},
    waitingSince: new Date('2026-09-13T10:00:00Z'),
    escalatedAt: new Date('2026-09-13T12:56:00Z'),
    project: { title: 'Integration line', coordinatorSessionId: 'coordinator', coordinatorSession: session },
  });
  const live = { status: 'AWAITING_INPUT', endReason: null, completedAt: null, archivedAt: null, deletedAt: null, cancelRequestedAt: null };
  const cases = [
    // The reaper records the failure on the carrying turn and copies it to lastTurnOutcome (removal step R2), which is
    // what "released by a failure" reads since the status bridge went (R7).
    { what: 'reaped, runner away', session: { ...live, status: 'FAILED', finishedAt: new Date(), cancelRequestedAt: new Date(), lastTurnOutcome: 'FAILED' }, blocked: 'RUNNER_OFFLINE',
      title: 'Now yours — no one acted on this for 2h 56m' },
    { what: 'live, but no message reaches it', session: live, blocked: 'RUN_RETIRED',
      title: 'Now yours — the coordinator can’t take messages' },
    { what: 'reachable', session: live, blocked: null, title: 'Now yours — no one acted on this for 2h 56m' },
  ];
  for (const { what, session, blocked, title } of cases) {
    const { service, sent } = ownerItemHarness(escalated(session));
    (service as any).moduleRef = { get: () => ({ receiveBlockedReasonFor: async () => blocked }) };
    await service.notifyOwnerItem('item-1');
    assert.equal(sent.length, 1, what);
    const payload = JSON.parse(sent[0].body);
    assert.equal(payload.kind, 'escalated-to-you', what);
    assert.equal(payload.aps.alert.title, title, what);
  }
});

// A scheduled task's push (docs/scheduled-tasks-design.md §7.3): a failure opens the run's session, a hold the schedule, and
// each names the Waiting on you item it filed. The shared Android fixture's `schedule-failed` and `schedule-held` samples are
// these sends, so Android's PushMessage parses exactly what is sent (ScheduleAppTest) and fcm-transport.spec converts each
// to the data it holds.
test('a scheduled task pushes its failure and its hold as the shared Android fixture holds them, key for key', async () => {
  const fixture = JSON.parse(readFileSync(path.resolve(__dirname, '../../../shared/src/android-push.fixture.json'), 'utf8'));
  const schedule = '019a0000-0000-7000-8000-000000000010';
  const sends = [
    { name: 'schedule-failed', alert: { kind: 'FAILED', opens: { sessionId: '019a0000-0000-7000-8000-000000000012' },
      ownerRequestId: '019a0000-0000-7000-8000-000000000013', title: 'Nightly pg spec sweep failed 3 runs in a row',
      body: 'The last run ended without a report. It keeps running until you pause it.',
      collapseId: 'schedule-failed-019a0000-0000-7000-8000-000000000011' } },
    { name: 'schedule-held', alert: { kind: 'HELD', opens: { scheduleId: schedule },
      ownerRequestId: '019a0000-0000-7000-8000-000000000015', title: 'Weekly dependency audit is held',
      body: 'It could not start on Monday 09:00: the agent "auditor" in workspace web is disabled. Nothing runs until it is enabled and you resume.',
      collapseId: 'schedule-held-019a0000-0000-7000-8000-000000000014' } },
  ];
  for (const { name, alert } of sends) {
    const { service, sent } = deviceAlertHarness();
    await service.notifySchedule({ ownerId: 'owner-1', scheduleId: schedule, ...alert });
    assert.equal(sent.length, 1, name);
    const sample = fixture.samples.find((candidate: { name: string }) => candidate.name === name);
    assert.ok(sample, `the shared Android fixture has no ${name} sample`);
    assert.equal(JSON.stringify(sent[0].payload), JSON.stringify(sample.source), name);
    assert.deepEqual([sample.pushType, sample.collapseId], ['alert', sent[0].collapseId], name);
  }
});

// A condition (docs/condition-triggers-design.md §5.3, §6.1): one that cannot be read rings as `condition`, naming the condition,
// the conversation it came from and its Waiting on you item; one that fires starts a run, whose report rings as the schedule's
// FINDING. The shared Android fixture's `condition-unknown` and `schedule-finding` samples are these sends, so Android's
// PushMessage parses exactly what is sent (ConditionPushTest) rather than dropping an unknown kind.
test('a condition that cannot be read, and the run a firing started, push as the shared Android fixture holds them', async () => {
  const fixture = JSON.parse(readFileSync(path.resolve(__dirname, '../../../shared/src/android-push.fixture.json'), 'utf8'));
  const sample = (name: string) => {
    const found = fixture.samples.find((candidate: { name: string }) => candidate.name === name);
    assert.ok(found, `the shared Android fixture has no ${name} sample`);
    return found;
  };
  const condition = '019a0000-0000-7000-8000-000000000020';
  {
    const { service, sent } = deviceAlertHarness();
    await service.notifyCondition({
      ownerId: 'owner-1', conditionId: condition, sessionId: '019a0000-0000-7000-8000-000000000021',
      ownerRequestId: '019a0000-0000-7000-8000-000000000022', title: "Can't read: Root disk below 5%",
      body: 'The check timed out 3 times in a row. The last reading was 5%, 16 minutes ago.',
      collapseId: `condition-unknown:${condition}:2026-11-17T03:40:00.000Z`,
    });
    assert.equal(sent.length, 1);
    const expected = sample('condition-unknown');
    assert.equal(JSON.stringify(sent[0].payload), JSON.stringify(expected.source));
    assert.deepEqual([expected.pushType, expected.collapseId], ['alert', sent[0].collapseId]);
  }
  {
    const schedule = '019a0000-0000-7000-8000-000000000023';
    const { service, sent } = deviceAlertHarness();
    await service.notifySchedule({
      kind: 'FINDING', ownerId: 'owner-1', scheduleId: schedule, opens: { sessionId: '019a0000-0000-7000-8000-000000000024' },
      ownerRequestId: null, ...findingCopy('Ceph capacity guard',
        'Raw used 90.4%. Above 90% for 10 min. 14 old RBD snapshots hold 1.1 TiB; one proposal is waiting for you.'),
      collapseId: findingCollapseId(schedule, 'above-90@2026-11-21'),
    });
    assert.equal(sent.length, 1);
    const expected = sample('schedule-finding');
    assert.equal(JSON.stringify(sent[0].payload), JSON.stringify(expected.source));
    assert.deepEqual([expected.pushType, expected.collapseId], ['alert', sent[0].collapseId]);
  }
});

// ── a decision card that became the owner's (push/owner-cards.ts, PushService.notifyDecisionCards) ──────────────────
//
// The shared Android fixture's `decision-card` sample is this send: fcm-transport.spec converts it to the data it holds,
// and Android's PushAuthorityTest parses that data, so a card the owner is pushed about is not dropped on Android.

/** An evidence card, as the sweep reads it: drawn in its dispatching session. */
const EVIDENCE_CARD = {
  key: 'evidence:019a0000-0000-7000-8000-000000000027',
  kind: 'EVIDENCE' as const,
  sessionId: '019a0000-0000-7000-8000-000000000025',
  projectId: null,
  taskId: '019a0000-0000-7000-8000-000000000026',
  subjectId: '019a0000-0000-7000-8000-000000000027',
  title: 'Archive the August receipts',
  body: 'Does this evidence settle the task? · Revision 1',
  open: true,
};

function decisionCardHarness(session: { notificationsMuted: boolean; notifyNeedsYou: string | null } | null) {
  const { service, sent } = deviceAlertHarness();
  (service as any).prisma.session = { findFirst: async () => session };
  (service as any).needsYouSessions = async () => [EVIDENCE_CARD.sessionId, 'another-session'];
  return { service, sent, send: () => (service as any).sendDecisionCard('owner-1', EVIDENCE_CARD) as Promise<void> };
}

test('a decision card rings with its badge and opens the conversation it is drawn in, as the shared Android fixture holds it', async () => {
  const fixture = JSON.parse(readFileSync(path.resolve(__dirname, '../../../shared/src/android-push.fixture.json'), 'utf8'));
  const { sent, send } = decisionCardHarness({ notificationsMuted: false, notifyNeedsYou: null });
  await send();
  assert.equal(sent.length, 1);
  const { payload, collapseId } = sent[0];
  assert.deepEqual(payload.aps.alert, { title: 'Archive the August receipts', body: 'Does this evidence settle the task? · Revision 1' });
  assert.equal(payload.aps.badge, 2, 'the badge is the needs-you count, which counts this conversation');
  assert.deepEqual([payload.kind, payload.cardKind, payload.sessionID, payload.taskID],
    ['decision-card', 'EVIDENCE', EVIDENCE_CARD.sessionId, EVIDENCE_CARD.taskId]);
  assert.equal(payload.projectID, undefined, 'a task in no project names none');
  assert.equal(collapseId, 'decision-card-evidence:019a0000-0000-7000-8000-000000000027', 'collapsed per revision');
  const sample = fixture.samples.find((candidate: { name: string }) => candidate.name === 'decision-card');
  assert.ok(sample, 'the shared Android fixture has no decision-card sample');
  assert.equal(JSON.stringify(payload), JSON.stringify(sample.source));
  assert.deepEqual([sample.pushType, sample.collapseId], ['alert', collapseId]);
});

test('a decision card in a muted conversation, one with needs-you off, or one in Trash rings nothing', async () => {
  for (const session of [{ notificationsMuted: true, notifyNeedsYou: null }, { notificationsMuted: false, notifyNeedsYou: 'off' }, null]) {
    const { sent, send } = decisionCardHarness(session);
    await send();
    assert.deepEqual(sent, [], JSON.stringify(session));
  }
});

test('a coordinator’s raise takes the owner confirmation’s one push: the sweep, or a replay, does not ring it again', async () => {
  const { service, sent } = deviceAlertHarness();
  const claimed = new Set<string>();
  const claims: unknown[] = [];
  Object.assign((service as any).prisma, {
    taskOwnerConfirmationReviewRecord: {
      findUnique: async () => ({
        kind: 'REVIEW', ownerId: 'owner-1', taskId: 'task-1', body: { needsYou: [{}, {}] }, task: { title: 'Rotate the keys' },
        review: { request: { id: 'request-1', sessionId: 'run-1' } },
      }),
    },
    // `owner_card_push`'s unique key, as ON CONFLICT DO NOTHING answers it.
    ownerCardPush: {
      createMany: async ({ data }: { data: Array<{ ownerId: string; cardKey: string }> }) => {
        claims.push(...data);
        const key = `${data[0].ownerId}:${data[0].cardKey}`;
        if (claimed.has(key)) return { count: 0 };
        claimed.add(key);
        return { count: 1 };
      },
    },
  });
  await service.notifyConfirmationRaised('record-1');
  assert.equal(sent.length, 1, 'the raise rings');
  assert.equal(sent[0].payload.kind, 'confirmation-raised');
  assert.deepEqual(claims[0], { ownerId: 'owner-1', cardKey: 'owner-confirmation:request-1', kind: 'OWNER_CONFIRMATION', sessionId: 'run-1' },
    'claiming the key the decision-card sweep reads for this request');
  await service.notifyConfirmationRaised('record-1');
  assert.equal(sent.length, 1, 'a second raise of the same request finds it claimed');
});
