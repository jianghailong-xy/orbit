import { SettingOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { Button } from './ui/Button';
import { PHONE_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import { wikiSettingsPath } from '../lib/wikiReviewMode';
import { useLocale } from '../lib/locale';
import { currentTranslator } from '../lib/localeState';

/**
 * The Wiki head's way into the space's settings (mock 11 ①): `⚙ Settings` beside Share, and the
 * gear alone on a phone, where the head keeps its buttons to their icons (mock 12 ①).
 */
export function WikiSettingsButton({ spaceSlug }: { spaceSlug: string }) {
  useLocale();
  const navigate = useNavigate();
  const phone = useMediaQuery(PHONE_QUERY);
  return (
    <Button icon={<SettingOutlined />} aria-label={currentTranslator().t('wiki.settings')} onClick={() => navigate(wikiSettingsPath(spaceSlug))}>
      {phone ? null : currentTranslator().t('wiki.settings')}
    </Button>
  );
}
