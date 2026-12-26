import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckCircleFilled, RightOutlined, SearchOutlined } from '@ant-design/icons';
import { HELP_CATEGORIES, type HelpMatch, type HelpSearchHit } from '@orbit/shared';
import { useGuide } from '../../lib/guide';
import { useGuideAvailable } from '../../lib/guideSwitch';
import { getStartedSteps, type GetStartedAccount } from '../../lib/help/getStarted';
import { helpCategoryBlurb, helpCategoryTitle } from '../../lib/help/helpContent';
import { useHelpLanguage } from '../../lib/help/helpLanguage';
import { helpArticlePath, helpIndexQuery, helpSearchQuery } from '../../lib/help/helpQueries';
import { useHelpAccount } from '../../lib/help/useHelpAccount';
import { buildHelpFaqJsonLd, HELP_FAQ, serializeJsonLd } from '../../lib/homeSeo';
import { englishTranslator, useLocale } from '../../lib/locale';
import { useDocumentTitle } from './useDocumentTitle';

/** What each category covers, under its name on the topic cards. */
export const CATEGORY_BLURB: Record<(typeof HELP_CATEGORIES)[number]['slug'], string> = {
  'get-started': englishTranslator.t('common.helpBlurbGetStarted'),
  'workspaces-and-sessions': englishTranslator.t('common.helpBlurbWorkspaces'),
  'projects-and-tasks': englishTranslator.t('common.helpBlurbProjects'),
  wiki: englishTranslator.t('common.helpBlurbWiki'),
  'machines-and-engines': englishTranslator.t('common.helpBlurbMachines'),
  'models-keys-and-accounts': englishTranslator.t('common.helpBlurbModels'),
  'phone-and-desktop-apps': englishTranslator.t('common.helpBlurbApps'),
  'integrations-and-api': englishTranslator.t('common.helpBlurbIntegrations'),
  'admin-and-self-hosting': englishTranslator.t('common.helpBlurbAdmin'),
};

/** Where the reader hid the Get started card, in this browser. */
export const GET_STARTED_HIDDEN_KEY = 'orbit.help.getStartedHidden';

/**
 * /help (docs/mocks/help-center board 01 §3): a search across the articles with the guide beside it, the Get started
 * checklist ticked from what the account really has, the categories as cards with their article counts, and
 * the articles marked common. Signed out it is the search, the topics and the common problems.
 */
export function HelpHomePage() {
  const { t } = useLocale();
  useDocumentTitle(t('common.navHelpCenter'));
  const { language } = useHelpLanguage();
  const index = useQuery(helpIndexQuery(language));
  const { signedIn, checklist } = useHelpAccount({ checklist: true });
  const guide = useGuide();
  // The guide is offered signed in, on a server that has one (lib/guideSwitch).
  const askable = useGuideAvailable() && signedIn;
  const [query, setQuery] = useState('');
  const searching = query.trim() !== '';
  const articles = index.data?.articles ?? [];
  const common = articles.filter((article) => article.common);
  return (
    <div className="help-column">
      <section className="help-hero">
        <h1>{t('common.helpHeroTitle')}</h1>
        <p className="help-sub">{t(askable ? 'common.helpHeroSubSignedIn' : 'common.helpHeroSubSignedOut')}</p>
        <div className="help-search-row">
          <SearchBox query={query} onQuery={setQuery} />
          {askable && (
            <button type="button" className="help-ask" onClick={() => guide.openGuide({ query: query.trim() || null })}>
              {t('common.helpAskButton')}
            </button>
          )}
        </div>
      </section>
      {searching ? (
        <SearchResults query={query.trim()} askable={askable} />
      ) : (
        <>
          {signedIn && <GetStarted account={checklist} />}
          <section className="help-section" aria-labelledby="help-topics">
            <h2 id="help-topics">{t('common.helpBrowseByTopic')}</h2>
            <div className="help-topics">
              {(index.data?.categories ?? []).map((category) => {
                const count = articles.filter((article) => article.category === category.slug).length;
                return (
                  <Link key={category.slug} to={`/help/${category.slug}`} className="help-topic">
                    <span className="help-topic-title">{helpCategoryTitle(category.slug, t)}</span>
                    <span className="help-topic-blurb">{helpCategoryBlurb(category.slug, t)}</span>
                    <span className="help-topic-count">
                      {t('common.helpArticleCount', { count })}
                    </span>
                  </Link>
                );
              })}
            </div>
          </section>
          {common.length > 0 && (
            <section className="help-section" aria-labelledby="help-common">
              <h2 id="help-common">{t('common.helpCommonProblems')}</h2>
              <div className="help-list">
                {common.map((article) => (
                  <Link key={article.slug} to={helpArticlePath(article)} className="help-list-row" data-row-focus="">
                    <span>{article.title}</span>
                    <RightOutlined />
                  </Link>
                ))}
              </div>
            </section>
          )}
          <section className="help-section help-faq-section" id="faq" aria-labelledby="faq-heading">
            <h2 id="faq-heading">
              Questions, answered plainly.{' '}
              <span>How Orbit connects to your machines, runs agents, and works with Orbit Cloud.</span>
            </h2>
            <div className="help-faq">
              {HELP_FAQ.map((item) => (
                <article key={item.question} className="help-faq-item">
                  <h3>{item.question}</h3>
                  <p>{item.answer}</p>
                </article>
              ))}
            </div>
          </section>
        </>
      )}
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(buildHelpFaqJsonLd()) }}
      />
    </div>
  );
}

