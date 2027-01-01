import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { FEISHU_APP_TAKEN, FEISHU_APP_TAKEN_MESSAGE, FEISHU_NOT_ALLOWED, FEISHU_NOT_ALLOWED_MESSAGE, FEISHU_REFUSAL_ERROR_KEYS } from '@orbit/shared';
import { withErrorKey } from '../common/human-error';
import { CONNECT_GROUP_BODY, CONNECT_GROUP_BUTTON, renderConnectGroupCard } from './cards/feishu-cards';
import { REPLY_CUT_NOTE_GROUP, renderSessionReply } from './cards/feishu-reply-cards';
import { FEISHU_GROUP_REPLIES, feishuGroupReplies } from './feishu-chat-route.service';
import { feishuOpenDirectReplies, refusalWords } from './feishu-direct.service';
import { FEISHU_GROUP_NEUTRAL_REASON, FEISHU_GROUP_WORK_REPLIES, feishuGroupWorkReplies, feishuPowerReplies, groupReason } from './feishu-group.service';
import { feishuOpenReplies } from './feishu-open-limits';
import { FEISHU_OWNER_REPLIES, feishuOwnerReplies } from './feishu-owner.service';

// docs/feishu-bot-design.md §15.1: what people other than the owner read — in a group, or in a direct message while the
// bot has no owner — never names Orbit. The bot's own name is the one the owner gave it in Feishu, so it may; the
// sentences are pinned here word for word, then checked with that name taken out.

/** A bot named the way an owner might name it, so a sentence that names nothing else passes only once it is removed. */
const BOT = 'Orbitd';
const withoutBot = (words: string) => words.split(`@${BOT}`).join('@<bot>');

const FEISHU_POWER_REPLIES = feishuPowerReplies('en');

const sentences: Array<[string, string, string]> = [
  ['connect sent', FEISHU_GROUP_REPLIES.connectSent, "I've sent you a link in our direct chat to finish connecting this group."],
  ['connect sent, following', FEISHU_GROUP_REPLIES.followSent, "I've sent you a link in our direct chat to choose who can give work in this group."],
  ['not connected', FEISHU_GROUP_REPLIES.notConnected(BOT),
    `This group isn't connected, so nothing was started. The bot's owner can connect it by sending "@${BOT} connect" here.`],
  ['switched off', FEISHU_GROUP_REPLIES.switchedOff,
    "The bot is switched off in this group, so nothing was started. Ask the bot's owner to switch it back on."],
  ['not allowed', FEISHU_GROUP_WORK_REPLIES.notAllowed,
    "This group's connection doesn't take requests from you, so nothing was started. Ask the bot's owner to add you."],
  ['busy', FEISHU_GROUP_WORK_REPLIES.busy(2),
    'Nothing was started: this group already has 2 sessions running, the most its connection allows at a time. Try again when one finishes.'],
  ['daily limit', FEISHU_GROUP_WORK_REPLIES.dailyLimit(1),
    'Nothing was started: this group has started 1 session today, the most its connection allows in a day. Try again after midnight UTC.'],
  ['not started', FEISHU_GROUP_WORK_REPLIES.notStarted('pick a workspace bound to a runner'),
    'Nothing was started: pick a workspace bound to a runner.'],
  ['gone', FEISHU_GROUP_WORK_REPLIES.gone, 'Nothing was started: this group is no longer connected.'],
  ['not sent', FEISHU_GROUP_WORK_REPLIES.notSent('the session has ended'), "This wasn't sent to the session: the session has ended."],
  ['off', FEISHU_POWER_REPLIES.off(BOT), `The bot is now off in this group, and the work it was doing here was stopped. To switch it back on, send "@${BOT} /on".`],
  ['off, some still running', FEISHU_POWER_REPLIES.offUnfinished(BOT), `The bot is now off in this group, but some of its work here is still running. To stop it, send "@${BOT} /off" again in a moment.`],
  ['on', FEISHU_POWER_REPLIES.on, 'The bot is on in this group, with the same settings as before.'],
  ['on, followed elsewhere', FEISHU_POWER_REPLIES.followed, 'Nothing was switched on: another group already follows the same session.'],
  ['off or on by a non-owner', FEISHU_POWER_REPLIES.notOwner, "Nothing was changed: only the bot's owner, or an admin of its team, can switch the bot off or on in this group."],
  ['topic not linked', FEISHU_GROUP_WORK_REPLIES.notLinked(BOT),
    `This topic isn't linked to a session. To start one, send "@${BOT} <request>" in the group, not in a topic.`],
  ['external group', FEISHU_GROUP_REPLIES.external,
    'This bot works only in groups inside your organization. This group has members from other organizations.'],
  ['connect by a non-owner', FEISHU_GROUP_REPLIES.strangerConnect, 'Only the owner of this bot can connect this group.'],
  ['group unreadable', FEISHU_GROUP_REPLIES.unreadable,
    "The bot couldn't read this group's information from Feishu. Ask its owner to check the app's im:chat:readonly permission."],
  ['no owner yet', FEISHU_OWNER_REPLIES.noOwner, "This bot isn't set up yet."],
];

