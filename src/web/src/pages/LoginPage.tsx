import { EyeInvisibleOutlined, EyeOutlined } from '@ant-design/icons';
import { useEffect, useState, type FormEvent } from 'react';
import { api, setSession } from '../api';
import { Button } from '../components/ui/Button';
import { OrbitMark } from '../components/OrbitMark';
import {
  APPLE_SIGN_IN_NOT_FROM_THIS_TAB,
  APPLE_SIGN_IN_UNSTARTABLE,
  appleErrorMessage,
  appleExchangeFailure,
  startAppleSignIn,
  takeAppleSignIn,
} from '../lib/appleSignIn';
import {
  createCodeVerifier,
  GOOGLE_SIGN_IN_NOT_FROM_THIS_TAB,
  GOOGLE_SIGN_IN_UNSTARTABLE,
  googleErrorMessage,
  googleExchangeFailure,
  type SignInMethods,
  startGoogleSignIn,
  takeGoogleSignIn,
} from '../lib/googleSignIn';
import { finishWechat, startWechat, wechatLoginNext } from '../lib/wechat';
import { servesPublicHome } from '../lib/publicHome';
import './LoginPage.css';

interface AuthResponse {
  accessToken: string;
  refreshToken: string;
}

/**
 * Where a successful login goes: `next` when it is a path on this site, the root otherwise.
 *
 * `next` comes from the URL, so anyone can write it, and following it anywhere would make the
 * login page an open redirect. Only a single leading `/` is a path here — `//host` and `/\host`
 * are other sites to a browser, and so is anything with a scheme. The browser's own reading has the
 * last word: it drops tabs and newlines before it looks, so `/<tab>/host` is `//host` to it.
 */
export function loginDestination(next: string | null): string {
  if (!next || !/^\/(?![/\\])/.test(next)) return '/';
  try {
    return new URL(next, location.origin).origin === location.origin ? next : '/';
  } catch {
    return '/';
  }
}

/** Whether a new person can open an account from this page, and with what — aligned with iPhone LoginView. */
function signupLineFor(methods: SignInMethods | null): string | null {
  if (methods?.wechat && methods.wechatSignup) return 'New to Orbit? Continue with WeChat to create an account.';
  const apple = Boolean(methods?.appleWeb && methods?.appleSignup);
  const google = Boolean(methods?.google && methods?.googleSignup);
  if (apple && google) return 'New to Orbit? Continue with Apple or Google to create an account.';
  if (apple) return 'New to Orbit? Sign in with Apple to create an account.';
  if (google) return 'New to Orbit? Continue with Google to create an account.';
  return null;
}

/**
 * The email of this browser's last password sign-in, prefilled on the next visit (iPhone LoginView
 * remembers it the same way). Only the email: never the password, and nothing for Apple or Google.
 */
export const REMEMBERED_EMAIL_KEY = 'orbit_login_email';

/** How long Continue with Apple keeps spinning after the browser is sent to Apple. */
const APPLE_LEAVE_MS = 3000;

