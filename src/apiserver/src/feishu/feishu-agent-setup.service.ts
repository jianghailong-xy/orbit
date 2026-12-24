import { ConflictException, ForbiddenException, Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import {
  FEISHU_AGENT_SETUP_UNAVAILABLE,
  FEISHU_NOT_ALLOWED,
  FEISHU_NOT_ALLOWED_MESSAGE,
  type FeishuAgentSetupResponse,
} from '@orbit/shared';
import {
  MANAGED_RUNNER_BROWSER_GATE,
  type ManagedRunnerBrowserGate,
} from '../managed-runners/managed-runner-browser-gate';
import { theirMachine } from '../managed-runners/team-machines';
import { PrismaService } from '../prisma/prisma.service';
import { AGENT_FIX_RUNNER_SELECT, agentFixesOf } from '../runners/attention-fix';
import { isEngineSignedOut } from '../sessions/engine-signin-preflight';
import { SessionsService } from '../sessions/sessions.service';
import { FeishuAppService } from './feishu-app.service';

function publicOrigin(): string {
  return (process.env.PUBLIC_ORIGIN?.trim() || 'http://localhost:2086').replace(/\/+$/, '');
}

/**
 * One-click "Set up with Orbit agent" (docs/design/feishu-agent-setup.md D1):
 * only offered when the deployment has Orbit Cloud Browser enabled AND this account's managed runner
 * is online with a runnable workspace and signed-in engine, so pressing the button always lands in a
 * browser-capable session that can actually drive the Feishu/Lark Developer Console.
 */
@Injectable()
export class FeishuAgentSetupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly apps: FeishuAppService,
    @Inject(forwardRef(() => SessionsService)) private readonly sessions: SessionsService,
    @Optional() @Inject(MANAGED_RUNNER_BROWSER_GATE) private readonly browserGate?: ManagedRunnerBrowserGate,
  ) {}

  /** Whether `Set up with Orbit agent` can launch a browser-capable setup session for this account now. */
  async isReady(ownerId: string, actorId: string): Promise<boolean> {
    return (await this.findEligibleTarget(ownerId, actorId)) !== null;
  }

  /** Start a dedicated setup session on the account's Cloud Browser managed runner. */
  async start(ownerId: string, actorId: string): Promise<FeishuAgentSetupResponse> {
    if (!(await this.apps.allowed())) {
      throw new ForbiddenException({ code: FEISHU_NOT_ALLOWED, message: FEISHU_NOT_ALLOWED_MESSAGE });
    }
    const target = await this.findEligibleTarget(ownerId, actorId);
    if (!target) {
      throw new ConflictException({
        code: FEISHU_AGENT_SETUP_UNAVAILABLE,
        message: 'One-click Orbit agent setup requires an online Orbit Cloud runner with Cloud Browser enabled and a signed-in engine. Copy the setup prompt instead.',
      });
    }
    const origin = publicOrigin();
    const title = 'Set up Feishu bot';
    const prompt =
      `Connect a Feishu or Lark bot to my Orbit at ${origin}. ` +
      `Follow ${origin}/feishu-setup.md and tell me when it needs my approval. ` +
      `Use the Orbit Cloud browser (browser_open / browser_request_sign_in) to configure the Feishu or Lark Developer Console, ` +
      `and never reveal, read, or ask me to paste the App Secret into chat.`;

    try {
      const created = await this.sessions.create(ownerId, {
        workspaceId: target.workspaceId,
        assignedRunnerId: target.runnerId,
        prompt,
        title,
      }, { requestedById: actorId });
      return {
        sessionId: created.id,
        workspaceId: target.workspaceId,
        workspaceName: target.workspaceName,
        title,
      };
    } catch (error) {
      if (isEngineSignedOut(error)) {
        throw new ConflictException({
          code: FEISHU_AGENT_SETUP_UNAVAILABLE,
          message: 'The engine on your Orbit Cloud runner is signed out. Sign in first or copy the setup prompt to a local agent.',
        });
      }
      throw error;
    }
  }

  private async findEligibleTarget(
    ownerId: string,
    actorId: string,
  ): Promise<{ runnerId: string; workspaceId: string; workspaceName: string } | null> {
    if (!this.browserGate?.enabled) return null;
    const managed = await this.prisma.managedRunner.findFirst({
      where: theirMachine(ownerId, actorId),
      select: { runnerId: true },
    });
    if (!managed) return null;
    const runner = await this.prisma.runner.findFirst({
      where: { id: managed.runnerId, ownerId },
      select: AGENT_FIX_RUNNER_SELECT,
    });
    if (!runner) return null;
    const verdict = (await agentFixesOf(this.prisma, ownerId, actorId, [runner])).get(runner.id);
    if (!verdict || verdict.blocked || !verdict.workspaceId || !verdict.workspaceName) return null;
    return {
      runnerId: runner.id,
      workspaceId: verdict.workspaceId,
      workspaceName: verdict.workspaceName,
    };
  }
}
