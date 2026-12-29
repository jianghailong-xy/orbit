import { BadRequestException, Body, Controller, Get, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { resolveRequestLocale } from '../common/server-locale';
import { visitorAddress } from '../shared/public-surface.guard';
import { AppleLoginService } from './apple-login.service';
import { appleRedirectUri } from './apple-sign-in';
import { AppleExchangeDto, AppleSignInDto } from './dto';
import { PatForbidden } from './pat-scope.decorator';
import { ReadsNeither } from './owner-actor-reads.decorator';

/** Where a web Sign in with Apple that failed sends the browser: fixed relative path on this site. */
export function appleFailureRedirect(code: string): string {
  return `/login?apple_error=${encodeURIComponent(code)}`;
}

/** Where a web Sign in with Apple that succeeded sends the browser, with the one-time ticket. */
export function appleSuccessRedirect(ticket: string): string {
  return `/login?apple_ticket=${encodeURIComponent(ticket)}`;
}

/** The cookie that ties a web Apple sign-in flow to the browser that started it; only its sha256 is stored. */
export const APPLE_BINDING_COOKIE = 'orbit_apple_oauth_flow';

/**
 * The binding cookie as /start sets it, or — for null — as /callback clears it. Apple's web
 * callback is a cross-site `form_post` from appleid.apple.com, where browsers omit `SameSite=Lax`
 * cookies; over HTTPS (`PUBLIC_ORIGIN`), `SameSite=None; Secure` lets the top-level navigation POST
 * carry it, while HTTP local development falls back to `SameSite=Lax`.
 */
export function appleBindingCookie(value: string | null): string {
  const https = appleRedirectUri().startsWith('https://');
  const sameSite = https ? 'SameSite=None; Secure' : 'SameSite=Lax';
  return `${APPLE_BINDING_COOKIE}=${value ?? ''}; HttpOnly; ${sameSite}; Path=/api/auth/apple; Max-Age=${value === null ? 0 : 600}`;
}

/** Every value of the Apple binding cookie the browser sent. */
function bindingsOf(header: string | undefined): string[] {
  return (header ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${APPLE_BINDING_COOKIE}=`))
    .map((part) => part.slice(APPLE_BINDING_COOKIE.length + 1))
    .filter((value) => value !== '');
}

/**
 * Sign in with Apple (auth/apple-sign-in.ts):
 *  - `POST /auth/apple`: native iOS and macOS apps (`{identityToken, nonce, authorizationCode?, name?}`).
 *  - `GET /auth/apple/start`, `POST /auth/apple/callback`, `POST /auth/apple/exchange`: web browser
 *    OAuth/OIDC flow with two-layer PKCE, binding cookie and one-time ticket, mirroring Google sign-in.
 */
@PatForbidden('AUTH')
@Controller('auth/apple')
@ReadsNeither()
export class AppleAuthController {
  constructor(private readonly apple: AppleLoginService) {}

  @Post()
  signIn(@Req() req: Request, @Body() dto: AppleSignInDto) {
    return this.apple.signIn({
      identityToken: dto.identityToken,
      rawNonce: dto.nonce,
      authorizationCode: dto.authorizationCode,
      name: dto.name,
      visitor: visitorAddress(req),
      host: req.headers.host,
      locale: resolveRequestLocale(req.headers),
    });
  }

  /**
   * Start a web Sign in with Apple flow: `client=web` and `code_challenge` (S256). A refused start
   * redirects back to `/login?apple_error=...` with no cookie; without `client=web` there is nowhere
   * to send the browser back to (400).
   */
  @Get('start')
  async start(
    @Req() req: Request,
    @Res() res: Response,
    @Query('client') client?: string,
    @Query('code_challenge') codeChallenge?: string,
  ) {
    if (client !== 'web') throw new BadRequestException('client must be web');
    const started = await this.apple.startWeb({ codeChallenge, visitor: visitorAddress(req) });
    if ('refused' in started) {
      return res.redirect(302, appleFailureRedirect(started.refused));
    }
    res.setHeader('Set-Cookie', appleBindingCookie(started.binding));
    return res.redirect(302, started.authorizationUrl);
  }

  /**
   * Apple's `response_mode=form_post` callback (`application/x-www-form-urlencoded`). Always clears
   * the binding cookie and redirects (303 See Other) back to `/login` with either a one-time ticket
   * or an error code.
   */
  @Post('callback')
  async callback(@Req() req: Request, @Res() res: Response) {
    res.setHeader('Set-Cookie', appleBindingCookie(null));
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const outcome = await this.apple.callback(
      {
        state: body.state,
        code: body.code,
        idToken: body.id_token,
        user: body.user,
        error: body.error,
      },
      bindingsOf(req.headers.cookie),
    );
    return res.redirect(
      303,
      'ticket' in outcome ? appleSuccessRedirect(outcome.ticket) : appleFailureRedirect(outcome.error),
    );
  }

  /** Exchange `{ticket, codeVerifier}` for the session `POST /auth/login` answers with. */
  @Post('exchange')
  exchange(@Req() req: Request, @Body() dto: AppleExchangeDto) {
    return this.apple.exchange({
      ticket: dto.ticket,
      codeVerifier: dto.codeVerifier,
      visitor: visitorAddress(req),
      host: req.headers.host,
      locale: resolveRequestLocale(req.headers),
    });
  }
}
