import type { Prisma } from '@prisma/client';
import { spenderOf, type SpendingWork } from '../auth/work-people';
import { generateToken, sha256 } from '../common/crypto.util';
import type { PrismaService } from '../prisma/prisma.service';
import { POOL_GATEWAY_TOKEN_TTL_MS } from './shared-pool';

/**
 * Orbit's own models (docs/orbit-models-design.md §5.1): the deployment switch, Orbit's key, and the token a session
 * on them runs with in the key's place.
 */

/** The deployment switch, read on every call so a spec can turn it: only `true` is on. */
export const ORBIT_MODELS_FLAG = 'ORBIT_MODELS_ENABLED';

export function orbitModelsEnabled(): boolean {
  return process.env[ORBIT_MODELS_FLAG]?.trim().toLowerCase() === 'true';
}

/**
 * Orbit's DeepSeek key, which lives in the server's environment and nowhere else. Read only where a request is sent
 * (OrbitModelsGatewayService); never put it in a row, a log line or anything a runner is handed. Apart from
 * DEEPSEEK_API_KEY, so that what people's use costs can be told from what titles and Ask cost.
 */
export const ORBIT_MODELS_KEY_ENV = 'ORBIT_MODELS_DEEPSEEK_API_KEY';

export function orbitModelsKey(): string | null {
  return process.env[ORBIT_MODELS_KEY_ENV]?.trim() || null;
}

/** The provider a session on Orbit models records: a platform value, never a key's or a pool's slug. */
export const ORBIT_MODELS_PROVIDER_SLUG = 'orbit-models';

/** The gateway's path under the API prefix; the engine appends `/v1/messages` to it. */
export const ORBIT_MODELS_GATEWAY_PATH = '/api/gw/models';

/** An Orbit models token starts with this; the other gateways' start `orbit-gw-`, `orbit-gwl-` and `orbit-gwk-`. */
export const ORBIT_MODEL_TOKEN_PREFIX = 'orbit-gwm-';

/**
 * Mint the token a build of such a session's engine environment carries, and store only its hash, as
 * mintKeyGatewayToken does for a key. The session's earlier tokens stay good, since a warm engine may still hold one,
 * and move with it, person and account included; its expired ones are deleted.
 */
export async function mintOrbitModelToken(
  db: Prisma.TransactionClient | PrismaService,
  session: SpendingWork & { id: string },
  now: Date,
): Promise<string> {
  const token = `${ORBIT_MODEL_TOKEN_PREFIX}${generateToken(32)}`;
  const holder = { accountId: session.ownerId, userId: spenderOf(session), expiresAt: new Date(now.getTime() + POOL_GATEWAY_TOKEN_TTL_MS) };
  await db.orbitModelToken.deleteMany({ where: { sessionId: session.id, expiresAt: { lte: now } } });
  await db.orbitModelToken.updateMany({ where: { sessionId: session.id }, data: holder });
  await db.orbitModelToken.create({ data: { ...holder, sessionId: session.id, tokenHash: sha256(token) } });
  return token;
}
