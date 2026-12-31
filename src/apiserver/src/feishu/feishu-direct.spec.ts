import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_WORKSPACE_ACTION, renderStatusCard, renderWorkspaceChosenCard, renderWorkspacePickerCard } from './cards/feishu-direct-cards';
import { isOrbitAuthoredTurn } from '../sessions/orbit-authored-turn';
import { messageContentOf } from './feishu-message-content';
import { FEISHU_DIRECT_REPLIES, directCommandOf, directMessageOf, feishuDerivedUuid, feishuTurnKey } from './feishu-direct.service';

// The pieces of the owner's direct messages that need no database (docs/feishu-bot-design.md §7.3, task F2-3): how a
// message is read, which words are commands, the ids derived from an event, and the cards. The routing itself, with
// sessions and turns, is feishu-direct.pg.spec.ts.

const event = (message: Record<string, unknown>) => ({ event: { message: { message_id: 'om_1', chat_id: 'oc_1', ...message } } });

test('a direct message is read as text or as not text, and as a reply when it carries root_id / parent_id', () => {
  assert.deepEqual(directMessageOf(event({ message_type: 'text', content: '{"text":"  fix the build "}' })),
    { messageId: 'om_1', chatId: 'oc_1', rootId: undefined, parentId: undefined, text: 'fix the build', files: [] });
  assert.deepEqual(directMessageOf(event({ message_type: 'text', content: '{"text":"yes"}', root_id: 'om_root', parent_id: 'om_parent' })),
    { messageId: 'om_1', chatId: 'oc_1', rootId: 'om_root', parentId: 'om_parent', text: 'yes', files: [] });
  for (const other of [
    { message_type: 'sticker', content: '{"file_key":"f"}' },
    { message_type: 'interactive', content: '{"title":"t"}' },
    { message_type: 'merge_forward', content: '{"content":"Merged and Forwarded Message"}' },
    { message_type: 'post', content: '{"title":"","content":[[]]}' },
    { message_type: 'text', content: 'not json' },
    { message_type: 'text', content: '{"text":"   "}' },
  ]) assert.equal(directMessageOf(event(other))?.text, null, JSON.stringify(other));
  assert.equal(directMessageOf({ event: { message: { message_id: 'om_1' } } }), null, 'no chat, nothing to answer in');
  assert.equal(FEISHU_DIRECT_REPLIES.unsupported, "This kind of message isn't supported. Send text, images, files, audio or video.");
});

test('an image, a file, a voice message and a video are files with no words', () => {
  const filesOf = (type: string, content: object) => {
    const read = messageContentOf(event({ message_type: type, content: JSON.stringify(content) }));
    assert.equal(read?.text, '');
    return read?.files;
  };
  assert.deepEqual(filesOf('image', { image_key: 'img' }), [{ type: 'image', key: 'img', name: null }]);
  assert.deepEqual(filesOf('file', { file_key: 'f', file_name: 'log.txt' }), [{ type: 'file', key: 'f', name: 'log.txt' }]);
  assert.deepEqual(filesOf('audio', { file_key: 'a', duration: 2000 }), [{ type: 'file', key: 'a', name: 'audio.opus' }]);
  assert.deepEqual(filesOf('media', { file_key: 'v', image_key: 'cover', file_name: 'demo.mp4' }), [{ type: 'file', key: 'v', name: 'demo.mp4' }]);
});

test('rich text is its words, line by line, and its images and videos; a group drops the mentions', () => {
  const content = JSON.stringify({
    title: 'Login bug',
    content: [
      [{ tag: 'at', user_id: '@_user_1', user_name: 'Bot' }, { tag: 'text', text: 'see ' }, { tag: 'a', text: 'the run', href: 'https://ci.example/1' }],
      [{ tag: 'img', image_key: 'img_1' }],
      [{ tag: 'code_block', language: 'GO', text: 'return 0\n' }],
      [{ tag: 'media', file_key: 'vid_1', image_key: 'cover' }, { tag: 'emotion', emoji_type: 'SMILE' }],
    ],
  });
  const files = [{ type: 'image', key: 'img_1', name: null }, { type: 'file', key: 'vid_1', name: 'video.mp4' }];
  assert.deepEqual(messageContentOf(event({ message_type: 'post', chat_type: 'p2p', content })),
    { text: 'Login bug\n@Botsee the run (https://ci.example/1)\n\n```go\nreturn 0\n```', files });
  assert.deepEqual(messageContentOf(event({ message_type: 'post', chat_type: 'group', content })),
    { text: 'Login bug\n see the run (https://ci.example/1)\n\n```go\nreturn 0\n```', files });
});

test('help and status are commands only as the whole message', () => {
  assert.equal(directCommandOf(' Help '), 'help');
  assert.equal(directCommandOf('STATUS'), 'status');
  assert.equal(directCommandOf(' /Help '), 'help');
  assert.equal(directCommandOf('/status'), 'status');
  for (const words of ['help me fix the build', '/help me fix the build', '//help', 'what is the status', 'disconnect', '']) assert.equal(directCommandOf(words), null, words);
});