for (const [name, actual, expected] of sentences) {
  test(`§15.1 ${name}: the sentence the design prescribes, naming no Orbit but the bot`, () => {
    assert.equal(actual, expected);
    assert.doesNotMatch(withoutBot(actual), /orbit/i);
  });
}

test('§15.1 every other sentence a group reads names no Orbit either', () => {
  const others = [
    FEISHU_GROUP_WORK_REPLIES.empty(BOT),
    FEISHU_GROUP_WORK_REPLIES.help(BOT, {}),
    FEISHU_GROUP_WORK_REPLIES.help(BOT, { followsSession: 'a session' }),
    FEISHU_GROUP_WORK_REPLIES.started('Fix the build'),
    FEISHU_OWNER_REPLIES.group,
    FEISHU_OWNER_REPLIES.stranger,
    FEISHU_OWNER_REPLIES.strangerCard,
    REPLY_CUT_NOTE_GROUP,
  ];
  for (const words of others) assert.doesNotMatch(withoutBot(words), /orbit/i, words);
});

test('§15.1 a refusal that names Orbit reaches the group as a neutral reason, and one that does not as it is', () => {
  for (const reason of [
    'Antigravity needs Orbit runner 0.1.209 or newer — updates itself when idle',
    'env name "X" is reserved: ORBIT_ variables are set by orbit',
    "this workspace's managed runner is FAILED and will not come back by itself; it has to be repaired from its machine page before work can run there",
    'task 1a could not be started: session 2b (RUNNING) holds its execution claim. Let that run reach a terminal status of its own, then start the task again',
    "this session's run may not be resumed: its task was replaced",
  ]) {
    assert.equal(groupReason(reason), FEISHU_GROUP_NEUTRAL_REASON);
    assert.equal(FEISHU_GROUP_WORK_REPLIES.notStarted(reason), "Nothing was started: the bot's owner needs to look into it.");
    assert.equal(FEISHU_GROUP_WORK_REPLIES.notSent(reason), "This wasn't sent to the session: the bot's owner needs to look into it.");
  }
  assert.equal(groupReason('the session has ended'), 'the session has ended');
});

test('§15.1 the connect card the owner gets in a direct chat: Connect <group>, Choose settings, the ticket link', () => {
  const url = 'https://orbit.example/settings/integrations/feishu/connect-group?ticket=t1';
  const card = renderConnectGroupCard('Platform team', url, 30);
  assert.equal(card.header.title.content, 'Connect Platform team');
  assert.equal(card.config.summary.content, 'Connect Platform team');
  assert.equal(CONNECT_GROUP_BUTTON, 'Choose settings');
  assert.equal(
    CONNECT_GROUP_BODY,
    'Choose the workspace, the permission mode, who in this group can start sessions, and the limits. Nothing runs from this group until you confirm.',
  );
  assert.deepEqual(card.body.elements.slice(0, 2).map((e) => e.text.content), [
    CONNECT_GROUP_BODY,
    'Only you can use this link, once, within 30 minutes.',
  ]);
  const button = card.body.elements[2].columns[0].elements[0];
  assert.deepEqual(button, { tag: 'button', text: { tag: 'plain_text', content: 'Choose settings' }, type: 'primary', behaviors: [{ type: 'open_url', default_url: url }] });
  assert.equal(renderConnectGroupCard(null, url, 30).header.title.content, 'Connect this group');

  // A group that follows a session is asked only who may instruct it.
  const follows = renderConnectGroupCard('Platform team', url, 30, 'en', true);
  assert.equal(follows.header.title.content, 'Settings for Platform team');
  assert.equal(follows.body.elements[0].text.content,
    'Choose who in this group can give work to the session it follows. The workspace and the permission mode stay as they are.');
  assert.deepEqual(follows.body.elements[2], card.body.elements[2]);
  assert.equal(renderConnectGroupCard(null, url, 30, 'en', true).header.title.content, 'Settings for this group');
});

