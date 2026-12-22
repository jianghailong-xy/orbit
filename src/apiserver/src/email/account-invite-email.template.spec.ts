import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { type AccountInviteEmailInput, renderAccountInviteEmail } from './account-invite-email.template';

// The team invitation email (docs/team-design.md §9 phase 3): what it says, the one link it has, and that no name in it is markup.

const INPUT: AccountInviteEmailInput = {
  inviterName: 'Alex Rivera',
  teamName: 'Harbor & Sons',
  role: 'ADMIN',
  email: 'maya@example.com',
  expiresAt: new Date('2026-12-31T23:30:00Z'),
  origin: 'https://orbit.example.com/',
  token: 'a-token_1',
};
const LINK = 'https://orbit.example.com/team-invite#a-token_1';

test('the email says who invited whom to what, as what and until when', () => {
  const mail = renderAccountInviteEmail(INPUT);
  assert.equal(mail.subject, 'Alex Rivera invited you to Harbor & Sons on Orbit');
  assert.equal(mail.text, [
    'Join Harbor & Sons', '',
    'Alex Rivera invited you to join the team Harbor & Sons on Orbit as an admin.', '',
    `Accept invitation: ${LINK}`, '',
    'Sign in as maya@example.com to accept. The invitation is open until December 31, 2026.', '',
  ].join('\n'));
  for (const line of ['Join Harbor &amp; Sons', 'as an admin.', 'The button opens orbit.example.com.', 'open until December 31, 2026.']) {
    assert.ok(mail.html.includes(line), line);
  }
});

test('the only link is the invitation, and there are no images', () => {
  const { html } = renderAccountInviteEmail(INPUT);
  assert.deepEqual([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), [LINK]);
  assert.doesNotMatch(html, /<img/);
});

test('every interpolated value is escaped in the HTML', () => {
  const evil = '<script>alert("x")</script>&\'';
  const { html } = renderAccountInviteEmail({ ...INPUT, inviterName: evil, teamName: evil, email: `a${evil}`, origin: 'https://o.example/"><img src=x>', token: '"><img src=y>' });
  assert.doesNotMatch(html, /<script>|<img/);
});
