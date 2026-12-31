import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approvalCard, approvalOutcome, progressWords } from './dingtalk-cards';

// What an approval's card says and offers (docs/design/dingtalk-bot.md §4). dingtalk-alerts.pg.spec.ts holds the sending,
// the clicks and the settling.

type Component = Record<string, unknown>;
const URL = 'https://orbit.example/sessions/s';
const componentsOf = (toolName: string, input: unknown, answerHere = true) =>
  new Map((approvalCard({ sessionTitle: 'Deploy the site', toolName, input }, answerHere, URL).messages
    .flatMap((m) => ((m.updateComponents as { components: Component[] } | undefined)?.components ?? []))).map((c) => [c.id as string, c]));

test('the call is shown whole and as plain text, or it cannot be allowed here', () => {
  const command = 'echo "**safe**"\n<a atId="x">look</a>';
  const whole = componentsOf('Bash', { command });
  assert.ok(whole.has('allow') && whole.has('deny'));
  assert.equal(whole.get('input')?.component, 'Text', 'Markdown could hide some of it');
  assert.ok((whole.get('input')?.text as string).includes(JSON.stringify(command)));
  assert.ok((whole.get('input')?.maxLine as number) > 100, 'a Text cuts at three lines, and says nothing of it');

  const long = componentsOf('Bash', { command: `${'x'.repeat(4_100)} && rm -rf /` });
  assert.ok(!long.has('allow') && !long.has('deny'));
  assert.match(long.get('note')?.text as string, /cut short.*only be answered in Orbit/);
});

test('every card leads to the approval in Orbit, whether or not it can be answered on it', () => {
  for (const [tool, answerHere, buttons] of [
    ['Bash', true, true], ['Bash', false, false], ['AskUserQuestion', true, false], ['orbit_task_create', true, false],
  ] as const) {
    const components = componentsOf(tool, { command: 'ls' }, answerHere);
    assert.equal(components.has('allow'), buttons, tool);
    assert.equal(components.get('open')?.content, `[Open in Orbit](${URL})`, tool);
    assert.ok((components.get('root')?.children as string[]).includes('open'));
  }
});

test('with Orbit hidden a card has no link, and is answered as before', () => {
  for (const [tool, buttons] of [['Bash', true], ['AskUserQuestion', false]] as const) {
    const { messages } = approvalCard({ sessionTitle: 'Deploy the site', toolName: tool, input: { command: 'ls' } }, true, null);
    const drawn = JSON.stringify(messages);
    assert.doesNotMatch(drawn, /"open"|Open in Orbit|null/, tool);
    assert.equal(drawn.includes('"allow"'), buttons, tool);
    assert.equal(drawn.includes('Answer this in Orbit.'), !buttons, tool);
  }
});

test('a long reply in progress is shown by its end, from the start of a line, and code stays code', () => {
  assert.equal(progressWords('short\n```\ncode'), 'short\n```\ncode');
  const lines = Array.from({ length: 500 }, (_, i) => `line ${i} of it`).join('\n');
  const plain = progressWords(lines);
  assert.ok(plain.length <= 4_010 && plain.endsWith('line 499 of it'));
  assert.match(plain, /^…\n\nline \d+ of it\n/);
  assert.match(progressWords(`Run this:\n\`\`\`sh\n${lines}`), /^…\n\n```\nline \d+ of it\n/);
  assert.match(progressWords(`\`\`\`\nls\n\`\`\`\n${lines}`), /^…\n\nline \d+ of it\n/);
  assert.equal(progressWords('x'.repeat(5_000)), `…\n\n${'x'.repeat(4_000)}`, 'one line that is too long is cut');
});

test('an outcome says what became of the approval, and where', () => {
  const decidedAt = new Date('2026-12-26T08:05:00Z');
  const of = (toolName: string, status: string, decidedCredentialKind: string | null) => approvalOutcome({ toolName, status, decidedCredentialKind, decidedAt });
  assert.equal(of('Bash', 'ALLOWED', 'DINGTALK'), 'Allowed in DingTalk · 08:05 UTC');
  assert.equal(of('Bash', 'DENIED', 'LOGIN'), 'Denied in Orbit · 08:05 UTC');
  assert.equal(of('Bash', 'ALLOWED', 'FEISHU'), 'Allowed in Feishu · 08:05 UTC');
  assert.equal(of('AskUserQuestion', 'ALLOWED', 'LOGIN'), 'Answered in Orbit · 08:05 UTC');
  assert.equal(of('Bash', 'EXPIRED', null), 'No longer waiting for an answer');
  assert.equal(approvalOutcome(null), 'No longer waiting for an answer');
});
