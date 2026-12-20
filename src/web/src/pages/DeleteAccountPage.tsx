import { Link } from 'react-router-dom';
import { PRIVACY_EMAIL, PublicDocument } from './PrivacyPage';

/**
 * How to delete an Orbit account and its data, at /delete-account: the page Google Play's Data safety form links to as
 * the app's account deletion URL, so it must work signed out, name the app, give the steps and say what is deleted
 * and kept. What it says follows the server's account closure (apiserver users/account-closure.ts): closed at once,
 * content purged within ACCOUNT_PURGE_DAYS.
 */
export function DeleteAccountPage() {
  const email = <a href={`mailto:${PRIVACY_EMAIL}?subject=Delete%20my%20Orbit%20account`}>{PRIVACY_EMAIL}</a>;
  return (
    <PublicDocument title="Delete your Orbit account" path="/delete-account">
      <h1>Delete your Orbit account</h1>
      <p>
        You can delete your Orbit account, and the data that belongs to it, at any time. This applies to the Orbit
        apps for Android, iPhone, iPad and Mac and to orbitd.io: they share one account.
      </p>

      <h2>How to delete it</h2>
      <ul>
        <li>
          <strong>In the Android, iPhone, iPad or Mac app:</strong> open Settings and choose Delete Account, then
          confirm.
        </li>
        <li>
          <strong>Without the app:</strong> write to {email} from the email address you sign in with, asking us to
          delete your account. We confirm by replying to that address, then delete the account.
        </li>
      </ul>

      <h2>What is deleted</h2>
      <ul>
        <li>
          At once: you are signed out on every device, and your sign-in methods (password, Google and Apple sign-in),
          access tokens, registered devices, stored keys and connections are removed. Your email
          address, name, photo and preferences are erased.
        </li>
        <li>
          Within 30 days: everything the account owns, including its workspaces, sessions, tasks, projects and
          files.
        </li>
      </ul>

      <h2>What is kept</h2>
      <p>
        Records we must keep by law, and backups, which are kept for a limited period and then overwritten. Deleting
        an account cannot be undone.
      </p>

      <p>
        To delete some of your data and keep your account, see <Link to="/delete-data">Delete your data</Link>. Our{' '}
        <Link to="/privacy">Privacy Policy</Link> explains what we collect and why.
      </p>
    </PublicDocument>
  );
}
