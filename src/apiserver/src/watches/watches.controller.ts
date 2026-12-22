import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { CreateWatchDto, UpdateWatchDto } from './dto';
import { WatchesService } from './watches.service';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { viewerOf } from '../auth/work-visibility';

@UseGuards(JwtAuthGuard)
@PatForbidden('NO_SCOPE')
@Controller('watches')
export class WatchesController {
  constructor(private readonly watches: WatchesService) {}

  /** A one-shot watch over an explicit set of sessions or tasks, evaluated before it is returned. */
  @Post()
  @Reads('ownerId')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateWatchDto) {
    return this.watches.create(user.ownerId, dto);
  }

  /**
   * The caller's watches, newest first; `?state=ACTIVE` narrows the list to one state. `?needsAttention=true`
   * answers instead with the watches that need attention (contract `attention`) — an end nobody was told about,
   * or a delivery that failed — however many watches were made after them. `?following=true` answers with the
   * union a Following page needs: the newest 100 of any state plus every ACTIVE, PAUSED and needs-attention
   * watch (at most 100 each), each watch once.
   */
  @Get()
  @Reads('actorId', 'ownerId')
  list(
    @CurrentUser() user: AuthUser,
    @Query('state') state?: string,
    @Query('needsAttention') needsAttention?: string,
    @Query('following') following?: string,
  ) {
    if (following !== undefined) {
      if (following !== 'true' || state !== undefined || needsAttention !== undefined) {
        throw new BadRequestException('following is true, alone: it is the union of the other reads');
      }
      return this.watches.listFollowing(viewerOf(user));
    }
    if (needsAttention === undefined) return this.watches.list(viewerOf(user), state);
    if (needsAttention !== 'true') {
      throw new BadRequestException('needsAttention is true or left out: there is no read of the watches nobody has to look at');
    }
    return this.watches.listNeedingAttention(viewerOf(user), state);
  }

  /** The account's deliveries in one state, dead letters unless `?state=` names another: the operations entry. */
  @Get('deliveries')
  @Reads('actorId', 'ownerId')
  listDeliveries(@CurrentUser() user: AuthUser, @Query('state') state?: string) {
    return this.watches.listDeliveries(viewerOf(user), state);
  }

  /** Redrive a dead letter: back to PENDING for the delivery worker, unless its code says it may not be. */
  @Post('deliveries/:id/retry')
  @HttpCode(HttpStatus.OK)
  @Reads('ownerId')
  retryDelivery(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.watches.retryDelivery(user.ownerId, id);
  }

  @Get(':id')
  @Reads('ownerId')
  get(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.watches.get(user.ownerId, id);
  }

  /** Edit the condition or the deadline of a live watch. Its targets and action stay as created. */
  @Patch(':id')
  @Reads('ownerId')
  update(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: UpdateWatchDto) {
    return this.watches.update(user.ownerId, id, dto);
  }

  @Post(':id/pause')
  @HttpCode(HttpStatus.OK)
  @Reads('ownerId')
  pause(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.watches.pause(user.ownerId, id);
  }

  @Post(':id/resume')
  @HttpCode(HttpStatus.OK)
  @Reads('ownerId')
  resume(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.watches.resume(user.ownerId, id);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @Reads('ownerId')
  cancel(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.watches.cancel(user.ownerId, id);
  }
}
