import { createPortal } from 'react-dom';
import { useCallback, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CloseOutlined, HistoryOutlined, LeftOutlined, PlusOutlined } from '@ant-design/icons';
import { SidePanel } from './ui/SidePanel';
import { PANEL_BREAKPOINT, useSideFit } from '../lib/panelLayout';
import { useRightSlot } from '../lib/rightSlot';
import { useGuide } from '../lib/guide';
import { useHelpDrawer } from '../lib/helpDrawer';
import { helpAskListQuery } from '../lib/help/helpAsk';
import { meQuery } from '../lib/queries';
import { AskConversation, NewAsk } from './help/HelpAsk';
import { OUTCOME, questionLine } from '../pages/help/HelpQuestionsPage';
import { Spinner } from './ui/Spinner';
import { Tooltip } from './ui/Tooltip';
import './GuidePanel.css';

/** The line beside send, in the guide's words (board 04 ④): read-only until the owner approves. */
const READS_ONLY = 'Reads only · asks before changing';

/**
 * The guide's own panel (board docs/mocks/guide-in-ask/04 ④): docked at the window's right, 380 wide, in the same
 * slot as the help drawer — a citation opens the Help center over it, and closing that comes back. The header is the
 * ✦ mark and "Guide", new conversation (＋), past conversations (◷), close; the foot links to the Help center.
 * Underneath it is the help center's Ask, unchanged: the same API, read-only.
 * Drawn by each window that has it — the app shell, Settings, Admin and /help — from the state `GuideProvider` keeps.
 */
export function GuidePanel() {
  const [row, setRow] = useState<HTMLElement | null>(null);
  const attach = useCallback((el: HTMLElement | null) => setRow(el?.parentElement ?? null), []);
  const mode = useSideFit(row, { width: 380, keepMain: 320, dockAt: PANEL_BREAKPOINT.helpDock });
  const guide = useGuide();
  const help = useHelpDrawer();
  const { top, below, back } = useRightSlot();
  const host = top?.host;
  const [history, setHistory] = useState(false);
  if (!guide.open) return null;
  const panel = (
    <SidePanel ref={attach} className="guide-panel" style={host ? { width: '100%', height: '100%' } : undefined} mode={host ? 'docked' : mode} label="Guide" onClose={guide.closeGuide}>
      <header className="guide-panel-head">
        {below?.backLabel && (
          <Tooltip content={`Back to ${below.backLabel}`}>
            <button type="button" className="guide-panel-icon" aria-label={`Back to ${below.backLabel}`} onClick={back}>
              <LeftOutlined />
            </button>
          </Tooltip>
        )}
        <h2 className="guide-panel-title">
          <span className="guide-mark" aria-hidden>✦</span>
          Guide
        </h2>
        <Tooltip content="New conversation">
          <button
            type="button"
            className="guide-panel-icon"
            aria-label="New conversation"
            onClick={() => {
              setHistory(false);
              guide.setGuideSession(null);
            }}
          >
            <PlusOutlined />
          </button>
        </Tooltip>
        <Tooltip content="Past conversations">
          <button
            type="button"
            className="guide-panel-icon"
            aria-label="Past conversations"
            aria-pressed={history}
            onClick={() => setHistory((h) => !h)}
          >
            <HistoryOutlined />
          </button>
        </Tooltip>
        <Tooltip content="Close">
          <button type="button" className="guide-panel-icon" aria-label="Close guide" onClick={guide.closeGuide}>
            <CloseOutlined />
          </button>
        </Tooltip>
      </header>
      <div className="guide-panel-body">
        {history ? (
          <GuideHistory
            onPick={(askId) => {
              setHistory(false);
              guide.setGuideSession(askId);
            }}
          />
        ) : (
          <GuideAsk />
        )}
      </div>
      <footer className="guide-panel-foot">
        <span>Looking for an article?</span>
        <button type="button" className="guide-panel-foot-link" onClick={() => help.openHelp()}>
          Help center ›
        </button>
      </footer>
    </SidePanel>
  );
  return host ? createPortal(panel, host) : panel;
}

/** The panel's body: the conversation being read, or a new question with the guide's own words (board 04 ④ ②). */
function GuideAsk() {
  const guide = useGuide();
  const help = useHelpDrawer();
  const me = useQuery(meQuery());
  if (guide.askSession) {
    return (
      <AskConversation
        askId={guide.askSession}
        onBack={() => guide.setGuideSession(null)}
        onOpenArticle={(slug) => help.openHelp({ slug })}
        composerNote={READS_ONLY}
      />
    );
  }
  const firstName = me.data?.name?.trim().split(/\s+/u)[0];
  return (
    <NewAsk
      query={guide.query}
      article={guide.article}
      onAsked={guide.setGuideSession}
      placeholder="Ask the guide"
      note={READS_ONLY}
      hero={
        <>
          <h3>{firstName ? `Hi ${firstName}. ` : ''}What can I help with?</h3>
          <p>
            I can set things up with you, or work out what went wrong. I read your account&apos;s status and the help
            center; I change nothing unless you approve.
          </p>
        </>
      }
    />
  );
}

/** ◷ past conversations (board 04 ④ ①): the account's earlier Asks, newest first; one picked continues in the panel. */
function GuideHistory({ onPick }: { onPick: (askId: string) => void }) {
  const list = useQuery(helpAskListQuery());
  const rows = list.data?.questions ?? [];
  return (
    <div className="guide-history" data-guide-history>
      {list.isPending ? (
        <Spinner className="help-pane-loading" aria-busy="true" />
      ) : rows.length === 0 ? (
        <p className="help-pane-empty">No conversations yet.</p>
      ) : (
        rows.map((row) => (
          <button
            key={row.id}
            type="button"
            className="help-questions-row"
            data-row-focus=""
            data-help-question={row.id}
            onClick={() => onPick(row.id)}
          >
            <span>
              <span>{row.title}</span>
              <br />
              <span className="help-questions-sub">{questionLine(row)}</span>
            </span>
            <span className="help-questions-outcome">
              <span className={`help-questions-dot is-${row.outcome}`} aria-hidden />
              {OUTCOME[row.outcome]}
            </span>
          </button>
        ))
      )}
    </div>
  );
}
