import type { PrismaService } from '../prisma/prisma.service';
import { isRunnerReleaseVersion } from '../runner-api/runner-release';

/** The target release held for this owner, if any. Build metadata does not select the beta channel. */
export async function heldBetaVersion(prisma: PrismaService, ownerId: string, version?: string | null): Promise<string | undefined> {
  if (!isRunnerReleaseVersion(version) || !version.split('+', 1)[0].includes('-')) return undefined;
  const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { preferences: true } });
  const prefs = owner?.preferences;
  return prefs && typeof prefs === 'object' && !Array.isArray(prefs) && prefs.acceptBetaUpdates === true ? undefined : version;
}
