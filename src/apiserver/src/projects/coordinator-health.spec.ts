import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  SETTING_DEFAULTS,
  SETTING_TIERS,
} from '@orbit/shared';

import { ownerItemAlert } from '../push/owner-item-alert';
import { mergePreferences } from '../users/preferences-merge';
import {
  COORDINATOR_HEALTH_REASONS,
  COORDINATOR_RUNNER_OFFLINE_THRESHOLD_MS,
  accountLivenessWindowSecondsSql,
  coordinatorHealthAlertTitle,
  coordinatorHealthDetail,
  coordinatorHealthEscalatesAtSql,
  coordinatorHealthReasonSql,
  coordinatorLivenessWindowSecondsOf,
  deadMansSwitchOf,
  evaluateCoordinatorHealth,
  formatLivenessWindow,
  type CoordinatorHealthInput,
  type CoordinatorHealthReason,
} from './coordinator-health';
import { escalatesAt } from './open-item-escalation.service';

const NOW = new Date('2026-12-07T12:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function healthyInput(overrides: Partial<CoordinatorHealthInput> = {}): CoordinatorHealthInput {
  return {
    now: NOW,
    waitingSince: new Date(NOW.getTime() - 10 * MINUTE),
    livenessWindowSeconds: DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS,
    inWorkSessionHands: false,
    hasInFlightFix: false,
    coordinator: {
      finishedAt: null,
      turnState: null,
      endReason: null,
      lastTurnOutcome: null,
      deletedAt: null,
      completedAt: null,
      archivedAt: null,
      cancelRequestedAt: null,
    },
    runner: {
      status: 'ONLINE',
      lastHeartbeatAt: new Date(NOW.getTime() - 15_000),
    },
    lastActivityAt: null,
    ...overrides,
  };
}

test('account-level coordinator liveness window parses valid values and falls back to 2 hours', () => {
  assert.equal(DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS, 7_200);
  assert.equal(SETTING_TIERS.coordinatorLivenessWindowSeconds, 1);
  assert.equal(SETTING_DEFAULTS.coordinatorLivenessWindowSeconds, 7_200);

  assert.equal(coordinatorLivenessWindowSecondsOf(null), 7_200);
  assert.equal(coordinatorLivenessWindowSecondsOf({}), 7_200);
  assert.equal(coordinatorLivenessWindowSecondsOf({ coordinatorLivenessWindowSeconds: 600 }), 600);
  assert.equal(
    coordinatorLivenessWindowSecondsOf({ coordinatorLivenessWindowSeconds: MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS }),
    MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  );
  assert.equal(
    coordinatorLivenessWindowSecondsOf({ coordinatorLivenessWindowSeconds: MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS }),
    MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  );

  for (const invalid of [0, -1, 299, 604_801, 600.5, '600', null, true, {}]) {
    assert.equal(
      coordinatorLivenessWindowSecondsOf({ coordinatorLivenessWindowSeconds: invalid }),
      7_200,
      `invalid value ${JSON.stringify(invalid)} falls back to 2h`,
    );
  }

  const saved = mergePreferences({}, { coordinatorLivenessWindowSeconds: 900 });
  assert.deepEqual(saved.merged, { coordinatorLivenessWindowSeconds: 900 });
  assert.deepEqual(saved.written, ['coordinatorLivenessWindowSeconds']);

  const reset = mergePreferences(saved.merged, { coordinatorLivenessWindowSeconds: null });
  assert.equal('coordinatorLivenessWindowSeconds' in reset.merged, false);
  assert.deepEqual(reset.written, ['coordinatorLivenessWindowSeconds']);
});

