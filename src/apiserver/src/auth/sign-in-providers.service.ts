import { Injectable } from '@nestjs/common';
import type { SignInProvider } from '@prisma/client';
import { isEmailChannelOn } from '../email/email-settings.service';
import { PrismaService } from '../prisma/prisma.service';
import { decryptSecret, encryptSecret } from '../providers/provider-crypto';
import { appleSignInConfig } from './apple-sign-in';

/** Sign-in providers configured in `sign_in_provider` (docs/google-sign-in-design.md §2; `email` added in 2549). */
export const GOOGLE = 'google';
export const EMAIL_SIGN_IN = 'email';

/**
 * Who may sign in with Google (§5.6): only accounts that already exist, the default, or any Google
 * account, which gets an account at its first sign-in.
 */
export const SIGNUP_POLICIES = ['EXISTING_ACCOUNTS', 'OPEN'] as const;
export type SignupPolicy = (typeof SIGNUP_POLICIES)[number];

/** `GET /auth/methods`: what a login page offers. */
export interface SignInMethods {
  password: true;
  google: boolean;
  /** Google sign-in is on and creates an account for a Google account that has none. */
  googleSignup: boolean;
  /** Sign in with Apple is on for native Apple apps (APPLE_SIGN_IN_CLIENT_IDS, auth/apple-sign-in.ts). */
  apple: boolean;
  /** Sign in with Apple is on for web browsers (APPLE_SIGN_IN_WEB_CLIENT_ID, auth/apple-sign-in.ts). */
  appleWeb: boolean;
  /** Sign in with Apple is on and creates an account for an Apple ID that has none (APPLE_SIGN_IN_SIGNUP=open). */
  appleSignup: boolean;
  /** Self-service email + password sign-up is switched on AND outgoing email is on. */
  emailSignup: boolean;
  /** Self-service password reset by email verification code is available (outgoing email is on). */
  passwordReset: boolean;
}

/** `GET` and `PUT /admin/sign-in/email`: the self-service email sign-up switch and whether outgoing email is ready. */
export interface EmailSignInSettings {
  allowSignup: boolean;
  emailChannelOn: boolean;
}

export interface EmailSignInChange {
  allowSignup: boolean;
}

/** `GET` and `PUT /admin/sign-in/google`. Says whether a secret is saved, never what it is. */
export interface GoogleSignInSettings {
  enabled: boolean;
  clientId: string;
  hasSecret: boolean;
  /**
   * A secret is saved and the current `PROVIDER_SECRET_KEY` cannot decrypt it (§7.1), so Google
   * sign-in is not working: the administrator has to enter the secret again. Never the secret, nor
   * anything derived from it.
   */
  secretUnreadable: boolean;
  signupPolicy: SignupPolicy;
  /** What to register in the Google console as the client's authorized redirect URI. */
  redirectUri: string;
}

export interface GoogleSignInChange {
  enabled: boolean;
  clientId: string;
  /** Left out, the saved secret stays. */
  clientSecret?: string;
  signupPolicy: SignupPolicy;
}

/**
 * The one address Google sends a browser back to (§4.1): this deployment's PUBLIC_ORIGIN, read as
 * providers/shared-pool.ts reads it, and the callback route.
 */
export function googleRedirectUri(): string {
  const origin = (process.env.PUBLIC_ORIGIN?.trim() || 'http://localhost:2086').replace(/\/+$/, '');
  return `${origin}/api/auth/google/callback`;
}

/** On only when enabled and both the client ID and the secret are saved (§7.1); the empty string is none. */
function googleIsOn(row: SignInProvider | null): row is SignInProvider {
  return row !== null && row.enabled && row.clientId !== '' && row.clientSecretEnc !== '';
}

/**
 * Whether a saved secret still decrypts with the `PROVIDER_SECRET_KEY` in force (§7.1). Rotating that
 * key makes it unreadable, and the stored row alone cannot say so: try it, and answer rather than throw.
 * Nothing about the attempt — not even why it failed — is kept.
 */
function secretIsUnreadable(stored: string): boolean {
  if (stored === '') return false;
  try {
    decryptSecret(stored);
    return false;
  } catch {
    return true;
  }
}

function settingsOf(row: SignInProvider | null): GoogleSignInSettings {
  const clientSecretEnc = row?.clientSecretEnc ?? '';
  return {
    enabled: row?.enabled ?? false,
    clientId: row?.clientId ?? '',
    hasSecret: clientSecretEnc !== '',
    secretUnreadable: secretIsUnreadable(clientSecretEnc),
    signupPolicy: (row?.signupPolicy ?? 'EXISTING_ACCOUNTS') as SignupPolicy,
    redirectUri: googleRedirectUri(),
  };
}

