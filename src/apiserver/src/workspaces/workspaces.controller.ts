import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import type { MainCheckoutActionPost } from '@orbit/shared';
import { PublicIdPipe } from '../common/public-id';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatScope, refuseOwnerFieldsToToken, workspaceConfinement } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { WorkspacesService } from './workspaces.service';
import { MainCheckoutService } from './main-checkout.service';
import { CreateWorkspaceDto, ReorderWorkspacesDto, UpdateWorkspaceDto } from './dto';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { TeamRole } from '../auth/team-role';
import { viewerOf } from '../auth/work-visibility';
import { LANDING_HOLD_OWNER_CHANNEL_ONLY } from '../projects/landing-hold.service';

@UseGuards(JwtAuthGuard)
// Both paths are live on purpose: `workspaces` is the name, `agents` is what every already-
// shipped client (web build, TestFlight iOS/macOS, field runners) still calls. The alias goes
// away once those have all rolled over; until then removing it is a hard break, not a cleanup.
@TeamRole('ADMIN')
@Controller(['workspaces', 'agents'])
export class WorkspacesController {
  constructor(
    private readonly workspaces: WorkspacesService,
    private readonly mainCheckout: MainCheckoutService,
  ) {}

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post()
  @Reads('ownerId', 'actorId')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateWorkspaceDto) {
    return this.workspaces.create(user.ownerId, dto, user.actorId);
  }

  @PatScope('workspaces:read', { workspaceConfinable: 'LIST' })
  @Get()
  @Reads('actorId', 'ownerId')
  list(@CurrentUser() user: AuthUser) {
    return this.workspaces.list(viewerOf(user), workspaceConfinement(user));
  }

  // Persist the sidebar drag order. Declared before the `:id` routes; the static
  // path keeps it from being shadowed by a param route.
  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post('reorder')
  @Reads('actorId', 'ownerId')
  reorder(@CurrentUser() user: AuthUser, @Body() dto: ReorderWorkspacesDto) {
    return this.workspaces.reorder(viewerOf(user), dto.ids);
  }

  @PatScope('workspaces:read', { workspaceConfinable: { params: { id: 'workspace' } } })
  @Get(':id')
  @Reads('actorId', 'ownerId')
  get(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.workspaces.getWithUsage(viewerOf(user), id);
  }

  @PatScope('workspaces:write', { workspaceConfinable: { params: { id: 'workspace' } } })
  @Patch(':id')
  @Reads('ownerId', 'actorId')
  update(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: UpdateWorkspaceDto) {
    // docs/design/protected-branch-landing.md §8, §12: Push as me lends the workspace the owner's GitHub identity, so
    // only the owner signed in to a client chooses it — not a token an agent or a script could hold.
    if (dto.landingMode !== undefined && user.credential?.kind !== 'LOGIN') {
      throw new ForbiddenException({
        code: 'LANDING_MODE_OWNER_ONLY',
        message: "Only the workspace's owner, signed in to Orbit, can choose how landings reach GitHub.",
      });
    }
    return this.workspaces.update(user.ownerId, id, dto, undefined, user.actorId);
  }

  @PatScope('workspaces:write', { workspaceConfinable: { params: { id: 'workspace' } } })
  @Delete(':id')
  @Reads('ownerId')
  remove(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.workspaces.remove(user.ownerId, id);
  }

  /** Ask this workspace's runner to clean up the shared checkout it works in (rescue what's there
   *  onto a branch, then return it to HEAD). Queued for the next heartbeat; the outcome lands on
   *  the workspace's repoCleanup fields. */
  @PatScope('workspaces:write', { workspaceConfinable: { params: { id: 'workspace' } } })
  @Post(':id/repo-cleanup')
  @Reads('ownerId', 'actorId')
  cleanUpRepo(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.workspaces.requestRepoCleanup(user.ownerId, id, user.actorId);
  }

  /** The main checkout as its runner sees it now (docs/main-checkout-git-contract.md §2), with the patches of the
   *  files named by `diff` (repeat it per file). A runner without `main-checkout-git/v1` is answered from its last
   *  heartbeat, with `actionsSupported: false`. */
  @PatScope('workspaces:read', { workspaceConfinable: { params: { id: 'workspace' } } })
  @Get(':id/main-checkout')
  @Reads('ownerId', 'actorId')
  mainCheckoutRead(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('diff') diff?: string | string[],
    @Query('commit') commit?: string | string[],
    @Query('machineId', PublicIdPipe) machineId?: string,
  ) {
    return this.mainCheckout.read(user.ownerId, id, diff === undefined ? [] : Array.isArray(diff) ? diff : [diff], commit, machineId, user.actorId);
  }

  /** Move, commit, push or rescue the main checkout (§5). Queued for the runner; the outcome is a line in
   *  `initiatedFromSessionId` and the answer to a repeat of the same `requestId`. `overrideHold` pushes into a branch a
   *  landing holds (parallel-landing-queue.md §3.12.6): the owner's or an ADMIN's, signed in, as starting a hold is. */
  @PatScope('workspaces:write', {
    workspaceConfinable: { params: { id: 'workspace' }, body: { targetSessionId: 'session', initiatedFromSessionId: 'session' } },
  })
  @Post(':id/main-checkout/actions')
  @HttpCode(200)
  @Reads('ownerId', 'actorId')
  mainCheckoutAct(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body(PublicIdPipe.forFields('targetSessionId', 'initiatedFromSessionId')) body: MainCheckoutActionPost,
    @Query('machineId', PublicIdPipe) machineId?: string,
    @Headers('x-orbit-session-id') actingSessionId?: string,
  ) {
    refuseOwnerFieldsToToken(user.credential, { overrideHold: body?.overrideHold });
    if (body?.overrideHold !== undefined && actingSessionId?.trim()) {
      throw new ForbiddenException({
        code: LANDING_HOLD_OWNER_CHANNEL_ONLY,
        message: 'Only a person signed in to Orbit can push to a branch that is held.',
      });
    }
    return this.mainCheckout.act(user.ownerId, id, body, machineId, user.actorId);
  }

  /** Cancel an action the runner has not been handed yet (the RUNNER_OFFLINE line's Cancel). */
  @PatScope('workspaces:write', { workspaceConfinable: { params: { id: 'workspace' } } })
  @Post(':id/main-checkout/actions/:requestId/cancel')
  @HttpCode(200)
  @Reads('ownerId', 'actorId')
  mainCheckoutCancel(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('requestId') requestId: string,
    @Query('machineId', PublicIdPipe) machineId?: string,
  ) {
    return this.mainCheckout.cancel(user.ownerId, id, requestId, machineId, user.actorId);
  }

  /** What this workspace's sessions no longer ask about ("always allow" answers that outlived
   *  the session they were given in). */
  @PatScope('workspaces:read', { workspaceConfinable: { params: { id: 'workspace' } } })
  @Get(':id/permission-rules')
  @Reads('ownerId')
  permissionRules(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.workspaces.listPermissionRules(user.ownerId, id);
  }

  /** Revoke one standing grant; this workspace's sessions ask about that call again. */
  @PatScope('workspaces:write', { workspaceConfinable: { params: { id: 'workspace' } } })
  @Delete(':id/permission-rules/:ruleId')
  @Reads('ownerId')
  removePermissionRule(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('ruleId', PublicIdPipe) ruleId: string,
  ) {
    return this.workspaces.removePermissionRule(user.ownerId, id, ruleId);
  }
}
