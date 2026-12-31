import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DINGTALK_TEST_API_ENV, dingtalkApiOrigin, frameReply, readAnswer, readCardDelivery, readClick, readFrame, readInbound, readMessage, undeliveredTo,
} from './dingtalk-protocol';
import { DingTalkLinkService } from './dingtalk-link.service';
import { classify } from './dingtalk-router';
import { DINGTALK_TEST_TIME_SCALE_ENV, backoffMs, dingtalkTiming } from './dingtalk-timing';

const JSON_TYPE = 'application/json;charset=utf-8';

test('an answer of DingTalk is read as what it means, whatever its HTTP status', () => {
  const read = (status: number, body: unknown) => readAnswer(status, JSON_TYPE, JSON.stringify(body));
  assert.deepEqual(read(200, { accessToken: 'a' }), { kind: 'ok', body: { accessToken: 'a' } });
  assert.deepEqual(read(200, { errcode: 0, errmsg: 'ok' }), { kind: 'ok', body: { errcode: 0, errmsg: 'ok' } }, 'the old API says 0 for success');
  assert.deepEqual(read(400, { code: 'invalidClientIdOrSecret', message: 'no such pair' }), {
    kind: 'refused', code: 'invalidClientIdOrSecret', message: 'no such pair',
  });
  assert.deepEqual(read(503, {}), { kind: 'refused', code: 'HTTP 503', message: '' });
  for (const [code, kind] of [
    ['Forbidden.AccessDenied.ApiCountLimitForOrg', 'quota'],
    ['Forbidden.AccessDenied.QpsLimitForAppkeyAndApi', 'throttled'],
    ['Forbidden.AccessDenied.QpsLimitForApi', 'throttled'],
    ['InvalidAuthentication', 'token'],
  ]) assert.equal(read(403, { code, message: 'm' }).kind, kind, code);
  for (const [errcode, kind] of [[90020, 'quota'], [90018, 'throttled'], [90002, 'throttled'], [40014, 'token'], [1, 'refused']] as const) {
    assert.equal(read(200, { errcode, errmsg: 'm' }).kind, kind, String(errcode));
  }
});

test('the ban on an address is read in both its forms; anything else that is not JSON is not one', () => {
  for (const status of [200, 403, 503]) {
    assert.deepEqual(readAnswer(status, JSON_TYPE, '{"status":1111,"wait":5,"source":"x5","punish":"deny","uuid":"x"}'), { kind: 'banned' });
    assert.deepEqual(readAnswer(status, 'text/html', '<!DOCTYPE html><html></html>'), { kind: 'banned' });
    assert.deepEqual(readAnswer(status, '', '\n<html lang="en">'), { kind: 'banned' });
  }
  assert.equal(readAnswer(502, 'text/plain', 'bad gateway').kind, 'unreadable');
  assert.equal(readAnswer(200, 'application/xml', '<?xml version="1.0"?><a/>').kind, 'unreadable');
  assert.equal(readAnswer(200, JSON_TYPE, '').kind, 'unreadable');
});

test('a frame is read by its headers, and answered under the messageId it came with', () => {
  const frame = { specVersion: '1.0', type: 'CALLBACK', headers: { topic: '/t', messageId: 'm1' }, data: '{"a":1}' };
  assert.deepEqual(readFrame(JSON.stringify(frame)), { type: 'CALLBACK', topic: '/t', messageId: 'm1', data: '{"a":1}' });
  for (const raw of ['', 'null', '[]', '{"type":"SYSTEM"}']) assert.equal(readFrame(raw), null, raw);
  assert.deepEqual(JSON.parse(frameReply('m1', 200, '{}')), {
    code: 200, headers: { contentType: 'application/json', messageId: 'm1' }, message: 'OK', data: '{}',
  });
});

