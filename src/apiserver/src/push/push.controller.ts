import { BadRequestException, Body, ConflictException, Controller, Get, Logger, Optional, Patch, Post, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { RegisterDeviceTokenDto, UnregisterDeviceTokenDto, UpdateDeviceLocaleDto } from './dto';
import { isPushServiceEndpoint, WebPushTransport } from './web-push-transport';
import { Reads, ReadsNeither } from '../auth/owner-actor-reads.decorator';

/** Authenticated APNs/FCM/Web Push registration. Sending is independently configured in PushService. */
@PatForbidden('ACCOUNT')
@Controller('push')
export class PushController {
  private readonly log = new Logger(PushController.name);
  private readonly webPushPublicKey: string | null;
  constructor(private readonly prisma: PrismaService, @Optional() config?: ConfigService) {
    this.webPushPublicKey = config ? new WebPushTransport(config).publicKey : null;
  }

  /** The VAPID key a browser subscribes with; null when this server sends no web push, and the client hides its switch. */
  @UseGuards(JwtAuthGuard)
  @Get('web-config')
  @ReadsNeither()
  webConfig() {
    return { publicKey: this.webPushPublicKey };
  }

  /**
   * Register the current owner's device. APNs refreshes by token; Android also atomically
   * replaces the installation's previous token and returns a fresh account binding key. Either way
   * the row takes the caller's login session, and is pushed to only while that session lasts
   * (docs/push-login-session-design.md).
   */
  @UseGuards(JwtAuthGuard)
  @Post('register')
  @Reads('actorId')
  async register(@CurrentUser() user: AuthUser, @Body() dto: RegisterDeviceTokenDto) {
    const data = {
      platform: dto.platform ?? 'ios',
      environment: dto.environment ?? 'production',
      bundleId: dto.bundleId,
      loginSessionId: user.credential?.kind === 'LOGIN' ? user.credential.loginSessionId ?? null : null,
    };
    if (data.platform === 'android' && (!dto.installationId || data.environment !== 'production')) {
      throw new BadRequestException('Android requires installationId and environment=production');
    }
    if (data.platform === 'web') {
      if (!dto.webKeys || data.environment !== 'production' || data.bundleId !== 'web') {
        throw new BadRequestException('Web requires webKeys, bundleId=web and environment=production');
      }
      // The endpoint is where the server will POST: only a browser's own push service.
      if (!isPushServiceEndpoint(dto.token)) throw new BadRequestException('Web token must be a browser push service endpoint');
    }
    const webKeys = data.platform === 'web' && dto.webKeys ? { p256dh: dto.webKeys.p256dh, auth: dto.webKeys.auth } : undefined;
    const localePatch = dto.locale !== undefined ? { locale: dto.locale } : {};
    // Both unique identities (token and installation) move atomically, including across accounts.
    // A new Android row is also a fresh binding key: queued pushes/logout from the old login expire.
    try {
      return await withTransactionRetry(this.prisma, async (tx) => {
        const existing = await tx.deviceToken.findUnique({ where: { token: dto.token } });
        if (existing && existing.platform !== data.platform) {
          throw new ConflictException('Token is registered to a different push platform');
        }
        if (data.platform === 'android') {
          await tx.deviceToken.deleteMany({
            where: {
              platform: 'android',
              OR: [
                { token: dto.token },
                { bundleId: data.bundleId, environment: data.environment, installationId: dto.installationId },
              ],
            },
          });
          const row = await tx.deviceToken.create({
            data: { userId: user.actorId, token: dto.token, ...data, installationId: dto.installationId, ...localePatch },
          });
          return { ok: true, registrationKey: row.id };
        }
        await tx.deviceToken.upsert({
          where: { token: dto.token },
          create: { userId: user.actorId, token: dto.token, ...data, ...(webKeys ? { webKeys } : {}), ...localePatch },
          update: { userId: user.actorId, ...data, ...(webKeys ? { webKeys } : {}), ...localePatch },
        });
        return { ok: true };
      }, loggedRetry(this.log, 'push.register', {
        transaction: { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      }));
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('Device registration changed concurrently; register the current token again');
      }
      throw err;
    }
  }

  /**
   * Update only `DeviceToken.locale` in place without rotating Android's `registrationKey` or
   * rewriting token/session fields (docs/design/language-switching.md). Keyed by `registrationKey`
   * for Android, or `(platform, token)` for iOS/Web, always scoped to the caller.
   */
  @UseGuards(JwtAuthGuard)
  @Patch('locale')
  @Reads('actorId')
  async updateLocale(@CurrentUser() user: AuthUser, @Body() dto: UpdateDeviceLocaleDto) {
    const platform = dto.platform ?? (dto.registrationKey && !dto.token ? 'android' : 'ios');
    if (platform === 'android' && !dto.registrationKey) {
      throw new BadRequestException('Android requires registrationKey');
    }
    if (platform !== 'android' && !dto.token) {
      throw new BadRequestException('iOS and Web require token');
    }
    const where: Prisma.DeviceTokenWhereInput = platform === 'android'
      ? { id: dto.registrationKey, userId: user.actorId, platform: 'android' }
      : { token: dto.token, userId: user.actorId, platform };
    const { count } = await this.prisma.deviceToken.updateMany({ where, data: { locale: dto.locale } });
    return { ok: true, updated: count > 0 };
  }

  /** Drop a device token (e.g. on sign-out). Scoped to the caller so you can only remove your own. */
  @UseGuards(JwtAuthGuard)
  @Post('unregister')
  @Reads('actorId')
  async unregister(@CurrentUser() user: AuthUser, @Body() dto: UnregisterDeviceTokenDto) {
    const platform = dto.platform ?? 'ios';
    if (platform === 'android' && !dto.registrationKey) {
      throw new BadRequestException('Android requires registrationKey');
    }
    await this.prisma.deviceToken.deleteMany({
      where: {
        token: dto.token, userId: user.actorId, platform,
        ...(platform === 'android' ? { id: dto.registrationKey } : {}),
      },
    });
    return { ok: true };
  }
}
