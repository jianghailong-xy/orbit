import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigService } from '@nestjs/config';
import { AgentProvider, type UiLanguage } from '@orbit/shared';
import { PushService, heldMessagePushBody, runnerPresencePushBody } from './push.service';
import { settleAlert } from './settle-alert';
import { agentAlert } from './agent-alert';
import { ownerItemAlert } from './owner-item-alert';
import { crossingRequestAlert } from './crossing-request-alert';
import { ownerCardBodyForLocale, ownerCardTitleForLocale } from './owner-cards';
import { ownerRequestAlert, type FiledOwnerRequestKind } from '../owner-requests/owner-request';
import { accountNeedsActionBody } from '../providers/account-health-copy';
import { UNCLASSIFIED_ADMISSION } from '../providers/account-health';
import { claudeRegionPushBody } from '../runners/runner-region';
import { fusePausedWhy } from '../projects/project-fuse';
import { coordinatorEndedPush } from '../projects/project-orphan-sweep.service';
import {
  approvalCopy,
  failedCopy,
  firingCopy,
  goalReachedCopy,
  heldCopy,
  onceMissedCopy,
  overBudgetCopy,
  plannedEndCopy,
  reportedLateCopy,
  widenCopy,
} from '../schedules/schedule-attention';
import { ageText, unknownCopy } from '../conditions/condition-attention';
import { stillWaitingCopy } from '../conditions/condition-still-waiting';
import { releaseFactsOf } from '../common/session-release-shapes.fixture';

const configValues: Record<string, string> = {
  APNS_KEY_ID: 'test',
  APNS_TEAM_ID: 'test',
  APNS_KEY: Buffer.from('test-only').toString('base64'),
  FCM_PROJECT_ID: 'test',
  FCM_CLIENT_EMAIL: 'test@example.invalid',
  FCM_PRIVATE_KEY: Buffer.from('test-only').toString('base64'),
};

function makeConfig(): ConfigService {
  return { get: (k: string) => configValues[k] } as ConfigService;
}

function deviceToken(id: string, platform: 'ios' | 'android', locale: string | null) {
  return {
    id,
    userId: 'owner-1',
    token: `tok-${id}`,
    platform,
    environment: platform === 'ios' ? 'sandbox' : 'production',
    bundleId: platform === 'ios' ? 'io.orbitd.app' : 'io.orbitd.android',
    locale,
    loginSessionId: null,
    webKeys: null,
    updatedAt: new Date(0),
    createdAt: new Date(0),
  };
}

function fanoutHarness(preferences: unknown, tokens: ReturnType<typeof deviceToken>[]) {
  const apns: Array<{ token: string; payload: any }> = [];
  const fcm: Array<{ token: string; payload: any }> = [];
  const prisma = {
    user: { findUnique: async () => ({ preferences }) },
    clientVersion: { findFirst: async () => null },
    session: { findFirst: async () => ({ title: 'Deploy API', ownerId: 'owner-1', notificationsMuted: false, notifyNeedsYou: null, runSource: null }) },
    runner: { findUnique: async () => ({ name: 'mac-mini', displayName: 'Mac Mini', ownerId: 'owner-1' }) },
    deviceToken: {
      findMany: async () => tokens,
      findFirst: async () => ({ id: 'current' }),
      deleteMany: async () => ({ count: 0 }),
    },
  };
  const service = new PushService(prisma as any, makeConfig());
  (service as any).needsYouSessions = async () => ['s-1'];
  (service as any).claimApprovalAlert = async () => true;
  (service as any).authToken = () => 'apns-auth';
  (service as any).send = async (_host: string, token: string, body: string) => {
    apns.push({ token, payload: JSON.parse(body) });
    return { status: 200 };
  };
  (service as any).fcm.send = async (token: string, data: Record<string, string>) => {
    fcm.push({ token, payload: JSON.parse(data.payload) });
    return { accepted: true, invalidToken: false };
  };
  return { service, apns, fcm };
}