test('an inbound message: its own msgId, the bot, the kind of chat, and 20001 under either name', () => {
  assert.deepEqual(readInbound({ msgId: 'x', robotCode: 'r', conversationType: '1' }), { msgId: 'x', robotCode: 'r', overQuota: false, chat: 'DIRECT' });
  for (const data of [null, 'x', [], {}, { msgId: ' ' }, { msgId: 'x'.repeat(257) }]) assert.equal(readInbound(data).msgId, null);
  assert.equal(classify({ msgId: 'x', conversationType: '1' }), 'DIRECT_MESSAGE');
  assert.equal(classify({ msgId: 'x', conversationType: '2' }), 'GROUP_MESSAGE');
  assert.equal(classify({ msgId: 'x' }), 'IGNORED');
  for (const over of [{ errCode: 20001 }, { errCode: '20001' }, { errorCode: 20001 }, { errorCode: '20001' }]) {
    assert.equal(classify({ msgId: 'x', conversationType: '1', ...over }), 'WITHOUT_TEXT', JSON.stringify(over));
  }
  assert.equal(readInbound({ errCode: 0 }).overQuota, false);
  assert.deepEqual(undeliveredTo({ invalidStaffIdList: ['a'] }), { invalid: ['a'], flowControlled: [] });
});

test('the words and the pictures of a message, in the order they were sent; anything else has neither', () => {
  const read = (msgtype: string, content: unknown) => {
    const { text, images, quote } = readMessage({ msgtype, [msgtype === 'text' ? 'text' : 'content']: content });
    return { text, images, quoted: quote !== null };
  };
  const quoted = false;
  assert.deepEqual(read('text', { content: ' hi ' }), { text: 'hi', images: [], quoted });
  assert.deepEqual(read('picture', { downloadCode: 'one', pictureDownloadCode: 'other' }), { text: '', images: ['one'], quoted });
  assert.deepEqual(read('richText', { richText: [
    { text: 'Look at ' }, { type: 'picture', downloadCode: 'one' }, { text: '\n' }, { text: 'and this' }, { downloadCode: 'two', type: 'picture' },
  ] }), { text: 'Look at and this', images: ['one', 'two'], quoted });
  assert.deepEqual(read('richText', { richText: [{ type: 'picture', downloadCode: 'one' }] }), { text: '', images: ['one'], quoted });
  // A picture that came without its code is one that cannot be downloaded, not one to pass over.
  assert.deepEqual(read('richText', { richText: [{ text: 'Look' }, { type: 'picture' }] }), { text: 'Look', images: [''], quoted });
  for (const [type, content] of [['richText', { richText: [] }], ['richText', {}], ['audio', { downloadCode: 'x' }], ['file', { downloadCode: 'x', fileName: 'a.png' }]] as const) {
    assert.deepEqual(read(type, content), { text: null, images: [], quoted }, type);
  }
  // As a group's was really delivered: the mention is an item of its own, and a text message comes without it.
  const inGroup = (...richText: unknown[]) => readMessage({ msgtype: 'richText', conversationType: '2', content: { richText } }).text;
  const shot = { type: 'picture', downloadCode: 'one' };
  assert.equal(inGroup({ text: '@Orbitd' }, { text: '\n' }, shot, { text: '\n' }), '');
  assert.equal(inGroup({ text: '@Orbitd' }, { text: '\n' }, shot, { text: '\n' }, { text: 'What is @this' }), 'What is @this');
  assert.equal(inGroup({ text: '@Orbitd /new look' }, shot), '/new look');
  assert.equal(inGroup({ text: 'Ask @Orbitd' }, shot), 'Ask @Orbitd');
  assert.equal(readMessage({ msgtype: 'richText', conversationType: '1', content: { richText: [{ text: '@bob' }, shot] } }).text, '@bob', 'nobody is mentioned in a direct chat');
  assert.equal(read('picture', { downloadCode: 'one', isReplyMsg: true }).quoted, true);
  assert.equal(read('richText', { richText: [{ text: 'this' }], repliedMsg: { msgId: 'x' } }).quoted, true);
});

