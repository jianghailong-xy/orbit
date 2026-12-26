import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { RightOutlined } from '@ant-design/icons';
import { Spinner } from '../../components/ui/Spinner';
import { helpCategoryBlurb, helpCategoryTitle } from '../../lib/help/helpContent';
import { useHelpLanguage } from '../../lib/help/helpLanguage';
import { helpArticlePath, helpIndexQuery } from '../../lib/help/helpQueries';
import { useLocale } from '../../lib/locale';
import { useDocumentTitle } from './useDocumentTitle';

/** /help/:category: a category's articles, each with its summary — what a category in the nav opens. */
export function HelpCategoryPage() {
  const { t } = useLocale();
  const { category = '' } = useParams();
  const { language } = useHelpLanguage();
  const index = useQuery(helpIndexQuery(language));
  const found = index.data?.categories.find((c) => c.slug === category);
  const title = found ? helpCategoryTitle(found.slug, t) : undefined;
  useDocumentTitle(title);
  if (index.isPending) {
    return (
      <div className="help-column help-loading">
        <Spinner aria-busy="true" />
      </div>
    );
  }
  if (!found) {
    return (
      <div className="help-column">
        <h1 className="help-title">{t('common.helpTopicNotFound')}</h1>
        <p className="help-sub">
          <Link to="/help">{t('common.helpBackToHelp')}</Link>
        </p>
      </div>
    );
  }
  const articles = (index.data?.articles ?? []).filter((a) => a.category === found.slug);
  return (
    <div className="help-column">
      <nav className="help-breadcrumb" aria-label={t('common.helpBreadcrumb')}>
        <Link to="/help">{t('common.helpTitle')}</Link>
      </nav>
      <h1 className="help-title">{title}</h1>
      <p className="help-sub">{helpCategoryBlurb(found.slug, t)}</p>
      <div className="help-list">
        {articles.map((article) => (
          <Link key={article.slug} to={helpArticlePath(article)} className="help-list-row help-list-row--two" data-row-focus="">
            <span className="help-list-text">
              <span>{article.title}</span>
              <span className="help-list-summary">{article.summary}</span>
            </span>
            <RightOutlined />
          </Link>
        ))}
      </div>
    </div>
  );
}

/** What's new and Your questions, until their own tasks fill them. */
export function HelpPlaceholderPage({ title, text }: { title: string; text: string }) {
  useDocumentTitle(title);
  return (
    <div className="help-column">
      <h1 className="help-title">{title}</h1>
      <p className="help-sub">{text}</p>
    </div>
  );
}

export function HelpWhatsNewPage() {
  const { t } = useLocale();
  return <HelpPlaceholderPage title={t('common.helpNavWhatsNew')} text={t('common.helpNavWhatsNewText')} />;
}
