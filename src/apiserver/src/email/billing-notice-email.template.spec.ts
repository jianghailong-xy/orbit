import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BILLING_NOTICE, idempotencyKey } from './email-outbox';
import { billingSettingsLink, formatForecastSpan, renderBillingNoticeEmail } from './billing-notice-email.template';

const PERIOD = {
  startsAt: new Date('2027-01-14T00:00:00Z'),
  endsAt: new Date('2027-02-14T00:00:00Z'),
  includedCoreHours: 100,
};

test('formatForecastSpan formats hours under 48h and days from 48h up in en and zh-Hans', () => {
  const hour = 3_600_000;
  assert.equal(formatForecastSpan(10 * 60_000, 'en'), '1 hour');
  assert.equal(formatForecastSpan(18 * hour, 'en'), '18 hours');
  assert.equal(formatForecastSpan(48 * hour, 'en'), '2 days');
  assert.equal(formatForecastSpan(72 * hour, 'en'), '3 days');

  assert.equal(formatForecastSpan(18 * hour, 'zh-Hans'), '18 小时');
  assert.equal(formatForecastSpan(48 * hour, 'zh-Hans'), '2 天');
});

test('billingSettingsLink routes personal accounts to /settings/billing and teams to /a/:slug/settings/billing', () => {
  assert.deepEqual(billingSettingsLink('https://orbitd.io/', 'PERSONAL'), {
    path: '/settings/billing',
    link: 'https://orbitd.io/settings/billing',
  });
  assert.deepEqual(billingSettingsLink('https://orbitd.work/', 'TEAM', 'acme-team'), {
    path: '/a/acme-team/settings/billing',
    link: 'https://orbitd.work/a/acme-team/settings/billing',
  });
});

test('renderBillingNoticeEmail renders personal English 3-day warning with balance and services', () => {
  const mail = renderBillingNoticeEmail({
    kind: 'WARN',
    accountKind: 'PERSONAL',
    recipientEmail: 'alex@example.test',
    origin: 'https://orbitd.io',
    locale: 'en',
    depletionReason: 'BALANCE_EMPTY',
    forecastMs: 48 * 3_600_000,
    plan: 'PRO',
    seats: null,
    renews: true,
    period: PERIOD,
    usedCoreHours: 148,
    money: {
      currency: 'USD',
      available: 1.92,
      coreHourPrice: 0.04,
      extraCost: 1.92,
      spendCap: null,
    },
    snapshot: {
      serviceNames: ['web-preview'],
      linuxSandboxes: 1,
      ephemeralCounts: {},
    },
  });

  assert.equal(mail.subject, 'Orbit: core-hours and balance run out in about 2 days');
  assert.match(mail.html, /<html lang="en">/);
  assert.match(mail.html, /https:\/\/orbitd\.io\/settings\/billing/);
  assert.match(mail.html, /\$1\.92 \(~48 core-hours\)/);
  assert.match(mail.html, /web-preview/);
  assert.match(mail.html, /Linux sandboxes/);
  assert.doesNotMatch(mail.html, /files lost at zero/);
  assert.match(mail.text, /Open Billing: https:\/\/orbitd\.io\/settings\/billing/);
  assert.match(mail.text, /Feb 14/);
});

test('renderBillingNoticeEmail renders team Simplified Chinese warning with ephemeral file-loss callout and HTML escaping', () => {
  const mail = renderBillingNoticeEmail({
    kind: 'WARN',
    accountKind: 'TEAM',
    teamName: 'Acme <Team>',
    teamSlug: 'acme',
    recipientEmail: 'maya@acme.test',
    origin: 'https://orbitd.work',
    locale: 'zh-Hans',
    depletionReason: 'SPEND_CAP',
    forecastMs: 24 * 3_600_000,
    plan: 'TEAM',
    seats: 2,
    renews: true,
    period: { ...PERIOD, includedCoreHours: 400 },
    usedCoreHours: 568,
    money: {
      currency: 'CNY',
      available: 120,
      coreHourPrice: 0.2,
      extraCost: 33.6,
      spendCap: 40,
    },
    snapshot: {
      serviceNames: ['api-prod', 'docs<script>'],
      linuxSandboxes: 2,
      ephemeralCounts: { MACOS: 1, ANDROID: 2 },
    },
  });

  assert.match(mail.subject, /^Orbit · Acme <Team>：/);
  assert.match(mail.subject, /24 小时/);
  assert.match(mail.html, /<html lang="zh-Hans">/);
  assert.match(mail.html, /https:\/\/orbitd\.work\/a\/acme\/settings\/billing/);
  assert.doesNotMatch(mail.html, /<script>/);
  assert.doesNotMatch(mail.html, /约合 600 核时/);
  assert.match(mail.html, /Acme &lt;Team&gt;/);
  assert.match(mail.html, /docs&lt;script&gt;/);
  assert.match(mail.html, /1 个 macOS 沙箱和2 个 Android 沙箱|1 个 macOS 沙箱/);
  assert.match(mail.html, /file_upload/);
  assert.match(mail.text, /查看计费与用量：https:\/\/orbitd\.work\/a\/acme\/settings\/billing/);
});

test('renderBillingNoticeEmail renders STOP notices for BALANCE_EMPTY and PLAN_NOT_STARTED (ended)', () => {
  const balanceStop = renderBillingNoticeEmail({
    kind: 'STOP',
    accountKind: 'TEAM',
    teamName: 'Acme',
    teamSlug: 'acme',
    recipientEmail: 'maya@acme.test',
    origin: 'https://orbitd.work',
    locale: 'en',
    depletionReason: 'BALANCE_EMPTY',
    planEnded: false,
    forecastMs: null,
    plan: 'TEAM',
    seats: 2,
    renews: true,
    period: { ...PERIOD, includedCoreHours: 400 },
    usedCoreHours: 736,
    money: { currency: 'CNY', available: 0, coreHourPrice: 0.2, extraCost: 67.2, spendCap: null },
    snapshot: { serviceNames: ['api-prod'], linuxSandboxes: 2, ephemeralCounts: { MACOS: 1 } },
  });
  assert.equal(balanceStop.subject, 'Orbit · Acme: sandboxes and hosted apps stopped');
  assert.match(balanceStop.html, /stopped and discarded/);
  assert.match(balanceStop.text, /final email for this depletion/);

  const endedPlanStop = renderBillingNoticeEmail({
    kind: 'STOP',
    accountKind: 'TEAM',
    teamName: 'Acme',
    teamSlug: 'acme',
    recipientEmail: 'maya@acme.test',
    origin: 'https://orbitd.io',
    locale: 'en',
    depletionReason: 'PLAN_NOT_STARTED',
    planEnded: true,
    forecastMs: null,
    plan: null,
    seats: null,
    renews: false,
    period: null,
    usedCoreHours: 0,
    money: null,
    snapshot: { serviceNames: ['api-prod'], linuxSandboxes: 0, ephemeralCounts: {} },
  });
  assert.match(endedPlanStop.text, /paid plan has ended/);
  assert.match(endedPlanStop.text, /start a new plan/);
});

test('idempotencyKey namespaces BILLING_NOTICE rows and never aliases unknown kinds to welcome', () => {
  assert.equal(
    idempotencyKey({ id: 'n1', kind: BILLING_NOTICE, userId: 'u1', generation: 0, keyAttempt: 0 }),
    'billing-notice/n1/0/0',
  );
  assert.equal(
    idempotencyKey({ id: 'x1', kind: 'FUTURE_KIND', userId: 'u1', generation: 0, keyAttempt: 0 }),
    'unknown/x1/0/0',
  );
});