/**
 * The sign-in providers an administrator configures in the admin area (`sign_in_provider`,
 * migration 0390). No row and a row that is off are the same: every Google route refuses and the
 * login page offers the password alone, as before there was a table. Read on every request, so a
 * change an administrator saves holds from the next one.
 */
@Injectable()
export class SignInProvidersService {
  constructor(private readonly prisma: PrismaService) {}

  private google(): Promise<SignInProvider | null> {
    return this.prisma.signInProvider.findUnique({ where: { provider: GOOGLE } });
  }

  private email(): Promise<SignInProvider | null> {
    return this.prisma.signInProvider.findUnique({ where: { provider: EMAIL_SIGN_IN } });
  }

  async methods(): Promise<SignInMethods> {
    const appleConfig = appleSignInConfig();
    const apple = {
      apple: (appleConfig?.clientIds.length ?? 0) > 0,
      appleWeb: appleConfig?.webClientId !== null && appleConfig !== null,
      appleSignup: appleConfig?.signup ?? false,
    };
    const [row, emailRow, emailOn] = await Promise.all([
      this.google(),
      this.email(),
      isEmailChannelOn(this.prisma),
    ]);
    const emailMethods = {
      emailSignup: emailOn && Boolean(emailRow?.enabled && emailRow.signupPolicy === 'OPEN'),
      passwordReset: emailOn,
    };
    if (!googleIsOn(row)) return { password: true, google: false, googleSignup: false, ...apple, ...emailMethods };
    return { password: true, google: true, googleSignup: row.signupPolicy === 'OPEN', ...apple, ...emailMethods };
  }

  async emailSettings(): Promise<EmailSignInSettings> {
    const [row, emailChannelOn] = await Promise.all([this.email(), isEmailChannelOn(this.prisma)]);
    return {
      allowSignup: Boolean(row?.enabled && row.signupPolicy === 'OPEN'),
      emailChannelOn,
    };
  }

  async updateEmail(adminId: string, change: EmailSignInChange): Promise<EmailSignInSettings> {
    const fields = {
      enabled: change.allowSignup,
      clientId: '',
      clientSecretEnc: '',
      signupPolicy: change.allowSignup ? 'OPEN' : 'EXISTING_ACCOUNTS',
      updatedById: adminId,
    };
    const row = await this.prisma.signInProvider.upsert({
      where: { provider: EMAIL_SIGN_IN },
      create: { provider: EMAIL_SIGN_IN, ...fields },
      update: fields,
    });
    const emailChannelOn = await isEmailChannelOn(this.prisma);
    return {
      allowSignup: Boolean(row.enabled && row.signupPolicy === 'OPEN'),
      emailChannelOn,
    };
  }

  async googleSettings(): Promise<GoogleSignInSettings> {
    return settingsOf(await this.google());
  }

  /** One upsert of the whole setting. A secret given replaces the saved one; none given keeps it. */
  async updateGoogle(adminId: string, change: GoogleSignInChange): Promise<GoogleSignInSettings> {
    const secret = change.clientSecret ? encryptSecret(change.clientSecret) : undefined;
    const fields = {
      enabled: change.enabled,
      clientId: change.clientId,
      signupPolicy: change.signupPolicy,
      updatedById: adminId,
    };
    const row = await this.prisma.signInProvider.upsert({
      where: { provider: GOOGLE },
      create: { provider: GOOGLE, ...fields, clientSecretEnc: secret ?? '' },
      update: secret === undefined ? fields : { ...fields, clientSecretEnc: secret },
    });
    return settingsOf(row);
  }

  /** The client ID a Google sign-in starts with; null while Google sign-in is off. The secret is not read. */
  async googleClientId(): Promise<string | null> {
    const row = await this.google();
    return googleIsOn(row) ? row.clientId : null;
  }

  /** The client the Google routes sign in with, its secret decrypted; null while Google sign-in is off. */
  async googleClient(): Promise<{ clientId: string; clientSecret: string; signupPolicy: SignupPolicy } | null> {
    const row = await this.google();
    if (!googleIsOn(row)) return null;
    return {
      clientId: row.clientId,
      clientSecret: decryptSecret(row.clientSecretEnc),
      signupPolicy: row.signupPolicy as SignupPolicy,
    };
  }
}