test('PushService.deliver groups DeviceToken[] by resolved UiLanguage under system preference and builds once per locale', async () => {
  const tokens = [
    deviceToken('ios-en', 'ios', 'en'),
    deviceToken('ios-null', 'ios', null),
    deviceToken('ios-zh', 'ios', 'zh-Hans'),
    deviceToken('android-zh', 'android', 'zh-Hans'),
  ];
  const { service, apns, fcm } = fanoutHarness({ uiLanguage: 'system' }, tokens);
  const builtLocales: UiLanguage[] = [];
  const accepted = await (service as any).deliver(
    tokens,
    (locale: UiLanguage) => {
      builtLocales.push(locale);
      return JSON.stringify({
        aps: { alert: { title: 'Test', body: locale === 'zh-Hans' ? '中文' : 'English' } },
        kind: 'approval',
      });
    },
    'alert',
    '10',
  );

  assert.equal(accepted, 4);
  assert.deepEqual(builtLocales.sort(), ['en', 'zh-Hans'], 'payload builder runs once per distinct resolved locale');
  const byToken = new Map([
    ...apns.map((x) => [x.token, x.payload.aps.alert.body] as const),
    ...fcm.map((x) => [x.token, x.payload.body] as const),
  ]);
  assert.equal(byToken.get('tok-ios-en'), 'English');
  assert.equal(byToken.get('tok-ios-null'), 'English');
  assert.equal(byToken.get('tok-ios-zh'), '中文');
  assert.equal(byToken.get('tok-android-zh'), '中文');
});

test('PushService.deliver explicit user.preferences.uiLanguage overrides DeviceToken.locale for every device', async () => {
  const tokens = [
    deviceToken('ios-en', 'ios', 'en'),
    deviceToken('android-zh', 'android', 'zh-Hans'),
  ];

  // Explicit zh-Hans forces English device into zh-Hans.
  const zhHarness = fanoutHarness({ uiLanguage: 'zh-Hans' }, tokens);
  await zhHarness.service.notifyApprovalRequest('s-1', 'a-1', 'Bash');
  assert.equal(zhHarness.apns[0].payload.aps.alert.body, '需要你回复 · Bash');
  assert.equal(zhHarness.fcm[0].payload.body, '需要你回复 · Bash');

  // Explicit en forces zh-Hans device into en.
  const enHarness = fanoutHarness({ uiLanguage: 'en' }, tokens);
  await enHarness.service.notifyApprovalRequest('s-1', 'a-1', 'Bash');
  assert.equal(enHarness.apns[0].payload.aps.alert.body, 'Needs your reply · Bash');
  assert.equal(enHarness.fcm[0].payload.body, 'Needs your reply · Bash');
});

test('PushService fans out mixed-locale notifications per device when uiLanguage is system', async () => {
  const tokens = [
    deviceToken('ios-en', 'ios', 'en'),
    deviceToken('ios-zh', 'ios', 'zh-Hans'),
  ];
  const h = fanoutHarness({ uiLanguage: 'system' }, tokens);

  await h.service.notifyEngineSignedOut('r-1', 'claude');
  const byToken = new Map(h.apns.map((x) => [x.token, x.payload.aps.alert.body]));
  assert.equal(
    byToken.get('tok-ios-en'),
    "Claude Code signed out — sessions on this runner won't start until you sign in again.",
  );
  assert.equal(
    byToken.get('tok-ios-zh'),
    'Claude Code 已退出登录——在你重新登录前，此运行器上的会话无法启动。',
  );
});

test('PushService inline push copy and Feishu-only alerts localize in en and zh-Hans', async () => {
  assert.match(runnerPresencePushBody({ name: 'box', displayName: null }, 'offline', 'en'), /^box is offline:/);
  assert.match(runnerPresencePushBody({ name: 'box', displayName: null }, 'offline', 'zh-Hans'), /^box 已离线：/);
  assert.equal(runnerPresencePushBody({ name: null, displayName: null }, 'online', 'zh-Hans'), '你的运行器 已恢复在线。');
  assert.equal(heldMessagePushBody('en'), "Your message wasn't sent: it couldn't be translated.");
  assert.equal(heldMessagePushBody('zh-Hans'), '你的消息未发送：无法完成翻译。');

  const cards: any[] = [];
  const prisma = {
    user: { findUnique: async () => ({ preferences: { uiLanguage: 'system' } }) },
    clientVersion: { findFirst: async () => ({ locale: 'zh-Hans' }) },
    deviceToken: { findMany: async () => [] },
  };
  const feishu = {
    target: async () => ({ ownerId: 'owner-1', alertsInFeishu: true }),
    post: async (_t: unknown, spec: any) => {
      cards.push(await spec.render());
      return true;
    },
  };
  const service = new PushService(prisma as any, makeConfig(), feishu as any);
  await service.notifyLoopMissed({
    ownerId: 'owner-1',
    sessionId: '00000000-0000-4000-8000-000000000001',
    title: 'Monitor',
    missed: { loopId: 'l-1', ticks: 3, alertedAt: new Date(0) },
    reason: 'RUNNER_OFFLINE',
  });
  await service.notifyWikiReviewModeTripped({
    ownerId: 'owner-1',
    spaceId: 'w-1',
    title: 'Core Wiki',
    rejected: 2,
    window: 5,
  });
  await service.feishuIdle();

  assert.equal(cards[0].eventKind, '唤醒循环漏触发');
  assert.equal(cards[0].body, '唤醒循环漏过了 3 次触发：运行器已离线。');
  assert.equal(cards[1].eventKind, '知识库已切换为手动审核');
  assert.equal(cards[1].title, '知识库已切换为手动审核');
  assert.match(cards[1].body, /^Core Wiki：最近 5 次抽检中有 2 次被驳回/);
});

