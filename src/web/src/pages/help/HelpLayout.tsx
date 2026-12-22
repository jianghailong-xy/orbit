import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { HELP_ADMIN_CATEGORY, HELP_CATEGORIES, HELP_LANGUAGES, type HelpCategory, type HelpLanguage } from '@orbit/shared';
import { MenuOutlined } from '@ant-design/icons';
import { getToken } from '../../api';
import { HelpDrawer } from '../../components/HelpDrawer';
import { SignedOutLanguageSwitcher } from '../../components/SignedOutLanguageSwitcher';
import { helpCategoryTitle } from '../../lib/help/helpContent';
import { GuidePanel } from '../../components/GuidePanel';
import { useHelpLanguage } from '../../lib/help/helpLanguage';
import { helpArticlePath, helpIndexQuery } from '../../lib/help/helpQueries';
import { useLocale } from '../../lib/locale';
import { servesPublicHome } from '../../lib/publicHome';
import { settingsReturnPath } from '../../lib/settingsReturn';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { OrbitMark } from '../../components/OrbitMark';
import './Help.css';

/** Below this width (board 01 §3) the nav folds into a menu button above the page. */
export const NARROW_HELP_QUERY = '(max-width: 899.98px)';

/** The categories before the index answers: every one but the administrators' (the server decides who sees it). */
const FALLBACK_CATEGORIES: HelpCategory[] = HELP_CATEGORIES.filter((c) => c.slug !== HELP_ADMIN_CATEGORY);

/**
 * The help center (/help…), styled in the same public frame as HomePage, DownloadPage and PrivacyPage:
 * the 60px top navigation bar (sticky frosted on scroll) on the 1228px grid, with the documentation
 * topic sidebar and page content aligned inside that grid. It sits outside the sign-in gate so any
 * article reads signed out; signed in, the help drawer docks as a 380px column on the right.
 */
export function HelpLayout() {
  const { t } = useLocale();
  const queryClient = useQueryClient();
  const narrow = useMediaQuery(NARROW_HELP_QUERY);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [signedIn, setSignedIn] = useState(() => Boolean(getToken()));
  const mainRef = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  const showHostedLinks = servesPublicHome();

  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type === 'updated') {
          const next = Boolean(getToken());
          setSignedIn((prev) => (prev === next ? prev : next));
        }
      }),
    [queryClient],
  );

  useEffect(() => {
    setMenuOpen(false);
    if (mainRef.current) mainRef.current.scrollTop = 0;
    setScrolled(false);
  }, [pathname]);

  return (
    <div className={narrow ? 'help-shell help-shell--narrow' : 'help-shell'}>
      <div
        ref={mainRef}
        className="help-main"
        onScroll={(e) => {
          const next = e.currentTarget.scrollTop > 4;
          setScrolled((prev) => (prev === next ? prev : next));
        }}
      >
        <header className={scrolled ? 'help-bar help-bar--scrolled' : 'help-bar'}>
          <div className="help-wrap">
            <nav className="help-top-nav" aria-label="Orbit">
              <Link className="help-brand" to="/">
                <OrbitMark />
                Orbit
              </Link>
              <div className="help-top-links">
                <Link to="/download">{t('common.helpTopDownload')}</Link>
                <Link to="/help" aria-current="page">
                  {t('common.helpTopDocs')}
                </Link>
                {showHostedLinks && <Link to="/#pricing">{t('common.helpTopPricing')}</Link>}
              </div>
              <div className="help-top-right">
                {signedIn ? (
                  <Link className="help-pill help-pill--solid" to={settingsReturnPath()}>
                    {t('common.helpTopOpenOrbit')}
                  </Link>
                ) : (
                  <>
                    <SignedOutLanguageSwitcher />
                    <Link className="help-pill" to="/login">
                      {t('common.helpTopSignIn')}
                    </Link>
                    <Link className="help-pill help-pill--solid" to="/login">
                      {t('common.helpTopGetStarted')}
                    </Link>
                  </>
                )}
              </div>
            </nav>
          </div>
        </header>

        <div className="help-body">
          {narrow && (
            <button
              type="button"
              className="help-menu-button"
              aria-label={t('common.helpMenuAria')}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <MenuOutlined />
              <span>{t('common.navHelpCenter')}</span>
            </button>
          )}
          {(!narrow || menuOpen) && <HelpNav signedIn={signedIn} />}
          <main className="help-content">
            <Outlet />
          </main>
        </div>
      </div>
      <HelpDrawer />
      <GuidePanel />
    </div>
  );
}

function HelpNav({ signedIn }: { signedIn: boolean }) {
  const { t } = useLocale();
  const { category: openCategory } = useParams();
  const { language, setLanguage } = useHelpLanguage();
  const index = useQuery(helpIndexQuery(language));
  const categories = index.data?.categories ?? FALLBACK_CATEGORIES;
  return (
    <nav className="help-nav autohide-scrollbar" aria-label={t('common.helpTitle')}>
      <div className="help-nav-groups">
        <HelpNavRow to="/help" label={t('common.helpNavHome')} end />
        <div className="help-nav-group" role="group" aria-label={t('common.helpNavCategories')}>
          <div className="help-nav-heading">
            <span>{t('common.helpNavCategories')}</span>
          </div>
          {categories.map((category) => (
            <div key={category.slug}>
              <HelpNavRow to={`/help/${category.slug}`} label={helpCategoryTitle(category.slug, t)} end />
              {category.slug === openCategory && (
                <div className="help-nav-articles">
                  {(index.data?.articles ?? [])
                    .filter((article) => article.category === category.slug)
                    .map((article) => (
                      <HelpNavRow key={article.slug} to={helpArticlePath(article)} label={article.title} />
                    ))}
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="help-nav-group" role="group" aria-label={t('common.helpNavMore')}>
          <div className="help-nav-heading">
            <span>{t('common.helpNavMore')}</span>
          </div>
          <HelpNavRow to="/help/whats-new" label={t('common.helpNavWhatsNew')} />
          {signedIn && <HelpNavRow to="/help/questions" label={t('common.helpNavYourQuestions')} />}
        </div>
        <div className="help-nav-group" role="group" aria-label={t('common.helpNavLanguage')}>
          <div className="help-nav-heading">
            <span>{t('common.helpNavLanguage')}</span>
          </div>
          <div className="help-language-row">
            <select
              className="help-language-select"
              aria-label={t('common.helpNavArticleLanguageAria')}
              value={language}
              onChange={(event) => setLanguage(event.target.value as HelpLanguage)}
            >
              {HELP_LANGUAGES.map((option) => (
                <option key={option.code} value={option.code}>
                  {option.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
    </nav>
  );
}

function HelpNavRow({ to, label, end }: { to: string; label: string; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      data-row-focus=""
      className={({ isActive }) => `help-nav-row${isActive ? ' active' : ''}`}
    >
      <span className="help-nav-label">{label}</span>
    </NavLink>
  );
}
