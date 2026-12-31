import { ENGINE_CLI_NAMES, isEngine } from '@orbit/shared';
import type { Prisma } from '@prisma/client';
import { keyRowForSlug } from '../providers/engine-provider';
import { sharedPoolScope } from '../providers/usable-pools';

/** The name of the key or pool an account knows by `slug`; null for one it cannot use, or an engine's own sign-in. */
export async function keyOrPoolLabel(db: Prisma.TransactionClient, ownerId: string, slug: string): Promise<string | null> {
  const named = await keyRowForSlug(db, ownerId, slug)
    ?? await db.providerPool.findFirst({ where: { slug, OR: [{ ownerId }, sharedPoolScope(ownerId)] }, select: { label: true } });
  return named?.label ?? null;
}

export const engineName = (engine: string): string => (isEngine(engine) ? ENGINE_CLI_NAMES[engine] : engine);
