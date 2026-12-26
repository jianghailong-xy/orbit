import { useEffect, useRef } from 'react';
import type { createTranslator, WorkspaceLandingMode, WorkspaceLandingView } from '@orbit/shared';
import { useLocale } from '../../lib/locale';
import { Segmented } from '../ui/Segmented';
import { SettingsCard, SettingsRow, SettingsSection } from './SettingsBlocks';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * The workspace's landing setting (docs/mocks/protected-branch-landing, option A, owner 2026-11-23): a
 * "Landing" section with both choices side by side in one row (docs/mocks/workspace-settings-redesign), the
 * chosen one's words under it.
 * `landing` is the `landing` block of `GET /workspaces/:id`.
 */
const landingWords = (t: TranslateFn) => ({
  SECTION: t('projects.landingWorkspaceSection'),
  LEAD: t('projects.landingWorkspaceLead'),
  PULL_REQUEST: t('projects.landingWorkspacePullRequest'),
  PULL_REQUEST_BODY: t('projects.landingWorkspacePullRequestBody'),
  PUSH_AS_ME: t('projects.landingSettingsTransportPushAsMe'),
  PUSH_AS_ME_BODY: t('projects.landingWorkspacePushAsMeBody'),
  DEFAULT: t('projects.landingWorkspaceDefault'),
  NOT_CONNECTED: t('projects.landingWorkspaceNotConnected'),
  CONNECT: t('projects.landingWorkspaceConnect'),
  NOT_GITHUB: t('projects.landingWorkspaceNotGithub'),
  REFUSED: t('projects.landingWorkspaceRefused'),
  CONNECT_AGAIN: t('projects.landingWorkspaceConnectAgain'),
  REVIEW: t('projects.landingPrReview'),
});

const refusalText = (branch: string, repo: string | null, message: string, t: TranslateFn): string =>
  repo
    ? t('projects.landingWorkspaceRefusalOnRepo', { branch, repo, message })
    : t('projects.landingWorkspaceRefusal', { branch, message });

export function WorkspaceLandingSetting({
  landing,
  repo,
  saving,
  onChoose,
  connectHref = '/settings/integrations/github',
}: {
  landing: WorkspaceLandingView;
  /** `owner/repo`, for the refusal notice. */
  repo: string | null;
  saving?: boolean;
  onChoose: (mode: WorkspaceLandingMode) => void;
  connectHref?: string;
}) {
  const { t } = useLocale();
  const words = landingWords(t);
  // A link to #landing opens the page here.
  const section = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (window.location.hash === '#landing') section.current?.scrollIntoView?.({ block: 'start' });
  }, []);
  if (landing.mode === null) {
    return (
      <SettingsSection title={words.SECTION} className="workspace-section-landing">
        <SettingsCard>
          <p className="landing-setting-lead" data-landing-state="not-github">{words.NOT_GITHUB}</p>
        </SettingsCard>
      </SettingsSection>
    );
  }
  const pushDisabled = !landing.pushAsMe.available;
  const refusal = landing.mode === 'PUSH_AS_ME' ? landing.lastRefusal : null;
  return (
    <SettingsSection title={words.SECTION} className="workspace-section-landing">
      <SettingsCard>
        <div ref={section} id="landing" />
        <SettingsRow
          title={words.LEAD.replace(/[.。]$/u, '')}
          description={
            <>
              {landing.mode === 'PUSH_AS_ME' ? words.PUSH_AS_ME_BODY : words.PULL_REQUEST_BODY}
              {landing.pushAsMe.reason === 'GITHUB_NOT_CONNECTED' ? (
                <span className="landing-setting-connect">
                  {words.NOT_CONNECTED} <a href={connectHref}>{words.CONNECT}</a>
                </span>
              ) : null}
            </>
          }
          control={
            <Segmented
              aria-label={words.SECTION}
              className="landing-setting-modes"
              value={landing.mode}
              disabled={saving}
              onValueChange={onChoose}
              options={[
                {
                  value: 'PUSH_AS_ME',
                  disabled: pushDisabled,
                  label: (
                    <>
                      {words.PUSH_AS_ME} <span className="landing-setting-default">{words.DEFAULT}</span>
                    </>
                  ),
                },
                { value: 'PULL_REQUEST', label: words.PULL_REQUEST },
              ]}
            />
          }
        />
        {landing.permissionsPending ? (
          <p className="landing-setting-notice" role="status" data-landing-state="permissions-pending">
            {t('projects.landingWorkspacePermissions', { account: landing.permissionsPending.account })}{' '}
            <a href={landing.permissionsPending.reviewUrl} target="_blank" rel="noreferrer">{words.REVIEW}</a>
          </p>
        ) : null}
        {refusal ? (
          <p className="landing-setting-notice" role="status" data-landing-state="refused">
            <strong>{words.REFUSED}</strong> {refusalText(refusal.branch, repo, refusal.message, t)}{' '}
            <a href={connectHref}>{words.CONNECT_AGAIN}</a>
          </p>
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}
