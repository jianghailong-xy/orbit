import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderVerificationCodeEmail } from './verification-code-email.template';
import { renderWelcomeEmail } from './welcome-email.template';

test('renderVerificationCodeEmail renders sign-up and password-reset codes in en and zh-Hans with HTML escaping', () => {
  const signupEn = renderVerificationCodeEmail({
    purpose: 'SIGNUP',
    code: '482910',
    email: 'ada+<tag>@example.com',
    origin: 'https://orbit.example.com/',
    locale: 'en',
  });
  assert.equal(signupEn.subject, '482910 is your Orbit verification code');
  assert.match(signupEn.text, /482910/);
  assert.match(signupEn.text, /orbit\.example\.com/);
  assert.match(signupEn.html, /ada\+&lt;tag&gt;@example\.com/);
  assert.doesNotMatch(signupEn.html, /<tag>/);

  const resetZh = renderVerificationCodeEmail({
    purpose: 'PASSWORD_RESET',
    code: '019374',
    email: 'ada@example.com',
    origin: 'https://orbit.example.com',
    locale: 'zh-Hans',
  });
  assert.match(resetZh.subject, /019374/);
  assert.match(resetZh.html, /lang="zh-Hans"/);
  assert.match(resetZh.text, /019374/);
});

test('renderWelcomeEmail renders EMAIL_SIGNUP sign-in instructions', () => {
  const mail = renderWelcomeEmail({
    firstName: 'Ada',
    email: 'ada@example.com',
    origin: 'https://orbit.example.com',
    signIn: { kind: 'EMAIL_SIGNUP' },
    managedRunner: false,
    locale: 'en',
  });
  assert.match(mail.text, /Sign in with this email address and the password you set\./);
});
