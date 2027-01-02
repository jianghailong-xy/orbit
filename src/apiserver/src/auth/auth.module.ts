import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule, type JwtSignOptions } from '@nestjs/jwt';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { AccountMemberships } from './account-memberships';
import { AccessTokensController, PatSelfController } from './access-tokens.controller';
import { AdminSignInController } from './admin-sign-in.controller';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { DisabledAccounts } from './disabled-accounts';
import { GoogleAuthController } from './google-auth.controller';
import { GoogleLoginService } from './google-login.service';
import { GoogleOAuthClient } from './google-oauth.client';
import { AppleAuthController } from './apple-auth.controller';
import { AppleLoginService } from './apple-login.service';
import { AppleSignInClient } from './apple-sign-in';
import { EmailAuthController } from './email-auth.controller';
import { EmailAuthService } from './email-auth.service';
import { createImpersonationJwt, IMPERSONATION_JWT, Impersonation } from './impersonation';
import { JwtAuthGuard } from './jwt-auth.guard';
import { PatDeviceLoginController } from './pat-device-login.controller';
import { PatDeviceLoginService } from './pat-device-login.service';
import { PatRefusalInterceptor, PatRequestAudit } from './pat-request-audit';
import { PatService } from './pat.service';
import { SignInProvidersService } from './sign-in-providers.service';
import { AgentViewers } from './agent-viewer';
import { WorkVisibilityInterceptor } from './work-visibility.interceptor';
import { WorkVisibilityWatch } from './work-visibility-watch';

@Global()
@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const secret = config.get<string>('JWT_SECRET');
        if (!secret) {
          throw new Error('JWT_SECRET is required (refusing to start with a forgeable default)');
        }
        return {
          secret,
          // Access-token lifetime. Env-configurable so a deployment can shorten it (e.g. 1h)
          // once all clients ship refresh-token support; kept at 7d by default so clients that
          // predate auto-refresh aren't forced to re-login more often during rollout.
          signOptions: {
            expiresIn: config.get<JwtSignOptions['expiresIn']>('ACCESS_TOKEN_TTL') ?? '7d',
          },
        };
      },
    }),
  ],
  controllers: [
    AuthController,
    AccessTokensController,
    PatSelfController,
    PatDeviceLoginController,
    GoogleAuthController,
    AppleAuthController,
    EmailAuthController,
    AdminSignInController,
  ],
  providers: [
    AuthService,
    JwtAuthGuard,
    // One per process, so every JwtAuthGuard reads the same accounts and one timer reads them again.
    DisabledAccounts,
    // One per process too: RealtimeService tells it whose memberships changed.
    AccountMemberships,
    // The door of a team's private work. main.ts registers the interceptor, inside the ones that map an answer's ids,
    // so it reads every id as the uuid it is.
    WorkVisibilityInterceptor,
    WorkVisibilityWatch,
    AgentViewers,
    PatService,
    PatDeviceLoginService,
    PatRequestAudit,
    // An administrator viewing Orbit as another account, read-only, on a key derived for it alone.
    { provide: IMPERSONATION_JWT, inject: [ConfigService], useFactory: createImpersonationJwt },
    Impersonation,
    SignInProvidersService,
    GoogleLoginService,
    // Google's endpoints over the global fetch; the specs hand GoogleLoginService a fake in its place.
    { provide: GoogleOAuthClient, useFactory: () => new GoogleOAuthClient() },
    // Sign in with Apple: Apple's keys and endpoints over the global fetch, and the sign-in itself.
    { provide: AppleSignInClient, useFactory: () => new AppleSignInClient() },
    AppleLoginService,
    EmailAuthService,
    // For AdminSignInController's @UseGuards; it depends only on the global PrismaService, and
    // UsersModule does not export it (ProvidersModule provides its own the same way).
    AdminRoleGuard,
    // Global, as every APP_INTERCEPTOR is: a field only the owner sets is refused past JwtAuthGuard,
    // and the request audit records that refusal as it records the guard's.
    { provide: APP_INTERCEPTOR, useClass: PatRefusalInterceptor },
  ],
  // PatService, PatRequestAudit, DisabledAccounts, AccountMemberships and Impersonation are exported because JwtAuthGuard is
  // instantiated in every module that uses it, PatService also because admin/* lists and revokes a user's tokens,
  // GoogleLoginService because admin/* unlinks a user's Google account, DisabledAccounts also because admin/*
  // disables one and the pool gateways read it, and Impersonation also because admin/* issues the token for
  // viewing one. AppleSignInClient
  // because deleting an account (users/account-closure.ts) revokes its Apple token. AccountMemberships also because
  // RealtimeService feeds it and the owner's streams end with it, and WorkVisibilityWatch for the first of those.
  // AgentViewers because a message's references are read for whoever sent it.
  exports: [
    JwtAuthGuard, JwtModule, PatService, PatRequestAudit, GoogleLoginService, DisabledAccounts, AccountMemberships, WorkVisibilityWatch,
    AgentViewers, Impersonation, AppleSignInClient,
  ],
})
export class AuthModule {}
