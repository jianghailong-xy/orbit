import { Body, Controller, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { visitorAddress } from '../shared/public-surface.guard';
import { AppleLoginService } from './apple-login.service';
import { AppleSignInDto } from './dto';
import { PatForbidden } from './pat-scope.decorator';

/**
 * Sign in with Apple from the iOS and macOS apps (auth/apple-sign-in.ts). Public, as the password
 * login is: `{identityToken, nonce, authorizationCode?, name?}` in, the session `POST /auth/login`
 * answers out. Refused APPLE_NOT_CONFIGURED while APPLE_SIGN_IN_CLIENT_IDS is unset.
 */
@PatForbidden('AUTH')
@Controller('auth/apple')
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
    });
  }
}
