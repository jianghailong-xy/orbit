import { formatUiDate, guideObjectLabel, type FeedbackUnread, type UiLanguage } from '@orbit/shared';
import { createPortal } from 'react-dom';
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RightOutlined } from '@ant-design/icons';
import { ConversationIcon, HeaderBackIcon, HeaderHistoryIcon, HeaderNewIcon, HeaderShareIcon } from './SessionHeaderIcons';
import { ShareModal } from './ShareModal';
import { Popover } from './ui/Popover';
import { SidePanel } from './ui/SidePanel';
import { PANEL_BREAKPOINT, useSideFit } from '../lib/panelLayout';
import { useHelpPanelWidth } from '../lib/helpPanelWidth';
import { useIsMobile } from '../lib/useMediaQuery';
import { useRightSlot } from '../lib/rightSlot';
import { useLocale } from '../lib/locale';
import { useGuide } from '../lib/guide';
import { useGuideAvailable } from '../lib/guideSwitch';
import { useHelpDrawer } from '../lib/helpDrawer';
import { feedbackUnreadCount, feedbackUnreadQuery, HELP_ASK_QUESTION_CHARS, helpAskListQuery } from '../lib/help/helpAsk';
import { FEEDBACK_STATUS_KEY } from './help/FeedbackParts';
import { showGuideFeedback } from './help/GuideFeedback';
import { AskConversation, NewAsk, isCoarsePointer, type ComposerAutoFocus } from './help/HelpAsk';
import type { ComposerImage } from './WorkspaceView';
import { OUTCOME_KEY } from '../pages/help/HelpQuestionsPage';
import { Spinner } from './ui/Spinner';
import { Tooltip } from './ui/Tooltip';
import './HelpDrawer.css';
import './GuidePanel.css';

/**
 * The guide's own panel (board docs/mocks/guide-in-ask/04 ④): docked at the window's right, 380 wide until dragged, in the same
 * slot and frame as the help drawer — a citation opens the Help center over it, and closing that comes back. The header
 * is the ✦ mark and "Orbit Assistant", Share, and past conversations (◷), a card over the conversation that also starts a
 * new one (board docs/mocks/assistant-history 02). `besideNav`: the page has the navigation whose ✦ closes the panel.
 * Underneath it is the help center's Ask, unchanged: the same API, read-only.
 * Drawn by each window that has it — the app shell, Settings, Admin and /help — from the state `GuideProvider` keeps.
 */
export function GuidePanel({ besideNav = false }: { besideNav?: boolean }) {
  return useGuide().open ? <OpenGuidePanel besideNav={besideNav} /> : null;
}

/** Esc hands focus back to ◷; a conversation picked or started there leaves it to that conversation's box. */
const escapeOnly = (closeType: string) => closeType === 'keyboard';

