import { guideObjectLabel } from '@orbit/shared';
import { createPortal } from 'react-dom';
import { useCallback, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CloseOutlined, HistoryOutlined, LeftOutlined, PlusOutlined } from '@ant-design/icons';
import { SidePanel } from './ui/SidePanel';
import { PANEL_BREAKPOINT, useSideFit } from '../lib/panelLayout';
import { useHelpPanelWidth } from '../lib/helpPanelWidth';
import { useRightSlot } from '../lib/rightSlot';
import { useLocale } from '../lib/locale';
import { useGuide } from '../lib/guide';
import { useGuideAvailable } from '../lib/guideSwitch';
import { useHelpDrawer } from '../lib/helpDrawer';
import { helpAskListQuery } from '../lib/help/helpAsk';
import { AskConversation, NewAsk } from './help/HelpAsk';
import { QuestionRow } from '../pages/help/HelpQuestionsPage';
import { Spinner } from './ui/Spinner';
import { Tooltip } from './ui/Tooltip';
import './HelpDrawer.css';
import './GuidePanel.css';

/**
 * The guide's own panel (board docs/mocks/guide-in-ask/04 ④): docked at the window's right, 380 wide until dragged, in the same
 * slot and frame as the help drawer — a citation opens the Help center over it, and closing that comes back. The header
 * is the ✦ mark and "Assistant", new conversation (＋), past conversations (◷), close; the foot links to the Help center.
 * Underneath it is the help center's Ask, unchanged: the same API, read-only.
 * Drawn by each window that has it — the app shell, Settings, Admin and /help — from the state `GuideProvider` keeps.
 */
export function GuidePanel() {
  return useGuide().open ? <OpenGuidePanel /> : null;
}

function OpenGuidePanel() {
  const { t } = useLocale();
  const [row, setRow] = useState<HTMLElement | null>(null);
  const attach = useCallback((el: HTMLElement | null) => setRow(el?.parentElement ?? null), []);
  const mode = useSideFit(row, { width: 380, keepMain: 320, dockAt: PANEL_BREAKPOINT.helpDock });
  const { width, resize } = useHelpPanelWidth();
  const guide = useGuide();
  const help = useHelpDrawer();
  const { top, below, back } = useRightSlot();
  const host = top?.host;
  const failure = guide.failure;
  const openArticle = (slug: string) => help.openHelp({ slug });
  const panel = (
    <SidePanel ref={attach} className="guide-panel" style={host ? { width: '100%', height: '100%' } : undefined} mode={host ? 'docked' : mode} width={!host && mode === 'docked' ? width : undefined} resize={host ? undefined : resize} label={t('common.guideTitle')} onClose={guide.closeGuide}>
      <header className="help-drawer-head">
        {below?.backLabel && (
          <Tooltip content={t('common.helpDrawerBackTo', { label: below.backLabel })}>
            <button type="button" className="help-drawer-icon" aria-label={t('common.helpDrawerBackTo', { label: below.backLabel })} onClick={back}>
              <LeftOutlined />
            </button>
          </Tooltip>
        )}
        <h2 className="help-drawer-title guide-panel-title">
          <span className="guide-mark" aria-hidden>✦</span>
          {t('common.guideTitle')}
        </h2>
        <Tooltip content={t('common.guideNewConversation')}>
          <button type="button" className="help-drawer-icon" aria-label={t('common.guideNewConversation')} onClick={guide.newConversation}>
            <PlusOutlined />
          </button>
        </Tooltip>
        <Tooltip content={t('common.guideHistory')}>
          <button
            type="button"
            className="help-drawer-icon"
            aria-label={t('common.guideHistory')}
            aria-pressed={guide.history}
            onClick={() => guide.showHistory(!guide.history)}
          >
            <HistoryOutlined />
          </button>
        </Tooltip>
        <Tooltip content={t('common.close')}>
          <button type="button" className="help-drawer-icon" aria-label={t('common.guideClose')} onClick={guide.closeGuide}>
            <CloseOutlined />
          </button>
        </Tooltip>
      </header>
      <div className="help-drawer-body">
        {guide.history ? (
          <GuideHistory onPick={guide.setGuideSession} />
        ) : guide.askSession ? (
          // ＋ in the header starts a new one, so the conversation needs no way back of its own.
          <AskConversation key={guide.askSession} autoFocus onDetach={guide.newConversation} askId={guide.askSession} onOpenArticle={openArticle} />
        ) : failure ? (
          <div className="help-pane" role="status">
            <p>{guideObjectLabel(failure, t)}</p>
            {guide.failureError ? (
              <>
                <p>{guide.failureError}</p>
                <button type="button" onClick={() => guide.explainFailure({ ...failure })}>{t('drive.tryAgain')}</button>
              </>
            ) : t('common.guideReadingArticle')}
          </div>
        ) : (
          <NewAsk key={guide.draft} autoFocus query={guide.query} article={guide.article} onAsked={guide.setGuideSession} />
        )}
      </div>
      <footer className="help-drawer-foot guide-panel-foot">
        <span>{t('common.guideLookingForArticle')}</span>
        <button type="button" className="help-drawer-link" onClick={() => help.openHelp()}>
          {t('common.guideHelpCenterLink')}
        </button>
      </footer>
    </SidePanel>
  );
  return host ? createPortal(panel, host) : panel;
}

/** ◷ past conversations (board 04 ④ ①): the account's earlier ones, newest first; one picked continues in the panel. */
function GuideHistory({ onPick }: { onPick: (askId: string) => void }) {
  const { t } = useLocale();
  const list = useQuery(helpAskListQuery());
  const rows = list.data?.questions ?? [];
  return (
    <section className="help-pane" aria-label={t('common.guideHistory')} data-guide-history>
      {list.isPending ? (
        <Spinner className="help-pane-loading" aria-busy="true" />
      ) : rows.length === 0 ? (
        <p className="help-pane-empty">{t('common.guideNoConversations')}</p>
      ) : (
        <div className="help-questions-list guide-history-list">
          {rows.map((row) => (
            <QuestionRow key={row.id} row={row} onOpen={() => onPick(row.id)} />
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * An article's last line (board 04 ④ ④), in the help drawer and on /help: the hand-off to the guide, which opens
 * holding the article as its context.
 */
export function AskTheGuideAbout({ slug }: { slug: string }) {
  const { t } = useLocale();
  const guide = useGuide();
  const available = useGuideAvailable();
  if (!available) return null;
  return (
    <div className="guide-handoff">
      <span>{t('common.guideStillNotSure')}</span>
      <button type="button" className="guide-pill" onClick={() => guide.openGuide({ article: slug })}>
        {t('common.guideAskAbout')}
      </button>
    </div>
  );
}