export function LoginPage() {
  // Read once: with an email already there, the password is the only field left to type.
  const [remembered] = useState(() => localStorage.getItem(REMEMBERED_EMAIL_KEY) ?? '');
  const [email, setEmail] = useState(remembered);
  const [password, setPassword] = useState('');
  const [showsPassword, setShowsPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Whether this server offers Apple / Google (docs/google-sign-in-design.md §6). Until it answers —
  // and from a server too old to have the route — the page offers the password alone, as it always has.
  const [methods, setMethods] = useState<SignInMethods | null>(null);
  // Leaving for Google or Apple, or back with a ticket and exchanging it.
  const [googleBusy, setGoogleBusy] = useState(false);
  const [wechatBusy, setWechatBusy] = useState(false);
  const [appleBusy, setAppleBusy] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const prev = document.title;
    document.title = 'Sign in — Orbit';
    return () => {
      document.title = prev;
    };
  }, []);

  useEffect(() => {
    let live = true;
    api<SignInMethods>('/auth/methods')
      .then((answer) => {
        if (live) setMethods(answer);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ticket = params.get('wechat_ticket');
    const failure = params.get('wechat_error');
    if (ticket === null && failure === null) return;
    const next = wechatLoginNext();
    window.history.replaceState(window.history.state, '', next ? `/login?next=${encodeURIComponent(loginDestination(next))}` : '/login');
    setWechatBusy(true);
    finishWechat<AuthResponse>(failure ? null : ticket, false)
      .then(({ result, next }) => {
        setSession(result);
        location.href = loginDestination(next);
      })
      .catch(err => {
        setError(failure === 'failed' ? 'WeChat could not verify your sign-in. Try again.' : err.message || 'Try signing in with WeChat again.');
        setWechatBusy(false);
      });
  }, []);

  // Back from Google (§4.2, §8.1): /login?google_ticket=T, or /login?google_error=CODE.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ticket = params.get('google_ticket');
    const failure = params.get('google_error');
    if (ticket === null && failure === null) return;
    const started = takeGoogleSignIn();
    // Off the address bar and out of history before anything else. `next` goes back on, so that a
    // password sign-in after a Google one that failed still ends where the visitor was going.
    window.history.replaceState(
      window.history.state,
      '',
      started?.next ? `/login?next=${encodeURIComponent(started.next)}` : '/login',
    );
    if (ticket === null) {
      setError(googleErrorMessage(failure!));
      return;
    }
    if (!started) {
      // No verifier here, so the ticket can sign nobody in from this tab — but shown once, it can never
      // be shown again by anyone (§3.2). A well-formed verifier of no flow, so that no check of the
      // body's shape could turn the request away before the ticket is spent.
      api('/auth/google/exchange', {
        method: 'POST',
        body: { ticket, codeVerifier: createCodeVerifier() },
      }).catch(() => {});
      setError(GOOGLE_SIGN_IN_NOT_FROM_THIS_TAB);
      return;
    }
    setGoogleBusy(true);
    api<AuthResponse>('/auth/google/exchange', {
      method: 'POST',
      body: { ticket, codeVerifier: started.verifier },
    })
      .then((res) => {
        setSession(res);
        // The password login's way out, below: `next` when it is a page on this site, else the root.
        location.href = loginDestination(started.next);
      })
      .catch((err) => {
        setError(googleExchangeFailure(err));
        setGoogleBusy(false);
      });
  }, []);

  // Back from Apple: /login?apple_ticket=T, or /login?apple_error=CODE.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ticket = params.get('apple_ticket');
    const failure = params.get('apple_error');
    if (ticket === null && failure === null) return;
    const started = takeAppleSignIn();
    window.history.replaceState(
      window.history.state,
      '',
      started?.next ? `/login?next=${encodeURIComponent(started.next)}` : '/login',
    );
    if (ticket === null) {
      setError(appleErrorMessage(failure!));
      return;
    }
    if (!started) {
      api('/auth/apple/exchange', {
        method: 'POST',
        body: { ticket, codeVerifier: createCodeVerifier() },
      }).catch(() => {});
      setError(APPLE_SIGN_IN_NOT_FROM_THIS_TAB);
      return;
    }
    setAppleBusy(true);
    api<AuthResponse>('/auth/apple/exchange', {
      method: 'POST',
      body: { ticket, codeVerifier: started.verifier },
    })
      .then((res) => {
        setSession(res);
        location.href = loginDestination(started.next);
      })
      .catch((err) => {
        setError(appleExchangeFailure(err));
        setAppleBusy(false);
      });
  }, []);

  // Back from Google's or Apple's page without signing in: a page the browser restores from its
  // back/forward cache comes back as it was left, still waiting on the provider.
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setWechatBusy(false);
        setGoogleBusy(false);
        setAppleBusy(false);
      }
    };
    window.addEventListener('pageshow', restored);
    return () => window.removeEventListener('pageshow', restored);
  }, []);

  const continueWithApple = async () => {
    if (busy || googleBusy || appleBusy || wechatBusy) return;
    setAppleBusy(true);
    setError(null);
    try {
      await startAppleSignIn(new URLSearchParams(window.location.search).get('next'));
      // Safari answers Apple's page with its own sheet over this one, and closing that sheet tells
      // the page nothing: no navigation, no pageshow. Still here after a moment, offer the button again.
      setTimeout(() => setAppleBusy(false), APPLE_LEAVE_MS);
    } catch {
      setError(APPLE_SIGN_IN_UNSTARTABLE);
      setAppleBusy(false);
    }
  };

  const continueWithWechat = async () => {
    if (busy || googleBusy || appleBusy || wechatBusy) return;
    setWechatBusy(true);
    setError(null);
    try {
      await startWechat(false, new URLSearchParams(window.location.search).get('next'));
    } catch {
      setError('Could not start WeChat sign-in. Try again in this tab.');
      setWechatBusy(false);
    }
  };

  const continueWithGoogle = async () => {
    if (busy || googleBusy || appleBusy || wechatBusy) return;
    setGoogleBusy(true);
    setError(null);
    try {
      await startGoogleSignIn(new URLSearchParams(window.location.search).get('next'));
    } catch {
      setError(GOOGLE_SIGN_IN_UNSTARTABLE);
      setGoogleBusy(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || googleBusy || appleBusy || wechatBusy || !email || !password) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<AuthResponse>('/auth/login', { method: 'POST', body: { email, password } });
      setSession(res);
      localStorage.setItem(REMEMBERED_EMAIL_KEY, email);
      const next = new URLSearchParams(window.location.search).get('next');
      // Back to the page that sent the visitor here (`next`), else land at the root and let
      // <DefaultLanding> resolve the destination — the first workspace's session list, or
      // onboarding (registration guide / runners) when there's no workspace to open yet. A full
      // reload so BootGate pre-warms that first screen behind the splash.
      location.href = loginDestination(next);
    } catch (err) {
      setError((err as Error).message || "Couldn't sign in");
      setBusy(false);
    }
  };

  const appleOffered = Boolean(methods?.appleWeb);
  const googleOffered = Boolean(methods?.google);
  const signupLine = signupLineFor(methods);
  const showHostedLinks = servesPublicHome();

  return (
    <div
      className="login-page login-view"
      onScroll={(e) => {
        const next = e.currentTarget.scrollTop > 4;
        setScrolled((prev) => (prev === next ? prev : next));
      }}
    >
      <header className={scrolled ? 'login-bar login-bar--scrolled' : 'login-bar'}>
        <div className="login-wrap">
          <nav className="login-nav" aria-label="Orbit">
            <a className="login-nav-brand" href="/">
              <OrbitMark />
              Orbit
            </a>
            <div className="login-nav-links">
              <a href="/download">Download</a>
              <a href="/help">Docs</a>
              {showHostedLinks && <a href="/#pricing">Pricing</a>}
            </div>
          </nav>
        </div>
      </header>

      <main className="login-main">
        <div className="login-head">
          <h1 className="login-title">Welcome back</h1>
          <p className="login-subtitle">Sign in to continue to Orbit</p>
        </div>

        <form className="login-form" onSubmit={submit}>
          <div className="login-fields">
            <label className="login-field">
              <span className="login-field-label">Email</span>
              <span className="login-field-box">
                <input
                  type="email"
                  name="email"
                  autoComplete="username"
                  placeholder="you@example.com"
                  autoFocus={!remembered}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </span>
            </label>
            <label className="login-field">
              <span className="login-field-label">Password</span>
              <span className="login-field-box">
                <input
                  type={showsPassword ? 'text' : 'password'}
                  name="password"
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  autoFocus={Boolean(remembered)}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="login-eye"
                  aria-label={showsPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowsPassword((v) => !v)}
                >
                  {showsPassword ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                </button>
              </span>
            </label>

            {error && (
              <div className="login-error" role="alert">
                {error}
              </div>
            )}

            <button type="submit" className="login-submit" disabled={busy || googleBusy || appleBusy || wechatBusy || !email || !password}>
              {busy ? 'Signing in…' : 'Sign In'}
            </button>

            {(appleOffered || googleOffered || methods?.wechat) && (
              <>
                <div className="login-or">or</div>
                {methods?.wechat && (
                  <>
                    <p className="login-signup">
                      Already use Orbit? Before your first WeChat sign-in, open your{' '}
                      <a href="https://orbitd.io/settings/profile">orbitd.io profile</a> and choose Connect WeChat
                      to keep your existing workspaces.
                    </p>
                    <Button className="login-google" size="large" loading={wechatBusy}
                      disabled={busy || googleBusy || appleBusy} onClick={continueWithWechat}>
                      Continue with WeChat
                    </Button>
                  </>
                )}
                {appleOffered && (
                  <Button
                    className="login-apple"
                    size="large"
                    icon={<AppleMark />}
                    loading={appleBusy}
                    disabled={busy || googleBusy}
                    onClick={continueWithApple}
                  >
                    Continue with Apple
                  </Button>
                )}
                {googleOffered && (
                  <Button
                    className="login-google"
                    size="large"
                    icon={<GoogleMark />}
                    loading={googleBusy}
                    disabled={busy || appleBusy}
                    onClick={continueWithGoogle}
                  >
                    Continue with Google
                  </Button>
                )}
                {signupLine && <p className="login-signup">{signupLine}</p>}
              </>
            )}
          </div>
        </form>
      </main>
    </div>
  );
}