function OpenGuidePanel({ besideNav }: { besideNav: boolean }) {
  const { t } = useLocale();
  const panelElRef = useRef<HTMLElement | null>(null);
  const [row, setRow] = useState<HTMLElement | null>(null);
  const attach = useCallback((el: HTMLElement | null) => {
    if (el) panelElRef.current = el;
    setRow(el?.parentElement ?? null);
  }, []);
  const mode = useSideFit(row, { width: 380, keepMain: 320, dockAt: PANEL_BREAKPOINT.helpDock });
  const { width, resize } = useHelpPanelWidth();
  const guide = useGuide();
  const help = useHelpDrawer();
  const { top, below, back } = useRightSlot();
  const host = top?.host;
  const narrow = useIsMobile();
  // The ✦ that opened the panel closes it, where the navigation shows it; anywhere else the panel has its own way back.
  const backLabel = below?.backLabel
    ? t('common.helpDrawerBackTo', { label: below.backLabel })
    : !besideNav || narrow ? t('common.guideClose') : null;
  const [sharing, setSharing] = useState<string | null>(null);
  const shareButton = useRef<HTMLButtonElement>(null);
  const failure = guide.failure;
  const unread = useQuery(feedbackUnreadQuery()).data;
  const unreadCount = feedbackUnreadCount(unread);
  const historyLabel = unreadCount > 0 ? t('common.guideHistoryUnread', { count: unreadCount }) : t('common.guideHistory');
  const draftKey = guide.askSession ? `ask:${guide.askSession}` : `new:${guide.draft}`;
  const initialText = guide.askSession ? '' : (guide.query ?? '').slice(0, HELP_ASK_QUESTION_CHARS);
  const [drafts, setDrafts] = useState<Record<string, GuideAskDraft>>({});
  const draft = drafts[draftKey] ?? emptyGuideAskDraft(initialText);
  const draftText = draft.text;
  const setDraftText = useCallback<Dispatch<SetStateAction<string>>>((next) => {
    setDrafts((current) => {
      const previous = current[draftKey] ?? emptyGuideAskDraft(initialText);
      const text = typeof next === 'function' ? next(previous.text) : next;
      return {
        ...current,
        [draftKey]: {
          ...previous,
          text,
          selectionStart: Math.min(previous.selectionStart, text.length),
          selectionEnd: Math.min(previous.selectionEnd, text.length),
        },
      };
    });
  }, [draftKey, initialText]);
  const setDraftImages = useCallback<Dispatch<SetStateAction<ComposerImage[]>>>((next) => {
    setDrafts((current) => {
      const previous = current[draftKey] ?? emptyGuideAskDraft(initialText);
      return { ...current, [draftKey]: { ...previous, images: typeof next === 'function' ? next(previous.images) : next } };
    });
  }, [draftKey, initialText]);
  const updateDraft = useCallback((update: Partial<GuideAskDraft>) => {
    setDrafts((current) => ({
      ...current,
      [draftKey]: { ...(current[draftKey] ?? emptyGuideAskDraft(initialText)), ...update },
    }));
  }, [draftKey, initialText]);
  const openArticle = (slug: string) => help.openHelp({ slug });
  const panelOwnsFocusRef = useRef(false);
  const lastOpenSeqRef = useRef<number | null>(null);
  if (lastOpenSeqRef.current !== guide.openSeq) {
    lastOpenSeqRef.current = guide.openSeq;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    panelOwnsFocusRef.current =
      !active ||
      active === document.body ||
      active === document.documentElement ||
      !!panelElRef.current?.contains(active) ||
      (!(active instanceof HTMLTextAreaElement) &&
        !(active instanceof HTMLInputElement) &&
        !(active as HTMLElement).isContentEditable);
  }
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as Node | null;
      if (!target || target === document.body || target === document.documentElement) return;
      panelOwnsFocusRef.current = !!panelElRef.current?.contains(target);
    };
    const onFocusOut = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target || !panelElRef.current?.contains(target)) return;
      queueMicrotask(() => {
        if (!target.isConnected || (target as HTMLTextAreaElement).disabled) return;
        const active = document.activeElement;
        if (!active || !panelElRef.current?.contains(active)) {
          panelOwnsFocusRef.current = false;
        }
      });
    };
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    return () => {
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
    };
  }, []);
  const syncComposerFocus = useCallback<ComposerAutoFocus>((field, { disabled }) => {
    if (!field || disabled || !panelOwnsFocusRef.current) return;
    if (isCoarsePointer()) {
      panelOwnsFocusRef.current = false;
      return;
    }
    if (field.ownerDocument.activeElement !== field) {
      field.focus();
    }
  }, []);
  const panel = (
    <SidePanel ref={attach} className="guide-panel" style={host ? { width: '100%', height: '100%' } : undefined} mode={host ? 'docked' : mode} width={!host && mode === 'docked' ? width : undefined} resize={host ? undefined : resize} label={t('common.guideTitle')} onClose={guide.closeGuide}>
      <header className="help-drawer-head">
        {backLabel && (
          <Tooltip content={backLabel}>
            <button type="button" className="help-drawer-icon guide-back" aria-label={backLabel} onClick={below?.backLabel ? back : guide.closeGuide}>
              <HeaderBackIcon />
            </button>
          </Tooltip>
        )}
        <h2 className="help-drawer-title guide-panel-title">
          <span className="guide-mark" aria-hidden>✦</span>
          {t('common.guideTitle')}
        </h2>
        {guide.askSession && (
          <Tooltip content={t('sessions.listShareEllipsis')}>
            <button ref={shareButton} type="button" className="help-drawer-icon" aria-label={t('sessions.listShareEllipsis')} onClick={() => setSharing(guide.askSession)}>
              <HeaderShareIcon />
            </button>
          </Tooltip>
        )}
        <Popover
          side="bottom"
          align="end"
          arrow={false}
          title={null}
          popupClassName="guide-history"
          open={guide.history}
          onOpenChange={guide.showHistory}
          returnFocus={escapeOnly}
          trigger={
            <button type="button" className="help-drawer-icon guide-history-button" aria-label={historyLabel}>
              <HeaderHistoryIcon />
              {unreadCount > 0 && <span className="guide-unread-dot" aria-hidden />}
            </button>
          }
        >
          <GuideHistory
            unread={unread?.reports ?? []}
            current={guide.askSession}
            onPick={(id) => { panelOwnsFocusRef.current = true; guide.setGuideSession(id); }}
            onNew={() => { panelOwnsFocusRef.current = true; guide.newConversation(); }}
          />
        </Popover>
      </header>
      {unread && unread.reports.length > 0 && (
        <UnreadReports
          reports={unread.reports}
          onOpen={({ askId, feedbackId }) => {
            if (guide.askSession !== askId) guide.setGuideSession(askId);
            showGuideFeedback(feedbackId);
          }}
        />
      )}
      <div className="help-drawer-body">
        {guide.askSession ? (
          // ＋ in the past conversations starts a new one, so the conversation needs no way back of its own.
          <AskConversation
            key={guide.askSession}
            onAutoFocus={syncComposerFocus}
            onDetach={guide.newConversation}
            askId={guide.askSession}
            onOpenArticle={openArticle}
            draftText={draftText}
            onDraftTextChange={setDraftText}
            draftImages={draft.images}
            onDraftImagesChange={setDraftImages}
            draftSelection={{ start: draft.selectionStart, end: draft.selectionEnd, direction: draft.selectionDirection }}
            onDraftSelectionChange={(selection) => updateDraft({ selectionStart: selection.start, selectionEnd: selection.end, selectionDirection: selection.direction })}
            sending={draft.sending}
            onSendingChange={(sending) => updateDraft({ sending })}
          />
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
          <NewAsk
            key={guide.draft}
            onAutoFocus={syncComposerFocus}
            query={guide.query}
            article={guide.article}
            draftText={draftText}
            onDraftTextChange={setDraftText}
            draftImages={draft.images}
            onDraftImagesChange={setDraftImages}
            draftSelection={{ start: draft.selectionStart, end: draft.selectionEnd, direction: draft.selectionDirection }}
            onDraftSelectionChange={(selection) => updateDraft({ selectionStart: selection.start, selectionEnd: selection.end, selectionDirection: selection.direction })}
            chipRemoved={draft.chipRemoved}
            onChipRemovedChange={(removed) => updateDraft({ chipRemoved: removed })}
            sending={draft.sending}
            onSendingChange={(sending) => updateDraft({ sending })}
            onAsked={(id) => guide.setGuideSession(id, { openSeq: guide.openSeq, draft: guide.draft })}
          />
        )}
      </div>
      {sharing && <ShareModal open onClose={() => setSharing(null)} kind="ASK" rootId={sharing} returnFocus={shareButton} />}
    </SidePanel>
  );
  return host ? createPortal(panel, host) : panel;
}

