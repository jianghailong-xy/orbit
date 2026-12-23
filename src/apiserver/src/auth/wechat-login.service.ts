import { ConflictException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';
import { accountDisabled } from './disabled-accounts';
import { IDENTITY_LINKED_ACTIVITY } from './google-login.service';
import { wechatConfig } from './sign-in-host';
import type { WechatAccounts, WechatIdentity } from './wechat.controller';

const provider = 'wechat';
const conflict = () => new ConflictException('Conflicting WeChat identities. Contact an administrator.');

@Injectable()
export class WechatLoginService implements WechatAccounts {
  constructor(private readonly prisma: PrismaService, private readonly auth: AuthService) {}

  async complete(identity: WechatIdentity, linkUserId: string | null) {
    // A profile link must never issue a session or create another account.
    if (linkUserId) throw new ServiceUnavailableException('WeChat linking is unavailable.');
    const user = await this.resolve(identity).catch(async (error: unknown) => {
      // Two independent tickets for the same new account can race. The unique
      // indexes roll back the losing insert. Resolve against the winner once.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      const linked = await this.returning(identity);
      if (!linked) throw conflict();
      return linked;
    });
    return this.auth.completeLogin(user);
  }

  private async returning({ subject, unionId }: WechatIdentity) {
    const matches = await this.prisma.userIdentity.findMany({
      where: { provider, OR: [{ subject }, ...(unionId ? [{ wechatUnionId: unionId }] : [])] },
      include: { user: true },
    });
    const [linked] = matches;
    if (!linked) return null;
    if (matches.length > 1 || (unionId && linked.wechatUnionId && linked.wechatUnionId !== unionId)) throw conflict();
    if (linked.user.disabledAt) throw accountDisabled();

    // Remember the current website's scoped OpenID even if UnionID found the
    // account. A later response can omit UnionID. Never erase or replace one.
    const { count } = await this.prisma.userIdentity.updateMany({
      where: { id: linked.id, subject: linked.subject, wechatUnionId: linked.wechatUnionId, user: { disabledAt: null } },
      data: { subject, wechatUnionId: unionId ?? undefined, lastSignInAt: new Date() },
    });
    if (!count) throw conflict();
    return linked.user;
  }

  private async resolve(identity: WechatIdentity) {
    const linked = await this.returning(identity);
    if (linked) return linked;
    if (!wechatConfig()?.signup) {
      throw new ForbiddenException('WeChat signup is closed. Sign in to your existing account and connect WeChat from your profile.');
    }
    if ((await this.auth.getSetupStatus()).needsSetup) {
      throw new ForbiddenException('Create the first administrator at /setup before signing in with WeChat.');
    }
    return this.prisma.$transaction(async tx => {
      const user = await tx.user.create({ data: { name: 'WeChat user', role: 'MEMBER' } });
      await tx.userIdentity.create({ data: {
        userId: user.id, provider, subject: identity.subject, wechatUnionId: identity.unionId, lastSignInAt: new Date(),
      } });
      await tx.activity.create({ data: {
        actorId: user.id, type: IDENTITY_LINKED_ACTIVITY, credentialKind: 'LOGIN', payload: { provider, method: 'SIGNUP' },
      } });
      return user;
    });
  }
}
