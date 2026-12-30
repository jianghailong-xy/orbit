import type { Prisma } from '@prisma/client';
import { askerInSession } from '../auth/work-people';

export const PREVIEW_ACCOUNT_SITE = { user: { select: { signupSite: true } } } as const satisfies Prisma.AccountSelect;

/** Personal links keep the account's site. A team link uses the caller or the person the session is answering. */
export async function previewSignupSite(
  db: { user: Pick<Prisma.TransactionClient['user'], 'findUnique'>; session: Pick<Prisma.TransactionClient['session'], 'findUnique'> },
  account: { user: { signupSite: string | null } | null } | null | undefined,
  actorId?: string | null,
  sessionId?: string | null,
): Promise<string | null> {
  if (account?.user) return account.user.signupSite;
  const personId = actorId ?? await askerInSession(db, sessionId);
  if (!personId) return null;
  const person = await db.user.findUnique({ where: { id: personId }, select: { signupSite: true } });
  return person?.signupSite ?? null;
}

// Keep one stored route per port. Only single-label Orbit hosts have a second address.
export function accountPreviewHost(host: string, signupSite: string | null): string {
  return signupSite === 'orbitd.work'
    ? host.replace(/^([a-z0-9-]+)\.orbitd\.app$/, '$1.orbitd.cn')
    : host;
}

// Use only for route lookup. Nonces, grants, WebSocket origins and cookies bind to the actual host.
export function storedPreviewHost(host: string): string {
  return host.replace(/^([a-z0-9-]+)\.orbitd\.cn$/, '$1.orbitd.app');
}