test('a click is who DingTalk says clicked, never who the card’s own parameters say', () => {
  // As recorded (docs/design/dingtalk-bot.md §7.1, answer 1).
  const value = JSON.stringify({
    eventId: 'event-1', userId: 'staff-other', corpId: 'corp-other',
    a2uiEvent: { action: { name: 'allow', context: { userId: 'staff-other' }, surfaceId: 'approval', sourceComponentId: 'allow' } },
  });
  const data = { type: 'actionCallback', outTrackId: 'track-1', userIdType: 1, userId: 'staff-a', corpId: 'corp-1', spaceType: 'im', value, content: value };
  const { sent, ...click } = readClick(data);
  assert.deepEqual(click, { outTrackId: 'track-1', staffId: 'staff-a', corpId: 'corp-1', action: 'allow' });
  assert.deepEqual(sent, [JSON.parse(value), JSON.parse(value)]);
  assert.equal(readClick({ ...data, userId: undefined }).staffId, null);
  assert.equal(readClick({ ...data, corpId: undefined }).corpId, null);
  assert.equal(readClick({ ...data, userIdType: 2 }).staffId, null, 'an id of another kind names nobody');
  assert.deepEqual(readClick('not an object'), { outTrackId: null, staffId: null, corpId: null, action: null, sent: [null, null] });
  assert.equal(classify({ click: data }), 'CARD_CLICK');
});

test('a card was delivered only when its one delivery says so', () => {
  const answer = (deliverResults: unknown) => readCardDelivery({ success: true, result: { deliverResults } });
  assert.deepEqual(answer([{ success: true, carrierId: 'key-2' }]), { ok: true, carrierId: 'key-2' });
  assert.deepEqual(answer([{ success: false, errorMsg: 'not a contact' }]), { ok: false, reason: 'not a contact' });
  assert.deepEqual(answer([]), { ok: false, reason: '' });
});

test('nothing under NODE_ENV=production reads the variables specs use', () => {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { [DINGTALK_TEST_API_ENV]: 'http://127.0.0.1:1/', [DINGTALK_TEST_TIME_SCALE_ENV]: '10', NODE_ENV: 'test' });
    assert.equal(dingtalkApiOrigin(), 'http://127.0.0.1:1');
    assert.equal(dingtalkTiming().banMs, 30_000);
    process.env.NODE_ENV = 'production';
    assert.equal(dingtalkApiOrigin(), 'https://api.dingtalk.com');
    assert.equal(dingtalkTiming().banMs, 300_000);
  } finally {
    process.env = saved;
  }
});

test('failures back off, a refusal to 15 minutes and anything transient to 30 seconds', () => {
  const timing = dingtalkTiming();
  const { backoffCapMs, transientCapMs } = timing;
  assert.deepEqual([1, 2, 3, 4].map((n) => backoffMs(n, backoffCapMs, timing, () => 0)), [5_000, 10_000, 20_000, 40_000]);
  assert.equal(backoffMs(1, backoffCapMs, timing, () => 1), 6_000);
  for (const random of [() => 0, () => 1]) {
    assert.equal(backoffMs(500, backoffCapMs, timing, random), 15 * 60_000);
    assert.deepEqual([3, 4, 500].map((n) => backoffMs(n, transientCapMs, timing, random)), [random() ? 24_000 : 20_000, 30_000, 30_000]);
  }
});

test('one connection alone starts at once; a thousand together start 50 a second, half the deployment’s limit', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const links = new DingTalkLinkService(...([] as unknown as ConstructorParameters<typeof DingTalkLinkService>));
  assert.equal(links.turn(), 0);
  t.mock.timers.tick(20);
  assert.deepEqual(Array.from({ length: 1_000 }, () => links.turn()), Array.from({ length: 1_000 }, (_, i) => i * 20));
  t.mock.timers.tick(20_000);
  assert.equal(links.turn(), 0, 'and one that ends after they all started waits for none of them');
});
