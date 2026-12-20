import { Link } from 'react-router-dom';
import { PRIVACY_EMAIL, PublicDocument } from './PrivacyPage';

/**
 * How to delete some or all of an account's data while keeping the account, at /delete-data: the page Google Play's
 * Data safety form links to as the app's delete data URL. What it says follows the server: a session moved to Trash
 * is purged after TRASH_RETENTION_DAYS (reaper.service.ts) or at once by Delete Permanently; Drive's Trash keeps a
 * file until it is deleted for good or Trash is emptied; tasks, empty projects and keys are deleted outright.
 */
export function DeleteDataPage() {
  const email = <a href={`mailto:${PRIVACY_EMAIL}?subject=Delete%20my%20Orbit%20data`}>{PRIVACY_EMAIL}</a>;
  return (
    <PublicDocument title="Delete your Orbit data" path="/delete-data">
      <h1>Delete your Orbit data</h1>
      <p>
        You can delete some or all of your data without deleting your Orbit account. This applies to the Orbit apps
        for Android, iPhone, iPad and Mac and to orbitd.io: they share one account and the same data.
      </p>

      <h2>Delete it yourself</h2>
      <ul>
        <li>
          <strong>Sessions and their messages:</strong> choose Move to Trash on a session. Sessions in Trash are
          deleted permanently after 30 days, or at once when you choose Delete Permanently.
        </li>
        <li>
          <strong>Files:</strong> delete a file or folder in Drive, then delete it permanently from Drive's Trash, or
          empty Trash. Settings → Storage shows what your files take up and deletes a file everywhere your account
          keeps it.
        </li>
        <li>
          <strong>Tasks and projects:</strong> open a task and choose Delete task, or delete a project once its tasks
          are gone.
        </li>
        <li>
          <strong>Profile:</strong> in Settings, remove your photo or change your name.
        </li>
        <li>
          <strong>Keys, tokens and connections:</strong> in Settings, delete the API keys, access tokens and
          connected accounts you have added.
        </li>
        <li>
          <strong>Workspaces and machines:</strong> in Settings, remove the ones you no longer use.
        </li>
      </ul>

      <h2>Ask us to delete it</h2>
      <p>
        To delete data you cannot delete in the app, or all of your data while keeping your account, write to {email}{' '}
        from the email address you sign in with and say what you want deleted. We confirm by replying to that address,
        then delete it within 30 days.
      </p>

      <h2>What is kept</h2>
      <p>
        Your account itself and the email address you sign in with, which we need to let you sign in. Also records we
        must keep by law, and backups, which are kept for a limited period and then overwritten. Deleted data cannot
        be restored.
      </p>

      <p>
        To delete your account and all of its data instead, see <Link to="/delete-account">Delete your account</Link>.
        Our <Link to="/privacy">Privacy Policy</Link> explains what we collect and why.
      </p>
    </PublicDocument>
  );
}
