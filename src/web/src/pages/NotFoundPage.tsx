import { useHref, useLinkClickHandler } from 'react-router-dom';
import { LinkButton } from '../components/ui/Button';
import { Result } from '../components/ui/Result';
import { useLocale } from '../lib/locale';

/** An address no route answers, signed in or out: it says so, and links back to the home page. */
export function NotFoundPage() {
  const { t } = useLocale();
  const home = useHref('/');
  const goHome = useLinkClickHandler<HTMLAnchorElement>('/');
  return (
    <Result
      status="404"
      title={t('common.pageNotFound')}
      subTitle={t('common.pageNotFoundDetail')}
      extra={<LinkButton variant="primary" href={home} onClick={goHome}>{t('common.goHome')}</LinkButton>}
    />
  );
}
