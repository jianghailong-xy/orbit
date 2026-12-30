import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { PauseAccountDto } from '../common/account-pause';
import { PublicIdPipe } from '../common/public-id';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden, PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import {
  AddProviderPoolMemberDto,
  CreateModelProviderDto,
  CreateProviderPoolDto,
  TestModelProviderDto,
  TestStoredProviderDto,
  UpdateModelProviderDto,
  UpdateProviderModelTierDto,
} from './dto';
import { PrismaService } from '../prisma/prisma.service';
import { learnModelIdentities } from '../runner-api/model-identity';
import { subagentTierView } from '../runner-api/subagent-route';
import { CodexLoginService } from './codex-login.service';
import { DeepSeekBalanceService } from './deepseek-balance.service';
import { ProvidersService } from './providers.service';
import { Reads, ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { TeamRole } from '../auth/team-role';
import { viewerOf } from '../auth/work-visibility';
import { auditActor } from '../accounts/team-audit';

/**
 * Model providers for signed-in users. GET / is the de-sensitized picker catalog (shared +
 * the caller's own; never a key or endpoint). The /mine routes are each user's personal
 * (BYOK) providers — owner-scoped CRUD (including reading back one's own key), no role gate. Shared providers are managed in the
 * admin-only AdminProvidersController.
 */
@UseGuards(JwtAuthGuard)
@TeamRole('ADMIN')
@Controller('providers')
export class ProvidersController {
  constructor(
    private readonly providers: ProvidersService,
    private readonly codexLogin: CodexLoginService,
    private readonly balances: DeepSeekBalanceService,
    private readonly prisma: PrismaService,
  ) {}

  @PatScope('workspaces:read', { workspaceConfinable: false })
  @Get()
  @Reads('ownerId')
  list(@CurrentUser() user: AuthUser) {
    return this.providers.listPublic(user.ownerId);
  }

  @PatScope('workspaces:read', { workspaceConfinable: false })
  @Get('mine')
  @Reads('ownerId')
  listMine(@CurrentUser() user: AuthUser) {
    return this.providers.listMine(user.ownerId);
  }

  // The stored key of one of the caller's own providers, in the clear — what the edit form fills
  // its key field from. Owner-scoped: there is no route here that reveals a shared provider's key, and
  // nobody reads a team's back (docs/team-design.md §6.2).
  @PatForbidden('SECRET_REVEAL')
  @Get('mine/:id/key')
  @TeamRole('ADMIN')
  @Reads('actorId', 'ownerId')
  revealMineKey(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.providers.revealKey(user.ownerId, id, user.actorId);
  }

  // The DeepSeek account balance behind one of the caller's own DeepSeek keys. This server asks
  // DeepSeek with the stored key, which never leaves it; providers holding the same key share one
  // read, and `?refresh=1` asks again (at most once per 10 s for a key).
  @PatScope('workspaces:read', { workspaceConfinable: false })
  @Get('mine/:id/balance')
  @Reads('ownerId')
  balanceMine(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('refresh') refresh?: string,
  ) {
    return this.balances.balance(user.ownerId, id, refresh === '1');
  }

  // What uses one of the caller's own keys, per engine: its open sessions and the task pins naming it
  // (docs/provider-engine-contract.md §3.6) — what a client shows before the key is disabled or
  // deleted. The same read that refuses changing the protocol of a key in use. Owner-scoped: a shared
  // row, or another user's, reads as not-found.
  @PatScope('workspaces:read', { workspaceConfinable: false })
  @Get('mine/:id/usage')
  @Reads('ownerId')
  usageMine(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.providers.usage(user.ownerId, id);
  }

  // The vendor presets' current model lists, for the connect form. Public catalogue data (no key,
  // no endpoint) that the browser can't derive: its copy is whatever shipped in the bundle, while
  // this one carries the latest models.dev refresh.
  @PatScope('workspaces:read', { workspaceConfinable: false })
  @Get('presets')
  @ReadsNeither()
  presets() {
    return this.providers.presetModels();
  }

  // Stateless key/endpoint probe for the add/edit form — any signed-in user, own inputs only. A Cursor
  // key is checked by one of the caller's runners instead (ProvidersService.checkCursorKey).
  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post('test')
  @Reads('ownerId')
  test(@CurrentUser() user: AuthUser, @Body() dto: TestModelProviderDto) {
    return this.providers.testConnection(dto, user.ownerId);
  }

  // Test one of the caller's own saved keys with the key it holds, turned off or not (Test and enable;
  // docs/mocks/provider-connect-fix-with-agent). Owner-scoped like every write; changes nothing.
  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post('mine/:id/test')
  @Reads('ownerId')
  testMine(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: TestStoredProviderDto) {
    return this.providers.testStored(user.ownerId, id, dto?.model);
  }

  // Check one of the caller's own Cursor keys again on a runner of theirs, and keep what Cursor answered
  // on the key. Owner-scoped: a shared row, or another user's, reads as not-found.
  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post('mine/:id/key-check')
  @Reads('ownerId')
  recheckMineKey(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.providers.recheckCursorKey(user.ownerId, id);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post('mine')
  @Reads('actorId', 'ownerId')
  createMine(@CurrentUser() user: AuthUser, @Body() dto: CreateModelProviderDto) {
    return this.providers.create(user.ownerId, dto, auditActor(user));
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Patch('mine/:id')
  @Reads('actorId', 'ownerId')
  updateMine(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: UpdateModelProviderDto) {
    return this.providers.update(user.ownerId, id, dto, auditActor(user));
  }

  // The Providers page's Tier column and the SubAgents settings' provider list (docs/subagent-design.md §7).
  @PatScope('workspaces:read', { workspaceConfinable: false })
  @Get('subagent-tiers')
  @Reads('actorId', 'ownerId')
  subagentTiers(@CurrentUser() user: AuthUser) {
    return subagentTierView(this.prisma, viewerOf(user), new Date(), (sightings) => void learnModelIdentities(this.prisma, sightings));
  }

  // The owner's tier for a model the catalogue gives none. Human-only: the runner's provider doors take no tier.
  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Patch('mine/:id/model-tier')
  @Reads('actorId', 'ownerId')
  setModelTier(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: UpdateProviderModelTierDto) {
    return this.providers.setModelTier(user.ownerId, id, dto.model, dto.tier ?? null, auditActor(user));
  }

  // The owner's tier for a model of a built-in engine's catalogue (Claude Code, Cursor, …), set or cleared (null).
  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Patch('builtin/:engine/model-tier')
  @Reads('ownerId')
  setBuiltinModelTier(@CurrentUser() user: AuthUser, @Param('engine') engine: string, @Body() dto: UpdateProviderModelTierDto) {
    return this.providers.setBuiltinModelTier(user.ownerId, engine, dto.model, dto.tier ?? null);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Delete('mine/:id')
  @Reads('actorId', 'ownerId')
  removeMine(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.providers.remove(user.ownerId, id, auditActor(user));
  }

  // Account pools: several of the caller's own subscription providers dispatched under one slug.
  // Owner-scoped like /mine. A provider that could never be chosen from a pool is refused with the
  // reason, not accepted.
  @PatScope('workspaces:read', { workspaceConfinable: false })
  @Get('pools')
  @Reads('ownerId')
  listPools(@CurrentUser() user: AuthUser) {
    return this.providers.listPools(user.ownerId);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post('pools')
  @Reads('ownerId', 'actorId')
  createPool(@CurrentUser() user: AuthUser, @Body() dto: CreateProviderPoolDto) {
    return this.providers.createPool(user.ownerId, dto, user.actorId, auditActor(user));
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Delete('pools/:id')
  @Reads('actorId', 'ownerId')
  removePool(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.providers.removePool(user.ownerId, id, auditActor(user));
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post('pools/:id/members')
  @Reads('actorId', 'ownerId')
  addPoolMember(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: AddProviderPoolMemberDto,
  ) {
    return this.providers.addPoolMember(user.ownerId, id, dto.providerId, auditActor(user));
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post('pools/:id/members/:memberId/pause')
  @Reads('actorId', 'ownerId')
  pausePoolMember(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('memberId', PublicIdPipe.allowingPrefixed('login:')) memberId: string,
    @Body() dto: PauseAccountDto,
  ) {
    return this.providers.pausePoolMember(user.ownerId, id, memberId, dto.durationMinutes, auditActor(user));
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Delete('pools/:id/members/:providerId')
  @Reads('actorId', 'ownerId')
  removePoolMember(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('providerId', PublicIdPipe) providerId: string,
  ) {
    return this.providers.removePoolMember(user.ownerId, id, providerId, auditActor(user));
  }

  // One of the caller's pools, as its page reads it: the members it holds and — for a Codex pool of
  // their own — the ChatGPT accounts it holds (migration 0323), by email and masked either way. Another
  // owner's pool answers 404, as it does on every route here.
  @PatScope('workspaces:read', { workspaceConfinable: false })
  @Get('pools/:id')
  @Reads('ownerId')
  getPool(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.providers.getPool(user.ownerId, id);
  }

  // The ChatGPT login of one of the caller's own Codex pools: the OFFICIAL codex CLI's device flow, run
  // on this server in a throwaway CODEX_HOME. POST starts it and answers with the page to open and the
  // one-time code to type there; GET is the poll — the first one after the owner approved stores the
  // credential, encrypted, and answers with the account; DELETE gives the attempt up. Nothing any of them
  // returns carries a token: an account is named by its email and `…AB12`.
  //
  // Only the people of the pool reach any of this, a team's acting in the team: any other pool is not found.
  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post('pools/:id/codex-login')
  @TeamRole('MEMBER')
  @Reads('actorId', 'ownerId')
  startCodexLogin(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.codexLogin.start(user.actorId, id, user.ownerId);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Get('pools/:id/codex-login')
  @Reads('actorId', 'ownerId')
  pollCodexLogin(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.codexLogin.poll(user.actorId, id, user.ownerId, auditActor(user));
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Delete('pools/:id/codex-login')
  @TeamRole('MEMBER')
  @Reads('actorId', 'ownerId')
  cancelCodexLogin(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.codexLogin.cancel(user.actorId, id, user.ownerId);
  }

  // One account out of the pool, named by its fingerprint (`?fingerprint=…AB12`, as every response names
  // it) — with none, the pool's first, its `login`: the tokens this server held for it go with it, and the
  // pool's other accounts stay. The next sign-in (by the owner, the only one who can) is what puts an
  // account back.
  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Delete('pools/:id/codex-login/account')
  @TeamRole('MEMBER')
  @Reads('actorId', 'ownerId')
  signOutCodexLogin(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('fingerprint') fingerprint?: string,
  ) {
    return this.codexLogin.signOut(user.actorId, id, fingerprint, user.ownerId, auditActor(user));
  }
}
