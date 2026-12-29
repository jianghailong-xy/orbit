import { ConflictException, ForbiddenException, Inject, Injectable, Optional } from '@nestjs/common';
import {
  DINGTALK_AGENT_SETUP_UNAVAILABLE,
  DINGTALK_NOT_ALLOWED,
  DINGTALK_NOT_ALLOWED_MESSAGE,
  type DingTalkAgentSetupResponse,
} from '@orbit/shared';
import { browserSetupTarget } from '../managed-runners/browser-setup-target';
import { MANAGED_RUNNER_BROWSER_GATE, type ManagedRunnerBrowserGate } from '../managed-runners/managed-runner-browser-gate';
import { PrismaService } from '../prisma/prisma.service';
import { isEngineSignedOut } from '../sessions/engine-signin-preflight';
import { SessionsService } from '../sessions/sessions.service';
import { DingTalkAppService } from './dingtalk-app.service';
import { publicOrigin } from './dingtalk-setup-sessions.service';

/** "Set up with Orbit agent" (docs/design/dingtalk-bot.md §10), as Feishu's: a session on the account's Cloud Browser runner. */
@Injectable()
export class DingTalkAgentSetupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly apps: DingTalkAppService,
    private readonly sessions: SessionsService,
    @Optional() @Inject(MANAGED_RUNNER_BROWSER_GATE) private readonly browserGate?: ManagedRunnerBrowserGate,
  ) {}

  /** Whether `start` has somewhere to run now. */
  async isReady(ownerId: string, actorId: string): Promise<boolean> {
    return (await browserSetupTarget(this.prisma, this.browserGate, ownerId, actorId)) !== null;
  }

  async start(ownerId: string, actorId: string): Promise<DingTalkAgentSetupResponse> {
    if (!(await this.apps.allowed())) throw new ForbiddenException({ code: DINGTALK_NOT_ALLOWED, message: DINGTALK_NOT_ALLOWED_MESSAGE });
    const target = await browserSetupTarget(this.prisma, this.browserGate, ownerId, actorId);
    if (!target) {
      throw new ConflictException({
        code: DINGTALK_AGENT_SETUP_UNAVAILABLE,
        message: 'One-click Orbit agent setup requires an online Orbit Cloud runner with Cloud Browser enabled and a signed-in engine. Copy the setup prompt instead.',
      });
    }
    const origin = publicOrigin();
    const { app } = await this.apps.integration(ownerId);
    // With an app connected the button says "Configure": the agent fixes that app instead of making another.
    const title = app ? 'Configure DingTalk bot' : 'Set up DingTalk bot';
    const goal = app
      ? `Help me configure or troubleshoot my DingTalk app (${app.clientId}) in Orbit at ${origin}. Follow ${origin}/dingtalk-setup.md#troubleshooting`
      : `Connect a DingTalk bot to my Orbit at ${origin}. Follow ${origin}/dingtalk-setup.md`;
    const prompt =
      `${goal} and tell me when anything needs my approval. ` +
      `Use the Orbit Cloud browser (browser_open / browser_request_sign_in) to configure the DingTalk developer console, ` +
      `and never reveal, read, or ask me to paste the Client Secret into chat.`;
    try {
      const created = await this.sessions.create(ownerId, {
        workspaceId: target.workspaceId,
        assignedRunnerId: target.runnerId,
        prompt,
        title,
      }, { requestedById: actorId });
      return { sessionId: created.id, workspaceId: target.workspaceId, workspaceName: target.workspaceName, title };
    } catch (error) {
      if (isEngineSignedOut(error)) {
        throw new ConflictException({
          code: DINGTALK_AGENT_SETUP_UNAVAILABLE,
          message: 'The engine on your Orbit Cloud runner is signed out. Sign in first or copy the setup prompt to a local agent.',
        });
      }
      throw error;
    }
  }
}
