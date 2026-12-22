import { createContext, useContext } from 'react';
import type { GuideFailure } from '@orbit/shared';
import { useGuide } from '../../lib/guide';
import { useGuideAvailable } from '../../lib/guideSwitch';
import { ERROR_ARTICLE } from '../../lib/help/drawerArticles';
import { useHelpDrawer } from '../../lib/helpDrawer';
import { useLocale } from '../../lib/locale';

/**
 * An error card's "Learn more →" (board docs/mocks/help-center/01-web.png ① note 5): opens the help drawer at the
 * article about the error, beside the page, rather than leaving it.
 */
export function HelpLearnMore({ slug }: { slug: string }) {
  const { t } = useLocale();
  const help = useHelpDrawer();
  return (
    <button type="button" className="re-link help-learn-more" data-help-article={slug} onClick={() => help.openHelp({ slug })}>
      {t('common.helpLearnMore')}
    </button>
  );
}

/** Session transcript cards inherit the selected session. Rows in lists supply their own identity. */
export const GuideSession = createContext<string | null>(null);
type ObjectRef = Pick<GuideFailure, 'objectKind' | 'objectId'>;

export function WhyFailure({ error, object }: { error: GuideFailure['failureKind']; object?: ObjectRef }) {
  const sessionId = useContext(GuideSession);
  const guide = useGuide();
  const ref = object ?? (sessionId ? { objectKind: 'session' as const, objectId: sessionId } : null);
  if (!ref || !guide.enabled) return null;
  return <WhyButton failure={{ ...ref, failureKind: error }} />;
}

/** ✦ Why?, drawn only on a server that has a guide (lib/guideSwitch: its DeepSeek key, §8 Q1 = A). */
function WhyButton({ failure }: { failure: GuideFailure }) {
  const { t } = useLocale();
  const guide = useGuide();
  if (!useGuideAvailable()) return null;
  return (
    <button type="button" className="guide-pill" onClick={() => guide.explainFailure({ ...failure })}>
      {t('common.guideWhy')}
    </button>
  );
}

export function HelpForError({ error, object }: { error?: keyof typeof ERROR_ARTICLE; object?: ObjectRef }) {
  return error ? <><HelpLearnMore slug={ERROR_ARTICLE[error]} /><WhyFailure error={error} object={object} /></> : null;
}
