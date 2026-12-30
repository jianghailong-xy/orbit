import { guideObjectLabel, type FeedbackUnread } from '@orbit/shared';
import { createPortal } from 'react-dom';
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RightOutlined } from '@ant-design/icons';
import { HeaderBackIcon, HeaderCloseIcon, HeaderHistoryIcon, HeaderNewIcon } from './SessionHeaderIcons';
import { SidePanel } from './ui/SidePanel';
import { PANEL_BREAKPOINT, useSideFit } from '../lib/panelLayout';
import { useHelpPanelWidth } from '../lib/helpPanelWidth';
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
import { QuestionRow } from '../pages/help/HelpQuestionsPage';
import { Spinner } from './ui/Spinner';
import { Tooltip } from './ui/Tooltip';
import './HelpDrawer.css';
import './GuidePanel.css';

/**
 * The guide's own panel (board docs/mocks/guide-in-ask/04 ④): docked at the window's right, 380 wide until dragged, in the same
 * slot and frame as the help drawer — a citation opens the Help center over it, and closing that comes back. The header
 * is the ✦ mark and "Orbit Assistant", new conversation (＋), past conversations (◷), close.
 * Underneath it is the help center's Ask, unchanged: the same API, read-only.
 * Drawn by each window that has it — the app shell, Settings, Admin and /help — from the state `GuideProvider` keeps.
 */
export function GuidePanel() {
  return useGuide().open ? <OpenGuidePanel /> : null;
}

function OpenGuidePanel() {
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
        {below?.backLabel && (
          <Tooltip content={t('common.helpDrawerBackTo', { label: below.backLabel })}>
            <button type="button" className="help-drawer-icon" aria-label={t('common.helpDrawerBackTo', { label: below.backLabel })} onClick={back}>
              <HeaderBackIcon />
            </button>
          </Tooltip>
        )}
        <h2 className="help-drawer-title guide-panel-title">
          <span className="guide-mark" aria-hidden>✦</span>
          {t('common.guideTitle')}
        </h2>
        <Tooltip content={t('common.guideNewConversation')}>
          <button type="button" className="help-drawer-icon" aria-label={t('common.guideNewConversation')} onClick={guide.newConversation}>
            <HeaderNewIcon />
          </button>
        </Tooltip>
        <Tooltip content={historyLabel}>
          <button
            type="button"
            className="help-drawer-icon guide-history-button"
            aria-label={historyLabel}
            aria-pressed={guide.history}
            onClick={() => guide.showHistory(!guide.history)}
          >
            <HeaderHistoryIcon />
            {unreadCount > 0 && <span className="guide-unread-dot" aria-hidden />}
          </button>
        </Tooltip>
        <Tooltip content={t('common.close')}>
          <button type="button" className="help-drawer-icon" aria-label={t('common.guideClose')} onClick={guide.closeGuide}>
            <HeaderCloseIcon />
          </button>
        </Tooltip>
      </header>
      {!guide.history && unread && unread.reports.length > 0 && (
        <UnreadReports
          reports={unread.reports}
          onOpen={({ askId, feedbackId }) => {
            if (guide.askSession !== askId) guide.setGuideSession(askId);
            showGuideFeedback(feedbackId);
          }}
        />
      )}
      <div className="help-drawer-body">
        {guide.history ? (
          <GuideHistory unread={unread?.reports ?? []} onPick={(id) => { panelOwnsFocusRef.current = true; guide.setGuideSession(id); }} />
        ) : guide.askSession ? (
          // ＋ in the header starts a new one, so the conversation needs no way back of its own.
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

/** ◷ past conversations (board 04 ④ ①): the account's earlier ones, newest first; one picked continues in the panel. */
function GuideHistory({ unread, onPick }: { unread: FeedbackUnread[]; onPick: (askId: string) => void }) {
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
            <QuestionRow key={row.id} row={row} unread={unread.some((report) => report.askId === row.id)} onOpen={() => onPick(row.id)} />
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
