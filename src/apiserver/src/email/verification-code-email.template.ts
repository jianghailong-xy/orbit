import type { UiLanguage } from '@orbit/shared';
import { serverTranslator } from '../common/server-locale';
import { escapeHtml, hostOf, renderEmailSegmentsHtml, type RenderedEmail } from './welcome-email.template';

export type VerificationEmailPurpose = 'SIGNUP' | 'PASSWORD_RESET';

export interface VerificationCodeEmailInput {
  purpose: VerificationEmailPurpose;
  code: string;
  email: string;
  origin: string;
  locale?: UiLanguage;
}

/**
 * Renders the 6-digit email verification code message for self-service sign-up or password reset,
 * returning subject, inline-styled HTML and plain-text bodies in the visitor's UI language.
 */
export function renderVerificationCodeEmail(input: VerificationCodeEmailInput): RenderedEmail {
  const locale: UiLanguage = input.locale ?? 'en';
  const { t, segments } = serverTranslator(locale);
  const origin = input.origin.replace(/\/+$/, '');
  const host = hostOf(origin);
  const isSignup = input.purpose === 'SIGNUP';

  const subject = isSignup
    ? t('server.emailVerifySignupSubject', { code: input.code })
    : t('server.emailPasswordResetSubject', { code: input.code });
  const heading = isSignup
    ? t('server.emailVerifySignupHeading')
    : t('server.emailPasswordResetHeading');
  const introKey = isSignup ? 'server.emailVerifySignupIntro' : 'server.emailPasswordResetIntro';
  const introParams = { host, email: input.email };
  const introText = t(introKey, introParams);
  const expiry = isSignup
    ? t('server.emailVerifySignupExpiry')
    : t('server.emailPasswordResetExpiry');

  const text = [
    heading,
    '',
    introText,
    '',
    `  ${input.code}`,
    '',
    expiry,
    '',
  ].join('\n');

  const e = escapeHtml;
  const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const mono = "font-family:ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,monospace";
  const introHtml = renderEmailSegmentsHtml(
    segments(introKey, introParams),
    (index, inner) => {
      if (index === 0) return `<a href="${e(origin)}" style="color:#1664ff;text-decoration:none">${inner}</a>`;
      if (index === 1) return `<strong>${inner}</strong>`;
      return inner;
    },
  );

  const html = `<!doctype html>
<html lang="${e(locale)}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(subject)}</title></head>
<body style="margin:0;padding:0;background:#ffffff">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;${font};color:#1f2329">
<tr><td style="padding-bottom:24px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td valign="middle"><div style="width:16px;height:16px;border:3px solid #1f2329;border-radius:50%"></div></td><td valign="middle" style="padding-left:8px;font-size:20px;font-weight:600">Orbit</td></tr></table></td></tr>
<tr><td style="font-size:26px;font-weight:700;line-height:1.3;padding-bottom:16px">${e(heading)}</td></tr>
<tr><td style="font-size:16px;line-height:1.6;padding-bottom:20px">${introHtml}</td></tr>
<tr><td style="padding-bottom:24px"><div style="display:inline-block;background:#f5f6f7;border:1px solid #e4e6e9;border-radius:8px;padding:14px 24px;${mono};font-size:30px;font-weight:700;letter-spacing:6px;color:#1f2329">${e(input.code)}</div></td></tr>
<tr><td style="font-size:14px;line-height:1.6;color:#646a73">${e(expiry)}</td></tr>
</table>
</td></tr></table>
</body>
</html>
`;

  return { subject, html, text };
}
