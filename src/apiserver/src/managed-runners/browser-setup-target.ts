import type { PrismaService } from '../prisma/prisma.service';
import { AGENT_FIX_RUNNER_SELECT, agentFixesOf } from '../runners/attention-fix';
import type { ManagedRunnerBrowserGate } from './managed-runner-browser-gate';
import { theirMachine } from './team-machines';

/** Where a session that sets an integration up in a browser runs. */
export interface BrowserSetupTarget {
  runnerId: string;
  workspaceId: string;
  workspaceName: string;
}

/**
 * The account's managed runner, in a team the person's own there, when this deployment has Orbit Cloud Browser and the runner is online with a runnable
 * workspace and a signed-in engine; null otherwise. So "Set up with Orbit agent" always lands in a session that can
 * drive a developer console.
 */
export async function browserSetupTarget(
  prisma: PrismaService,
  gate: ManagedRunnerBrowserGate | undefined,
  ownerId: string,
  actorId: string,
): Promise<BrowserSetupTarget | null> {
  if (!gate?.enabled) return null;
  const managed = await prisma.managedRunner.findFirst({
    where: theirMachine(ownerId, actorId),
    select: { runnerId: true },
  });
  if (!managed) return null;
  const runner = await prisma.runner.findFirst({
    where: { id: managed.runnerId, ownerId },
    select: AGENT_FIX_RUNNER_SELECT,
  });
  if (!runner) return null;
  const verdict = (await agentFixesOf(prisma, ownerId, actorId, [runner])).get(runner.id);
  if (!verdict || verdict.blocked || !verdict.workspaceId || !verdict.workspaceName) return null;
  return {
    runnerId: runner.id,
    workspaceId: verdict.workspaceId,
    workspaceName: verdict.workspaceName,
  };
}