interface GuideAskDraft {
  text: string;
  images: ComposerImage[];
  chipRemoved: boolean;
  selectionStart: number;
  selectionEnd: number;
  selectionDirection: 'forward' | 'backward' | 'none';
  sending: boolean;
}

function emptyGuideAskDraft(text: string): GuideAskDraft {
  return { text, images: [], chipRemoved: false, selectionStart: text.length, selectionEnd: text.length, selectionDirection: 'none', sending: false };
}

/** The reports with updates the person has not read (board 11 part 1), above whatever the panel shows. */
function UnreadReports({ reports, onOpen }: { reports: FeedbackUnread[]; onOpen: (report: FeedbackUnread) => void }) {
  const { t } = useLocale();
  return (
    <div className="guide-unread">
      {reports.map((report) => (
        <button key={report.feedbackId} type="button" className="guide-unread-row" data-row-focus="" onClick={() => onOpen(report)}>
          <span className="guide-unread-dot" aria-hidden />
          <span className="guide-unread-words">
            <b>
              {report.status
                ? t('common.feedbackUnreadStatus', { status: t(FEEDBACK_STATUS_KEY[report.status]), title: report.title })
                : t('common.feedbackUnreadUpdate', { title: report.title })}
            </b>
            {report.note && <span>{report.note}</span>}
          </span>
          <RightOutlined aria-hidden />
        </button>
      ))}
    </div>
  );
}

/** ◷ past conversations (board docs/mocks/assistant-history 02 ①): the account's earlier ones, newest first, in a card
 *  under the button; one picked continues in the panel, and ＋ starts a new one. */
function GuideHistory({ unread, current, onPick, onNew }: {
  unread: FeedbackUnread[];
  current: string | null;
  onPick: (askId: string) => void;
  onNew: () => void;
}) {
  const { t, resolved } = useLocale();
  const list = useQuery(helpAskListQuery());
  const rows = list.data?.questions ?? [];
  return (
    <section aria-label={t('common.guideHistory')} data-guide-history>
      <div className="guide-history-head">
        <span>{t('common.guideHistory')}</span>
        <Tooltip content={t('common.guideNewConversation')}>
          <button type="button" aria-label={t('common.guideNewConversation')} onClick={onNew}>
            <HeaderNewIcon />
          </button>
        </Tooltip>
      </div>
      {list.isPending ? (
        <Spinner className="help-pane-loading" aria-busy="true" />
      ) : rows.length === 0 ? (
        <p className="guide-history-empty">{t('common.guideNoConversations')}</p>
      ) : (
        <div className="guide-history-list">
          {rows.map((row) => (
            <button
              key={row.id}
              type="button"
              className="guide-history-row"
              data-row-focus=""
              data-help-question={row.id}
              aria-current={row.id === current || undefined}
              onClick={() => onPick(row.id)}
            >
              <ConversationIcon />
              <Tooltip content={row.title} truncatedOnly side="left">
                <span className="guide-history-title">{row.title}</span>
              </Tooltip>
              {unread.some((report) => report.askId === row.id) && (
                <span className="guide-unread-dot" role="img" aria-label={t('common.feedbackNew')} />
              )}
              {/* Only what did not simply end is said; it takes the time's place. */}
              <span className="guide-history-when">
                {row.outcome === 'answered' ? rowTime(row.createdAt, resolved) : t(OUTCOME_KEY[row.outcome])}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/** Today's by the clock, an earlier one by its day. */
function rowTime(iso: string, locale: UiLanguage, now = new Date()): string {
  const at = new Date(iso);
  if (at.toDateString() === now.toDateString()) return at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return formatUiDate(at, locale, {
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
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