function SearchBox({ query, onQuery }: { query: string; onQuery: (q: string) => void }) {
  const { t } = useLocale();
  const input = useRef<HTMLInputElement>(null);
  // "/" anywhere on the page but a field puts the cursor in the search.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      input.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <label className="help-search">
      <SearchOutlined />
      <input
        ref={input}
        type="search"
        placeholder={t('common.helpSearchPlaceholder')}
        aria-label={t('common.helpSearchPlaceholder')}
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && query) {
            event.preventDefault();
            onQuery('');
          }
        }}
      />
      <kbd>/</kbd>
    </label>
  );
}

/** The results as the reader types, a moment after they stop, and where there is a guide, it offered the same words. */
function SearchResults({ query, askable }: { query: string; askable: boolean }) {
  const { t } = useLocale();
  const { language } = useHelpLanguage();
  const guide = useGuide();
  const [asked, setAsked] = useState(query);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(query), 200);
    return () => clearTimeout(timer);
  }, [query]);
  const search = useQuery({ ...helpSearchQuery(asked, language), enabled: asked !== '' });
  const hits = search.data?.hits ?? [];
  return (
    <section className="help-section" aria-label={t('common.helpSearchResultsAria')}>
      {search.isSuccess && (
        <div className="help-count">
          {hits.length === 0 ? t('common.helpNoArticlesMatch') : t('common.helpArticleCount', { count: hits.length })}
        </div>
      )}
      <div className="help-results">
        {hits.map((hit: HelpSearchHit) => (
          <Link key={hit.slug} to={helpArticlePath(hit)} className="help-result">
            <span className="help-result-title">
              <Highlighted text={hit.title} matches={hit.titleMatches} />
            </span>
            <span className="help-result-category">{helpCategoryTitle(hit.category, t)}</span>
            <span className="help-result-snippet">
              <Highlighted text={hit.snippet.text} matches={hit.snippet.matches} />
            </span>
          </Link>
        ))}
        {askable && (
          <button type="button" className="help-result help-result--ask" onClick={() => guide.openGuide({ query })}>
            <span className="help-result-title">{t('common.helpAskQuery', { query })}</span>
            <span className="help-result-snippet">{t('common.helpAskQueryHint')}</span>
          </button>
        )}
      </div>
    </section>
  );
}

function Highlighted({ text, matches }: { text: string; matches: HelpMatch[] }) {
  const parts: ReactNode[] = [];
  let from = 0;
  for (const m of [...matches].sort((a, b) => a.start - b.start)) {
    if (m.start < from) continue;
    if (m.start > from) parts.push(text.slice(from, m.start));
    parts.push(<mark key={m.start}>{text.slice(m.start, m.start + m.length)}</mark>);
    from = m.start + m.length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return <>{parts}</>;
}

/**
 * Get started: four steps ticked from the account (lib/help/getStarted). Once all four are done it folds to one
 * line, "You're set up"; Hide puts it away in this browser.
 */
export function GetStarted({ account }: { account: GetStartedAccount | null }) {
  const { t } = useLocale();
  const [hidden, setHidden] = useState(() => localStorage.getItem(GET_STARTED_HIDDEN_KEY) === '1');
  if (hidden || !account) return null;
  const hide = () => {
    localStorage.setItem(GET_STARTED_HIDDEN_KEY, '1');
    setHidden(true);
  };
  const steps = getStartedSteps(account, t);
  const done = steps.filter((step) => step.done).length;
  const next = steps.find((step) => !step.done);
  if (!next) {
    return (
      <section className="help-get-started help-get-started--done" aria-label={t('common.helpGetStartedTitle')}>
        <CheckCircleFilled className="help-step-tick" />
        <span className="help-get-started-title">{t('common.helpGetStartedDone')}</span>
        <button type="button" className="help-link-button" onClick={hide}>
          {t('common.helpHide')}
        </button>
      </section>
    );
  }
  return (
    <section className="help-get-started" aria-label={t('common.helpGetStartedTitle')}>
      <div className="help-get-started-head">
        <span className="help-get-started-title">
          {t('common.helpGetStartedProgress', { done: String(done), total: String(steps.length) })}
        </span>
        <button type="button" className="help-link-button" onClick={hide}>
          {t('common.helpHide')}
        </button>
      </div>
      <ol className="help-steps">
        {steps.map((step) => (
          <li
            key={step.key}
            className={`help-step${step.done ? ' help-step--done' : ''}${step === next ? ' help-step--next' : ''}`}
            data-step={step.key}
            data-done={step.done ? 'true' : 'false'}
          >
            {step.done ? <CheckCircleFilled className="help-step-tick" aria-label={t('common.done')} /> : <span className="help-step-ring" aria-label={t('common.helpNotDone')} />}
            <span className="help-step-text">
              <span className="help-step-title">{step.title}</span>
              <span className="help-step-detail">{step.detail}</span>
              {step === next && (
                <Link to={step.to} className="help-step-start">
                  {t('common.helpStartStep')}
                </Link>
              )}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
