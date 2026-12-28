import { Link, Navigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AskTheGuideAbout } from '../../components/GuidePanel';
import { HelpMarkdown } from '../../components/help/HelpMarkdown';
import { Spinner } from '../../components/ui/Spinner';
import { articleMeta, forPlatform, helpCategoryTitle, tableOfContents } from '../../lib/help/helpContent';
import { useHelpVote } from '../../lib/help/helpFeedback';
import { useHelpLanguage } from '../../lib/help/helpLanguage';
import { helpArticlePath, helpArticleQuery } from '../../lib/help/helpQueries';
import { useHelpAccount } from '../../lib/help/useHelpAccount';
import { renderSegments, useLocale } from '../../lib/locale';
import { useDocumentTitle } from './useDocumentTitle';

/**
 * /help/:category/:slug (docs/mocks/help-center board 01 §4): one article, readable signed out — breadcrumb,
 * title, read time, updated date and platforms, the body as the web reads it (HelpMarkdown), "On this page" on
 * the right, and Did this help? (recorded with POST /api/help/feedback when signed in). An address naming the wrong category
 * moves to the article's own.
 */
export function HelpArticlePage() {
  const { t, segments, resolved } = useLocale();
  const { category = '', slug = '' } = useParams();
  const { language } = useHelpLanguage();
  const article = useQuery(helpArticleQuery(slug, language));
  const { signedIn, links } = useHelpAccount();
  const { vote, choose } = useHelpVote('article', slug);
  useDocumentTitle(article.data?.title);
  if (article.isPending) {
    return (
      <div className="help-column help-loading">
        <Spinner aria-busy="true" />
      </div>
    );
  }
  if (article.isError || !article.data) {
    return (
      <div className="help-column">
        <h1 className="help-title">{t('common.helpArticleNotFound')}</h1>
        <p className="help-sub">
          {renderSegments(segments('common.helpArticleNotFoundDetail'), {
            0: (children) => <Link to="/help">{children}</Link>,
          })}
        </p>
      </div>
    );
  }
  const a = article.data;
  if (a.category !== category) return <Navigate to={helpArticlePath(a)} replace />;
  const categoryTitle = helpCategoryTitle(a.category, t);
  const toc = tableOfContents(forPlatform(a.body, 'web'));
  return (
    <div className="help-article-wrap">
      <article className="help-article">
        <nav className="help-breadcrumb" aria-label={t('common.helpBreadcrumb')}>
          <Link to="/help">{t('common.helpTitle')}</Link>
          <span aria-hidden> › </span>
          <Link to={`/help/${a.category}`}>{categoryTitle}</Link>
        </nav>
        <h1 className="help-title">{a.title}</h1>
        <div className="help-meta">{articleMeta(a, t, resolved)}</div>
        <HelpMarkdown body={a.body} account={links} />
        <div className="help-feedback" role="group" aria-label={t('common.helpDidThisHelp')}>
          <span>{t('common.helpDidThisHelp')}</span>
          <button type="button" className="help-feedback-button" data-answer="yes" aria-pressed={vote === 'yes'} onClick={() => choose('yes')}>
            {t('common.helpYes')}
          </button>
          <button type="button" className="help-feedback-button" data-answer="no" aria-pressed={vote === 'no'} onClick={() => choose('no')}>
            {t('common.helpNo')}
          </button>
        </div>
        {/* Signed in, every article ends by handing the reader to the guide, holding the article (board 04 ④ ④). */}
        {signedIn && <AskTheGuideAbout slug={a.slug} />}
      </article>
      {toc.length > 0 && (
        <aside className="help-toc" aria-label={t('common.helpOnThisPage')}>
          <div className="help-toc-title">{t('common.helpOnThisPage')}</div>
          {toc.map((heading) => (
            <a
              key={heading.id}
              href={`#${heading.id}`}
              onClick={(event) => {
                const target = document.getElementById(heading.id);
                if (!target) return;
                event.preventDefault();
                target.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
                history.replaceState(history.state, '', `#${heading.id}`);
              }}
            >
              {heading.text}
            </a>
          ))}
        </aside>
      )}
    </div>
  );
}
