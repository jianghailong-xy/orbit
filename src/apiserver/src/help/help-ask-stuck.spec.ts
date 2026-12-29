import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adminTaskDescription, exchangesOf } from './help-ask';

// Still stuck's pure parts (help/help-ask.ts): the admin's task.

test('the admin\'s task says who is stuck, links the Ask, and holds the question and the answer', () => {
  const text = adminTaskDescription({
    asker: { name: 'Mia', email: 'mia@example.com' },
    link: 'https://orbit.example/help/questions/abc',
    exchanges: [{ question: 'Why is build-box offline?', answer: 'It slept.' }, { question: 'It is awake.', answer: '' }],
  });
  assert.match(text, /^Mia \(mia@example\.com\) asked Orbit's help, is still stuck/u);
  assert.ok(text.includes('Ask: https://orbit.example/help/questions/abc'));
  assert.ok(text.includes('## Question 1\n\nWhy is build-box offline?\n\n## Answer 1\n\nIt slept.'));
  assert.ok(text.includes('## Answer 2\n\n(no answer)'));
});

test('the admin\'s task pairs each question with the answer it got, and a failed one with none', () => {
  const at = '2026-11-26T00:00:00.000Z';
  assert.deepEqual(
    exchangesOf([
      { role: 'user', text: 'Why is build-box offline?', at },
      { role: 'assistant', text: 'It slept.', at },
      { role: 'user', text: 'It is awake.', at },
      { role: 'assistant', text: '', at, error: 'DeepSeek answered 503.' },
    ]),
    [{ question: 'Why is build-box offline?', answer: 'It slept.' }, { question: 'It is awake.', answer: '' }],
  );
});
