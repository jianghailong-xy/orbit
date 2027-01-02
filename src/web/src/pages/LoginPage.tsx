import { EyeInvisibleOutlined, EyeOutlined } from '@ant-design/icons';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { api, ApiError, setSession } from '../api';
import { SignedOutLanguageSwitcher } from '../components/SignedOutLanguageSwitcher';
import { Button } from '../components/ui/Button';
import { OrbitMark } from '../components/OrbitMark';
import {
  appleErrorMessage,
  appleExchangeFailure,
  startAppleSignIn,
  takeAppleSignIn,
} from '../lib/appleSignIn';
import {
  createCodeVerifier,
  googleErrorMessage,
  googleExchangeFailure,
  type SignInMethods,
  startGoogleSignIn,
  takeGoogleSignIn,
} from '../lib/googleSignIn';
import { useLocale, type Translator } from '../lib/locale';
import { servesPublicHome } from '../lib/publicHome';
import { isOrbitdWorkHost } from '../lib/uiLanguage';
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
function signupLineFor(methods: SignInMethods | null, t: Translator['t']): string | null {
  const apple = Boolean(methods?.appleWeb && methods?.appleSignup);
  const google = Boolean(methods?.google && methods?.googleSignup);
  if (apple && google) return t('auth.signupAppleAndGoogle');
  if (apple) return t('auth.signupAppleOnly');
  if (google) return t('auth.signupGoogleOnly');
  return null;
}

/**
 * The email of this browser's last password sign-in, prefilled on the next visit (iPhone LoginView
 * remembers it the same way). Only the email: never the password, and nothing for Apple or Google.
 */
export const REMEMBERED_EMAIL_KEY = 'orbit_login_email';

/** How long Continue with Apple keeps spinning after the browser is sent to Apple. */
const APPLE_LEAVE_MS = 3000;
const RESEND_COOLDOWN_SECONDS = 60;

type AuthMode = 'signin' | 'signup' | 'reset';
type VerifyStep = 'form' | 'verify';

function initialRequestedMode(): AuthMode {
  if (typeof window === 'undefined') return 'signin';
  return new URLSearchParams(window.location.search).get('mode') === 'signup' ? 'signup' : 'signin';
}

function syncModeInUrl(nextMode: AuthMode): void {
  const url = new URL(window.location.href);
  if (nextMode === 'signup') url.searchParams.set('mode', 'signup');
  else url.searchParams.delete('mode');
  const nextPath = `${url.pathname}${url.search}${url.hash}`;
  const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (currentPath !== nextPath) {
    window.history.replaceState(window.history.state, '', nextPath);
  }
}

function authApiErrorMessage(
  err: unknown,
  fallbackKey: 'auth.couldNotSignIn' | 'auth.couldNotSendCode' | 'auth.couldNotCreateAccount' | 'auth.couldNotResetPassword',
  t: Translator['t'],
): { message: string; code: string | null } {
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'EMAIL_ALREADY_EXISTS':
        return { message: t('auth.errorEmailAlreadyExists'), code: err.code };
      case 'INVALID_VERIFICATION_CODE':
        return { message: t('auth.errorInvalidVerificationCode'), code: err.code };
      case 'CODE_COOLDOWN':
        return { message: t('auth.errorCodeCooldown'), code: err.code };
      case 'CODE_RATE_LIMITED':
        return { message: t('auth.errorCodeRateLimited'), code: err.code };
      case 'EMAIL_SEND_FAILED':
        return { message: t('auth.errorEmailSendFailed'), code: err.code };
      case 'EMAIL_SIGNUP_DISABLED':
        return { message: t('auth.errorEmailSignupDisabled'), code: err.code };
      case 'PASSWORD_RESET_DISABLED':
        return { message: t('auth.errorPasswordResetDisabled'), code: err.code };
      case 'ACCOUNT_DISABLED':
        return { message: t('auth.errorAccountDisabled'), code: err.code };
      case 'SETUP_REQUIRED':
        return { message: t('auth.errorSetupRequiredWeb'), code: err.code };
    }
    if (err.status === 401 && fallbackKey === 'auth.couldNotSignIn') {
      return { message: t('auth.errorInvalidCredentials'), code: null };
    }
    if (err.status === 429) {
      return {
        message: t(fallbackKey === 'auth.couldNotSignIn' ? 'auth.errorTooManyAttempts' : 'auth.errorTooManyCodeAttempts'),
        code: err.code ?? null,
      };
    }
    return { message: err.message || t(fallbackKey), code: err.code ?? null };
  }
  if (err instanceof Error && err.message) {
    return { message: err.message, code: null };
  }
  return { message: t(fallbackKey), code: null };
}

