/**
 * AN OWNER CARD IS NEVER SHOWN HALF IN ONE LANGUAGE (card-translation.ts: whole, or `{ lang, failed: true }`).
 *
 * Production, 2026-12-04, open item 01a23fc5-5d3f-73a8-955b-7c4d7b7efcfe: a coordinator wrote its question in
 * Chinese on an account that translates the agent's English into Chinese. Every piece went to the translator as
 * "from English into Chinese (Simplified)"; it gave most back as they were and turned one option label,
 * `加 seccomp 封住并加 spec`, into `Add seccomp confinement and add a spec`. The card was stored and shown
 * "Translated" with that one label in English.
 *
 * The translator is stubbed at fetch (the DeepSeek call); the card is translated by the real job
 * (`translateOwnerCardNow`) over an in-memory row.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { COORDINATOR_QUESTION_FIELDS, translateOwnerCardNow } from './card-translation';
import { TranslationFailed, leftTargetLanguage, resetTranslationBreaker, translate } from './translation';

const LANGS = { owner: 'zh-Hans', agent: 'en' } as const;

/** The question as the coordinator wrote it (project_open_item.payload), its long body shortened. */
const WRITTEN_IN_CHINESE = {
  question: '沙箱 v1 的一个发现：现在沙箱里的命令确实不能 unshare 或 mount，但挡住它的只是 chroot。',
  options: [
    { label: '加 seccomp 封住并加 spec', description: '推荐：在命令辅助进程里用 seccomp 拒绝 CLONE_NEWUSER / unshare。' },
    { label: '只写进文档并加 spec', description: '不改代码；设计文档写明靠的是 chroot，加 spec 防止日后无意中放开。' },
    { label: '保持现状', description: '不动。' },
  ],
  ifUnanswered: '不做任何改动，v1 保持现状。',
  blocksTaskIds: [],
  recommendedOption: 0,
};

/** The same question in the agent's language: option labels that are short English imperatives. */
const WRITTEN_IN_ENGLISH = {
  question: 'A finding in sandbox v1: a command cannot unshare or mount, but only chroot stops it.',
  options: [
    { label: 'Add seccomp confinement and add a spec', description: 'Recommended: refuse CLONE_NEWUSER / unshare with seccomp.' },
    { label: 'Document it only and add a spec', description: 'No code change; the design document says it rests on chroot.' },
    { label: 'Keep as is', description: 'Do nothing.' },
  ],
  ifUnanswered: 'Nothing changes, v1 stays as it is.',
  blocksTaskIds: [],
  recommendedOption: 0,
};

const IN_CHINESE: Record<string, string> = {
  'A finding in sandbox v1: a command cannot unshare or mount, but only chroot stops it.':
    '沙箱 v1 的一个发现：命令不能 unshare 或 mount，但挡住它的只有 chroot。',
  'Add seccomp confinement and add a spec': '添加 seccomp 限制并添加一个 spec',
  'Recommended: refuse CLONE_NEWUSER / unshare with seccomp.': '推荐：用 seccomp 拒绝 CLONE_NEWUSER / unshare。',
  'Document it only and add a spec': '只记录它并添加一个规范',
  'No code change; the design document says it rests on chroot.': '不改代码；设计文档写明靠的是 chroot。',
  'Keep as is': '保持原样',
  'Do nothing.': '什么都不做。',
  'Nothing changes, v1 stays as it is.': '不做任何改动，v1 保持现状。',
};

/** DeepSeek, stubbed: each piece is answered by `reply`; a piece it does not answer comes back as it was sent. */
function stubTranslator(reply: (text: string) => string | undefined) {
  const systems: string[] = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
    systems.push(body.messages.find((m) => m.role === 'system')!.content);
    const text = body.messages.find((m) => m.role === 'user')!.content.replace(/^<source_text>\n([\s\S]*)\n<\/source_text>$/, '$1');
    return {
      ok: true,
      json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: reply(text) ?? text } }] }),
    } as Response;
  }) as typeof fetch;
  return systems;
}

/** One open item in memory, as translateOwnerCardNow reads and writes it. */
function cardRow(source: Record<string, unknown>) {
  const row: { translation: unknown } = { translation: null };
  const store = {
    key: 'open-item:01a23fc5-5d3f-73a8-955b-7c4d7b7efcfe',
    read: async () => ({ source, fields: COORDINATOR_QUESTION_FIELDS, translation: row.translation }),
    write: async (translation: unknown) => { row.translation = translation; return true; },
    published: () => undefined,
  };
  return { row, store };
}

const HAN = /\p{Script=Han}/u;

const realFetch = globalThis.fetch;
const realKey = process.env.DEEPSEEK_API_KEY;
beforeEach(() => {
  resetTranslationBreaker();
  process.env.DEEPSEEK_API_KEY = 'test-key';
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.DEEPSEEK_API_KEY;
  else process.env.DEEPSEEK_API_KEY = realKey;
});

