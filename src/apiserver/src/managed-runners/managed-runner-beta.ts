import type { PrismaService } from '../prisma/prisma.service';
import { compareRunnerReleaseVersions, isRunnerReleaseVersion } from '../runner-api/runner-release';

/** Whether a release version names a prerelease (a beta). Build metadata does not select the beta channel. */
function prerelease(version: string): boolean {
  return version.split('+', 1)[0].includes('-');
}

/** Whether the owner takes beta releases: Settings → General → Beta updates (`acceptBetaUpdates`), off unless true. */
export async function acceptsBetaUpdates(prisma: PrismaService, ownerId: string): Promise<boolean> {
  const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { preferences: true } });
  const prefs = owner?.preferences;
  return !!prefs && typeof prefs === 'object' && !Array.isArray(prefs) && prefs.acceptBetaUpdates === true;
}

/** The target release held for this owner, if any. Build metadata does not select the beta channel. */
export async function heldBetaVersion(prisma: PrismaService, ownerId: string, version?: string | null): Promise<string | undefined> {
  if (!isRunnerReleaseVersion(version) || !prerelease(version)) return undefined;
  return (await acceptsBetaUpdates(prisma, ownerId)) ? undefined : version;
}

/**
 * Decision B1 (docs/runner-beta-updates-design.md): whether a runner that reports `running` runs a beta newer than the
 * stable release `stable`, which an account without Beta updates keeps rather than move back to `stable`. Without
 * `stable` any beta counts, since none can be shown older. A runner on a release that is no beta, or one reporting no
 * release (`managed-<sha>`, an image from before release-built ones), does not: it is moved onto the stable image.
 */
export function runsNewerBeta(running: string | null | undefined, stable: string | null | undefined): boolean {
  if (!isRunnerReleaseVersion(running) || !prerelease(running)) return false;
  return !stable || compareRunnerReleaseVersions(running, stable) > 0;
}
