import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { signInMethodsOf } from '../users/sign-in-methods';
import { appleSignInConfig } from './apple-sign-in';
import { AuthService } from './auth.service';
import { accountDisabled } from './disabled-accounts';
import { IDENTITY_LINKED_ACTIVITY, IDENTITY_UNLINKED_ACTIVITY } from './google-login.service';
import { wechatConfig } from './sign-in-host';
import { GOOGLE, googleIsUsable } from './sign-in-providers.service';
import type { WechatAccounts, WechatIdentity } from './wechat.controller';

const provider = 'wechat';
const conflict = () => new ConflictException('Conflicting WeChat identities. Contact an administrator.');

@Injectable()
export class WechatLoginService implements WechatAccounts {
  constructor(private readonly prisma: PrismaService, private readonly auth: AuthService) {}

  async complete(identity: WechatIdentity, linkUserId: string | null) {
    // A profile link must never issue a session or create another account.
    if (linkUserId) return this.changeLink(linkUserId, identity);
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

  unlink(userId: string) {
    return this.changeLink(userId, null);
  }

  private async changeLink(userId: string, identity: WechatIdentity | null) {
    return this.prisma.$transaction(async tx => {
      const account = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          disabledAt: true, email: true, passwordHash: true,
          identities: { select: { id: true, provider: true, email: true } },
        },
      });
      if (account.disabledAt) throw accountDisabled();
      const methods = signInMethodsOf(account);
      const linked = account.identities.find(i => i.provider === provider);
      if (identity) {
        // Insert only. The unique owner, scoped OpenID and UnionID keys also
        // reject concurrent attempts to replace or transfer a connection.
        if (linked) throw new ConflictException('Disconnect WeChat before connecting another account.');
        await tx.userIdentity.create({ data: {
          userId, provider, subject: identity.subject, wechatUnionId: identity.unionId,
        } });
      } else {
        if (!linked) return { signInMethods: methods };
        const fallback = (account.email && account.passwordHash) ||
          (methods.apple && appleSignInConfig()?.webClientId) ||
          (methods.google && googleIsUsable(await tx.signInProvider.findUnique({ where: { provider: GOOGLE } })));
        if (!fallback) {
          throw new ForbiddenException('WeChat is your only available sign-in method. Connect another method first.');
        }
        const { count } = await tx.userIdentity.deleteMany({ where: { id: linked.id } });
        if (!count) throw conflict();
      }
      await tx.activity.create({ data: {
        actorId: userId, type: identity ? IDENTITY_LINKED_ACTIVITY : IDENTITY_UNLINKED_ACTIVITY,
        credentialKind: 'LOGIN', payload: { provider, method: 'SETTINGS' },
      } });
      return { signInMethods: { ...methods, wechat: !!identity } };
    }).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('WeChat is already connected. Disconnect it from the original account first.');
      }
      throw error;
    });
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
