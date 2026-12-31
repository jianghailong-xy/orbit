/**
 * The email that answers somebody who asked to join a team by its link (docs/team-onboarding-design.md §5): a pure
 * function, in the team invitation's style (account-invite-email.template.ts). Every interpolated value is HTML-escaped
 * in the HTML body; no remote images.
 */
import { escapeHtml, hostOf, type RenderedEmail } from './welcome-email.template';

export interface JoinAnswerEmailInput {
  teamName: string;
  slug: string;
  joined: boolean;
  /** The address of the account that asked. */
  email: string;
  /** This deployment's PUBLIC_ORIGIN. */
  origin: string;
}

export function renderJoinAnswerEmail(input: JoinAnswerEmailInput): RenderedEmail {
  const origin = input.origin.replace(/\/+$/, '');
  const link = `${origin}/a/${encodeURIComponent(input.slug)}/welcome`;
  const subject = input.joined ? `You are in ${input.teamName} on Orbit` : `${input.teamName} declined your request to join`;
  const title = input.joined ? `You are in ${input.teamName}` : 'Your request was declined';
  const body = input.joined
    ? `Your request to join the team ${input.teamName} on Orbit was accepted.`
    : `An owner or admin of ${input.teamName} declined your request to join the team on Orbit. Ask the person who sent you the link if you think this is a mistake.`;
  const account = `You asked as ${input.email}.`;

  const text = [title, '', body, '', ...(input.joined ? [`Open the team: ${link}`, ''] : []), account, ''].join('\n');

  const e = escapeHtml;
  const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const button = `<tr><td style="padding-bottom:16px"><a href="${e(link)}" style="display:inline-block;background:#1f2329;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;padding:12px 24px;border-radius:6px">Open the team</a></td></tr>
<tr><td style="font-size:13px;line-height:1.6;color:#646a73">The button opens ${e(hostOf(origin))}.</td></tr>
`;
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(subject)}</title></head>
<body style="margin:0;padding:0;background:#ffffff">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;${font};color:#1f2329">
<tr><td style="padding-bottom:24px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td valign="middle"><div style="width:16px;height:16px;border:3px solid #1f2329;border-radius:50%"></div></td><td valign="middle" style="padding-left:8px;font-size:20px;font-weight:600">Orbit</td></tr></table></td></tr>
<tr><td style="font-size:26px;font-weight:700;line-height:1.3;padding-bottom:16px">${e(title)}</td></tr>
<tr><td style="font-size:16px;line-height:1.6;padding-bottom:24px">${e(body)}</td></tr>
${input.joined ? button : ''}<tr><td style="font-size:13px;line-height:1.6;color:#646a73;padding-top:4px">${e(account)}</td></tr>
</table>
</td></tr></table>
</body>
</html>
`;

  return { subject, html, text };
}