test('a reply that took text out of the language it was to be in is told from a translation', () => {
  // What production stored.
  assert.equal(leftTargetLanguage('加 seccomp 封住并加 spec', 'Add seccomp confinement and add a spec', 'zh-Hans'), true);
  // Kept, reworded or translated: the owner's language is still there.
  assert.equal(leftTargetLanguage('加 seccomp 封住并加 spec', '加 seccomp 封住并加 spec', 'zh-Hans'), false);
  assert.equal(leftTargetLanguage('加 spec', '添加 spec', 'zh-Hans'), false);
  assert.equal(leftTargetLanguage('Add a spec', '添加一个规范', 'zh-Hans'), false);
  // A piece that is all names stays as it is in any language: it never carried the owner's letters.
  assert.equal(leftTargetLanguage('npm test', 'npm test', 'zh-Hans'), false);
  // The other way round is a translation: Chinese into English loses its Chinese.
  assert.equal(leftTargetLanguage('加 seccomp 封住并加 spec', 'Add seccomp confinement and add a spec', 'en'), false);
  // Japanese is written in kana too; Russian in Cyrillic.
  assert.equal(leftTargetLanguage('seccomp で塞いで spec を追加', 'Seal it with seccomp and add a spec', 'ja'), true);
  assert.equal(leftTargetLanguage('Добавить spec', 'Add a spec', 'ru'), true);
  // A language written in Latin letters cannot be told this way.
  assert.equal(leftTargetLanguage('Ajouter une spec', 'Add a spec', 'fr'), false);
});

test('translate fails, MANGLED, when the reply left the owner\'s language, and says to keep what is already in it', async () => {
  const systems = stubTranslator(() => 'Add seccomp confinement and add a spec');
  await assert.rejects(
    translate('加 seccomp 封住并加 spec', 'en', 'zh-Hans'),
    (e: unknown) => e instanceof TranslationFailed && e.reason === 'MANGLED' && !e.transient,
  );
  // Asked once: the same question at temperature 0 gets the same answer.
  assert.equal(systems.length, 1);
  assert.match(systems[0], /always in Chinese \(Simplified\)/);
  assert.match(systems[0], /already in Chinese \(Simplified\) is repeated exactly as it is, and never translated into English/);
  // Code inside the text is not what decides it: only the words the translator was handed.
  stubTranslator(() => 'Run ⟦0⟧');
  await assert.rejects(translate('跑 `npm test`', 'en', 'zh-Hans'), TranslationFailed);
  stubTranslator(() => '运行 ⟦0⟧');
  assert.equal(await translate('Run `npm test # 测试`', 'en', 'zh-Hans'), '运行 `npm test # 测试`');
});

test('a question written in the owner\'s language whose one label comes back in English is recorded failed, not half-translated', async () => {
  // The shipped translator's answers on 2026-12-04: one label into English, the rest as they were.
  stubTranslator((text) => (text === '加 seccomp 封住并加 spec' ? 'Add seccomp confinement and add a spec' : undefined));
  const { row, store } = cardRow(WRITTEN_IN_CHINESE);
  assert.deepEqual(await translateOwnerCardNow(store, LANGS), { lang: 'zh-Hans', failed: true });
  // Failed is the card as it was written, whole: no field of a translation is stored beside it.
  assert.deepEqual(row.translation, { lang: 'zh-Hans', failed: true });
});

test('the same question with every piece kept as written is stored whole in the owner\'s language', async () => {
  stubTranslator(() => undefined);
  const { row, store } = cardRow(WRITTEN_IN_CHINESE);
  await translateOwnerCardNow(store, LANGS);
  assert.deepEqual(row.translation, {
    lang: 'zh-Hans',
    question: WRITTEN_IN_CHINESE.question,
    options: WRITTEN_IN_CHINESE.options,
    ifUnanswered: WRITTEN_IN_CHINESE.ifUnanswered,
  });
});

test('a question whose option labels are short English imperatives is stored with every field in the owner\'s language', async () => {
  stubTranslator((text) => IN_CHINESE[text]);
  const { row, store } = cardRow(WRITTEN_IN_ENGLISH);
  await translateOwnerCardNow(store, LANGS);
  const stored = row.translation as {
    lang: string;
    failed?: true;
    question: string;
    options: Array<{ label: string; description: string }>;
    ifUnanswered: string;
  };
  assert.equal(stored.lang, 'zh-Hans');
  assert.equal(stored.failed, undefined);
  assert.deepEqual(stored.options.map((o) => o.label), ['添加 seccomp 限制并添加一个 spec', '只记录它并添加一个规范', '保持原样']);
  for (const piece of [stored.question, stored.ifUnanswered, ...stored.options.flatMap((o) => [o.label, o.description])]) {
    assert.match(piece, HAN);
  }
});
