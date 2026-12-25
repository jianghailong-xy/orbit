import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { HelpAskOutcome, HelpAskRow } from '@orbit/shared';
import { Spinner } from '../../components/ui/Spinner';
import { AskConversation } from '../../components/help/HelpAsk';
import '../../components/help/HelpAsk.css';
import { useGuide } from '../../lib/guide';
import { useGuideAvailable } from '../../lib/guideSwitch';
import { helpAskListQuery } from '../../lib/help/helpAsk';
import { routeId } from '../../lib/idCodec';
import { useDocumentTitle } from './useDocumentTitle';

const OUTCOME: Record<HelpAskOutcome, string> = {
  answered: 'Answered',
  working: 'Working',
  failed: 'Did not finish',
  'with-admin': 'With your admin',
};

/** "Today 13:02", "Nov 12": when a question was asked, as the board writes it. */
export function askedAt(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (at.toDateString() === now.toDateString()) {
    return `Today ${at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
  }
  return at.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** One row's second line: when, where it was asked from, and how it ended (or who it was sent to). */
export function questionLine(row: HelpAskRow, now = new Date()): string {
  const ended = row.sentTo ? `sent to ${row.sentTo}` : OUTCOME[row.outcome].toLowerCase();
  return [askedAt(row.createdAt, now), row.origin ? `from ${row.origin}` : null, ended]
    .filter(Boolean)
    .join(' · ');
}

/**
 * /help → Your questions (docs/mocks/help-center board 02 ④): every Ask the person started, newest first — the first
 * question as its title, the page it was asked from, and how it ended. Opening one continues it here.
 */
export function HelpQuestionsPage() {
  useDocumentTitle('Your questions');
  const navigate = useNavigate();
  const guide = useGuide();
  const guideAvailable = useGuideAvailable();
  const list = useQuery(helpAskListQuery());
  const rows = list.data?.questions ?? [];
  return (
    <div className="help-column">
      <div className="help-questions-head">
        <div>
          <h1 className="help-title">Your questions</h1>
          <p className="help-sub">Every conversation you started with the assistant.</p>
        </div>
        {guideAvailable && (
          <button type="button" className="help-ask-pill" onClick={() => guide.openGuide({ askSession: null })}>
            ✦ Ask the assistant
          </button>
        )}
      </div>
      {list.isPending ? (
        <Spinner aria-busy="true" />
      ) : rows.length === 0 ? (
        <p className="help-sub">
          You haven't asked the assistant anything yet.{guideAvailable && ' Press Ask the assistant, or ✦ beside your avatar in Orbit.'}
        </p>
      ) : (
        <div className="help-questions-list">
          {rows.map((row) => (
            <QuestionRow key={row.id} row={row} onOpen={() => navigate(`/help/questions/${row.id}`)} />
          ))}
        </div>
      )}
    </div>
  );
}

/** One question in a list of them: its title, when and where it was asked, and how it ended. Also the guide's ◷ list. */
export function QuestionRow({ row, onOpen }: { row: HelpAskRow; onOpen: () => void }) {
  return (
    <button type="button" className="help-questions-row" data-row-focus="" data-help-question={row.id} onClick={onOpen}>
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
  );
}

/** /help/questions/:id: one Ask, continued in place. */
export function HelpQuestionPage() {
  const { id = '' } = useParams();
  const askId = routeId(id) ?? id;
  const navigate = useNavigate();
  useDocumentTitle('Your questions');
  return (
    <div className="help-column">
      <nav className="help-breadcrumb" aria-label="Breadcrumb">
        <Link to="/help/questions">Your questions</Link>
      </nav>
      <div className="help-questions-thread">
        <AskConversation askId={askId} onOpenArticle={(_slug, path) => navigate(path)} />
      </div>
    </div>
  );
}