test('evaluateCoordinatorHealth triggers immediately for missing, deleted, FAILED, or ended coordinators', () => {
  const missing = evaluateCoordinatorHealth(healthyInput({ coordinator: null }));
  assert.equal(missing.healthy, false);
  assert.equal(missing.reason, 'NO_COORDINATOR');

  const deleted = evaluateCoordinatorHealth(healthyInput({
    coordinator: { ...healthyInput().coordinator!, deletedAt: new Date(NOW.getTime() - 1_000) },
  }));
  assert.equal(deleted.healthy, false);
  assert.equal(deleted.reason, 'COORDINATOR_SESSION_DELETED');

  const failed = evaluateCoordinatorHealth(healthyInput({
    coordinator: {
      ...healthyInput().coordinator!,
      finishedAt: new Date(NOW.getTime() - 1_000),
      lastTurnOutcome: 'FAILED',
      endReason: null,
    },
  }));
  assert.equal(failed.healthy, false);
  assert.equal(failed.reason, 'COORDINATOR_SESSION_FAILED');

  const completed = evaluateCoordinatorHealth(healthyInput({
    coordinator: { ...healthyInput().coordinator!, completedAt: new Date(NOW.getTime() - 1_000) },
  }));
  assert.equal(completed.healthy, false);
  assert.equal(completed.reason, 'COORDINATOR_SESSION_ENDED');

  const archived = evaluateCoordinatorHealth(healthyInput({
    coordinator: { ...healthyInput().coordinator!, archivedAt: new Date(NOW.getTime() - 1_000) },
  }));
  assert.equal(archived.healthy, false);
  assert.equal(archived.reason, 'COORDINATOR_SESSION_ENDED');

  const cancelled = evaluateCoordinatorHealth(healthyInput({
    coordinator: { ...healthyInput().coordinator!, cancelRequestedAt: new Date(NOW.getTime() - 1_000) },
  }));
  assert.equal(cancelled.healthy, false);
  assert.equal(cancelled.reason, 'COORDINATOR_SESSION_ENDED');

  const abandonedEnded = evaluateCoordinatorHealth(healthyInput({
    coordinator: { ...healthyInput().coordinator!, turnState: 'ABANDONED', endReason: 'user_cancelled' },
  }));
  assert.equal(abandonedEnded.healthy, false);
  assert.equal(abandonedEnded.reason, 'COORDINATOR_SESSION_ENDED');
});

test('evaluateCoordinatorHealth enforces >15m runner offline threshold', () => {
  const brieflyOffline = evaluateCoordinatorHealth(healthyInput({
    runner: {
      status: 'OFFLINE',
      lastHeartbeatAt: new Date(NOW.getTime() - (COORDINATOR_RUNNER_OFFLINE_THRESHOLD_MS - 60_000)),
    },
  }));
  assert.equal(brieflyOffline.healthy, true);
  assert.equal(brieflyOffline.reason, null);

  const offlineOver15m = evaluateCoordinatorHealth(healthyInput({
    runner: {
      status: 'OFFLINE',
      lastHeartbeatAt: new Date(NOW.getTime() - (COORDINATOR_RUNNER_OFFLINE_THRESHOLD_MS + 60_000)),
    },
  }));
  assert.equal(offlineOver15m.healthy, false);
  assert.equal(offlineOver15m.reason, 'COORDINATOR_RUNNER_OFFLINE');

  // Fresh presence row beats stale durable runner.lastHeartbeatAt.
  const freshPresence = evaluateCoordinatorHealth(healthyInput({
    runner: {
      status: 'ONLINE',
      lastHeartbeatAt: new Date(NOW.getTime() - 20 * MINUTE),
      presence: { lastBeatAt: new Date(NOW.getTime() - 10_000) },
    },
  }));
  assert.equal(freshPresence.healthy, true);
});