export function LoginPage() {
  const { t } = useLocale();
  const passwordInputId = useId();
  // Read once: with an email already there, the password is the only field left to type on Sign In.
  const [remembered] = useState(() => localStorage.getItem(REMEMBERED_EMAIL_KEY) ?? '');
  const [mode, setMode] = useState<AuthMode>(() => initialRequestedMode());
  const [step, setStep] = useState<VerifyStep>('form');
  const [email, setEmail] = useState(() => (initialRequestedMode() === 'signup' ? '' : remembered));
  const [emailTouched, setEmailTouched] = useState(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [showsPassword, setShowsPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  // Whether this server offers Apple / Google / Email sign-up / Password reset. Until it answers —
  // and from a server too old to have the route — the page offers the password alone, as it always has.
  const [methods, setMethods] = useState<SignInMethods | null>(null);
  // Leaving for Google or Apple, or back with a ticket and exchanging it.
  const [googleBusy, setGoogleBusy] = useState(false);
  const [appleBusy, setAppleBusy] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const prev = document.title;
    document.title =
      mode === 'signup'
        ? t('auth.pageTitleSignUp')
        : mode === 'reset'
          ? t('auth.pageTitleResetPassword')
          : t('auth.pageTitleSignIn');
    return () => {
      document.title = prev;
    };
  }, [mode, t]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown > 0]);

  const hideThirdPartySignIn = isOrbitdWorkHost();

  useEffect(() => {
    let live = true;
    const fallbackFromSignup = () => {
      setMode((cur) => {
        if (cur !== 'signup') return cur;
        setStep('form');
        syncModeInUrl('signin');
        setEmail((prev) => prev || remembered);
        return 'signin';
      });
    };
    api<SignInMethods>('/auth/methods')
      .then((answer) => {
        if (!live) return;
        setMethods(answer);
        if (!answer.emailSignup) fallbackFromSignup();
      })
      .catch(() => {
        if (!live) return;
        fallbackFromSignup();
      });
    return () => {
      live = false;
    };
  }, [remembered]);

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
      setError(googleErrorMessage(failure!, t));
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
      setError(t('auth.errorGoogleNotFromThisTab'));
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
        setError(googleExchangeFailure(err, t));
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
      setError(appleErrorMessage(failure!, t));
      return;
    }
    if (!started) {
      api('/auth/apple/exchange', {
        method: 'POST',
        body: { ticket, codeVerifier: createCodeVerifier() },
      }).catch(() => {});
      setError(t('auth.errorAppleNotFromThisTab'));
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
        setError(appleExchangeFailure(err, t));
        setAppleBusy(false);
      });
  }, []);

  // Back from Google's or Apple's page without signing in: a page the browser restores from its
  // back/forward cache comes back as it was left, still waiting on the provider.
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setGoogleBusy(false);
        setAppleBusy(false);
      }
    };
    window.addEventListener('pageshow', restored);
    return () => window.removeEventListener('pageshow', restored);
  }, []);

  const continueWithApple = async () => {
    if (busy || googleBusy || appleBusy) return;
    setAppleBusy(true);
    setError(null);
    try {
      await startAppleSignIn(new URLSearchParams(window.location.search).get('next'));
      // Safari answers Apple's page with its own sheet over this one, and closing that sheet tells
      // the page nothing: no navigation, no pageshow. Still here after a moment, offer the button again.
      setTimeout(() => setAppleBusy(false), APPLE_LEAVE_MS);
    } catch {
      setError(t('auth.errorAppleUnstartable'));
      setAppleBusy(false);
    }
  };

  const continueWithGoogle = async () => {
    if (busy || googleBusy || appleBusy) return;
    setGoogleBusy(true);
    setError(null);
    try {
      await startGoogleSignIn(new URLSearchParams(window.location.search).get('next'));
    } catch {
      setError(t('auth.errorGoogleUnstartable'));
      setGoogleBusy(false);
    }
  };

  const switchMode = (nextMode: AuthMode) => {
    if (busy || googleBusy || appleBusy) return;
    setMode(nextMode);
    setStep('form');
    setError(null);
    setErrorCode(null);
    setCode('');
    setPassword('');
    setShowsPassword(false);
    if (nextMode === 'signup' && !emailTouched) {
      setEmail('');
    } else if (nextMode === 'signin' && !emailTouched) {
      setEmail(remembered);
    }
    syncModeInUrl(nextMode);
  };

  const finishAuth = (res: AuthResponse, rememberedEmail: string) => {
    setSession(res);
    localStorage.setItem(REMEMBERED_EMAIL_KEY, rememberedEmail);
    const next = new URLSearchParams(window.location.search).get('next');
    location.href = loginDestination(next);
  };

  const sendCode = async (target: 'signup' | 'reset') => {
    if (busy || googleBusy || appleBusy || !email.trim()) return;
    setBusy(true);
    setError(null);
    setErrorCode(null);
    try {
      const endpoint = target === 'signup' ? '/auth/signup/send-code' : '/auth/password-reset/send-code';
      await api<{ sent: true }>(endpoint, { method: 'POST', body: { email: email.trim() } });
      setStep('verify');
      setCode('');
      setPassword('');
      setCooldown(RESEND_COOLDOWN_SECONDS);
    } catch (err) {
      const resolved = authApiErrorMessage(err, 'auth.couldNotSendCode', t);
      if (resolved.code === 'CODE_COOLDOWN' && step === 'form') {
        setStep('verify');
        setCode('');
        setPassword('');
        setCooldown((prev) => (prev > 0 ? prev : RESEND_COOLDOWN_SECONDS));
      }
      setError(resolved.message);
      setErrorCode(resolved.code);
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || googleBusy || appleBusy) return;

    if (mode === 'signin') {
      if (!email || !password) return;
      setBusy(true);
      setError(null);
      setErrorCode(null);
      try {
        const trimmedEmail = email.trim();
        const res = await api<AuthResponse>('/auth/login', {
          method: 'POST',
          body: { email: trimmedEmail, password },
        });
        finishAuth(res, trimmedEmail);
      } catch (err) {
        const resolved = authApiErrorMessage(err, 'auth.couldNotSignIn', t);
        setError(resolved.message);
        setErrorCode(resolved.code);
        setBusy(false);
      }
      return;
    }

    if (mode === 'signup') {
      if (step === 'form') {
        await sendCode('signup');
        return;
      }
      if (code.length !== 6 || !password) return;
      if ([...password].length < 6) {
        setError(t('auth.setupErrorPasswordShort'));
        setErrorCode(null);
        return;
      }
      setBusy(true);
      setError(null);
      setErrorCode(null);
      try {
        const trimmedEmail = email.trim();
        const res = await api<AuthResponse>('/auth/signup/verify', {
          method: 'POST',
          body: {
            email: trimmedEmail,
            code,
            password,
          },
        });
        finishAuth(res, trimmedEmail);
      } catch (err) {
        const resolved = authApiErrorMessage(err, 'auth.couldNotCreateAccount', t);
        setError(resolved.message);
        setErrorCode(resolved.code);
        setBusy(false);
      }
      return;
    }

    // mode === 'reset'
    if (step === 'form') {
      await sendCode('reset');
      return;
    }
    if (code.length !== 6 || !password) return;
    if ([...password].length < 6) {
      setError(t('auth.setupErrorPasswordShort'));
      setErrorCode(null);
      return;
    }
    setBusy(true);
    setError(null);
    setErrorCode(null);
    try {
      const trimmedEmail = email.trim();
      const res = await api<AuthResponse>('/auth/password-reset/verify', {
        method: 'POST',
        body: { email: trimmedEmail, code, newPassword: password },
      });
      finishAuth(res, trimmedEmail);
    } catch (err) {
      const resolved = authApiErrorMessage(err, 'auth.couldNotResetPassword', t);
      setError(resolved.message);
      setErrorCode(resolved.code);
      setBusy(false);
    }
  };

  const appleOffered = !hideThirdPartySignIn && Boolean(methods?.appleWeb);
  const googleOffered = !hideThirdPartySignIn && Boolean(methods?.google);
  const emailSignupOffered = Boolean(methods?.emailSignup);
  const passwordResetOffered = Boolean(methods?.passwordReset);
  const signupLine = emailSignupOffered || hideThirdPartySignIn ? null : signupLineFor(methods, t);
  const showHostedLinks = servesPublicHome();
  const showOAuthButtons = (appleOffered || googleOffered) && (mode === 'signin' || (mode === 'signup' && step === 'form'));

  const headingTitle =
    mode === 'signup'
      ? step === 'verify'
        ? t('auth.verifyEmailTitle')
        : t('auth.createAccountTitle')
      : mode === 'reset'
        ? t('auth.resetPasswordTitle')
        : t('auth.welcomeBack');

  const headingSubtitle =
    mode === 'signup'
      ? step === 'verify'
        ? t('auth.verifyEmailSubtitle', { email: email.trim() })
        : t('auth.createAccountSubtitle')
      : mode === 'reset'
        ? step === 'verify'
          ? t('auth.resetPasswordVerifySubtitle', { email: email.trim() })
          : t('auth.resetPasswordSubtitle')
        : t('auth.signInSubtitle');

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
              <a href="/download">{t('auth.navDownload')}</a>
              <a href="/help">{t('auth.navDocs')}</a>
              {showHostedLinks && <a href="/#pricing">{t('auth.navPricing')}</a>}
            </div>
            <div style={{ marginLeft: 'auto' }}>
              <SignedOutLanguageSwitcher />
            </div>
          </nav>
        </div>
      </header>

      <main className="login-main">
        <div className="login-head">
          <h1 className="login-title">{headingTitle}</h1>
          <p className="login-subtitle">{headingSubtitle}</p>
        </div>

        <form className="login-form" onSubmit={submit}>
          <div className="login-fields">
            {mode === 'signin' && (
              <>
                <label className="login-field">
                  <span className="login-field-label">{t('auth.email')}</span>
                  <span className="login-field-box">
                    <input
                      type="email"
                      name="email"
                      autoComplete="username"
                      placeholder={t('auth.emailPlaceholder')}
                      autoFocus={!remembered}
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        setEmailTouched(true);
                      }}
                    />
                  </span>
                </label>
                <div className="login-field">
                  <span className="login-field-head">
                    <label className="login-field-label" htmlFor={passwordInputId}>
                      {t('auth.password')}
                    </label>
                    {passwordResetOffered && (
                      <button
                        type="button"
                        className="login-inline-link"
                        onClick={() => switchMode('reset')}
                      >
                        {t('auth.forgotPassword')}
                      </button>
                    )}
                  </span>
                  <span className="login-field-box">
                    <input
                      id={passwordInputId}
                      type={showsPassword ? 'text' : 'password'}
                      name="password"
                      autoComplete="current-password"
                      placeholder={t('auth.passwordPlaceholder')}
                      autoFocus={Boolean(remembered)}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      className="login-eye"
                      aria-label={showsPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                      onClick={() => setShowsPassword((v) => !v)}
                    >
                      {showsPassword ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                    </button>
                  </span>
                </div>
              </>
            )}

            {mode === 'signup' && step === 'form' && (
              <label className="login-field">
                <span className="login-field-label">{t('auth.email')}</span>
                <span className="login-field-box">
                  <input
                    type="email"
                    name="email"
                    autoComplete="email"
                    placeholder={t('auth.emailPlaceholder')}
                    autoFocus
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setEmailTouched(true);
                    }}
                  />
                </span>
              </label>
            )}

            {mode === 'signup' && step === 'verify' && (
              <>
                <input
                  type="email"
                  name="username"
                  autoComplete="username"
                  value={email.trim()}
                  readOnly
                  tabIndex={-1}
                  aria-hidden="true"
                  className="login-sr-only"
                />
                <label className="login-field">
                  <span className="login-field-label">{t('auth.verificationCode')}</span>
                  <span className="login-field-box">
                    <input
                      type="text"
                      name="code"
                      className="login-code-input"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      placeholder={t('auth.verificationCodePlaceholder')}
                      autoFocus
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    />
                  </span>
                </label>
                <label className="login-field">
                  <span className="login-field-label">{t('auth.password')}</span>
                  <span className="login-field-box">
                    <input
                      type={showsPassword ? 'text' : 'password'}
                      name="password"
                      autoComplete="new-password"
                      placeholder={t('auth.newPasswordPlaceholder')}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      className="login-eye"
                      aria-label={showsPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                      onClick={() => setShowsPassword((v) => !v)}
                    >
                      {showsPassword ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                    </button>
                  </span>
                </label>
              </>
            )}

            {mode === 'reset' && step === 'form' && (
              <label className="login-field">
                <span className="login-field-label">{t('auth.email')}</span>
                <span className="login-field-box">
                  <input
                    type="email"
                    name="email"
                    autoComplete="username"
                    placeholder={t('auth.emailPlaceholder')}
                    autoFocus
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setEmailTouched(true);
                    }}
                  />
                </span>
              </label>
            )}

            {mode === 'reset' && step === 'verify' && (
              <>
                <input
                  type="email"
                  name="username"
                  autoComplete="username"
                  value={email.trim()}
                  readOnly
                  tabIndex={-1}
                  aria-hidden="true"
                  className="login-sr-only"
                />
                <label className="login-field">
                  <span className="login-field-label">{t('auth.verificationCode')}</span>
                  <span className="login-field-box">
                    <input
                      type="text"
                      name="code"
                      className="login-code-input"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      placeholder={t('auth.verificationCodePlaceholder')}
                      autoFocus
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    />
                  </span>
                </label>
                <label className="login-field">
                  <span className="login-field-label">{t('auth.newPassword')}</span>
                  <span className="login-field-box">
                    <input
                      type={showsPassword ? 'text' : 'password'}
                      name="newPassword"
                      autoComplete="new-password"
                      placeholder={t('auth.newPasswordPlaceholder')}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      className="login-eye"
                      aria-label={showsPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                      onClick={() => setShowsPassword((v) => !v)}
                    >
                      {showsPassword ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                    </button>
                  </span>
                </label>
              </>
            )}

            {error && (
              <div className="login-error" role="alert">
                <div>{error}</div>
                {errorCode === 'EMAIL_ALREADY_EXISTS' && (
                  <div className="login-error-actions">
                    <button type="button" className="login-inline-link" onClick={() => switchMode('signin')}>
                      {t('auth.signIn')}
                    </button>
                    {passwordResetOffered && (
                      <button type="button" className="login-inline-link" onClick={() => switchMode('reset')}>
                        {t('auth.resetPasswordLink')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {mode === 'signin' && (
              <button
                type="submit"
                className="login-submit"
                disabled={busy || googleBusy || appleBusy || !email || !password}
              >
                {busy ? t('auth.signingIn') : t('auth.signInButton')}
              </button>
            )}

            {mode === 'signup' && step === 'form' && (
              <button
                type="submit"
                className="login-submit"
                disabled={busy || googleBusy || appleBusy || !email.trim()}
              >
                {busy ? t('auth.sendingVerificationCode') : t('auth.sendVerificationCode')}
              </button>
            )}

            {mode === 'signup' && step === 'verify' && (
              <>
                <button
                  type="submit"
                  className="login-submit"
                  disabled={busy || code.length !== 6 || !password}
                >
                  {busy ? t('auth.creatingAccount') : t('auth.createAccountButton')}
                </button>
                <div className="login-verify-actions">
                  <button
                    type="button"
                    className="login-inline-link"
                    disabled={busy || cooldown > 0}
                    onClick={() => void sendCode('signup')}
                  >
                    {cooldown > 0 ? t('auth.resendCodeIn', { seconds: String(cooldown) }) : t('auth.resendCode')}
                  </button>
                  <button
                    type="button"
                    className="login-inline-link"
                    disabled={busy}
                    onClick={() => {
                      setStep('form');
                      setError(null);
                      setErrorCode(null);
                      setCode('');
                      setPassword('');
                    }}
                  >
                    {t('auth.changeEmail')}
                  </button>
                </div>
              </>
            )}

            {mode === 'reset' && step === 'form' && (
              <button
                type="submit"
                className="login-submit"
                disabled={busy || !email.trim()}
              >
                {busy ? t('auth.sendingVerificationCode') : t('auth.sendResetCode')}
              </button>
            )}

            {mode === 'reset' && step === 'verify' && (
              <>
                <button
                  type="submit"
                  className="login-submit"
                  disabled={busy || code.length !== 6 || !password}
                >
                  {busy ? t('auth.resettingPassword') : t('auth.resetPasswordButton')}
                </button>
                <div className="login-verify-actions">
                  <button
                    type="button"
                    className="login-inline-link"
                    disabled={busy || cooldown > 0}
                    onClick={() => void sendCode('reset')}
                  >
                    {cooldown > 0 ? t('auth.resendCodeIn', { seconds: String(cooldown) }) : t('auth.resendCode')}
                  </button>
                  <button
                    type="button"
                    className="login-inline-link"
                    disabled={busy}
                    onClick={() => switchMode('signin')}
                  >
                    {t('auth.backToSignIn')}
                  </button>
                </div>
              </>
            )}

            {showOAuthButtons && (
              <>
                <div className="login-or">{t('auth.or')}</div>
                {appleOffered && (
                  <Button
                    className="login-apple"
                    size="large"
                    icon={<AppleMark />}
                    loading={appleBusy}
                    disabled={busy || googleBusy}
                    onClick={continueWithApple}
                  >
                    {t('auth.continueWithApple')}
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
                    {t('auth.continueWithGoogle')}
                  </Button>
                )}
              </>
            )}

            {mode === 'signin' && signupLine && <p className="login-signup">{signupLine}</p>}
            {mode === 'signin' && emailSignupOffered && (
              <p className="login-signup">
                {t('auth.newToOrbitPrompt')}{' '}
                <button type="button" className="login-inline-link" onClick={() => switchMode('signup')}>
                  {t('auth.createAccountLink')}
                </button>
              </p>
            )}
            {mode === 'signup' && step === 'form' && (
              <p className="login-signup">
                {t('auth.haveAccountPrompt')}{' '}
                <button type="button" className="login-inline-link" onClick={() => switchMode('signin')}>
                  {t('auth.signIn')}
                </button>
              </p>
            )}
            {mode === 'reset' && step === 'form' && (
              <p className="login-signup">
                <button type="button" className="login-inline-link" onClick={() => switchMode('signin')}>
                  {t('auth.backToSignIn')}
                </button>
              </p>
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
