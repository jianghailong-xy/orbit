/**
 * The email a person gets when they are invited to a team (docs/team-design.md §9 phase 3): a pure function of what the
 * outbox worker reads at send time, in the session invitation's style (session-invite-email.template.ts).
 *
 * The link carries the invitation's token after a `#`, which a browser sends to no server, so no access log keeps it.
 * The token opens nothing alone: only an account with the invited address can accept it. Every interpolated value is
 * HTML-escaped in the HTML body; no remote images.
 */
import type { AccountRole } from '@prisma/client';
import { escapeHtml, hostOf, type RenderedEmail } from './welcome-email.template';

export interface AccountInviteEmailInput {
  /** The inviter's name, trimmed, else their email. */
  inviterName: string;
  teamName: string;
  role: AccountRole;
  /** The invited address: the one account that can accept. */
  email: string;
  expiresAt: Date;
  /** This deployment's PUBLIC_ORIGIN, without a trailing slash. */
  origin: string;
  token: string;
}

const AS: Readonly<Record<AccountRole, string>> = { OWNER: 'an owner', ADMIN: 'an admin', MEMBER: 'a member', VIEWER: 'a viewer' };

/** Where an invitation is accepted. */
export const accountInviteLink = (origin: string, token: string) => `${origin.replace(/\/+$/, '')}/team-invite#${token}`;

export function renderAccountInviteEmail(input: AccountInviteEmailInput): RenderedEmail {
  const host = hostOf(input.origin.replace(/\/+$/, ''));
  const link = accountInviteLink(input.origin, input.token);
  const subject = `${input.inviterName} invited you to ${input.teamName} on Orbit`;
  const title = `Join ${input.teamName}`;
  const body = `${input.inviterName} invited you to join the team ${input.teamName} on Orbit as ${AS[input.role]}.`;
  const until = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(input.expiresAt);
  const signIn = `Sign in as ${input.email} to accept. The invitation is open until ${until}.`;

  const text = [title, '', body, '', `Accept invitation: ${link}`, '', signIn, ''].join('\n');

  const e = escapeHtml;
  const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(subject)}</title></head>
<body style="margin:0;padding:0;background:#ffffff">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;${font};color:#1f2329">
<tr><td style="padding-bottom:24px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td valign="middle"><div style="width:16px;height:16px;border:3px solid #1f2329;border-radius:50%"></div></td><td valign="middle" style="padding-left:8px;font-size:20px;font-weight:600">Orbit</td></tr></table></td></tr>
<tr><td style="font-size:26px;font-weight:700;line-height:1.3;padding-bottom:16px">${e(title)}</td></tr>
<tr><td style="font-size:16px;line-height:1.6;padding-bottom:24px">${e(body)}</td></tr>
<tr><td style="padding-bottom:16px"><a href="${e(link)}" style="display:inline-block;background:#1f2329;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;padding:12px 24px;border-radius:6px">Accept invitation</a></td></tr>
<tr><td style="font-size:13px;line-height:1.6;color:#646a73">The button opens ${e(host)}.</td></tr>
<tr><td style="font-size:13px;line-height:1.6;color:#646a73;padding-top:4px">${e(signIn)}</td></tr>
</table>
</td></tr></table>
</body>
</html>
`;

  return { subject, html, text };
}