test('evaluateCoordinatorHealth escalates idle zero-activity coordinators past liveness window and preserves active ones', () => {
  // Opened 3 hours ago, zero activity -> triggers COORDINATOR_IDLE_NO_ACTIVITY.
  const idle = evaluateCoordinatorHealth(healthyInput({
    waitingSince: new Date(NOW.getTime() - 3 * HOUR),
    lastActivityAt: null,
  }));
  assert.equal(idle.healthy, false);
  assert.equal(idle.reason, 'COORDINATOR_IDLE_NO_ACTIVITY');
  assert.equal(idle.detail, 'No coordinator turns or tool activity for 2h');

  // Opened 3 hours ago, recent turn/tool activity 20m ago -> healthy!
  const active = evaluateCoordinatorHealth(healthyInput({
    waitingSince: new Date(NOW.getTime() - 3 * HOUR),
    lastActivityAt: new Date(NOW.getTime() - 20 * MINUTE),
  }));
  assert.equal(active.healthy, true);
  assert.equal(active.reason, null);
  assert.equal(active.escalatesAt?.getTime(), NOW.getTime() - 20 * MINUTE + 2 * HOUR);

  // Opened 3 hours ago, zero coordinator turns, but an in-flight fix task is running -> healthy!
  const fixing = evaluateCoordinatorHealth(healthyInput({
    waitingSince: new Date(NOW.getTime() - 3 * HOUR),
    hasInFlightFix: true,
    lastActivityAt: null,
  }));
  assert.equal(fixing.healthy, true);
  assert.equal(fixing.escalatesAt, null);

  // In author work-session hands (W5): untouched even if coordinator failed.
  const inWorkSession = evaluateCoordinatorHealth(healthyInput({
    inWorkSessionHands: true,
    coordinator: null,
  }));
  assert.equal(inWorkSession.healthy, true);
  assert.equal(inWorkSession.escalatesAt, null);

  // Custom account liveness window (10m): triggers at 11m idle.
  const customIdle = evaluateCoordinatorHealth(healthyInput({
    waitingSince: new Date(NOW.getTime() - 11 * MINUTE),
    livenessWindowSeconds: 600,
    lastActivityAt: null,
  }));
  assert.equal(customIdle.healthy, false);
  assert.equal(customIdle.reason, 'COORDINATOR_IDLE_NO_ACTIVITY');
  assert.equal(customIdle.detail, 'No coordinator turns or tool activity for 10m');
});

test('ownerItemAlert explicitly names every G3 coordinator health reason and keeps legacy fallback', () => {
  const expectedTitles: Record<CoordinatorHealthReason, string> = {
    NO_COORDINATOR: 'Now yours — this project has no coordinator',
    COORDINATOR_SESSION_DELETED: 'Now yours — coordinator session was deleted',
    COORDINATOR_SESSION_FAILED: 'Now yours — coordinator session failed',
    COORDINATOR_SESSION_ENDED: 'Now yours — the coordinator conversation ended',
    COORDINATOR_RUNNER_OFFLINE: 'Now yours — coordinator runner offline >15m',
    COORDINATOR_IDLE_NO_ACTIVITY: 'Now yours — coordinator idle with no activity for 2h',
  };

  for (const reason of COORDINATOR_HEALTH_REASONS) {
    const payload = {
      deadMansSwitch: {
        reason,
        detail: coordinatorHealthDetail(reason, 7_200),
        livenessWindowSeconds: 7_200,
        triggeredAt: NOW.toISOString(),
      },
    };
    const parsed = deadMansSwitchOf(payload);
    assert.ok(parsed, `parses ${reason}`);
    assert.equal(parsed.reason, reason);
    assert.equal(coordinatorHealthAlertTitle(parsed), expectedTitles[reason]);

    const alert = ownerItemAlert({
      kind: 'TASK_FAILED',
      assignee: 'OWNER',
      assigneeReason: 'ESCALATED',
      title: 'Task failed: Build release',
      payload,
      waitingSince: new Date(NOW.getTime() - 5 * MINUTE),
      escalatedAt: NOW,
      projectTitle: 'Agent-First Landing',
      promotion: null,
    });
    assert.ok(alert);
    assert.equal(alert.kind, 'escalated-to-you');
    assert.equal(alert.title, expectedTitles[reason]);
    assert.equal(alert.body, 'Task failed: Build release · Agent-First Landing');
  }

  // Legacy escalated row without deadMansSwitch keeps existing heading.
  const legacy = ownerItemAlert({
    kind: 'TASK_FAILED',
    assignee: 'OWNER',
    assigneeReason: 'ESCALATED',
    title: 'Task failed: Legacy row',
    payload: {},
    waitingSince: new Date(NOW.getTime() - 2 * HOUR),
    escalatedAt: NOW,
    projectTitle: 'Legacy',
    promotion: null,
  });
  assert.equal(legacy?.title, 'Now yours — no one acted on this for 2h');
  assert.equal(formatLivenessWindow(5_400), '1h 30m');
  assert.equal(formatLivenessWindow(86_400), '1d');
});

test('SQL fragments for G3 Dead-Man’s Switch remain parameter-free for statement bind stability', () => {
  assert.deepEqual(accountLivenessWindowSecondsSql('owner').values, []);
  assert.deepEqual(coordinatorHealthReasonSql('item').values, []);
  assert.deepEqual(coordinatorHealthEscalatesAtSql('item').values, []);
  assert.deepEqual(escalatesAt('item').values, []);
});
