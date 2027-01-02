import { Body, Controller, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { resolveRequestLocale } from '../common/server-locale';
import { visitorAddress } from '../shared/public-surface.guard';
import { SendEmailCodeDto, VerifyEmailSignupDto, VerifyPasswordResetDto } from './dto';
import { EmailAuthService } from './email-auth.service';
import { ReadsNeither } from './owner-actor-reads.decorator';
import { PatForbidden } from './pat-scope.decorator';

@PatForbidden('AUTH')
@Controller('auth')
export class EmailAuthController {
  constructor(private readonly emailAuth: EmailAuthService) {}

  @Post('signup/send-code')
  @ReadsNeither()
  sendSignupCode(@Req() req: Request, @Body() dto: SendEmailCodeDto) {
    return this.emailAuth.sendSignupCode({
      email: dto.email,
      visitor: visitorAddress(req),
      locale: resolveRequestLocale(req.headers),
    });
  }

  @Post('signup/verify')
  @ReadsNeither()
  verifySignup(@Req() req: Request, @Body() dto: VerifyEmailSignupDto) {
    return this.emailAuth.verifySignup({
      email: dto.email,
      code: dto.code,
      password: dto.password,
      name: dto.name,
      visitor: visitorAddress(req),
      host: req.headers.host,
      locale: resolveRequestLocale(req.headers),
    });
  }

  @Post('password-reset/send-code')
  @ReadsNeither()
  sendPasswordResetCode(@Req() req: Request, @Body() dto: SendEmailCodeDto) {
    return this.emailAuth.sendPasswordResetCode({
      email: dto.email,
      visitor: visitorAddress(req),
      locale: resolveRequestLocale(req.headers),
    });
  }

  @Post('password-reset/verify')
  @ReadsNeither()
  verifyPasswordReset(@Req() req: Request, @Body() dto: VerifyPasswordResetDto) {
    return this.emailAuth.verifyPasswordReset({
      email: dto.email,
      code: dto.code,
      newPassword: dto.newPassword,
      visitor: visitorAddress(req),
      host: req.headers.host,
    });
  }
}
