import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { HELP_ADMIN_CATEGORY, HELP_CATEGORIES, HELP_LANGUAGES, type HelpCategory, type HelpLanguage } from '@orbit/shared';
import { MenuOutlined } from '@ant-design/icons';
import { getToken } from '../../api';
import { HelpDrawer } from '../../components/HelpDrawer';
import { GuidePanel } from '../../components/GuidePanel';
import { useHelpLanguage } from '../../lib/help/helpLanguage';
import { helpArticlePath, helpIndexQuery } from '../../lib/help/helpQueries';
import { servesPublicHome } from '../../lib/publicHome';
import { settingsReturnPath } from '../../lib/settingsReturn';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { OrbitAppIcon } from '../LoginPage';
import './Help.css';

/** Below this width (board 01 §3) the nav folds into a menu button above the page. */
export const NARROW_HELP_QUERY = '(max-width: 899.98px)';

/** The categories before the index answers: every one but the administrators' (the server decides who sees it). */
const FALLBACK_CATEGORIES: HelpCategory[] = HELP_CATEGORIES.filter((c) => c.slug !== HELP_ADMIN_CATEGORY);

/**
 * The help center (/help…), styled in the same public frame as HomePage, DownloadPage and PrivacyPage:
 * the 60px top navigation bar (sticky frosted on scroll) and split footer on the 1228px grid, with the
 * documentation topic sidebar and page content aligned inside that grid. It sits outside the sign-in
 * gate so any article reads signed out; signed in, the help drawer docks as a 380px column on the right.
 */
export function HelpLayout() {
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
          const next = e.currentTarget.scrollTop > 8;
          setScrolled((prev) => (prev === next ? prev : next));
        }}
      >
        <header className={scrolled ? 'help-bar help-bar--scrolled' : 'help-bar'}>
          <div className="help-wrap">
            <nav className="help-top-nav" aria-label="Orbit">
              <Link className="help-brand" to="/">
                <OrbitAppIcon />
                Orbit
              </Link>
              <div className="help-top-links">
                <Link to="/download">Download</Link>
                <Link to="/help" aria-current="page">
                  Docs
                </Link>
                {showHostedLinks && <Link to="/#pricing">Pricing</Link>}
              </div>
              <div className="help-top-right">
                {signedIn ? (
                  <Link className="help-pill help-pill--solid" to={settingsReturnPath()}>
                    Open Orbit
                  </Link>
                ) : (
                  <>
                    <Link className="help-pill" to="/login">
                      Sign in
                    </Link>
                    <Link className="help-pill help-pill--solid" to="/login">
                      Get started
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
              aria-label="Help menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <MenuOutlined />
              <span>Help center</span>
            </button>
          )}
          {(!narrow || menuOpen) && <HelpNav signedIn={signedIn} />}
          <main className="help-content">
            <Outlet />
          </main>
        </div>

        <div className="help-wrap">
          <footer className="help-footer">
            <span>Orbit</span>
            <nav aria-label="More">
              <Link to="/download">Download</Link>
              <Link to="/help" aria-current="page">
                Docs
              </Link>
              {showHostedLinks && <Link to="/#pricing">Pricing</Link>}
              {showHostedLinks && <Link to="/privacy">Privacy</Link>}
            </nav>
          </footer>
        </div>
      </div>
      <HelpDrawer />
      <GuidePanel />
    </div>
  );
}

function HelpNav({ signedIn }: { signedIn: boolean }) {
  const { category: openCategory } = useParams();
  const { language, setLanguage } = useHelpLanguage();
  const index = useQuery(helpIndexQuery(language));
  const categories = index.data?.categories ?? FALLBACK_CATEGORIES;
  return (
    <nav className="help-nav autohide-scrollbar" aria-label="Help">
      <div className="help-nav-groups">
        <HelpNavRow to="/help" label="Home" end />
        <div className="help-nav-group" role="group" aria-label="Categories">
          <div className="help-nav-heading">
            <span>Categories</span>
          </div>
          {categories.map((category) => (
            <div key={category.slug}>
              <HelpNavRow to={`/help/${category.slug}`} label={category.title} end />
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
        <div className="help-nav-group" role="group" aria-label="More">
          <div className="help-nav-heading">
            <span>More</span>
          </div>
          <HelpNavRow to="/help/whats-new" label="What's new" />
          {signedIn && <HelpNavRow to="/help/questions" label="Your questions" />}
        </div>
        <div className="help-nav-group" role="group" aria-label="Language">
          <div className="help-nav-heading">
            <span>Language</span>
          </div>
          <div className="help-language-row">
            <select
              className="help-language-select"
              aria-label="Article language"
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