test('all push alert builders render cleanly in en and zh-Hans via @orbit/shared server catalog', () => {
  const at = new Date('2026-12-21T10:00:00Z');

  // settle-alert
  const finished = releaseFactsOf('finished work', at);
  const failed = releaseFactsOf('failed', at);
  assert.equal(settleAlert({ ...finished, retryAt: null, completedAt: null, deletedAt: null }, 'zh-Hans')?.body, '已完成');
  assert.equal(settleAlert({ ...failed, retryAt: null, completedAt: null, deletedAt: null, failure: null }, 'zh-Hans')?.body, '本次运行失败');
  assert.equal(
    settleAlert({ ...failed, retryAt: null, completedAt: null, deletedAt: null, failure: { reason: { class: 'HARNESS', code: 'ENGINE_EXITED', said: null } } }, 'zh-Hans')?.body,
    '失败 · Orbit 遇到问题',
  );
  assert.equal(
    settleAlert({ ...finished, retryAt: null, completedAt: null, deletedAt: null, recapText: 'Model recap untouched' }, 'zh-Hans')?.body,
    'Model recap untouched',
  );

  // agent-alert
  assert.equal(agentAlert('Check the diff', { coordinatorFallback: false, locale: 'zh-Hans' })?.body, 'Check the diff');
  assert.equal(agentAlert('Check the diff', { coordinatorFallback: true, locale: 'zh-Hans' })?.body, '未经协调者审核 · Check the diff');

  // owner-item-alert + coordinator-health + project-fuse
  const promo = ownerItemAlert({
    kind: 'PROMOTION_APPROVAL',
    assignee: 'OWNER',
    assigneeReason: 'DEFAULT',
    title: 'Merge',
    payload: null,
    waitingSince: at,
    escalatedAt: null,
    projectTitle: 'Orbit',
    promotion: { sourceRef: 'refs/heads/orbit/p', upstreamRef: 'refs/heads/main', taskCount: 2 },
  }, 'zh-Hans');
  assert.deepEqual(promo, {
    kind: 'approve-merge-to-main',
    title: '将 orbit/p 合并到 main？',
    body: '2 个任务已通过合并代码树检查 · Orbit',
  });

  const fuse = ownerItemAlert({
    kind: 'FUSE_PAUSED',
    assignee: 'OWNER',
    assigneeReason: 'DEFAULT',
    title: 'The coordinator paused itself',
    payload: { dimension: 'SELF_STARTED_TURNS', observed: 12, limit: 10, spendToday: { selfStartedTurns: 12, sessionsOpened: 1, successorRetries: 0 }, heldCount: 1 },
    waitingSince: at,
    escalatedAt: null,
    projectTitle: 'Orbit',
    promotion: null,
  }, 'zh-Hans');
  assert.equal(fuse?.title, '协调者已自行暂停');
  assert.equal(fuse?.body, '今天已自主发起 12 轮对话——上限为 10 · Orbit');
  assert.equal(fusePausedWhy({ dimension: 'SESSIONS_OPENED', observed: 5, limit: 4, spendToday: { selfStartedTurns: 0, sessionsOpened: 5, successorRetries: 0 }, heldCount: 0 }, 'zh-Hans'), '今天已开启 5 个会话——上限为 4');

  const leaseExpired = ownerItemAlert({
    kind: 'LANDING_LEASE_EXPIRED',
    assignee: 'OWNER',
    assigneeReason: 'ESCALATED',
    title: 'Landing timed out',
    payload: { lastReportAt: new Date(at.getTime() - 25 * 60_000).toISOString() },
    waitingSince: at,
    escalatedAt: at,
    projectTitle: 'Orbit',
    promotion: null,
  }, 'zh-Hans');
  assert.equal(leaseExpired?.title, '已转交给你——运行器已 25 分钟未上报');

  // crossing-request-alert
  assert.equal(
    crossingRequestAlert({ kind: 'MOVE_TASK', title: 'Move API', toProjectId: null, fromProject: { title: 'Alpha' }, toProject: null }, 'zh-Hans').title,
    '将任务移出“Alpha”？',
  );
  assert.equal(
    crossingRequestAlert({ kind: 'MOVE_TASK', title: 'Move API', toProjectId: 'p2', fromProject: { title: 'Alpha' }, toProject: { title: 'Beta' } }, 'zh-Hans').title,
    '将任务从“Alpha”移至“Beta”？',
  );

  // owner-cards helper
  assert.equal(ownerCardBodyForLocale({ body: 'en body', renderBody: (l) => (l === 'zh-Hans' ? '等待你的确认' : 'en body') }, 'zh-Hans'), '等待你的确认');
  assert.equal(ownerCardTitleForLocale({ title: 'Scheduled task', renderTitle: (l) => (l === 'zh-Hans' ? '定时任务' : 'Scheduled task') }, 'zh-Hans'), '定时任务');

  // owner-request ALERT_TITLES
  const kinds: FiledOwnerRequestKind[] = [
    'DECISION', 'SECRET', 'MANUAL_STEP', 'CONFIRM', 'WIKI_CREATE', 'SETTINGS_CHANGE',
    'BROWSER_SIGN_IN', 'CHANGE', 'PROJECT_REOPEN', 'GIT_IDENTITY', 'LANDING_POLICY_CHANGE',
  ];
  for (const kind of kinds) {
    const en = ownerRequestAlert(kind, 'Task title', 'en');
    const zh = ownerRequestAlert(kind, 'Task title', 'zh-Hans');
    assert.notEqual(zh.title, en.title, `${kind} title should be translated in zh-Hans`);
    assert.equal(zh.body, 'Task title');
  }

  // account-health-copy
  assert.equal(
    accountNeedsActionBody({ product: 'Cursor', kind: UNCLASSIFIED_ADMISSION, said: null, trips: 2 }, 'zh-Hans'),
    'Cursor 在此账号上连续 3 次启动运行失败。Orbit 正在使用你的其他账号。',
  );
  assert.equal(
    accountNeedsActionBody({ product: 'Codex', kind: 'QUOTA', said: 'rate limit', trips: 1 }, 'zh-Hans'),
    'Codex 无法在此账号上运行：“rate limit”。Orbit 正在使用你的其他账号，并会不定期重试此账号。',
  );

  // runner-region
  assert.match(claudeRegionPushBody('mac-mini', 'Hong Kong', 'zh-Hans'), /^Claude Code 无法在 mac-mini 上使用 Anthropic/);
  assert.match(claudeRegionPushBody('mac-mini', 'Hong Kong', 'en'), /^Claude Code can’t use Anthropic on mac-mini/);

  // project-orphan-sweep
  assert.deepEqual(coordinatorEndedPush('Orbit', 'EVIDENCE', 'zh-Hans'), {
    title: 'Orbit：已暂停',
    body: '其协调者已结束，且有完成证据正等待审核。',
  });

  // schedule-attention (push copy localizes; stored DB why stays English)
  assert.equal(overBudgetCopy('Audit', 3, 'zh-Hans').title, 'Audit 跳过了一次运行');
  const schedFail = failedCopy({ title: 'Audit', consecutiveFailures: 2, failureReason: 'NO_REPORT', plannedAt: at, timezone: 'UTC' }, 'zh-Hans');
  assert.equal(schedFail.title, 'Audit 已连续失败 2 次');
  assert.equal(schedFail.body, '上次运行结束时未提交报告。在你暂停前，它仍会按计划继续运行。');
  assert.match(schedFail.why, /^The last run ended without a report/, 'stored DB why stays strictly English');

  const schedHeld = heldCopy({ title: 'Audit', reason: 'WORKSPACE_DISABLED', plannedAt: at, agentName: null, workspaceName: 'api', now: at, timezone: 'UTC' }, 'zh-Hans');
  assert.equal(schedHeld.title, 'Audit 已搁置');
  assert.match(schedHeld.body, /工作区 api 已停用/);
  assert.match(schedHeld.why, /^It could not start on/, 'stored DB why stays strictly English');

  const schedApproval = approvalCopy({ title: 'Audit', deadline: at, nextAt: new Date(at.getTime() + 86_400_000), pattern: 'Bash', workspaceName: 'api', now: at, timezone: 'UTC' }, 'zh-Hans');
  assert.equal(schedApproval.title, 'Audit 请求运行命令');
  assert.match(schedApproval.body, /明天/);
  assert.match(schedApproval.why, /^If nobody answers by/, 'stored DB why stays strictly English');

  const schedWiden = widenCopy({
    title: 'Audit',
    reason: 'Needs PR',
    widens: ['ACCESS_LEVEL'],
    now: { workspaceId: 'w1', accessLevel: 'CHECK_ONLY', runsPerWeek: 7 },
    asked: { workspaceId: 'w1', accessLevel: 'OPEN_PR', runsPerWeek: 7 },
    ruleNow: null,
    ruleAsked: null,
    workspaceNames: { w1: 'api' },
  }, 'zh-Hans');
  assert.equal(schedWiden.title, '允许 Audit 创建 PR？');
  assert.match(schedWiden.body, /当前：.*请求：/);
  assert.match(schedWiden.why, /Now:.*Asked:/, 'stored DB why stays strictly English');

  assert.equal(firingCopy({ title: 'Guard', firing: { text: 'Disk full', reading: '95%' }, outcome: 'NO_CHANGE', summary: null }, 'zh-Hans').title, 'Guard：disk full，读数 95%');
  assert.equal(goalReachedCopy('Guard', 'zh-Hans').title, 'Guard 已自动结束');
  assert.equal(reportedLateCopy('Guard', 'ok', 'zh-Hans').title, 'Guard 补交了报告');
  assert.equal(plannedEndCopy('Guard', 5, 'zh-Hans').body, '按计划在运行 5 次后停止');
  assert.equal(onceMissedCopy('Guard', 'zh-Hans').title, 'Guard 未运行');

  // condition-attention & condition-still-waiting (push copy localizes; stored DB why stays English)
  assert.equal(ageText(120_000, 'zh-Hans'), '2 分钟');
  const condUnknown = unknownCopy({
    text: '3 OSDs are in',
    unit: 'in',
    reason: 'TIMEOUT',
    lastValue: 2,
    lastReadAt: new Date(at.getTime() - 300_000),
    lastSampleAt: at,
    approvedAt: at,
    now: at,
  }, 'zh-Hans');
  assert.equal(condUnknown.title, '无法读取：3 OSDs are in');
  assert.match(condUnknown.body, /检查已连续超时.*上次读数为 2 in/);
  assert.match(condUnknown.why, /^The check timed out/, 'stored DB why stays strictly English');

  const condStill = stillWaitingCopy('3 OSDs are in', 'zh-Hans');
  assert.equal(condStill.title, '仍在等待“3 OSDs are in”。继续等待吗？');
  assert.match(condStill.body, /已连续 \d+ 天未满足条件/);
  assert.match(condStill.why, /^This task starts when/, 'stored DB why stays strictly English');
});