/** The app icon — the favicon's mark in white on the brand tile, as the Mac and iOS login draw it. */
export function OrbitAppIcon() {
  return (
    <svg className="login-icon" viewBox="0 0 1024 1024" role="img" aria-label="Orbit">
      <defs>
        <linearGradient id="login-icon-tile" x1="0" y1="0" x2="1024" y2="1024" gradientUnits="userSpaceOnUse">
          <stop stopColor="#5b8cff" />
          <stop offset="1" stopColor="#3370ff" />
        </linearGradient>
      </defs>
      <rect width="1024" height="1024" rx="229" fill="url(#login-icon-tile)" />
      <g transform="translate(96 118) scale(13)">
        <g transform="rotate(-26 32 32)">
          <ellipse cx="32" cy="32" rx="28" ry="12.5" stroke="#fff" strokeOpacity="0.9" strokeWidth="3.4" fill="none" />
          <circle cx="56" cy="25.6" r="5.4" fill="#fff" />
        </g>
        <rect x="19" y="20" width="26" height="24" rx="6" fill="#fff" />
        <path
          d="M25 27.5 L30 32 L25 36.5 M33 35.8 L39.5 35.8"
          stroke="#3370ff"
          strokeWidth="2.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      </g>
    </svg>
  );
}

/** Apple's mark, rendered in currentColor to match Apple's Sign in with Apple button guidelines. */
export function AppleMark({ className = 'login-apple-mark' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 170 170" aria-hidden="true">
      <path
        fill="currentColor"
        d="M150.37 130.25c-2.45 5.66-5.35 10.87-8.71 15.66-4.58 6.53-8.33 11.05-11.22 13.56-4.48 4.12-9.28 6.23-14.42 6.35-3.69 0-8.14-1.05-13.32-3.18-5.19-2.12-9.97-3.17-14.34-3.17-4.58 0-9.49 1.05-14.75 3.17-5.26 2.13-9.5 3.24-12.74 3.35-4.35.13-9.13-1.9-14.34-6.08-3.69-3.03-7.61-7.82-11.77-14.37-5.03-7.82-9.13-16.86-12.31-27.14-3.18-10.28-4.76-20.14-4.76-29.58 0-11.01 2.75-20.47 8.26-28.37 5.51-7.9 12.46-11.96 20.86-12.18 4.13 0 9.57 1.38 16.33 4.12 6.75 2.75 11.08 4.14 12.98 4.18 1.45 0 6.13-1.62 14.03-4.87 7.9-3.25 14.57-4.6 20.02-4.08 14.79 1.19 25.91 7.01 33.36 17.47-13.23 8.03-19.75 19.29-19.55 33.77.2 11.27 4.25 20.66 12.16 28.14 3.59 3.41 7.82 6.06 12.69 7.95-1.02 2.98-2.12 5.83-3.3 8.58zM119.22 31.01c0 8.8-3.22 17.02-9.64 24.63-7.74 9.05-17.1 14.27-27.27 13.45-.13-1.06-.21-2.18-.21-3.37 0-8.45 3.69-17.48 11.06-25.81 3.52-4.03 7.99-7.39 13.41-10.06 5.42-2.66 10.55-4.14 15.39-4.43.18 1.88.26 3.74.26 5.59z"
      />
    </svg>
  );
}

/** Google's four-colour "G", unaltered, as Google's sign-in branding guidelines put it on the button. */
function GoogleMark() {
  return (
    <svg className="login-google-mark" viewBox="0 0 48 48">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}
