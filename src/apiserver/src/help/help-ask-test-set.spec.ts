import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askDeepSeek, helpAskContextPrompt, helpAskLibraryPrompt } from './help-ask-answer';
import { HelpLibrary } from './help-library';

// Run after compiling tsconfig.test.json: node --test build/help/help-ask-test-set.spec.js
// Default: check the member library and grade reference responses offline. Set HELP_ASK_EVAL_LIVE=1
// with DEEPSEEK_API_KEY to grade real answers against the same rubric after changing the model or prompt.
// Pass mark: 10 of 12. Each answer needs all the facts AND a numbered citation to the expected article.
const PASS_MARK = 10;
const cases = [
  {
    error: 'runner.offline', question: 'My laptop went to sleep. Why does it show Offline now?',
    answer: 'Orbit marks the runner offline after three missed heartbeats. Wake the laptop and check its last heartbeat.',
    article: 'machine-offline', facts: [/heartbeat|check(?:s|ed)? in/i, /wake/i],
  },
  {
    error: 'runner.enrollment-failed', question: 'I left the registration tab open for an hour and the link expired. What now?',
    answer: 'Run orbit register again on the machine and open the new link within 10 minutes.',
    article: 'add-a-machine', facts: [/orbit register/i, /10 minutes|ten minutes/i],
  },
  {
    error: 'runner.outdated', question: 'My runner is behind. Where can I start the update myself?',
    answer: 'On the machine page, open Actions and choose Update Runner Now.',
    article: 'add-a-machine', facts: [/actions/i, /update runner now/i],
  },
  {
    error: 'engine.not-installed', question: 'Codex works in my shell but Orbit says Not installed. How do I check the difference?',
    answer: 'Run orbit doctor as the runner’s user and compare the service PATH with your shell.',
    article: 'install-or-update-an-engine', facts: [/orbit doctor/i, /path|service user/i],
  },
  {
    error: 'engine.signed-out', question: 'The engine is installed but signed out. What should I press on the machine page?',
    answer: 'Press Sign in on the engine row and follow the panel.',
    article: 'install-or-update-an-engine', facts: [/sign in/i, /engine|row/i],
  },
  {
    error: 'provider.key-invalid', question: 'My provider rejected my old key. Where do I edit it?',
    answer: 'In Settings, open API keys, edit the rejected key and press Save.',
    article: 'api-keys', facts: [/api keys/i, /save/i],
  },
  {
    error: 'token.invalid', question: 'My personal access token gets HTTP 401. How do I log the CLI back in?',
    answer: 'A 401 means the token is invalid, expired or revoked. Run orbit login again.',
    article: 'access-tokens', facts: [/invalid|revoked|expired/i, /orbit login/i],
  },
  {
    error: 'account.quota-exhausted', question: 'I hit the weekly usage limit. Can I close the tab and let Orbit retry?',
    answer: 'Yes. Leave auto-retry on. It runs on the server after the quota resets.',
    article: 'account-out-of-quota', facts: [/auto.retry/i, /reset/i, /close|server/i],
  },
  {
    error: 'session.waiting-to-resume', question: 'My session says the assigned runner is offline. When will it start?',
    answer: 'The session starts when the assigned runner comes back online.',
    article: 'sessions-that-pause-and-resume', facts: [/runner|machine/i, /back|online|reconnect/i],
  },
  {
    error: 'landing.conflict', question: 'My landing conflicts with main. Were my changes pushed?',
    answer: 'Nothing was pushed. Your changes and newer changes on main touched the same lines.',
    article: 'when-a-merge-fails', facts: [/same lines|overlap/i, /nothing (?:is |was )?pushed|untouched|not pushed/i],
  },
  {
    error: 'landing.checks-failed', question: 'Landing checks failed. Where can I inspect the failing check?',
    answer: 'Open the landing receipt and inspect the Policy Agent notes and failing log.',
    article: 'when-a-merge-fails', facts: [/log|notes|screenshots/i, /landing/i],
  },
  {
    error: 'landing.error', question: 'Landing stopped with an error. How can I tell if anything was pushed?',
    answer: 'Check the landing receipt. It tells you whether anything was pushed.',
    article: 'when-a-merge-fails', facts: [/receipt/i, /push/i],
  },
];

function passes(answer: string, facts: RegExp[], path: string): boolean {
  const [body, sources] = answer.split(/^#+\s*Sources:?\s*$|^Sources:\s*$/im);
  if (!sources || !facts.every((fact) => fact.test(body))) return false;
  return sources.split('\n').some((line) => {
    const match = /^\s*(?:[-*]\s*)?\[(\d+)\]:?\s*\[[^\]]+\]\(([^)]+)\)/.exec(line);
    return match && match[2] === path && body.includes('[' + match[1] + ']');
  });
}

test('Ask failure questions, expected answer facts and numbered citations', async () => {
  const live = process.env.HELP_ASK_EVAL_LIVE === '1';
  const library = HelpLibrary.load();
  const articles = library.index(false).articles.map((a) => library.article(a.slug, false)!);
  const prompt = helpAskLibraryPrompt(articles);
  let score = 0;
  for (const item of cases) {
    const article = articles.find((a) => a.slug === item.article);
    assert.ok(article && article.errors.includes(item.error), item.error);
    const path = 'orbit:/help/' + article.category + '/' + article.slug;
    const context = helpAskContextPrompt({ account: {}, page: null, now: new Date() });
    const reference = item.answer;
    for (const fact of item.facts) assert.match(article.body, fact, item.error + ' needs article support');
    const source = '\n\nSources:\n[1] [' + article.title + '](' + path + ')';
    assert.ok(prompt.includes('Link: ' + path));
    assert.ok(!passes('No idea [1].' + source, item.facts, path));
    assert.ok(!passes(reference + ' [2].' + source, item.facts, path));
    assert.ok(!passes(reference + ' [1].' + source.replace(path, 'orbit:/help/wrong/path'), item.facts, path));
    const answer = live ? await askDeepSeek({
      library: prompt, context,
      messages: [{ role: 'user', text: item.question, at: new Date().toISOString() }],
    }) : reference + ' [1].' + source;
    const ok = passes(answer, item.facts, path);
    console.log(ok ? 'PASS' : 'FAIL', item.question, '→', path);
    if (ok) score++;
  }
  console.log(live ? 'Live Ask' : 'Offline reference answers', score + '/' + cases.length, 'pass mark', PASS_MARK);
  assert.ok(score >= PASS_MARK);
});
