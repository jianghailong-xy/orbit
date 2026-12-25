import { useQuery } from '@tanstack/react-query';
import { HELP_CATEGORIES, type HelpCategorySlug, type HelpFeedbackSummary } from '@orbit/shared';
import { Link } from 'react-router-dom';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../components/settings';
import { Spinner } from '../components/ui/Spinner';
import { TableFrame } from '../components/ui/Table';
import { helpFeedbackSummaryQuery } from '../lib/help/helpFeedback';
import { helpArticlePath } from '../lib/help/helpQueries';
import { englishTranslator, useLocale, type Translator } from '../lib/locale';

const HELP_CATEGORY_KEY: Record<
  HelpCategorySlug,
  | 'server.helpCategoryGetStarted'
  | 'server.helpCategoryWorkspacesAndSessions'
  | 'server.helpCategoryProjectsAndTasks'
  | 'server.helpCategoryWiki'
  | 'server.helpCategoryMachinesAndEngines'
  | 'server.helpCategoryModelsKeysAndAccounts'
  | 'server.helpCategoryPhoneAndDesktopApps'
  | 'server.helpCategoryIntegrationsAndApi'
  | 'server.helpCategoryAdminAndSelfHosting'
> = {
  'get-started': 'server.helpCategoryGetStarted',
  'workspaces-and-sessions': 'server.helpCategoryWorkspacesAndSessions',
  'projects-and-tasks': 'server.helpCategoryProjectsAndTasks',
  wiki: 'server.helpCategoryWiki',
  'machines-and-engines': 'server.helpCategoryMachinesAndEngines',
  'models-keys-and-accounts': 'server.helpCategoryModelsKeysAndAccounts',
  'phone-and-desktop-apps': 'server.helpCategoryPhoneAndDesktopApps',
  'integrations-and-api': 'server.helpCategoryIntegrationsAndApi',
  'admin-and-self-hosting': 'server.helpCategoryAdminAndSelfHosting',
};

/** "12 Yes · 3 No". */
export const yesNoText = (
  { yes, no }: { yes: number; no: number },
  t: Translator['t'] = englishTranslator.t,
): string => t('admin.helpFeedbackYesNo', { yes: String(yes), no: String(no) });

/**
 * Admin → Help feedback (docs/mocks/help-center board 03, decision 3): the help center's Yes / No, counted. Every
 * article someone answered Did this help? on, most No first, and Did this answer it? over every Ask answer as two
 * totals. Counts only: no one's words, and nothing of what anyone asked.
 */
export function AdminHelpFeedbackPage() {
  const { t } = useLocale();
  const summary = useQuery(helpFeedbackSummaryQuery());
  return (
    <div className="settings-page">
      <SettingsHeader
        title={t('admin.navHelpFeedback')}
        description={t('admin.helpFeedbackDesc')}
      />
      {summary.isPending ? (
        <Spinner />
      ) : summary.isError ? (
        <p className="admin-signin-error" role="alert">
          {t('admin.helpFeedbackLoadError', { error: summary.error.message })}
        </p>
      ) : (
        <Feedback summary={summary.data} />
      )}
    </div>
  );
}

function Feedback({ summary }: { summary: HelpFeedbackSummary }) {
  const { t } = useLocale();
  const categoryTitle = (slug: HelpCategorySlug | null) => {
    if (!slug) return '';
    const key = HELP_CATEGORY_KEY[slug];
    if (key) return t(key);
    return HELP_CATEGORIES.find((c) => c.slug === slug)?.title ?? '';
  };
  return (
    <>
      <SettingsSection title={t('admin.helpFeedbackAskAnswers')}>
        <SettingsCard>
          <SettingsRow title={t('admin.helpFeedbackDidThisAnswer')} description={yesNoText(summary.answers, t)} />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={t('admin.helpFeedbackArticles')} description={t('admin.helpFeedbackMostNoFirst')}>
        <TableFrame>
          <table className="orbit-table" aria-label={t('admin.helpFeedbackArticles')}>
            <thead>
              <tr>
                <th scope="col">{t('admin.helpFeedbackColArticle')}</th>
                <th scope="col">{t('admin.helpFeedbackColTopic')}</th>
                <th scope="col">{t('admin.helpFeedbackColYes')}</th>
                <th scope="col">{t('admin.helpFeedbackColNo')}</th>
              </tr>
            </thead>
            <tbody>
              {summary.articles.length === 0 ? (
                <tr className="orbit-table-empty">
                  <td colSpan={4}>
                    <div>{t('admin.helpFeedbackEmpty')}</div>
                  </td>
                </tr>
              ) : (
                summary.articles.map((a) => (
                  <tr key={a.slug} data-slug={a.slug}>
                    <td>
                      {a.title && a.category ? (
                        <Link to={helpArticlePath({ category: a.category, slug: a.slug })}>{a.title}</Link>
                      ) : (
                        t('admin.helpFeedbackRemoved', { slug: a.slug })
                      )}
                    </td>
                    <td>{categoryTitle(a.category)}</td>
                    <td>{a.yes}</td>
                    <td>{a.no}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </TableFrame>
      </SettingsSection>
    </>
  );
}
