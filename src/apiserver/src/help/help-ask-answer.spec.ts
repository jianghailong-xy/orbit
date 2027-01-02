import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftText } from './help-ask-proposals';
import { readHelpAskGuide } from './help-ask-marker';
import { startDeepSeekStub } from '../test-support/deepseek-stub';
import { askDeepSeek, HelpAskAnswerFailed, helpAskContextPrompt, helpAskLibraryPrompt, helpAskRules } from './help-ask-answer';

test('helpAskRules answers in the question / active language and localizes Sources header instead of forcing Plain English', () => {
  const en = helpAskRules('en');
  assert.doesNotMatch(en, /Plain English/i);
  assert.match(en, /language of the person's question \(or in English if unclear\)/);
  assert.match(en, /after a line that says "Sources:"/);

  const zh = helpAskRules('zh-Hans');
  assert.doesNotMatch(zh, /Plain English/i);
  assert.match(zh, /language of the person's question \(or in Simplified Chinese if unclear\)/);
  assert.match(zh, /after a line that says "参考来源："/);

  const prompt = helpAskLibraryPrompt([
    {
      slug: 'machine-offline',
      title: '机器显示为离线',
      summary: '为什么会这样',
      category: 'machines-and-engines',
      routes: [],
      errors: [],
      platforms: ['web'],
      common: true,
      updated: '2026-11-14',
      body: '内容',
    },
  ], 'zh-Hans');
  assert.match(prompt, /参考来源：/);
  assert.match(prompt, /机器显示为离线/);
});

test('askDeepSeek localizes HelpAskAnswerFailed errors in en and zh-Hans', async (t) => {
  await assert.rejects(
    () => askDeepSeek({ library: '', context: '', messages: [], language: 'en' }, {}),
    (err: unknown) => err instanceof HelpAskAnswerFailed && err.message === 'This Orbit server has no DeepSeek key, so Ask cannot answer.',
  );
  await assert.rejects(
    () => askDeepSeek({ library: '', context: '', messages: [], language: 'zh-Hans' }, {}),
    (err: unknown) => err instanceof HelpAskAnswerFailed && err.message === '此 Orbit 服务器未配置 DeepSeek 密钥，因此提问功能无法回答。',
  );

  const stub = await startDeepSeekStub(async () => 503);
  t.after(() => stub.stop());
  await assert.rejects(
    () => askDeepSeek(
      { library: 'sys', context: 'ctx', messages: [{ role: 'user', text: 'hi', at: '2026-12-21T00:00:00Z' }], language: 'zh-Hans' },
      { DEEPSEEK_API_KEY: 'k', DEEPSEEK_BASE_URL: stub.url },
    ),
    (err: unknown) => err instanceof HelpAskAnswerFailed && err.message === 'DeepSeek 返回状态码 503，请稍后重试。',
  );
  await assert.rejects(
    () => askDeepSeek(
      { library: 'sys', context: 'ctx', messages: [{ role: 'user', text: 'hi', at: '2026-12-21T00:00:00Z' }], language: 'en' },
      { DEEPSEEK_API_KEY: 'k', DEEPSEEK_BASE_URL: stub.url },
    ),
    (err: unknown) => err instanceof HelpAskAnswerFailed && err.message === 'DeepSeek answered 503. Ask again in a moment.',
  );
});

test('askDeepSeek hears the answer as it grows; one cut off part-way is no answer', async (t) => {
  let cut = false;
  const stub = await startDeepSeekStub(() => (async function* () {
    yield 'Bonjour ';
    yield 'é, 你好';
    if (cut) throw new Error('dropped');
  })());
  t.after(() => stub.stop());
  const env = { DEEPSEEK_API_KEY: 'k', DEEPSEEK_BASE_URL: stub.url };
  const input = { library: 'sys', context: 'ctx', messages: [{ role: 'user' as const, text: 'hi', at: '2026-12-21T00:00:00Z' }] };
  const heard: string[] = [];
  assert.equal(await askDeepSeek(input, env, (text) => heard.push(text)), 'Bonjour é, 你好');
  assert.deepEqual(heard, ['Bonjour ', 'Bonjour é, 你好']);
  assert.equal(stub.calls[0].body.stream, true);
  cut = true;
  await assert.rejects(() => askDeepSeek(input, env), HelpAskAnswerFailed);
});

test('askDeepSeek gives the model the images it has, and answers without them when they are refused', async (t) => {
  let refuse = 0;
  const stub = await startDeepSeekStub(({ body }) => (refuse && Array.isArray(body.messages!.at(-1)!.content) ? refuse : 'A red button.'));
  t.after(() => stub.stop());
  const env = { DEEPSEEK_API_KEY: 'k', DEEPSEEK_BASE_URL: stub.url, DEEPSEEK_MODEL: 'deepseek-v4-pro' };
  const at = '2026-12-30T00:00:00Z';
  const input = {
    library: 'sys', context: 'ctx', images: new Map([['b', 'data:image/png;base64,AA==']]),
    messages: [{ role: 'user' as const, text: 'What is this?', at, attachmentIds: ['a', 'b'] }],
  };
  assert.equal(await askDeepSeek(input, env), 'A red button.');
  assert.equal(stub.calls[0].body.model, 'deepseek-flash');
  assert.deepEqual(stub.calls[0].body.messages!.at(-1)!.content, [
    { type: 'text', text: 'What is this?\n\n[Attached images: 1. You cannot see them.]' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } },
  ]);

  refuse = 400;
  assert.equal(await askDeepSeek(input, env), 'A red button.');
  assert.equal(stub.calls.length, 3);
  assert.equal(stub.calls[2].body.model, 'deepseek-v4-pro');
  assert.equal(stub.calls[2].body.messages!.at(-1)!.content, 'What is this?\n\n[Attached images: 2. You cannot see them.]');

  refuse = 503;
  await assert.rejects(() => askDeepSeek(input, env), HelpAskAnswerFailed);
  assert.equal(stub.calls.length, 4, 'a fault that is not about the images is not asked again');
});

test('a draft never shows a proposal line, whole or begun', () => {
  const line = '<orbit_action>{"kind":"copy-command"}</orbit_action>';
  const answer = `Run this.\n\n${line}`;
  for (let end = 'Run this.'.length; end <= answer.length; end += 1) assert.equal(draftText(answer.slice(0, end)), 'Run this.');
  assert.equal(draftText('keep a < b'), 'keep a < b');
});

test('readHelpAskGuide validates closed onboarding step enums and helpAskContextPrompt renders active step context', () => {
  assert.equal(readHelpAskGuide(undefined), null);
  assert.equal(readHelpAskGuide(null), null);
  assert.deepEqual(readHelpAskGuide({ flow: 'team', step: 'invite' }), { flow: 'team', step: 'invite' });
  assert.deepEqual(readHelpAskGuide({ flow: 'personal', step: 'model' }), { flow: 'personal', step: 'model' });
  assert.throws(() => readHelpAskGuide('invite'), /guide must be/);
  assert.throws(() => readHelpAskGuide({ flow: 'other', step: 'model' }), /guide\.flow/);
  assert.throws(() => readHelpAskGuide({ flow: 'team', step: 'inject free text' }), /guide\.step/);
  assert.throws(() => readHelpAskGuide({ flow: 'personal', step: 'invite' }), /personal onboarding/);

  const rules = helpAskRules('en');
  assert.match(rules, /team setup progress/);
  assert.match(rules, /workspaces \(id and name\)/);

  const ctx = helpAskContextPrompt({
    account: { account: { kind: 'TEAM', name: 'Orbitd', role: 'OWNER' }, modelConnected: false, workspaces: [{ id: 'w1', name: 'orbit' }] },
    page: { route: '/get-started', label: '开始使用', errors: [] },
    guide: { flow: 'team', step: 'invite' },
    now: new Date('2027-01-02T00:00:00Z'),
  });
  assert.match(ctx, /<orbit_onboarding_step>/);
  assert.match(ctx, /Team Get started open on Step 3 of 4: Invite people to the team \(orbit:\/get-started#invite\)/);

  const withoutGuide = helpAskContextPrompt({
    account: { account: { kind: 'PERSONAL' } },
    page: null,
    guide: null,
    now: new Date('2027-01-02T00:00:00Z'),
  });
  assert.doesNotMatch(withoutGuide, /<orbit_onboarding_step>/);
});
