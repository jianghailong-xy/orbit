/**
 * The 3-day daily billing forecast email (`kind = 'WARN'`) and depletion stop email (`kind = 'STOP'`) sent to an
 * account's owners across all billed services (Sandboxes and Hosted Services; docs/account-balance-design.md §5).
 *
 * Recipients are strictly verified account OWNERs at send time, so showing the account's core-hours, available balance
 * and extra-usage spend cap respects §6.5. Every interpolated value is HTML-escaped in the HTML body; no remote images.
 */
import { formatUiDate, formatUiNumber, type UiLanguage } from '@orbit/shared';
import type { AccountPlan, BillingCurrency } from '@prisma/client';
import type { BillingDepletionReason } from '../accounts/billing-running';
import { serverTranslator } from '../common/server-locale';
import { escapeHtml, hostOf, renderEmailSegmentsHtml, type RenderedEmail } from './welcome-email.template';

export type EphemeralSandboxKind = 'MACOS' | 'WINDOWS' | 'ANDROID';

export interface BillingNoticeSnapshot {
  serviceNames: string[];
  linuxSandboxes: number;
  ephemeralCounts: Partial<Record<EphemeralSandboxKind, number>>;
}

export interface BillingNoticeEmailInput {
  kind: 'WARN' | 'STOP';
  accountKind: 'PERSONAL' | 'TEAM';
  /** Team display name when `accountKind === 'TEAM'`. */
  teamName?: string | null;
  /** Team URL slug when `accountKind === 'TEAM'`. */
  teamSlug?: string | null;
  recipientEmail: string;
  origin: string;
  locale?: UiLanguage;
  depletionReason: BillingDepletionReason;
  planEnded?: boolean;
  /** Positive remaining forecast milliseconds for `WARN`; null for `STOP`. */
  forecastMs?: number | bigint | null;
  plan: AccountPlan | null;
  seats: number | null;
  renews: boolean;
  period: { startsAt: Date; endsAt: Date; includedCoreHours: number } | null;
  usedCoreHours: number;
  money: {
    currency: BillingCurrency;
    available: number;
    coreHourPrice: number | null;
    extraCost: number;
    spendCap: number | null;
  } | null;
  snapshot: BillingNoticeSnapshot;
}

const EPHEMERAL_ORDER: readonly EphemeralSandboxKind[] = ['MACOS', 'WINDOWS', 'ANDROID'];

