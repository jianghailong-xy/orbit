import { createPortal } from 'react-dom';
import { useRightSlot } from '../lib/rightSlot';
import { useCallback, useState } from 'react';
import { SidePanel } from './ui/SidePanel';
import { PANEL_BREAKPOINT, useSideFit } from '../lib/panelLayout';
import { CloseOutlined, ExportOutlined, LeftOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { HELP_PATH, useHelpDrawer, type HelpTab } from '../lib/helpDrawer';
import { useHelpLanguage } from '../lib/help/helpLanguage';
import { helpArticlePath, helpIndexQuery } from '../lib/help/helpQueries';
import { useLocale } from '../lib/locale';
import { HelpArticlesPane } from './help/HelpArticlesPane';
import { HelpAskPane } from './help/HelpAsk';
import { Segmented } from './ui/Segmented';
import { Tooltip } from './ui/Tooltip';
import './HelpDrawer.css';

// The web is built and shipped with the apiserver it talks to (one release), so its version is the server's.
declare const __APP_VERSION__: string;
const SERVER_VERSION = __APP_VERSION__;

/**
 * The help drawer (board docs/mocks/help-center/01-web.png ①): docked at the window's right, 380 wide, a column beside
 * the page that narrows it rather than lying over it.
 * Drawn by each window that has it — the app shell and Settings — from the state `HelpDrawerProvider` keeps.
 */
export function HelpDrawer() {
  const { t } = useLocale();
  const [row, setRow] = useState<HTMLElement | null>(null);
  const attach = useCallback((el: HTMLElement | null) => setRow(el?.parentElement ?? null), []);
  const mode = useSideFit(row, { width: 380, keepMain: 320, dockAt: PANEL_BREAKPOINT.helpDock });
  const help = useHelpDrawer();
  const { top, below, back } = useRightSlot();
  const host = top?.host;
  const navigate = useNavigate();
  const { language } = useHelpLanguage();
  const index = useQuery({ ...helpIndexQuery(language), enabled: help.open });
  if (!help.open) return null;
  const tabs: { value: HelpTab; label: string }[] = [
    { value: 'articles', label: t('common.helpDrawerTabArticles') },
    { value: 'ask', label: t('common.helpDrawerTabAsk') },
  ];
  const leaveTo = (path: string) => {
    help.closeHelp();
    navigate(path);
  };
  const reading = help.tab === 'articles' && help.slug ? index.data?.articles.find((a) => a.slug === help.slug) : undefined;
  const drawer = (
    <SidePanel ref={attach} className="help-drawer" style={host ? { width: '100%', height: '100%' } : undefined} mode={host ? 'docked' : mode} label={t('common.helpTitle')} onClose={help.closeHelp}>
      <header className="help-drawer-head">
        {help.tab === 'articles' && help.slug && (
          <Tooltip content={t('common.helpDrawerAllArticles')}>
            <button type="button" className="help-drawer-icon" aria-label={t('common.helpDrawerAllArticles')} onClick={() => help.openHelp({ tab: 'articles' })}>
              <LeftOutlined />
            </button>
          </Tooltip>
        )}
        {below?.backLabel && (
          <Tooltip content={t('common.helpDrawerBackTo', { label: below.backLabel })}>
            <button type="button" className="help-drawer-icon" aria-label={t('common.helpDrawerBackTo', { label: below.backLabel })} onClick={back}>
              <LeftOutlined />
            </button>
          </Tooltip>
        )}
        <h2 className="help-drawer-title">{t('common.helpTitle')}</h2>
        <Segmented size="small" aria-label={t('common.helpDrawerViewAria')} value={help.tab} onValueChange={help.setTab} options={tabs} />
        <Tooltip content={t('common.helpDrawerOpenInCenter')}>
          <button
            type="button"
            className="help-drawer-icon"
            aria-label={t('common.helpDrawerOpenInCenter')}
            onClick={() => leaveTo(reading ? helpArticlePath(reading) : HELP_PATH)}
          >
            <ExportOutlined />
          </button>
        </Tooltip>
        <Tooltip content={t('common.close')}>
          <button type="button" className="help-drawer-icon" aria-label={t('common.helpDrawerCloseAria')} onClick={help.closeHelp}>
            <CloseOutlined />
          </button>
        </Tooltip>
      </header>
      <div className="help-drawer-body">
        {help.tab === 'articles' ? <HelpArticlesPane /> : <HelpAskPane query={help.query} article={help.slug} />}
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