test('ids derived from an event are UUIDs, the same for the same reasons and different for others', () => {
  const a = feishuDerivedUuid('feishu-turn', 'cli_a', 'ev-1');
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(feishuDerivedUuid('feishu-turn', 'cli_a', 'ev-1'), a);
  assert.notEqual(feishuDerivedUuid('feishu-turn', 'cli_a', 'ev-2'), a);
  assert.notEqual(feishuDerivedUuid('feishu-turn', 'cli_b', 'ev-1'), a);
  assert.notEqual(feishuDerivedUuid('feishu-session', 'cli_a', 'ev-1'), a);
});

test('the receipt reads Started · <title>, and what it runs on when that is told', () => {
  assert.equal(FEISHU_DIRECT_REPLIES.started('Fix the build'), 'Started · Fix the build');
  assert.equal(FEISHU_DIRECT_REPLIES.started('Fix the build', 'Company gateway · glm-5.3'), 'Started · Fix the build\nRunning on Company gateway · glm-5.3');
});

test('the workspace picker offers a button per workspace whose click names it; once chosen, no buttons', () => {
  const card = renderWorkspacePickerCard([{ id: 'w-1', name: 'orbit' }, { id: 'w-2', name: 'docs' }], 'ev-1');
  const buttons = card.body.elements.filter((e) => e.tag === 'button');
  assert.deepEqual(buttons.map((b) => b.text.content), ['orbit', 'docs']);
  assert.deepEqual(buttons.map((b) => b.behaviors[0].value), [
    { kind: DEFAULT_WORKSPACE_ACTION, workspaceId: 'w-1', eventId: 'ev-1' },
    { kind: DEFAULT_WORKSPACE_ACTION, workspaceId: 'w-2', eventId: 'ev-1' },
  ]);
  const chosen = JSON.stringify(renderWorkspaceChosenCard('orbit', true));
  assert.ok(!chosen.includes('"button"'));
  assert.ok(chosen.includes('orbit'));
  assert.ok(!chosen.includes('again'), 'the message is started, not asked for again');
  assert.ok(JSON.stringify(renderWorkspaceChosenCard('orbit', false)).includes('Send your message again'));
});

test('status lists each waiting session with its owner items and Open in Orbit; nothing waiting says so', () => {
  const card = renderStatusCard([
    { title: 'Fix the build', ownerItems: [], url: 'https://orbit.example/sessions/a' },
    { title: 'Feishu project', ownerItems: ['Approve merge to main'], url: 'https://orbit.example/sessions/b' },
  ], true);
  assert.equal(card.header.title.content, 'Waiting on you · 2');
  const texts = card.body.elements.filter((e) => e.tag === 'div').map((e) => e.text.content);
  assert.deepEqual(texts, ['Fix the build', 'Feishu project', '• Approve merge to main']);
  const opens = card.body.elements.filter((e) => e.tag === 'button');
  assert.deepEqual(opens.map((b) => [b.text.content, b.behaviors[0].default_url]), [
    ['Open in Orbit', 'https://orbit.example/sessions/a'],
    ['Open in Orbit', 'https://orbit.example/sessions/b'],
  ]);
  const empty = renderStatusCard([], true);
  assert.equal(empty.header.title.content, 'Nothing is waiting on you');
  assert.ok(!JSON.stringify(empty).includes('"button"'));
});

test('status with Show Orbit in Feishu off: the same list, no Open in Orbit and no Orbit URL (§15.2)', () => {
  const entries = [
    { title: 'Fix the build', ownerItems: [], url: 'https://orbit.example/sessions/a' },
    { title: 'Feishu project', ownerItems: ['Approve merge to main'], url: 'https://orbit.example/sessions/b' },
  ];
  const on = renderStatusCard(entries, true);
  const off = renderStatusCard(entries, false);
  assert.ok(JSON.stringify(on).includes('Open in Orbit'));
  assert.equal(off.header.title.content, 'Waiting on you · 2');
  assert.deepEqual(off.body.elements.map((e) => e.text?.content), ['Fix the build', 'Feishu project', '• Approve merge to main']);
  const json = JSON.stringify(off);
  assert.ok(!json.includes('Open in Orbit') && !json.includes('open_url') && !json.includes('orbit.example'));
  assert.deepEqual(renderStatusCard([], false), renderStatusCard([], true), 'nothing waiting has no button either way');
});

test('a Feishu turn\'s key is the same for the same event, and never reads as a turn Orbit wrote itself', () => {
  const key = feishuTurnKey('cli_a', 'ev-1');
  assert.equal(key, feishuTurnKey('cli_a', 'ev-1'));
  assert.notEqual(feishuTurnKey('cli_a', 'ev-2'), key);
  assert.notEqual(feishuTurnKey('cli_b', 'ev-1'), key);
  // A bare derived UUID is the platform's own key; a Feishu turn is a person's words.
  assert.equal(isOrbitAuthoredTurn(feishuDerivedUuid('feishu-turn', 'cli_a', 'ev-1')), true);
  assert.equal(isOrbitAuthoredTurn(key), false);
});
