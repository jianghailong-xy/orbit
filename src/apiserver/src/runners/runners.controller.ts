import { PauseAccountDto } from '../common/account-pause';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type { RunnerSelfUpdateNowRequest, RunnerSelfUpdatePostponeRequest } from '@orbit/shared';
import { isLoginEngine, isReportedEngine } from '../common/runner-engines';
import { PublicIdPipe } from '../common/public-id';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { visitorAddress } from '../shared/public-surface.guard';
import { PatForbidden, PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import {
  AssignMachineDto,
  CreateEnrollmentTokenDto,
  RenameAccountDto,
  ReorderRunnersDto,
  SignOutDefaultDto,
  StartInstallDto,
  StartLoginDto,
  SubmitLoginCodeDto,
  UpdateRunnerDto,
} from './dto';
import { RunnersService } from './runners.service';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { TeamRole } from '../auth/team-role';
import { viewerOf } from '../auth/work-visibility';

@UseGuards(JwtAuthGuard)
@TeamRole('ADMIN')
@Controller('runners')
export class RunnersController {
  constructor(private readonly runners: RunnersService) {}

  @PatScope('runners:read', { workspaceConfinable: false })
  @Get()
  @Reads('actorId', 'ownerId')
  list(@CurrentUser() user: AuthUser) {
    return this.runners.listRunners(viewerOf(user), { actorId: user.actorId, role: user.role });
  }

  // Keep this static route before every `:id` route so Nest never interprets
  // "reorder" as a runner id.
  @PatForbidden('RUNNER_CONTROL')
  @Post('reorder')
  @Reads('actorId', 'ownerId')
  reorder(@CurrentUser() user: AuthUser, @Body() dto: ReorderRunnersDto) {
    return this.runners.reorderRunners(viewerOf(user), dto.ids, { actorId: user.actorId, role: user.role });
  }

  @PatForbidden('RUNNER_CREDENTIALS')
  @Post('enrollment-tokens')
  @Reads('actorId', 'ownerId')
  createToken(@CurrentUser() user: AuthUser, @Body() dto: CreateEnrollmentTokenDto) {
    return this.runners.createEnrollmentToken(user.ownerId, dto, user.actorId);
  }

  @PatForbidden('RUNNER_CREDENTIALS')
  @Get('enrollment-tokens')
  @Reads('ownerId')
  listTokens(@CurrentUser() user: AuthUser) {
    return this.runners.listEnrollmentTokens(user.ownerId);
  }

  @PatForbidden('RUNNER_CREDENTIALS')
  @Get('device/:userCode')
  @Reads('ownerId')
  deviceInfo(@CurrentUser() user: AuthUser, @Param('userCode') userCode: string, @Req() req: Request) {
    return this.runners.getDeviceEnrollment(user.ownerId, userCode, visitorAddress(req));
  }

  @PatForbidden('RUNNER_CREDENTIALS')
  @Post('device/:userCode/approve')
  @Reads('actorId', 'ownerId')
  approveDevice(@CurrentUser() user: AuthUser, @Param('userCode') userCode: string) {
    return this.runners.approveDeviceEnrollment(user.ownerId, userCode, user.actorId);
  }

  @PatForbidden('RUNNER_CREDENTIALS')
  @Post('device/:userCode/deny')
  @Reads('actorId', 'ownerId')
  denyDevice(@CurrentUser() user: AuthUser, @Param('userCode') userCode: string) {
    return this.runners.denyDeviceEnrollment(user.ownerId, userCode, user.actorId);
  }

  // One runner, the same shape as its entry in the list. After every static GET above, for the
  // reason `reorder` is: Nest matches in declaration order. Owner-scoped: anyone else's is a 404.
  @PatScope('runners:read', { workspaceConfinable: false })
  @Get(':id')
  @Reads('actorId', 'ownerId')
  get(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.runners.getRunner(viewerOf(user), id, { actorId: user.actorId, role: user.role });
  }

  /** The machine's CPU, memory and disk: its latest reading and its last hour (runner-resources.ts). Polled by the
   *  machine page's Resources section. Owner-scoped: anyone else's is a 404. */
  @PatScope('runners:read', { workspaceConfinable: false })
  @Get(':id/resources')
  @Reads('ownerId')
  resources(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.runners.getResources(user.ownerId, id);
  }

  @PatForbidden('RUNNER_CONTROL')
  @Patch(':id')
  @Reads('actorId', 'ownerId')
  update(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: UpdateRunnerDto) {
    return this.runners.updateRunner(user.ownerId, id, dto, user.actorId);
  }

  /** Whose a team's Cloud Machine is: an admin's to say (managed-runners/team-machines.ts). */
  @PatForbidden('RUNNER_CONTROL')
  @Put(':id/assignee')
  @Reads('actorId', 'ownerId')
  assignMachine(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: AssignMachineDto) {
    return this.runners.assignMachine(user.ownerId, user.actorId, id, dto.userId);
  }

  // Browser-less sign-in relay for one runner. Owner-scoped in the service (a non-owner gets a
  // 404, same as every other :id route here), because these drive credential writes on that
  // machine. The pasted code is single-use and never read back.
  // On a team's runner each member signs in for themselves, so these take a member and not an admin: the
  // service gives the sign-in under way to the one who started it, and an account to the one whose it is
  // (runners/team-logins.ts).
  @PatForbidden('RUNNER_CONTROL')
  @Get(':id/login')
  @Reads('actorId', 'ownerId')
  loginState(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.runners.getLoginState(user.ownerId, id, user.actorId);
  }

  @PatForbidden('RUNNER_CONTROL')
  @TeamRole('MEMBER')
  @Post(':id/login')
  @Reads('actorId', 'ownerId')
  startLogin(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: StartLoginDto) {
    return this.runners.startLogin(user.ownerId, id, dto ?? {}, user.actorId);
  }

  @PatForbidden('RUNNER_CONTROL')
  @TeamRole('MEMBER')
  @Post(':id/login/code')
  @Reads('actorId', 'ownerId')
  submitLoginCode(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: SubmitLoginCodeDto,
  ) {
    return this.runners.submitLoginCode(user.ownerId, id, dto.code, user.actorId);
  }

  @PatForbidden('RUNNER_CONTROL')
  @TeamRole('MEMBER')
  @Delete(':id/login')
  @Reads('actorId', 'ownerId')
  cancelLogin(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.runners.cancelLogin(user.ownerId, id, user.actorId);
  }

  // Removing one account of `engine` from a runner: the slot's own directory and the record beside
  // it. Owner-scoped in the service like the relay above, because it deletes credentials on that
  // machine. The account is a slot id or 'default'; the service refuses anything else. Default is
  // the login the CLI in a terminal shares, so it is removed from Orbit only: nothing on the machine
  // changes and the runner is not asked, and it is refused while no other account of `engine` is
  // reported there. On a team's runner it is open to whoever signed the account in, a member who is a
  // viewer by now included.
  @PatForbidden('RUNNER_CONTROL')
  @TeamRole('VIEWER')
  @Delete(':id/accounts/:engine/:account')
  @Reads('actorId', 'ownerId')
  removeAccount(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('engine') engine: string,
    @Param('account') account: string,
  ) {
    if (!isLoginEngine(engine)) throw new BadRequestException('Unknown engine');
    return this.runners.removeAccount(user.ownerId, id, engine, account, user.actorId);
  }

  // Making an added account the Default on a runner (Set as default, Claude Code only): the runner swaps its login
  // with the one in ~/.claude, and Orbit's records of the two accounts follow them. Owner-scoped in the service like
  // the removal, because it changes which login the machine uses; refused on a runner too old to swap logins.
  @PatForbidden('RUNNER_CONTROL')
  @Post(':id/accounts/:engine/:account/set-default')
  @Reads('ownerId')
  setDefaultAccount(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('engine') engine: string,
    @Param('account') account: string,
  ) {
    if (!isLoginEngine(engine)) throw new BadRequestException('Unknown engine');
    return this.runners.setDefaultAccount(user.ownerId, id, engine, account);
  }

  // Dismissing a Set as default that failed, so its reason stops showing under the account. Orbit's own
  // record, so the runner need not be online; owner-scoped in the service like the swap.
  @PatForbidden('RUNNER_CONTROL')
  @Delete(':id/accounts/:engine/:account/set-default')
  @Reads('ownerId')
  dismissSetDefaultFailure(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('engine') engine: string,
    @Param('account') account: string,
  ) {
    if (!isLoginEngine(engine)) throw new BadRequestException('Unknown engine');
    return this.runners.dismissSetDefaultFailure(user.ownerId, id, engine, account);
  }

  // Bringing back a Default the removal above took out of Orbit. Orbit's own record again, so the
  // runner need not be online; owner-scoped in the service like the removal.
  @PatForbidden('RUNNER_CONTROL')
  @Post(':id/accounts/:engine/default/restore')
  @Reads('actorId', 'ownerId')
  restoreDefault(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('engine') engine: string,
  ) {
    if (!isLoginEngine(engine)) throw new BadRequestException('Unknown engine');
    return this.runners.restoreDefault(user.ownerId, id, engine, user.actorId);
  }

  // Signing an engine's Default out on a runner (docs/default-sign-out-design.md): the runner deletes
  // Default's login credential, and the account stays. Unlike removing Default this changes the
  // machine, so it is relayed to the runner like an added account's removal and owner-scoped in the
  // service the same way; refused on a runner that cannot sign out, or one that is offline.
  @PatForbidden('RUNNER_CONTROL')
  @TeamRole('VIEWER')
  @Post(':id/accounts/:engine/default/sign-out')
  @Reads('actorId', 'ownerId')
  signOutDefault(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('engine') engine: string,
    @Body() dto: SignOutDefaultDto,
  ) {
    if (!isLoginEngine(engine)) throw new BadRequestException('Unknown engine');
    return this.runners.signOutDefault(user.ownerId, id, engine, dto?.force === true, user.actorId);
  }

  // Renaming one account of `engine` on a runner — Default included. Only a label, and Orbit's own:
  // the service keeps it beside the runner's report rather than on the machine, so nothing there
  // changes and the runner need not be online. Owner-scoped like the removal above.
  @PatForbidden('RUNNER_CONTROL')
  @TeamRole('MEMBER')
  @Patch(':id/accounts/:engine/:account')
  @Reads('actorId', 'ownerId')
  renameAccount(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('engine') engine: string,
    @Param('account') account: string,
    @Body() dto: RenameAccountDto,
  ) {
    if (!isLoginEngine(engine)) throw new BadRequestException('Unknown engine');
    return this.runners.renameAccount(user.ownerId, id, engine, account, dto.name, user.actorId);
  }

  @PatForbidden('RUNNER_CONTROL')
  @TeamRole('MEMBER')
  @Post(':id/accounts/:engine/:account/pause')
  @Reads('actorId', 'ownerId')
  pauseAccount(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('engine') engine: string,
    @Param('account') account: string,
    @Body() dto: PauseAccountDto,
  ) {
    if (!isLoginEngine(engine)) throw new BadRequestException('Unknown engine');
    return this.runners.pauseAccount(user.ownerId, id, engine, account, dto.durationMinutes, user.actorId);
  }

  // The same removal on Codex's own route, which is what a client older than accounts-per-engine
  // calls. Kept for as long as such a client can reach this build.
  @PatForbidden('RUNNER_CONTROL')
  @TeamRole('VIEWER')
  @Delete(':id/codex-accounts/:account')
  @Reads('actorId', 'ownerId')
  removeCodexAccount(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('account') account: string,
  ) {
    return this.runners.removeCodexAccount(user.ownerId, id, account, user.actorId);
  }

  // Engine-install relay for one runner, owner-scoped like the sign-in above: it runs an
  // installer on that machine, so only the owner may start one.
  @PatScope('runners:read', { workspaceConfinable: false })
  @Get(':id/install')
  @Reads('ownerId')
  installState(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.runners.getInstallState(user.ownerId, id);
  }

  @PatForbidden('RUNNER_CONTROL')
  @Post(':id/install')
  @Reads('actorId', 'ownerId')
  startInstall(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: StartInstallDto,
  ) {
    return this.runners.startInstall(user.ownerId, id, dto.engine, user.actorId);
  }

  @PatForbidden('RUNNER_CONTROL')
  @Delete(':id/install')
  @Reads('ownerId')
  cancelInstall(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.runners.cancelInstall(user.ownerId, id);
  }

  // Update every engine CLI on this machine now — the periodic pass, on demand. Shares the relay
  // slot (and so the DELETE above) with installs, since both run a package manager there.
  @PatForbidden('RUNNER_CONTROL')
  @Post(':id/engine-update')
  @Reads('ownerId')
  startEngineUpdate(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.runners.startEngineUpdate(user.ownerId, id);
  }

  // Dismiss this machine's update warning for one engine until that engine's next release: records
  // the engine's current update.latest on the runner, so it hides for everyone on the account. Orbit's
  // own record, so the runner need not be online; owner-scoped in the service like the controls above.
  @PatForbidden('RUNNER_CONTROL')
  @Post(':id/engines/:engine/update-warning/dismiss')
  @Reads('ownerId')
  dismissEngineUpdateWarning(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('engine') engine: string,
  ) {
    if (!isReportedEngine(engine)) throw new BadRequestException('Unknown engine');
    return this.runners.dismissEngineUpdateWarning(user.ownerId, id, engine);
  }

  // Re-read this machine's runtime model lists now, rather than waiting for the runner's own
  // periodic pass. Owner-scoped like the controls above: it runs CLIs on that machine.
  @PatForbidden('RUNNER_CONTROL')
  @Post(':id/refresh-models')
  @Reads('ownerId')
  refreshModels(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.runners.requestModelCatalogRefresh(user.ownerId, id);
  }

  // Update Runner Now: check for a runner release at once rather than at the runner's next
  // periodic check. Owner-scoped like the controls above: it can restart that machine's runner.
  @PatForbidden('RUNNER_CONTROL')
  @Post(':id/self-update')
  @Reads('ownerId')
  requestSelfUpdate(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.runners.requestSelfUpdate(user.ownerId, id);
  }

  // Later: end this runner's drain for its update now and put the release off until `until`, at most
  // 09:00 tomorrow in the owner's zone. Owner-scoped like Update Runner Now, and recorded.
  @PatForbidden('RUNNER_CONTROL')
  @Post(':id/self-update/postpone')
  @Reads('ownerId', 'actorId')
  postponeSelfUpdate(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() body: RunnerSelfUpdatePostponeRequest,
  ) {
    return this.runners.postponeSelfUpdate(user.ownerId, id, body, user.actorId);
  }

  // Update Now: install the waiting release now, interrupting the turns in flight (they resume after
  // the restart). Owner-scoped like Update Runner Now, recorded, and only with interruptTurns: true.
  @PatForbidden('RUNNER_CONTROL')
  @Post(':id/self-update/now')
  @Reads('ownerId', 'actorId')
  updateSelfNow(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() body: RunnerSelfUpdateNowRequest,
  ) {
    return this.runners.updateSelfNow(user.ownerId, id, body, user.actorId);
  }

  // Check again: have this machine check where its Claude connection to Anthropic comes out now
  // (docs/claude-region-check-contract.md §7). Owner-scoped like the controls above: it has that machine send a request.
  @PatForbidden('RUNNER_CONTROL')
  @Post(':id/region-check')
  @Reads('ownerId')
  requestRegionCheck(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.runners.requestRegionCheck(user.ownerId, id);
  }

  // What Claude Code history already sits under a directory on this machine, asked while someone
  // is typing that directory into the new-workspace form. Owner-scoped like the relays above: it
  // reads that machine's own transcripts. The POST asks, the GET waits for the answer.
  @PatForbidden('RUNNER_CONTROL')
  @Post(':id/claude-history')
  @Reads('ownerId')
  askClaudeHistory(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: { workDir?: string },
  ) {
    return this.runners.requestClaudeHistory(user.ownerId, id, dto?.workDir ?? '');
  }

  @PatForbidden('RUNNER_CONTROL')
  @Get(':id/claude-history')
  @Reads('actorId', 'ownerId')
  claudeHistory(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('workDir') workDir?: string,
  ) {
    return this.runners.getClaudeHistory(viewerOf(user), id, workDir ?? '');
  }

  // What is at a path on this machine, asked while the folder for its first workspace is being chosen
  // (docs/first-workspace-contract.md §2). Owner-scoped like the relays above: it reads that machine's disk. The POST
  // asks, the GET waits for the answer.
  @PatForbidden('RUNNER_CONTROL')
  @Post(':id/dir-probe')
  @Reads('ownerId')
  askDirProbe(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: { path?: string },
  ) {
    return this.runners.requestDirProbe(user.ownerId, id, dto?.path);
  }

  @PatForbidden('RUNNER_CONTROL')
  @Get(':id/dir-probe')
  @Reads('ownerId')
  dirProbe(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('path') path?: string,
  ) {
    return this.runners.getDirProbe(user.ownerId, id, path);
  }

  // Reclaim this runner's idle checkouts inside its own fenced worktree sweep. Owner-scoped like
  // the other machine controls; no path or shell command is accepted from the caller.
  @PatForbidden('RUNNER_CONTROL')
  @Post(':id/worktree-reclaim')
  @Reads('ownerId')
  requestWorktreeReclaim(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: { includeIdle?: boolean },
  ) {
    if (dto?.includeIdle !== undefined && typeof dto.includeIdle !== 'boolean') {
      throw new BadRequestException('includeIdle must be a boolean');
    }
    return this.runners.requestWorktreeReclaim(user.ownerId, id, dto?.includeIdle === true);
  }

  @PatForbidden('RUNNER_CONTROL')
  @Get(':id/worktree-reclaim')
  @Reads('ownerId')
  worktreeReclaim(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('operationId') operationId?: string,
  ) {
    return this.runners.getWorktreeReclaim(user.ownerId, id, operationId);
  }

  @PatForbidden('RUNNER_CREDENTIALS')
  @Post(':id/rotate-token')
  @Reads('actorId', 'ownerId')
  rotateToken(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.runners.rotateToken(user.ownerId, id, user.actorId);
  }

  @PatForbidden('RUNNER_CONTROL')
  @Delete(':id')
  @Reads('actorId', 'ownerId')
  remove(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.runners.removeRunner(user.ownerId, id, user.actorId);
  }
}
