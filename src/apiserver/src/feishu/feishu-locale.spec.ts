import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approvalOutcome, ownerItemOutcome } from '../push/feishu-transport';
import {
  feishuEventKindLabel,
  renderConnectGroupCard,
  renderFeishuCard,
  renderFeishuTerminalCard,
  startedByLine,
  type FeishuCardContext,
} from './cards/feishu-cards';
import { renderStatusCard, renderWorkspaceChosenCard, renderWorkspacePickerCard } from './cards/feishu-direct-cards';
import { renderSessionReply } from './cards/feishu-reply-cards';
import { feishuCardReplies } from './feishu-card-actions';
import { feishuDirectReplies } from './feishu-direct.service';
import { platformDefaultFeishuLocale, resolveFeishuLocale } from './feishu-locale';
import { feishuOwnerReplies } from './feishu-owner.service';

function stubPrisma(userPrefs: unknown, clientLocale: string | null) {
  let writes = 0;
  return {
    get writes() { return writes; },
    user: {
      findUnique: async () => ({ preferences: userPrefs }),
      update: async () => { writes++; },
    },
    clientVersion: {
      findFirst: async () => (clientLocale ? { locale: clientLocale } : null),
    },
  };
}

test('resolveFeishuLocale follows owner uiLanguage -> ClientVersion.locale -> FeishuApp.platform without mutating User', async () => {
  // 1. Explicit owner uiLanguage wins over ClientVersion.locale and platform.
  const explicitEn = stubPrisma({ uiLanguage: 'en' }, 'zh-Hans');
  assert.equal(await resolveFeishuLocale(explicitEn, 'u1', 'FEISHU'), 'en');
  assert.equal(explicitEn.writes, 0);

  const explicitZh = stubPrisma({ uiLanguage: 'zh-Hans' }, 'en');
  assert.equal(await resolveFeishuLocale(explicitZh, 'u1', 'LARK'), 'zh-Hans');
  assert.equal(explicitZh.writes, 0);

  // 2. uiLanguage === 'system' (or unset) falls back to latest ClientVersion.locale.
  assert.equal(await resolveFeishuLocale(stubPrisma({ uiLanguage: 'system' }, 'en'), 'u1', 'FEISHU'), 'en');
  assert.equal(await resolveFeishuLocale(stubPrisma({}, 'zh-Hans'), 'u1', 'LARK'), 'zh-Hans');

  // 3. No ClientVersion.locale falls back to FeishuApp.platform (FEISHU -> zh-Hans, LARK -> en).
  assert.equal(await resolveFeishuLocale(stubPrisma({ uiLanguage: 'system' }, null), 'u1', 'FEISHU'), 'zh-Hans');
  assert.equal(await resolveFeishuLocale(stubPrisma({ uiLanguage: 'system' }, null), 'u1', 'LARK'), 'en');
  assert.equal(platformDefaultFeishuLocale('FEISHU'), 'zh-Hans');
  assert.equal(platformDefaultFeishuLocale('LARK'), 'en');
});

