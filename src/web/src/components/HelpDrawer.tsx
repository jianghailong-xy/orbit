import { createPortal } from 'react-dom';
import { useRightSlot } from '../lib/rightSlot';
import { useCallback, useState } from 'react';
import { HeaderBackIcon, HeaderCloseIcon, HeaderOpenIcon } from './SessionHeaderIcons';
import { SidePanel } from './ui/SidePanel';
import { PANEL_BREAKPOINT, useSideFit } from '../lib/panelLayout';
import { useHelpPanelWidth } from '../lib/helpPanelWidth';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { HELP_PATH, useHelpDrawer } from '../lib/helpDrawer';
import { useHelpLanguage } from '../lib/help/helpLanguage';
import { helpArticlePath, helpIndexQuery } from '../lib/help/helpQueries';
import { useLocale } from '../lib/locale';
import { HelpArticlesPane } from './help/HelpArticlesPane';
import { Tooltip } from './ui/Tooltip';
import './HelpDrawer.css';

// The web is built and shipped with the apiserver it talks to (one release), so its version is the server's.
declare const __APP_VERSION__: string;
const SERVER_VERSION = __APP_VERSION__;

/**
 * The help drawer (board docs/mocks/help-center/01-web.png ①): docked at the window's right, 380 wide until dragged, a column beside
 * the page that narrows it rather than lying over it. Docs only: asking moved out into the guide's own panel
 * (docs/mocks/guide-in-ask 04), which the articles and the search link to.
 * Drawn by each window that has it — the app shell and Settings — from the state `HelpDrawerProvider` keeps.
 */
export function HelpDrawer() {
  // Closed, it reads nothing: not even the language preference, which is the account's (GET /users/me) — so a page
  // that mounts it, such as /enroll, asks the server for nothing more until it opens.
  return useHelpDrawer().open ? <OpenHelpDrawer /> : null;
}

function OpenHelpDrawer() {
  const { t } = useLocale();
  const [row, setRow] = useState<HTMLElement | null>(null);
  const attach = useCallback((el: HTMLElement | null) => setRow(el?.parentElement ?? null), []);
  const mode = useSideFit(row, { width: 380, keepMain: 320, dockAt: PANEL_BREAKPOINT.helpDock });
  const { width, resize } = useHelpPanelWidth();
  const help = useHelpDrawer();
  const { top, below, back } = useRightSlot();
  const host = top?.host;
  const navigate = useNavigate();
  const { language } = useHelpLanguage();
  const index = useQuery(helpIndexQuery(language));
  const leaveTo = (path: string) => {
    help.closeHelp();
    navigate(path);
  };
  const reading = help.slug ? index.data?.articles.find((a) => a.slug === help.slug) : undefined;
  const drawer = (
    <SidePanel ref={attach} className="help-drawer" style={host ? { width: '100%', height: '100%' } : undefined} mode={host ? 'docked' : mode} width={!host && mode === 'docked' ? width : undefined} resize={host ? undefined : resize} label={t('common.navHelpCenter')} onClose={help.closeHelp}>
      <header className="help-drawer-head">
        {help.slug && (
          <Tooltip content={t('common.helpDrawerAllArticles')}>
            <button type="button" className="help-drawer-icon" aria-label={t('common.helpDrawerAllArticles')} onClick={() => help.openHelp({ slug: null })}>
              <HeaderBackIcon />
            </button>
          </Tooltip>
        )}
        {below?.backLabel && (
          <Tooltip content={t('common.helpDrawerBackTo', { label: below.backLabel })}>
            <button type="button" className="help-drawer-icon" aria-label={t('common.helpDrawerBackTo', { label: below.backLabel })} onClick={back}>
              <HeaderBackIcon />
            </button>
          </Tooltip>
        )}
        <h2 className="help-drawer-title">{t('common.navHelpCenter')}</h2>
        <Tooltip content={t('common.helpDrawerOpenInCenter')}>
          <button
            type="button"
            className="help-drawer-icon"
            aria-label={t('common.helpDrawerOpenInCenter')}
            onClick={() => leaveTo(reading ? helpArticlePath(reading) : HELP_PATH)}
          >
            <HeaderOpenIcon />
          </button>
        </Tooltip>
        <Tooltip content={t('common.close')}>
          <button type="button" className="help-drawer-icon" aria-label={t('common.helpDrawerCloseAria')} onClick={help.closeHelp}>
            <HeaderCloseIcon />
          </button>
        </Tooltip>
      </header>
      <div className="help-drawer-body">
        <HelpArticlesPane />
      </div>
      <footer className="help-drawer-foot">
        <button type="button" className="help-drawer-link" onClick={() => leaveTo(HELP_PATH)}>
          {t('common.helpDrawerOpenCenter')}
        </button>
        <button type="button" className="help-drawer-link quiet" onClick={() => leaveTo(`${HELP_PATH}/whats-new`)}>
          {t('common.helpDrawerWhatsNewVersion', { version: SERVER_VERSION })}
        </button>
      </footer>
    </SidePanel>
  );
  return host ? createPortal(drawer, host) : drawer;
}
