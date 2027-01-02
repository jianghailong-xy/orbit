import type { Segment, UiLanguage } from '@orbit/shared';
import { serverTranslator } from '../common/server-locale';

/**
 * The welcome email a new account gets (docs/welcome-email-design.md §3.4): a pure function of what
 * the outbox worker reads at send time, answering the subject, an HTML body and a plain-text body.
 *
 * Never carries a password, a token or a one-time link: the only link is the deployment's own
 * origin. Every interpolated value is HTML-escaped in the HTML body. Inline styles, one
 * 560px column, no remote images (the mark is drawn with CSS borders).
 */

/** How the account signs in, which picks the sign-in line (§3.4 item 2). */
export type WelcomeSignIn =
  | { kind: 'GOOGLE_SIGNUP' }
  | { kind: 'EMAIL_SIGNUP' }
  | { kind: 'ADMIN_PASSWORD'; admin: string }
  | { kind: 'ADMIN_PASSWORDLESS'; admin: string };

export interface WelcomeEmailInput {
  /** The account's first name: Google's given name, or the part of the email before the @. */
  firstName: string;
  email: string;
  /** This deployment's PUBLIC_ORIGIN, without a trailing slash. */
  origin: string;
  signIn: WelcomeSignIn;
  /** Whether this deployment prepares a managed runner for the account (step 1's two variants). */
  managedRunner: boolean;
  /** Resolved UI locale for email copy and `<html lang>`. Defaults to `'en'`. */
  locale?: UiLanguage;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Render translated rich-text segments to HTML, escaping every text node and wrapping indexed tags. */
export function renderEmailSegmentsHtml(
  segments: readonly Segment[],
  wrapTag: (index: number, innerHtml: string) => string,
): string {
  return segments
    .map((segment) =>
      segment.type === 'text'
        ? escapeHtml(segment.text)
        : wrapTag(segment.index, renderEmailSegmentsHtml(segment.children, wrapTag)),
    )
    .join('');
}

/** The host a reader recognises the deployment by: the origin without its scheme. */
export function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin.replace(/^[a-z]+:\/\//i, '');
  }
}

/** The first name of an account: the first word of its name, else the part of its email before the @. */
export function firstNameOf(name: string | null | undefined, email: string): string {
  const first = (name ?? '').trim().split(/\s+/)[0];
  return first || email.split('@')[0];
}

function signInLine(signIn: WelcomeSignIn, locale: UiLanguage): string {
  const { t } = serverTranslator(locale);
  switch (signIn.kind) {
    case 'GOOGLE_SIGNUP':
      return t('server.emailWelcomeSignInGoogle');
    case 'EMAIL_SIGNUP':
      return t('server.emailWelcomeSignInEmail');
    case 'ADMIN_PASSWORD':
      return t('server.emailWelcomeSignInAdminPassword', { admin: signIn.admin });
    case 'ADMIN_PASSWORDLESS':
      return t('server.emailWelcomeSignInAdminPasswordless', { admin: signIn.admin });
  }
}

interface Step {
  title: string;
  body: string;
}

function steps(managedRunner: boolean, locale: UiLanguage): Step[] {
  const { t } = serverTranslator(locale);
  return [
    managedRunner
      ? {
          title: t('server.emailWelcomeStep1ManagedTitle'),
          body: t('server.emailWelcomeStep1ManagedBody'),
        }
      : {
          title: t('server.emailWelcomeStep1SelfTitle'),
          body: t('server.emailWelcomeStep1SelfBody'),
        },
    {
      title: t('server.emailWelcomeStep2Title'),
      body: t('server.emailWelcomeStep2Body'),
    },
    {
      title: t('server.emailWelcomeStep3Title'),
      body: t('server.emailWelcomeStep3Body'),
    },
  ];
}

export function renderWelcomeEmail(input: WelcomeEmailInput): RenderedEmail {
  const locale: UiLanguage = input.locale ?? 'en';
  const { t, segments } = serverTranslator(locale);
  const origin = input.origin.replace(/\/+$/, '');
  const host = hostOf(origin);
  const line = signInLine(input.signIn, locale);
  const subject = t('server.emailWelcomeSubject', { firstName: input.firstName });
  const heading = t('server.emailWelcomeHeading');
  const introParams = { firstName: input.firstName, email: input.email, host, signInLine: line };
  const introText = t('server.emailWelcomeIntro', introParams);
  const cta = t('server.emailWelcomeCta');
  const ctaText = t('server.emailWelcomeCtaText', { origin });
  const footer = t('server.emailWelcomeFooter', { email: input.email, host });
  const renderedSteps = steps(input.managedRunner, locale);

  const text = [
    heading,
    '',
    introText,
    '',
    ctaText,
    '',
    ...renderedSteps.flatMap((step, i) => [`${i + 1}. ${step.title}`, `   ${step.body}`]),
    '',
    '--',
    footer,
    '',
  ].join('\n');

  const e = escapeHtml;
  const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const introHtml = renderEmailSegmentsHtml(
    segments('server.emailWelcomeIntro', introParams),
    (index, inner) => {
      if (index === 0) return `<strong>${inner}</strong>`;
      if (index === 1) return `<a href="${e(origin)}" style="color:#1664ff;text-decoration:none">${inner}</a>`;
      return inner;
    },
  );
  const stepRows = renderedSteps
    .map(
      (step, i) => `<tr>
<td valign="top" style="width:28px;padding:${i === 0 ? 0 : 14}px 0 0 0"><div style="width:22px;height:22px;line-height:22px;border-radius:11px;background:#f1f3f5;color:#1f2329;font-size:12px;font-weight:600;text-align:center">${i + 1}</div></td>
<td valign="top" style="padding:${i === 0 ? 0 : 14}px 0 0 8px"><div style="font-size:15px;font-weight:600;color:#1f2329">${e(step.title)}</div><div style="font-size:14px;line-height:1.5;color:#646a73;margin-top:2px">${e(step.body)}</div></td>
</tr>`,
    )
    .join('\n');

  const html = `<!doctype html>
<html lang="${e(locale)}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(subject)}</title></head>
<body style="margin:0;padding:0;background:#ffffff">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;${font};color:#1f2329">
<tr><td style="padding-bottom:24px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td valign="middle"><div style="width:16px;height:16px;border:3px solid #1f2329;border-radius:50%"></div></td><td valign="middle" style="padding-left:8px;font-size:20px;font-weight:600">Orbit</td></tr></table></td></tr>
<tr><td style="font-size:26px;font-weight:700;line-height:1.3;padding-bottom:16px">${e(heading)}</td></tr>
<tr><td style="font-size:16px;line-height:1.6;padding-bottom:24px">${introHtml}</td></tr>
<tr><td style="padding-bottom:28px"><a href="${e(origin)}" style="display:inline-block;background:#1f2329;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;padding:12px 24px;border-radius:6px">${e(cta)}</a></td></tr>
<tr><td style="border:1px solid #e4e6e9;border-radius:8px;padding:20px 24px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${stepRows}
</table></td></tr>
<tr><td style="height:28px;border-bottom:1px solid #e4e6e9;font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td style="font-size:12px;line-height:1.6;color:#8f959e;padding-top:16px">${e(footer)}</td></tr>
</table>
</td></tr></table>
</body>
</html>
`;

  return { subject, html, text };
}
