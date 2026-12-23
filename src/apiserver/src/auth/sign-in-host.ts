import { ForbiddenException, Module, type CanActivate, type ExecutionContext, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

export const WECHAT_ORIGIN = 'https://orbitd.work';

// The gateway passes Host. Forwarded headers are client-controlled and never select a provider.
// Only the shared deployment applies the split. Self-hosters keep their existing host aliases.
export function signInHost(req: Request) {
  const origin = URL.parse(process.env.PUBLIC_ORIGIN ?? '')?.hostname.replace(/\.$/, '');
  if (origin !== 'orbitd.io' && origin !== 'orbitd.work') return 'self';
  const host = req.headers.host?.toLowerCase().replace(/:443$/, '').replace(/\.$/, '');
  if (host === 'orbitd.io') return 'io';
  if (host === 'orbitd.work') return 'work';
  return 'unknown';
}

export class GoogleAppleHostGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const host = signInHost(context.switchToHttp().getRequest<Request>());
    return host === 'io' || host === 'self';
  }
}

export function wechatConfig() {
  const appId = process.env.WECHAT_APP_ID?.trim();
  const secret = process.env.WECHAT_APP_SECRET?.trim();
  return appId && secret ? { appId, secret, signup: process.env.WECHAT_SIGNUP === 'open' } : null;
}

// Only authenticated profile actions may opt into linking from orbitd.io.
// The callback always runs on orbitd.work, including for a link started on orbitd.io.
export function requireWechat(req: Request, link = false) {
  const host = signInHost(req);
  const config = wechatConfig();
  if (!config || !(host === 'work' || (link && host === 'io'))) {
    throw new ForbiddenException('WeChat sign-in is unavailable on this site.');
  }
  return { ...config, origin: host === 'io' ? 'https://orbitd.io' : WECHAT_ORIGIN };
}

// Guard the QR routes before validation or provider I/O. Only the explicit profile routes
// accept the other origin. Their handlers must still authenticate the account.
@Module({})
export class SignInHostModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    const check = (link: boolean) => (req: Request, _res: Response, next: NextFunction) => {
      requireWechat(req, link);
      next();
    };
    consumer.apply(check(false)).forRoutes(
      'auth/wechat/start', 'auth/wechat/authorize', 'auth/wechat/callback', 'auth/wechat/exchange',
    );
    consumer.apply(check(true)).forRoutes('auth/wechat/link', 'auth/wechat/link/confirm');
  }
}
