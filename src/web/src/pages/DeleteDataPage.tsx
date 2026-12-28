import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { renderSegments, useLocale } from '../lib/locale';
import { PRIVACY_EMAIL, PublicDocument } from './PrivacyPage';

/**
 * How to delete some or all of an account's data while keeping the account, at /delete-data: the page Google Play's
 * Data safety form links to as the app's delete data URL. What it says follows the server: a session moved to Trash
 * is purged after TRASH_RETENTION_DAYS (reaper.service.ts) or at once by Delete Permanently; Drive's Trash keeps a
 * file until it is deleted for good or Trash is emptied; tasks, empty projects and keys are deleted outright.
 */
export function DeleteDataPage() {
  const { t, segments } = useLocale();
  const strong = { 0: (c: ReactNode) => <strong>{c}</strong> };
  return (
    <PublicDocument title={t('auth.deleteDataTitle')} localized>
      <h1>{t('auth.deleteDataTitle')}</h1>
      <p>{t('auth.deleteDataIntro')}</p>

      <h2>{t('auth.deleteDataYourselfTitle')}</h2>
      <ul>
        <li>{renderSegments(segments('auth.deleteDataSessions'), strong)}</li>
        <li>{renderSegments(segments('auth.deleteDataFiles'), strong)}</li>
        <li>{renderSegments(segments('auth.deleteDataTasks'), strong)}</li>
        <li>{renderSegments(segments('auth.deleteDataProfile'), strong)}</li>
        <li>{renderSegments(segments('auth.deleteDataKeys'), strong)}</li>
        <li>{renderSegments(segments('auth.deleteDataWorkspaces'), strong)}</li>
      </ul>

      <h2>{t('auth.deleteDataAskTitle')}</h2>
      <p>
        {renderSegments(segments('auth.deleteDataAskBody', { email: PRIVACY_EMAIL }), {
          0: (c) => <a href={`mailto:${PRIVACY_EMAIL}?subject=Delete%20my%20Orbit%20data`}>{c}</a>,
        })}
      </p>

      <h2>{t('auth.deleteDataWhatKeptTitle')}</h2>
      <p>{t('auth.deleteDataWhatKeptBody')}</p>

      <p>
        {renderSegments(segments('auth.deleteDataFooter'), {
          0: (c) => <Link to="/delete-account">{c}</Link>,
          1: (c) => <Link to="/privacy">{c}</Link>,
        })}
      </p>
    </PublicDocument>
  );
}