test('PushService.notifySchedule and notifyCondition pass locale-parameterized renderers to deliver', async () => {
  const tokens = [
    deviceToken('ios-en', 'ios', 'en'),
    deviceToken('ios-zh', 'ios', 'zh-Hans'),
  ];
  const h = fanoutHarness({ uiLanguage: 'system' }, tokens);

  await h.service.notifySchedule({
    kind: 'ONCE_MISSED',
    ownerId: 'owner-1',
    scheduleId: 'sch-1',
    opens: { scheduleId: 'sch-1' },
    ownerRequestId: null,
    ...onceMissedCopy('Nightly'),
    render: (locale) => onceMissedCopy('Nightly', locale),
    collapseId: 'schedule-once-missed-sch-1',
  });
  await h.service.notifyCondition({
    ownerId: 'owner-1',
    conditionId: 'cond-1',
    sessionId: null,
    ownerRequestId: null,
    ...stillWaitingCopy('disk < 80%'),
    render: (locale) => {
      const c = stillWaitingCopy('disk < 80%', locale);
      return { title: c.title, body: c.body };
    },
    collapseId: 'cond-1',
  });

  const scheduleByToken = new Map(h.apns.slice(0, 2).map((x) => [x.token, x.payload.aps.alert]));
  assert.equal(scheduleByToken.get('tok-ios-en').title, 'Nightly did not run');
  assert.equal(scheduleByToken.get('tok-ios-zh').title, 'Nightly 未运行');

  const condByToken = new Map(h.apns.slice(2, 4).map((x) => [x.token, x.payload.aps.alert]));
  assert.equal(condByToken.get('tok-ios-en').title, 'Still waiting for disk < 80%. Keep waiting?');
  assert.equal(condByToken.get('tok-ios-zh').title, '仍在等待“disk < 80%”。继续等待吗？');
});