function formatBillingMoney(amount: number, currency: BillingCurrency, locale: UiLanguage): string {
  const text = formatUiNumber(Math.abs(amount), locale, {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return amount < 0 && /[1-9]/.test(text) ? `−${text}` : text;
}

function formatCoreHours(hours: number, locale: UiLanguage): string {
  return formatUiNumber(hours, locale, { maximumFractionDigits: 2 });
}

function formatUtcDay(date: Date, locale: UiLanguage): string {
  return formatUiDate(date, locale, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function formatForecastSpan(forecastMs: number | bigint, locale: UiLanguage): string {
  const { t } = serverTranslator(locale);
  const hours = Math.max(1, Math.round(Number(forecastMs) / 3_600_000));
  if (hours >= 48) {
    const days = Math.max(1, Math.round(hours / 24));
    return t('server.emailBillingSpanDays', { count: days });
  }
  return t('server.emailBillingSpanHours', { count: hours });
}

function formatEphemeralKinds(
  counts: Partial<Record<EphemeralSandboxKind, number>>,
  locale: UiLanguage,
): string | null {
  const { t } = serverTranslator(locale);
  const parts: string[] = [];
  for (const kind of EPHEMERAL_ORDER) {
    const count = counts[kind] ?? 0;
    if (count <= 0) continue;
    const key = kind === 'MACOS'
      ? 'server.emailBillingOsMacos'
      : kind === 'WINDOWS'
        ? 'server.emailBillingOsWindows'
        : 'server.emailBillingOsAndroid';
    parts.push(t(key, { count }));
  }
  if (parts.length === 0) return null;
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(parts);
}

export function billingSettingsLink(origin: string, accountKind: 'PERSONAL' | 'TEAM', teamSlug?: string | null): {
  path: string;
  link: string;
} {
  const base = origin.replace(/\/+$/, '');
  const path = accountKind === 'TEAM' && teamSlug
    ? `/a/${encodeURIComponent(teamSlug)}/settings/billing`
    : '/settings/billing';
  return { path, link: `${base}${path}` };
}

export function renderBillingNoticeEmail(input: BillingNoticeEmailInput): RenderedEmail {
  const locale: UiLanguage = input.locale ?? 'en';
  const { t, segments } = serverTranslator(locale);
  const origin = input.origin.replace(/\/+$/, '');
  const host = hostOf(origin);
  const isTeam = input.accountKind === 'TEAM';
  const team = (input.teamName ?? '').trim() || 'Team';
  const isWarn = input.kind === 'WARN';
  const span = isWarn ? formatForecastSpan(input.forecastMs ?? 3_600_000, locale) : '';
  const { path, link } = billingSettingsLink(origin, input.accountKind, input.teamSlug);

  const subject = isWarn
    ? (isTeam ? t('server.emailBillingWarnSubjectTeam', { team, span }) : t('server.emailBillingWarnSubjectPersonal', { span }))
    : (isTeam ? t('server.emailBillingStopSubjectTeam', { team }) : t('server.emailBillingStopSubjectPersonal'));

  const badge = isWarn
    ? t('server.emailBillingWarnBadge', { span })
    : t('server.emailBillingStopBadge');

  const heading = isWarn
    ? (isTeam ? t('server.emailBillingWarnHeadingTeam', { team, span }) : t('server.emailBillingWarnHeadingPersonal', { span }))
    : (isTeam ? t('server.emailBillingStopHeadingTeam', { team }) : t('server.emailBillingStopHeadingPersonal'));

  const reasonLine = isWarn
    ? (input.depletionReason === 'BALANCE_EMPTY'
      ? t('server.emailBillingWarnReasonBalanceEmpty')
      : input.depletionReason === 'SPEND_CAP'
        ? t('server.emailBillingWarnReasonSpendCap')
        : t('server.emailBillingWarnReasonCoreHours'))
    : (input.depletionReason === 'PLAN_NOT_STARTED'
      ? t(input.planEnded ? 'server.emailBillingStopReasonPlanEnded' : 'server.emailBillingStopReasonPlanNotStarted')
      : input.depletionReason === 'BALANCE_EMPTY'
        ? t('server.emailBillingStopReasonBalanceEmpty')
        : input.depletionReason === 'SPEND_CAP'
          ? t('server.emailBillingStopReasonSpendCap')
          : t('server.emailBillingStopReasonCoreHours'));

  const introText = isWarn
    ? (isTeam
      ? t('server.emailBillingWarnIntroTeam', { team, span, reasonLine })
      : t('server.emailBillingWarnIntroPersonal', { span, reasonLine }))
    : (isTeam
      ? t('server.emailBillingStopIntroTeam', { team, reasonLine })
      : t('server.emailBillingStopIntroPersonal', { reasonLine }));

  const introHtml = isWarn
    ? (isTeam
      ? renderEmailSegmentsHtml(
        segments('server.emailBillingWarnIntroTeam', { team, span, reasonLine }),
        (_idx, inner) => `<strong>${inner}</strong>`,
      )
      : renderEmailSegmentsHtml(
        segments('server.emailBillingWarnIntroPersonal', { span, reasonLine }),
        (_idx, inner) => `<strong>${inner}</strong>`,
      ))
    : (isTeam
      ? renderEmailSegmentsHtml(
        segments('server.emailBillingStopIntroTeam', { team, reasonLine }),
        (_idx, inner) => `<strong>${inner}</strong>`,
      )
      : escapeHtml(introText));

  // Plan & Balance section
  const periodTitle = input.period
    ? t('server.emailBillingCardPeriodTitle', {
      from: formatUtcDay(input.period.startsAt, locale),
      to: formatUtcDay(input.period.endsAt, locale),
    })
    : t('server.emailBillingCardPeriodNoDatesTitle');

  const planLabel = input.plan === 'TEAM'
    ? t('server.emailBillingPlanTeam', { seats: input.seats ?? 1 })
    : input.plan === 'PRO'
      ? t('server.emailBillingPlanPro')
      : input.plan === 'FREE'
        ? t('server.emailBillingPlanFree')
        : t('server.emailBillingPlanNone');

  const kvRows: Array<{ label: string; value: string }> = [];
  if (input.period) {
    kvRows.push({
      label: t('server.emailBillingLabelUsage'),
      value: t('server.emailBillingValueUsage', {
        plan: planLabel,
        used: formatCoreHours(input.usedCoreHours, locale),
        included: formatCoreHours(input.period.includedCoreHours, locale),
      }),
    });
  } else {
    kvRows.push({ label: t('server.emailBillingLabelUsage'), value: planLabel });
  }

  if (input.money) {
    const { currency, available, coreHourPrice, extraCost, spendCap } = input.money;
    const formattedAvailable = formatBillingMoney(available, currency, locale);
    const extraHours = input.depletionReason !== 'SPEND_CAP' && coreHourPrice && coreHourPrice > 0
      ? Math.floor(Math.max(0, available) / coreHourPrice + 1e-6)
      : 0;
    kvRows.push({
      label: t('server.emailBillingLabelBalance'),
      value: extraHours > 0
        ? t('server.emailBillingValueBalanceWithHours', {
          amount: formattedAvailable,
          hours: formatCoreHours(extraHours, locale),
        })
        : formattedAvailable,
    });
    if (coreHourPrice !== null) {
      kvRows.push({
        label: t('server.emailBillingLabelCap'),
        value: spendCap === null
          ? t('server.emailBillingValueCapNone')
          : t('server.emailBillingValueCapAmount', {
            used: formatBillingMoney(extraCost, currency, locale),
            cap: formatBillingMoney(spendCap, currency, locale),
          }),
      });
    }
  }

  // Affected / Stopped Services section
  const servicesSecTitle = isWarn
    ? t('server.emailBillingCardServicesWarnTitle')
    : t('server.emailBillingCardServicesStopTitle');

  const serviceRows: Array<{ title: string; right: string; rightPill?: boolean; desc: string }> = [];
  const serviceNames = input.snapshot.serviceNames ?? [];
  if (serviceNames.length > 0) {
    const formattedNames = new Intl.ListFormat(locale, { type: 'conjunction' }).format(serviceNames);
    serviceRows.push({
      title: t('server.emailBillingServicesLabel'),
      right: isWarn
        ? t('server.emailBillingServicesRunningCount', { count: serviceNames.length })
        : t('server.emailBillingServicesKeptBadge'),
      rightPill: !isWarn,
      desc: isWarn
        ? t('server.emailBillingServicesWarnDesc', { names: formattedNames })
        : t('server.emailBillingServicesStopDesc', { names: formattedNames }),
    });
  }

  const linuxCount = input.snapshot.linuxSandboxes ?? 0;
  if (linuxCount > 0) {
    serviceRows.push({
      title: isWarn
        ? t('server.emailBillingLinuxLabel')
        : t('server.emailBillingLinuxCountLabel', { count: String(linuxCount) }),
      right: isWarn
        ? t('server.emailBillingLinuxRunningCount', { count: linuxCount })
        : t('server.emailBillingLinuxKeptBadge'),
      rightPill: !isWarn,
      desc: isWarn
        ? t('server.emailBillingLinuxWarnDesc')
        : t('server.emailBillingLinuxStopDesc'),
    });
  }

  const ephemeralKinds = formatEphemeralKinds(input.snapshot.ephemeralCounts ?? {}, locale);
  const ephemeralCallout = ephemeralKinds
    ? {
      head: isWarn
        ? t('server.emailBillingEphemeralWarnHead', { kinds: ephemeralKinds })
        : t('server.emailBillingEphemeralStopHead', { kinds: ephemeralKinds }),
      body: isWarn
        ? t('server.emailBillingEphemeralWarnBody')
        : t('server.emailBillingEphemeralStopBody'),
    }
    : null;

  const noActiveLine = serviceRows.length === 0 && !ephemeralCallout && isWarn
    ? t('server.emailBillingNoActiveServicesDesc')
    : null;

  // Remedy & Hours-back
  const remedyBase = input.depletionReason === 'PLAN_NOT_STARTED'
    ? t(input.planEnded ? 'server.emailBillingRemedyPlanEnded' : 'server.emailBillingRemedyPlanNotStarted')
    : input.depletionReason === 'SPEND_CAP'
      ? t('server.emailBillingRemedySpendCap')
      : input.depletionReason === 'BALANCE_EMPTY'
        ? t('server.emailBillingRemedyBalance')
        : t('server.emailBillingRemedyCoreHours');
  const hoursBack = input.renews && input.period && input.depletionReason !== 'PLAN_NOT_STARTED'
    ? t('server.emailBillingHoursBack', { date: formatUtcDay(input.period.endsAt, locale) })
    : null;
  const remedyLine = [remedyBase, hoursBack].filter(Boolean).join(' ');

  const cta = t('server.emailBillingCta');
  const ctaText = t('server.emailBillingCtaText', { link });
  const footer = isWarn
    ? (isTeam
      ? t('server.emailBillingWarnFooterTeam', { email: input.recipientEmail, team, host })
      : t('server.emailBillingWarnFooterPersonal', { email: input.recipientEmail, host }))
    : (isTeam
      ? t('server.emailBillingStopFooterTeam', { email: input.recipientEmail, team, host })
      : t('server.emailBillingStopFooterPersonal', { email: input.recipientEmail, host }));

  // Plain-text rendering
  const textServices: string[] = [];
  for (const row of serviceRows) {
    textServices.push(`- ${row.title} (${row.right}): ${row.desc}`);
  }
  if (ephemeralCallout) {
    textServices.push(`- [${ephemeralCallout.head}] ${ephemeralCallout.body}`);
  }
  if (noActiveLine) {
    textServices.push(`- ${noActiveLine}`);
  }

  const text = [
    heading,
    '',
    introText,
    '',
    periodTitle,
    ...kvRows.map((row) => `- ${row.label}: ${row.value}`),
    ...(textServices.length > 0 ? ['', servicesSecTitle, ...textServices] : []),
    '',
    remedyLine,
    '',
    ctaText,
    '',
    '--',
    footer,
    '',
  ].join('\n');

  // HTML rendering
  const e = escapeHtml;
  const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const badgeStyle = isWarn
    ? 'background:#fff3e0;color:#b25e09'
    : 'background:#fde8e8;color:#c62828';

  const kvHtml = kvRows
    .map(
      (row) => `<tr>
<td valign="top" style="padding:4px 12px 4px 0;font-size:14px;color:#646a73">${e(row.label)}</td>
<td valign="top" align="right" style="padding:4px 0;font-size:14px;font-weight:600;color:#1f2329">${e(row.value)}</td>
</tr>`,
    )
    .join('\n');

  const svcHtmlParts: string[] = serviceRows.map((row, idx) => {
    const rightHtml = row.rightPill
      ? `<span style="display:inline-block;padding:1px 8px;border-radius:999px;background:#f0f1f4;color:#646a73;font-size:12px;font-weight:600">${e(row.right)}</span>`
      : `<span style="font-size:13.5px;font-weight:600;color:#1f2329">${e(row.right)}</span>`;
    return `<div style="${idx > 0 ? 'border-top:1px dashed #eceef1;' : ''}padding:${idx === 0 ? '2px' : '10px'} 0 8px 0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="middle" style="font-size:14px;font-weight:600;color:#1f2329">${e(row.title)}</td>
<td valign="middle" align="right">${rightHtml}</td>
</tr></table>
<div style="font-size:13.5px;line-height:1.55;color:#646a73;margin-top:3px">${e(row.desc)}</div>
</div>`;
  });

  if (ephemeralCallout) {
    const boxStyle = isWarn
      ? 'background:#fff8eb;border:1px solid #f7d59c;color:#7c4200'
      : 'background:#fef2f2;border:1px solid #fecaca;color:#991b1b';
    svcHtmlParts.push(
      `<div style="margin-top:${serviceRows.length > 0 ? '8px' : '2px'};padding:11px 14px;border-radius:6px;${boxStyle};font-size:13.5px;line-height:1.55">`
      + `<div style="font-weight:700;margin-bottom:2px">${e(ephemeralCallout.head)}</div>`
      + `<div>${e(ephemeralCallout.body)}</div>`
      + '</div>',
    );
  }
  if (noActiveLine) {
    svcHtmlParts.push(`<div style="font-size:13.5px;line-height:1.55;color:#646a73">${e(noActiveLine)}</div>`);
  }

  const servicesCardSection = svcHtmlParts.length > 0
    ? `<tr><td style="border-top:1px solid #e4e6e9;padding:16px 20px">
<div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#646a73;margin-bottom:8px">${e(servicesSecTitle)}</div>
${svcHtmlParts.join('\n')}
</td></tr>`
    : '';

  const orOpenHtml = renderEmailSegmentsHtml(
    segments('server.emailBillingOrOpen', { displayLink: host + path }),
    (index, inner) => (index === 0 ? `<a href="${e(link)}" style="color:#1664ff;text-decoration:none">${inner}</a>` : inner),
  );

  const html = `<!doctype html>
<html lang="${e(locale)}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(subject)}</title></head>
<body style="margin:0;padding:0;background:#ffffff">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;${font};color:#1f2329">
<tr><td style="padding-bottom:22px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="middle"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td valign="middle"><div style="width:16px;height:16px;border:3px solid #1f2329;border-radius:50%"></div></td><td valign="middle" style="padding-left:8px;font-size:20px;font-weight:600;color:#1f2329">Orbit</td></tr></table></td>
<td valign="middle" align="right"><span style="display:inline-block;padding:3px 10px;border-radius:999px;font-size:12.5px;font-weight:600;${badgeStyle}">${e(badge)}</span></td>
</tr></table></td></tr>
<tr><td style="font-size:24px;font-weight:700;line-height:1.32;padding-bottom:14px">${e(heading)}</td></tr>
<tr><td style="font-size:15px;line-height:1.65;padding-bottom:18px">${introHtml}</td></tr>
<tr><td style="padding-bottom:22px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #e4e6e9;border-radius:8px;border-collapse:separate">
<tr><td style="padding:16px 20px">
<div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#646a73;margin-bottom:8px">${e(periodTitle)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${kvHtml}
</table>
</td></tr>
${servicesCardSection}
</table></td></tr>
<tr><td style="padding-bottom:14px"><a href="${e(link)}" style="display:inline-block;background:#1f2329;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;padding:11px 22px;border-radius:6px">${e(cta)}</a></td></tr>
<tr><td style="font-size:13.5px;line-height:1.6;color:#646a73;padding-bottom:6px">${e(remedyLine)}</td></tr>
<tr><td style="font-size:13px;line-height:1.6;color:#646a73">${orOpenHtml}</td></tr>
<tr><td style="height:22px;border-bottom:1px solid #e4e6e9;font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td style="font-size:12px;line-height:1.6;color:#8f959e;padding-top:14px">${e(footer)}</td></tr>
</table>
</td></tr></table>
</body>
</html>
`;

  return { subject, html, text };
}
