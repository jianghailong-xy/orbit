import type { ReactNode } from 'react';
import { api, clearToken, logoutSession } from '../api';
import { Card } from '../components/ui/Card';
import type { SignInMethods } from '../lib/googleSignIn';
import { unregisterWebPushOnSignOut } from '../lib/webPush';

/** What the page of an emailed invitation and the page of a team's link have in common. */

export const authMethodsQuery = () => ({
  queryKey: ['auth', 'methods'] as const,
  queryFn: () => api<SignInMethods>('/auth/methods'),
  staleTime: 60_000,
});

/**
 * The token in the link's `#`, which no server is sent. It is off the address and out of history as soon as it is read,
 * and kept in this tab while its person signs in.
 */
export function takeToken(key: string): string | null {
  const token = window.location.hash.slice(1);
  if (token) {
    sessionStorage.setItem(key, token);
    window.history.replaceState(window.history.state, '', window.location.pathname);
  }
  return sessionStorage.getItem(key);
}

/** Signing in, and back to `path` after it. */
export const loginFor = (path: string) => `/login?next=${encodeURIComponent(path)}`;

/** Opening a new account by email, and back to `path` after it. */
export const signupFor = (path: string) => `/login?mode=signup&next=${encodeURIComponent(path)}`;

export async function signInAsAnother(path: string): Promise<void> {
  await unregisterWebPushOnSignOut();
  await logoutSession();
  clearToken();
  window.location.href = loginFor(path);
}

/** Whether somebody with no account can open one here, and how: email verification, Google, Apple, or not at all. */
export function signupLine(methods: SignInMethods) {
  const email = Boolean(methods.emailSignup);
  const google = methods.google && methods.googleSignup;
  const apple = methods.appleWeb && methods.appleSignup;
  if (email && google && apple) return 'settings.teamJoinSignupEmailAndOAuth';
  if (email && google) return 'settings.teamJoinSignupEmailAndGoogle';
  if (email && apple) return 'settings.teamJoinSignupEmailAndApple';
  if (email) return 'settings.teamJoinSignupEmail';
  if (google && apple) return 'settings.teamJoinSignupBoth';
  if (google) return 'settings.teamJoinSignupGoogle';
  return apple ? 'settings.teamJoinSignupApple' : 'settings.teamJoinNoSignup';
}

export function InviteCard({ title, children, actions }: { title: string; children: ReactNode; actions: ReactNode }) {
  return (
    <main className="invite-page">
      <Card title={title}>
        <p>{children}</p>
        <div className="waiting-card-actions">{actions}</div>
      </Card>
    </main>
  );
}
