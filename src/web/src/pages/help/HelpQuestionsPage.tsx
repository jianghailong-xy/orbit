import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { formatUiDate, type HelpAskOutcome, type HelpAskRow, type UiLanguage } from '@orbit/shared';
import { Spinner } from '../../components/ui/Spinner';
import { AskConversation } from '../../components/help/HelpAsk';
import '../../components/help/HelpAsk.css';
import { helpAskListQuery } from '../../lib/help/helpAsk';
import { openHelpDrawer } from '../../lib/help/openHelpDrawer';
import { routeId } from '../../lib/idCodec';
import { englishTranslator, useLocale, type Translator } from '../../lib/locale';
import { useDocumentTitle } from './useDocumentTitle';

const OUTCOME_KEY: Record<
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
  const { t, resolved } = useLocale();
  useDocumentTitle(t('common.helpNavYourQuestions'));
  const navigate = useNavigate();
  const list = useQuery(helpAskListQuery());
  const rows = list.data?.questions ?? [];
  return (
    <div className="help-column">
      <div className="help-questions-head">
        <div>
          <h1 className="help-title">{t('common.helpNavYourQuestions')}</h1>
          <p className="help-sub">{t('common.helpQuestionsSub')}</p>
        </div>
        <button type="button" className="help-ask-pill" onClick={() => openHelpDrawer({ tab: 'ask', askSession: null })}>
          {t('common.helpAskButton')}
        </button>
      </div>
      {list.isPending ? (
        <Spinner aria-busy="true" />
      ) : rows.length === 0 ? (
        <p className="help-sub">{t('common.helpQuestionsEmpty')}</p>
      ) : (
        <div className="help-questions-list">
          {rows.map((row) => (
            <button
              key={row.id}
              type="button"
              className="help-questions-row"
              data-row-focus=""
              data-help-question={row.id}
              onClick={() => navigate(`/help/questions/${row.id}`)}
            >
              <span>
                <span>{row.title}</span>
                <br />
                <span className="help-questions-sub">{questionLine(row, new Date(), t, resolved)}</span>
              </span>
              <span className="help-questions-outcome">
                <span className={`help-questions-dot is-${row.outcome}`} aria-hidden />
                {t(OUTCOME_KEY[row.outcome])}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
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