test('Feishu cards localize chrome and buttons in zh-Hans while keeping agent prose tied to translationEnabled', () => {
  const ctxZh: FeishuCardContext = {
    detail: 'FULL',
    approvalsInFeishu: true,
    showOrbit: true,
    openUrl: 'https://orbit.example/sessions/s1',
    locale: 'zh-Hans',
  };

  // Tool approval card in zh-Hans
  const approvalCard = renderFeishuCard({
    kind: 'approval',
    sessionTitle: 'Fix login',
    startedBy: startedByLine('Bob', { group: 'Platform' }, 'zh-Hans'),
    approvals: [{ id: 'a1', toolName: 'Bash', input: { command: 'ls' } }],
  }, ctxZh);
  assert.equal(approvalCard.header.subtitle.content, '等待你的回复 · Bash');
  const approvalJson = JSON.stringify(approvalCard);
  assert.ok(approvalJson.includes('由 Bob 在群聊 Platform 中发起'));
  assert.ok(approvalJson.includes('允许一次'));
  assert.ok(approvalJson.includes('拒绝'));
  assert.ok(approvalJson.includes('在 Orbit 中打开'));

  // Question card in zh-Hans WITHOUT approval.translation: chrome is Chinese, agent prose stays original English.
  const questionCard = renderFeishuCard({
    kind: 'approval',
    sessionTitle: 'Pick DB',
    approvals: [{
      id: 'q1',
      toolName: 'AskUserQuestion',
      input: {
        questions: [{
          question: 'Which database?',
          header: 'Database',
          multiSelect: false,
          options: [{ label: 'Postgres', description: 'Relational' }],
        }],
      },
      translation: null,
    }],
  }, ctxZh);
  assert.equal(questionCard.header.subtitle.content, '智能体向你提出了一个问题');
  const qJson = JSON.stringify(questionCard);
  assert.ok(qJson.includes('Which database?'), 'agent prose stays untouched when translationEnabled is off');
  assert.ok(qJson.includes('选择一项'));
  assert.ok(qJson.includes('或输入你的回答'));
  assert.ok(qJson.includes('提交'));

  // Terminal outcomes in zh-Hans
  const at = new Date('2026-12-21T10:32:00Z');
  const outcome = approvalOutcome([{ toolName: 'Bash', status: 'ALLOWED', decidedAt: at, decidedCredentialKind: 'FEISHU' }], at, 'zh-Hans');
  assert.equal(outcome, '已在飞书中允许 · 10:32 UTC');
  const terminal = renderFeishuTerminalCard({
    kind: 'approval',
    sessionTitle: 'Fix login',
    approvals: [{ id: 'a1', toolName: 'Bash', input: {} }],
  }, ctxZh, outcome);
  assert.equal(terminal.config.summary.content, 'Fix login · 已在飞书中允许 · 10:32 UTC');
  assert.equal(ownerItemOutcome({ resolution: 'ANSWERED', resolvedAt: at }, at, 'zh-Hans'), '已在 Orbit 中回复 · 10:32 UTC');
  assert.equal(feishuEventKindLabel('runner-offline', 'zh-Hans'), '运行节点已离线');
});

test('Feishu direct, connect-group, reply cards, and non-card replies localize cleanly in zh-Hans', () => {
  const picker = renderWorkspacePickerCard([{ id: 'w1', name: 'orbit' }], 'zh-Hans');
  assert.equal(picker.header.title.content, '选择默认工作区');
  const chosen = renderWorkspaceChosenCard('orbit', 'zh-Hans');
  assert.equal(chosen.header.title.content, '已设置默认工作区');
  const status = renderStatusCard([{ title: 'Fix', ownerItems: ['登录 github.com'], url: 'https://orbit.example/s/1' }], true, 'zh-Hans');
  assert.equal(status.header.title.content, '等待你处理 · 1');
  assert.ok(JSON.stringify(status).includes('在 Orbit 中打开'));

  const connect = renderConnectGroupCard('Platform', 'https://orbit.example/connect', 30, 'zh-Hans');
  assert.equal(connect.header.title.content, '连接群聊 Platform');
  assert.ok(JSON.stringify(connect).includes('选择设置'));

  const dmReply = renderSessionReply('Hello', 'https://orbit.example/s/1', false, 'zh-Hans');
  assert.ok(JSON.stringify(dmReply).includes('在 Orbit 中打开'));

  assert.equal(feishuDirectReplies('zh-Hans').nonText, '暂不支持此类消息。请发送文本、图片、文件、音频或视频。');
  assert.equal(feishuOwnerReplies('zh-Hans').connected, '你已绑定为此 Orbit 机器人的所有者。');
  assert.equal(feishuCardReplies('zh-Hans').allowed, '已允许。');
  assert.equal(startedByLine(null, 'direct-message', 'zh-Hans'), '由 一位飞书用户 在私聊中发起');
});
