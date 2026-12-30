import { useState, type ReactNode } from 'react';
import { LeftOutlined, RightOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { Navigate } from 'react-router-dom';
import { PersonMark } from '../../components/accounts/AccountMark';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../../components/settings';
import { Button } from '../../components/ui/Button';
import { Spinner } from '../../components/ui/Spinner';
import { useTeam, type Account } from '../../lib/accounts';
import { formatBinarySize } from '../../lib/drive';
import { useLocale } from '../../lib/locale';
import { costText } from '../../lib/routingReport';
import { coreHoursNumber, monthLabel, shiftMonth } from '../../lib/sandboxRows';
import { fmtTokens } from '../../lib/slashCommands';
import { isMe, teamUsageQuery, type TeamUsage, type TeamUse } from '../../lib/teamAccount';

/**
 * Settings → the team → Usage (docs/team-design.md §8.1, docs/mocks/team-accounts 13): what the team shares and how much
 * of it is used, and each member's use in a month. For its owners: the server refuses anybody else, so nobody else asks.
 * The plan, seats, spend cap and extra usage are Billing's and are not repeated here.
 */
export function TeamUsagePage() {
  const { t } = useLocale();
  const team = useTeam();
  if (!team) return <Navigate to="/settings/general" replace />;
  if (team.role === 'OWNER') return <Usage team={team} />;
  return (
    <>
      <SettingsHeader title={t('settings.pageTeamUsage')} />
      <div className="following-empty">{t('settings.teamUsageOwnersOnly', { team: team.name })}</div>
    </>
  );
}

function Usage({ team }: { team: Account }) {
  const { t, resolved: locale } = useLocale();
  // The server's months are UTC's.
  const thisMonth = new Date().toISOString().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const usage = useQuery(teamUsageQuery(team.id, month));
  const current = month >= thisMonth;
  const monthText = current ? t('settings.sandboxesMonthSoFar', { month: monthLabel(month, locale) }) : monthLabel(month, locale);
  return (
    <>
      <div className="team-usage-header">
        <SettingsHeader
          title={t('settings.pageTeamUsage')}
          description={t('settings.teamUsageDescription', { team: team.name })}
          action={
            <div className="team-usage-month">
              <button type="button" className="sandbox-hero-nav-btn" aria-label={t('settings.sandboxesPrevMonth')} onClick={() => setMonth(shiftMonth(month, -1))}>
                <LeftOutlined />
              </button>
              <span aria-live="polite">{monthText}</span>
              <button type="button" className="sandbox-hero-nav-btn" aria-label={t('settings.sandboxesNextMonth')} disabled={current} onClick={() => setMonth(shiftMonth(month, 1))}>
                <RightOutlined />
              </button>
            </div>
          }
        />
      </div>
      {usage.data ? (
        <>
          <Shared
            usage={usage.data}
            monthText={usage.data.billing?.period
              ? t('settings.billingUsageMonth', { month: monthText })
              : current || usage.data.billing ? monthText : t('settings.teamUsageAgainstToday', { month: monthText })}
          />
          <ByMember usage={usage.data} />
          <p className="team-note">{t('settings.teamUsageNote')}</p>
        </>
      ) : usage.isError ? (
        <SettingsCard>
          <SettingsRow
            title={t('settings.teamUsageLoadFailed')}
            description={usage.error.message}
            control={<Button onClick={() => void usage.refetch()}>{t('common.retry')}</Button>}
          />
        </SettingsCard>
      ) : <Spinner aria-busy="true" />}
    </>
  );
}

function Shared({ usage: { allowances, totals, billing }, monthText }: { usage: TeamUsage; monthText: string }) {
  const { t, resolved: locale } = useLocale();
  const hours = (value: number) => coreHoursNumber(value, locale);
  return (
    <SettingsSection title={t('settings.teamUsageShared')}>
      <SettingsCard>
        {/* A month's hours are no part of a billing period's, which Billing shows. */}
        <Meter title={t('settings.teamUsageCoreHours')} when={monthText} used={totals.sandboxCoreHours} total={billing ? null : allowances.sandboxCoreHours} text={hours} />
        <Meter title={t('settings.teamUsageRunningSandboxes')} when={t('settings.teamUsageNow')} used={totals.runningSandboxes} total={allowances.runningSandboxes} text={String} />
        <Meter title={t('settings.teamUsageCloudMachines')} when={t('settings.teamUsageNow')} used={totals.cloudMachines} total={allowances.cloudMachines} text={String} />
        <Meter
          title={t('settings.teamUsageDrive')}
          when={t(allowances.driveBytes === null ? 'settings.teamUsageStoredNoLimit' : 'settings.teamUsageStoredNow')}
          used={totals.driveUsedBytes}
          total={allowances.driveBytes}
          text={formatBinarySize}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

/** One shared allowance: what is used of it, and a bar, which is left out where there is no limit. */
function Meter({ title, when, used, total, text }: { title: string; when: string; used: number; total: number | null; text: (value: number) => string }) {
  const { t } = useLocale();
  return (
    <div className="settings-row machine-meter">
      <div className="machine-meter-line">
        <div className="settings-row-text">
          <div className="settings-row-title">{title}</div>
          <div className="settings-row-description">{when}</div>
        </div>
        <span className="machine-meter-value">{total === null ? text(used) : t('settings.teamUsageOf', { used: text(used), total: text(total) })}</span>
      </div>
      {total !== null && (
        <div className={`machine-meter-bar rd-disk-bar${used > total ? ' warn' : ''}`} aria-hidden>
          <span style={{ width: `${total > 0 ? Math.min(100, (used / total) * 100) : used > 0 ? 100 : 0}%` }} />
        </div>
      )}
    </div>
  );
}

const tokensOf = ({ llm }: TeamUse) => llm.inputTokens + llm.outputTokens + llm.cacheCreationInputTokens + llm.cacheReadInputTokens;
const usedAnything = (use: TeamUse) => use.sandboxCoreHours > 0 || use.driveWrittenBytes > 0 || use.llm.costUsd > 0 || tokensOf(use) > 0;

function ByMember({ usage: { month, members, totals, unattributed } }: { usage: TeamUsage }) {
  const { t, resolved: locale } = useLocale();
  if (!usedAnything(totals)) {
    return (
      <SettingsSection title={t('settings.teamUsageByMember')}>
        <SettingsCard><SettingsRow title={t('settings.teamUsageNothing', { month: monthLabel(month, locale) })} /></SettingsCard>
      </SettingsSection>
    );
  }
  const row = (key: string, who: ReactNode, use: TeamUse, cap: number | null = null) => (
    <tr key={key}>
      <th scope="row">{who}</th>
      <td data-label={t('settings.teamUsageMemberCoreHours')}>
        <span>{coreHoursNumber(use.sandboxCoreHours, locale)}</span>
        {cap !== null && <small>{t('settings.teamUsageMemberLimit', { limit: coreHoursNumber(cap, locale) })}</small>}
      </td>
      <td data-label={t('settings.teamUsageMemberDrive')}><span>{formatBinarySize(use.driveWrittenBytes)}</span></td>
      <td data-label={t('settings.teamUsageMemberAiCost')}>
        <span>{costText(use.llm.costUsd)}</span>
        <small>{t('settings.teamUsageTokens', { tokens: fmtTokens(tokensOf(use)) })}</small>
      </td>
    </tr>
  );
  return (
    <SettingsSection title={t('settings.teamUsageByMember')}>
      <SettingsCard>
        <table className="team-usage-table">
          <thead>
            <tr>
              <th scope="col">{t('settings.teamUsageMember')}</th>
              <th scope="col">{t('settings.teamUsageMemberCoreHours')}</th>
              <th scope="col">{t('settings.teamUsageMemberDrive')}</th>
              <th scope="col">{t('settings.teamUsageMemberAiCost')}</th>
            </tr>
          </thead>
          <tbody>
            {members.map((member) => {
              const name = member.name || member.email || member.userId;
              return row(member.userId, (
                <span className="team-person">
                  <PersonMark name={name} size={24} />
                  <span className="team-usage-who">
                    {name}
                    <small>{member.role === null ? t('settings.teamUsageLeft') : isMe(member.userId) ? t('settings.teamUsageYou') : member.email}</small>
                  </span>
                </span>
              ), member, member.sandboxCoreHoursCap);
            })}
            {usedAnything(unattributed) && row('unattributed', t('settings.teamUsageNoMember'), unattributed)}
          </tbody>
          <tfoot>{row('total', t('settings.teamUsageWholeTeam'), totals)}</tfoot>
        </table>
      </SettingsCard>
    </SettingsSection>
  );
}
