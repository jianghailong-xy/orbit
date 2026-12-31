import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { formatUiDate, type HelpAskOutcome, type HelpAskRow, type UiLanguage } from '@orbit/shared';
import { Spinner } from '../../components/ui/Spinner';
import { AskConversation } from '../../components/help/HelpAsk';
import '../../components/help/HelpAsk.css';
import { useGuide } from '../../lib/guide';
import { useGuideAvailable } from '../../lib/guideSwitch';
import { feedbackUnreadQuery, helpAskListQuery } from '../../lib/help/helpAsk';
import { routeId } from '../../lib/idCodec';
import { englishTranslator, useLocale, type Translator } from '../../lib/locale';
import { useDocumentTitle } from './useDocumentTitle';

export const OUTCOME_KEY: Record<
  HelpAskOutcome,
  'common.helpOutcomeAnswered' | 'common.helpOutcomeWorking' | 'common.helpOutcomeFailed' | 'common.helpOutcomeWithAdmin'
> = {
  answered: 'common.helpOutcomeAnswered',
  working: 'common.helpOutcomeWorking',
  failed: 'common.helpOutcomeFailed',
  'with-admin': 'common.helpOutcomeWithAdmin',
};

/** "Today 13:02", "Nov 12": when a question was asked, as the board writes it. */
export function askedAt(
  iso: string,
  now = new Date(),
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string {
  const at = new Date(iso);
  if (at.toDateString() === now.toDateString()) {
    const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return t('common.helpAskedToday', { time });
  }
  return formatUiDate(at, locale, {
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** One row's second line: when, where it was asked from, and how it ended (or who it was sent to). */
export function questionLine(
  row: HelpAskRow,
  now = new Date(),
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string {
  const outcomeWord = t(OUTCOME_KEY[row.outcome]);
  const ended = row.sentTo
    ? t('common.helpQuestionSentTo', { name: row.sentTo })
    : locale === 'en'
      ? outcomeWord.toLowerCase()
      : outcomeWord;
  return [askedAt(row.createdAt, now, t, locale), row.origin ? t('common.helpQuestionFrom', { origin: row.origin }) : null, ended]
    .filter(Boolean)
    .join(' · ');
}

/**
 * /help → Your questions (docs/mocks/help-center board 02 ④): every Ask the person started, newest first — the first
 * question as its title, the page it was asked from, and how it ended. Opening one continues it here.
 */
export function HelpQuestionsPage() {
  const { t } = useLocale();
  useDocumentTitle(t('common.helpNavYourQuestions'));
  const navigate = useNavigate();
  const guide = useGuide();
  const guideAvailable = useGuideAvailable();
  const list = useQuery(helpAskListQuery());
  const unread = useQuery(feedbackUnreadQuery()).data?.reports ?? [];
  const rows = list.data?.questions ?? [];
  return (
    <div className="help-column">
      <div className="help-questions-head">
        <div>
          <h1 className="help-title">{t('common.helpNavYourQuestions')}</h1>
          <p className="help-sub">{t('common.helpQuestionsSub')}</p>
        </div>
        {guideAvailable && (
          <button type="button" className="help-ask-pill" onClick={() => guide.openGuide({ askSession: null })}>
            {t('common.helpAskButton')}
          </button>
        )}
      </div>
      {list.isPending ? (
        <Spinner aria-busy="true" />
      ) : rows.length === 0 ? (
        <p className="help-sub">
          {t('common.helpQuestionsEmpty')}{guideAvailable && ' ' + t('common.helpQuestionsEmptyHint')}
        </p>
      ) : (
        <div className="help-questions-list">
          {rows.map((row) => (
            <QuestionRow key={row.id} row={row} unread={unread.some((report) => report.askId === row.id)} onOpen={() => navigate(`/help/questions/${row.id}`)} />
          ))}
        </div>
      )}
    </div>
  );
}

/** One question in a list of them: its title, when and where it was asked, and how it ended. Also the guide's ◷ list. `unread`: a report sent from it has news. */
export function QuestionRow({ row, unread = false, onOpen }: { row: HelpAskRow; unread?: boolean; onOpen: () => void }) {
  const { t, resolved } = useLocale();
  return (
    <button type="button" className="help-questions-row" data-row-focus="" data-help-question={row.id} onClick={onOpen}>
      <span>
        <span>{unread && <span className="help-questions-unread" role="img" aria-label={t('common.feedbackNew')} />}{row.title}</span>
        <br />
        <span className="help-questions-sub">{questionLine(row, new Date(), t, resolved)}</span>
      </span>
      <span className="help-questions-outcome">
        <span className={`help-questions-dot is-${row.outcome}`} aria-hidden />
        {t(OUTCOME_KEY[row.outcome])}
      </span>
    </button>
  );
}

/** /help/questions/:id: one Ask, continued in place. */
export function HelpQuestionPage() {
  const { t } = useLocale();
  const { id = '' } = useParams();
  const askId = routeId(id) ?? id;
  const navigate = useNavigate();
  useDocumentTitle(t('common.helpNavYourQuestions'));
  return (
    <div className="help-column">
      <nav className="help-breadcrumb" aria-label={t('common.helpBreadcrumb')}>
        <Link to="/help/questions">{t('common.helpNavYourQuestions')}</Link>
      </nav>
      <div className="help-questions-thread">
        <AskConversation askId={askId} onOpenArticle={(_slug, path) => navigate(path)} />
      </div>
    </div>
  );
}
