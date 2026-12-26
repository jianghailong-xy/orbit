import { Link } from 'react-router-dom';
import { renderSegments, useLocale } from '../lib/locale';
import { PRIVACY_EMAIL, PublicDocument } from './PrivacyPage';

/**
 * How to delete an Orbit account and its data, at /delete-account: the page Google Play's Data safety form links to as
 * the app's account deletion URL, so it must work signed out, name the app, give the steps and say what is deleted
 * and kept. What it says follows the server's account closure (apiserver users/account-closure.ts): closed at once,
 * content purged within ACCOUNT_PURGE_DAYS.
 */
export function DeleteAccountPage() {
  const { t, segments } = useLocale();
  return (
    <PublicDocument title={t('auth.deleteAccountTitle')} localized>
      <h1>{t('auth.deleteAccountTitle')}</h1>
      <p>{t('auth.deleteAccountIntro')}</p>

      <h2>{t('auth.deleteAccountHowTitle')}</h2>
      <ul>
        <li>
          {renderSegments(segments('auth.deleteAccountHowApp'), {
            0: (c) => <strong>{c}</strong>,
          })}
        </li>
        <li>
          {renderSegments(segments('auth.deleteAccountHowEmail', { email: PRIVACY_EMAIL }), {
            0: (c) => <strong>{c}</strong>,
            1: (c) => <a href={`mailto:${PRIVACY_EMAIL}?subject=Delete%20my%20Orbit%20account`}>{c}</a>,
          })}
        </li>
      </ul>

      <h2>{t('auth.deleteAccountWhatDeletedTitle')}</h2>
      <ul>
        <li>{t('auth.deleteAccountWhatDeletedImmediate')}</li>
        <li>{t('auth.deleteAccountWhatDeletedWithin30Days')}</li>
      </ul>

      <h2>{t('auth.deleteAccountWhatKeptTitle')}</h2>
      <p>{t('auth.deleteAccountWhatKeptBody')}</p>

      <p>
        {renderSegments(segments('auth.deleteAccountFooter'), {
          0: (c) => <Link to="/delete-data">{c}</Link>,
          1: (c) => <Link to="/privacy">{c}</Link>,
        })}
      </p>
    </PublicDocument>
  );
}
