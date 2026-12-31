import { useCallback, useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ApiError, fetchSharedAttachmentObjectUrl, getSharedSession, type SharedAsk, type SharedRoot } from '../api';
import Markdown from '../components/Markdown';
import { PublicShell } from '../components/PublicShell';
import { AttachmentImage, AttachmentResolverContext } from '../components/Transcript';
import { askExchanges, citationOf, parseAnswer } from '../lib/help/helpAsk';
import { useLocale } from '../lib/locale';
import { SharedUnavailable } from './SharedSessionPage';
import '../components/help/HelpAsk.css';
import './SharedAskPage.css';

type AskRoot = Extract<SharedRoot, { kind: 'ASK' }>;

/** How often the page reads the conversation again: while an answer is being written, and otherwise. */
const WORKING_POLL_MS = 3_000;
const IDLE_POLL_MS = 30_000;

/**
 * `/s/<token>` for a conversation with the Orbit Assistant (docs/share-links-design.md §11): its questions and answers,
 * read-only. It follows the conversation as the dialog promises; those reads go as the owner's Preview does, so one
 * visitor is one view. What an answer cites is named, not linked: the Help center is read signed in.
 */
export function SharedAskPage({ token, data }: { token: string; data: AskRoot }) {
  const { t } = useLocale();
  const live = useQuery({
    queryKey: ['shared', token, 'ask'],
    // Drawn outside the control-plane stream, as every share page: no event reaches it.
    meta: { entities: ['session'], sessionReach: 'none' },
    queryFn: async () => (await getSharedSession(token, { limit: 1, preview: true })) as unknown as AskRoot,
    initialData: data,
    staleTime: IDLE_POLL_MS,
    retry: false,
    refetchInterval: (q) => (q.state.data?.root.working ? WORKING_POLL_MS : IDLE_POLL_MS),
  });
  const ask = live.data.root;
  const resolve = useCallback((id: string) => fetchSharedAttachmentObjectUrl(token, id), [token]);
  useEffect(() => {
    const prev = document.title;
    document.title = `${ask.title} — Orbit`;
    return () => {
      document.title = prev;
    };
  }, [ask.title]);
  // Turned off while it was being read.
  if (live.error instanceof ApiError && live.error.status === 404) return <SharedUnavailable />;
  return (
    <PublicShell crumbs={[{ label: t('common.guideTitle') }]}>
      <h1 className="share-ask-title">{ask.title}</h1>
      <AttachmentResolverContext.Provider value={resolve}>
        <Exchanges ask={ask} />
      </AttachmentResolverContext.Provider>
    </PublicShell>
  );
}

function Exchanges({ ask }: { ask: SharedAsk }) {
  const { t } = useLocale();
  const exchanges = useMemo(() => askExchanges(ask.messages), [ask.messages]);
  return (
    <div className="share-ask">
      {exchanges.map((exchange, i) => (
        <div className="help-ask-exchange" key={exchange.index}>
          <div className="help-ask-question">
            {exchange.images.length > 0 && (
              <div className="help-ask-images">{exchange.images.map((id) => <AttachmentImage key={id} id={id} variant="chip" />)}</div>
            )}
            {exchange.question}
          </div>
          {exchange.answer ? (
            <Answer text={exchange.answer} />
          ) : ask.working && i === exchanges.length - 1 ? (
            <div className="help-ask-working">{t('common.helpAskLooking')}</div>
          ) : (
            <div className="help-ask-working">{t('common.sharedAskNoAnswer')}</div>
          )}
        </div>
      ))}
    </div>
  );
}

const keepCitations = (url: string) => (url.startsWith('cite:') ? url : defaultUrlTransform(url));

const COMPONENTS: Components = {
  a: ({ href, children }) => {
    const n = citationOf(href);
    if (n !== null) return <span className="help-ask-cite is-static">{n}</span>;
    if (typeof href === 'string' && /^https?:\/\//u.test(href)) return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
    return <>{children}</>;
  },
};

function Answer({ text }: { text: string }) {
  const { t } = useLocale();
  const parsed = useMemo(() => parseAnswer(text), [text]);
  return (
    <div className="help-ask-answer">
      <div className="help-ask-answer-body md">
        <Markdown remarkPlugins={[remarkGfm]} urlTransform={keepCitations} components={COMPONENTS}>
          {parsed.body}
        </Markdown>
      </div>
      {parsed.sources.length > 0 && (
        <ol className="help-ask-sources" aria-label={t('common.helpAskSourcesAria')}>
          {parsed.sources.map((s) => (
            <li key={s.n}>
              <span className="help-ask-cite is-static" aria-hidden>{s.n}</span>
              <span className="share-ask-source">{s.title}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
