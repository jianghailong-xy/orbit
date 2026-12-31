import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { renderJoinAnswerEmail } from './join-answer-email.template';

// The answer to somebody who asked to join a team (docs/team-onboarding-design.md §5).

const INPUT = { teamName: 'Harbor & Sons', slug: 'harbor-sons', joined: true, email: 'maya@example.com', origin: 'https://orbit.example.com/' };
const links = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);

test('let in, the email opens the team', () => {
  const mail = renderJoinAnswerEmail(INPUT);
  assert.equal(mail.subject, 'You are in Harbor & Sons on Orbit');
  assert.ok(mail.text.includes('Open the team: https://orbit.example.com/a/harbor-sons/welcome'));
  assert.deepEqual(links(mail.html), ['https://orbit.example.com/a/harbor-sons/welcome']);
});

test('declined, it says so and links nowhere', () => {
  const mail = renderJoinAnswerEmail({ ...INPUT, joined: false });
  assert.equal(mail.subject, 'Harbor & Sons declined your request to join');
  assert.deepEqual([links(mail.html), mail.text.includes('https://')], [[], false]);
});

test('every interpolated value is escaped in the HTML', () => {
  const evil = '<script>alert("x")</script>&\'';
  for (const joined of [true, false]) {
    assert.doesNotMatch(renderJoinAnswerEmail({ teamName: evil, slug: '"><img>', joined, email: `a${evil}`, origin: 'https://o.example/"><img src=x>' }).html, /<script>|<img/);
  }
});