test('§15.1 zh-Hans group, open-access, and non-owner replies never name Orbit (except bot name)', () => {
  const group = feishuGroupReplies('zh-Hans');
  const work = feishuGroupWorkReplies('zh-Hans');
  const power = feishuPowerReplies('zh-Hans');
  const open = feishuOpenReplies('zh-Hans');
  const openDirect = feishuOpenDirectReplies('zh-Hans');
  const owner = feishuOwnerReplies('zh-Hans');
  const cutGroupReply = renderSessionReply('x'.repeat(200_000), null, false, 'zh-Hans');
  const cutGroupText = (cutGroupReply.content as { text: string }).text;

  const zhSentences = [
    group.connectSent,
    group.followSent,
    group.strangerConnect,
    group.external,
    group.unreadable,
    group.notConnected(BOT),
    group.switchedOff,
    work.started('修复构建'),
    work.notAllowed,
    work.empty(BOT),
    work.help(BOT, {}),
    work.help(BOT, { followsSession: 'a session' }),
    work.notLinked(BOT),
    work.busy(2),
    work.dailyLimit(1),
    work.gone,
    power.off(BOT),
    power.offUnfinished(BOT),
    power.on,
    power.followed,
    power.notOwner,
    open.notAvailable,
    open.personRunning(1),
    open.personRunning(3),
    open.personDaily(1),
    open.totalRunning(2),
    open.totalDaily(5),
    open.switchedOff,
    openDirect.started('修复构建'),
    openDirect.notLinked,
    owner.group,
    owner.stranger,
    owner.noOwner,
    owner.strangerCard,
    cutGroupText,
  ];
  for (const words of zhSentences) {
    assert.doesNotMatch(withoutBot(words), /orbit/i, words);
  }
});

test('§15.1 refusalWords(error, zh-Hans) translates before groupReason() so /orbit/i scrubs Chinese refusals naming Orbit', () => {
  const orbitRefusals = [
    new ConflictException(
      withErrorKey({ code: FEISHU_APP_TAKEN, message: FEISHU_APP_TAKEN_MESSAGE }, FEISHU_REFUSAL_ERROR_KEYS[FEISHU_APP_TAKEN]),
    ),
    new ForbiddenException(
      withErrorKey({ code: FEISHU_NOT_ALLOWED, message: FEISHU_NOT_ALLOWED_MESSAGE }, FEISHU_REFUSAL_ERROR_KEYS[FEISHU_NOT_ALLOWED]),
    ),
  ];
  const workZh = feishuGroupWorkReplies('zh-Hans');
  const openDirectZh = feishuOpenDirectReplies('zh-Hans');

  for (const err of orbitRefusals) {
    const translated = refusalWords(err, 'zh-Hans');
    assert.match(translated, /Orbit/i, 'translated Chinese refusal names Orbit before scrubbing');
    assert.equal(groupReason(translated, 'zh-Hans'), '需要由机器人所有者处理');
    const groupStarted = workZh.notStarted(translated);
    const groupSent = workZh.notSent(translated);
    const dmStarted = openDirectZh.notStarted(translated);
    const dmSent = openDirectZh.notSent(translated);
    assert.equal(groupStarted, '未能启动会话：需要由机器人所有者处理。');
    assert.equal(groupSent, '未能将此消息发送到会话：需要由机器人所有者处理。');
    assert.equal(dmStarted, '未能启动会话：需要由机器人所有者处理。');
    assert.equal(dmSent, '未能将此消息发送到会话：需要由机器人所有者处理。');
    for (const msg of [groupStarted, groupSent, dmStarted, dmSent]) {
      assert.doesNotMatch(msg, /orbit/i);
    }
  }

  // A Chinese refusal that does NOT name Orbit passes through translated verbatim.
  const nonOrbit = new ConflictException(withErrorKey({ message: 'the session has ended' }, 'server.errSessionEnded'));
  const translated = refusalWords(nonOrbit, 'zh-Hans');
  assert.equal(translated, '会话已结束');
  assert.equal(groupReason(translated, 'zh-Hans'), '会话已结束');
  assert.equal(workZh.notSent(translated), '未能将此消息发送到会话：会话已结束。');
});
