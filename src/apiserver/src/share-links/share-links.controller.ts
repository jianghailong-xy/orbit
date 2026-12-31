import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { listParam } from '../wiki/wiki-retrieval';
import { DriveContentService } from '../drive/drive-content.service';
import { DriveService } from '../drive/drive.service';
import { documentsDisabledError, documentsEnabled } from '../drive/drive-switch';
import { PutShareLinkDto, ShareDriveFileDto, TurnOffShareLinksDto } from './dto';
import { ShareLinksService } from './share-links.service';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { TeamRole } from '../auth/team-role';
import { viewerOf } from '../auth/work-visibility';

/**
 * The owner's side of public links (docs/share-links-design.md §5, §10). Each of a session, a task, a
 * project and a wiki space answers `GET | PUT | DELETE …/:id/share` — read its link, open or change
 * it, turn it off — and `/share-links` is every link the account has made. Owner-scoped throughout:
 * another account's object, or link, is not found. The public side is SharedController.
 */
@UseGuards(JwtAuthGuard)
@PatForbidden('SHARE_LINK')
@Controller()
export class ShareLinksController {
  constructor(
    private readonly links: ShareLinksService,
    private readonly drive: DriveService,
    private readonly driveContent: DriveContentService,
  ) {}

  @Get('sessions/:id/share')
  @Reads('ownerId')
  sessionLink(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.links.current(user.ownerId, 'SESSION', id);
  }

  @Put('sessions/:id/share')
  @Reads('ownerId')
  putSessionLink(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: PutShareLinkDto) {
    return this.links.put(user.ownerId, 'SESSION', id, dto);
  }

  /** The old door, which shipped iOS builds still use: open the link with the defaults (or leave the
   *  open one as it is) and answer `{shareToken, sharedAt}`. */
  @Post('sessions/:id/share')
  @Reads('ownerId')
  enableSessionLink(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.links.enableLegacy(user.ownerId, id);
  }

  @Delete('sessions/:id/share')
  @Reads('ownerId')
  turnOffSessionLink(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.links.turnOff(user.ownerId, 'SESSION', id);
  }

  @Get('tasks/:id/share')
  @Reads('ownerId')
  taskLink(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.links.current(user.ownerId, 'TASK', id);
  }

  @Put('tasks/:id/share')
  @Reads('ownerId')
  putTaskLink(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: PutShareLinkDto) {
    return this.links.put(user.ownerId, 'TASK', id, dto);
  }

  @Delete('tasks/:id/share')
  @Reads('ownerId')
  turnOffTaskLink(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.links.turnOff(user.ownerId, 'TASK', id);
  }

  @Get('projects/:id/share')
  @Reads('ownerId')
  projectLink(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.links.current(user.ownerId, 'PROJECT', id);
  }

  @Put('projects/:id/share')
  @Reads('ownerId')
  putProjectLink(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: PutShareLinkDto) {
    return this.links.put(user.ownerId, 'PROJECT', id, dto);
  }

  @Delete('projects/:id/share')
  @Reads('ownerId')
  turnOffProjectLink(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.links.turnOff(user.ownerId, 'PROJECT', id);
  }

  /** A wiki space's link: its home and every document written for it. Refused WIKI_DISABLED, as every
   *  route of the wiki is, to an account the wiki is not on for. */
  @Get('wiki/spaces/:id/share')
  @Reads('ownerId')
  wikiLink(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.links.current(user.ownerId, 'WIKI', id);
  }

  @Put('wiki/spaces/:id/share')
  @Reads('ownerId')
  putWikiLink(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: PutShareLinkDto) {
    return this.links.put(user.ownerId, 'WIKI', id, dto);
  }

  @Delete('wiki/spaces/:id/share')
  @Reads('ownerId')
  turnOffWikiLink(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.links.turnOff(user.ownerId, 'WIKI', id);
  }

  /** A conversation with the assistant. It is the person's own whichever account they act in (help-ask.ts), so its link is
   *  their personal account's too. */
  @Get('help/ask/:id/share')
  @Reads('actorId')
  askLink(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.links.current(user.actorId, 'ASK', id);
  }

  @TeamRole('MEMBER')
  @Put('help/ask/:id/share')
  @Reads('actorId')
  putAskLink(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: PutShareLinkDto) {
    return this.links.put(user.actorId, 'ASK', id, dto);
  }

  @TeamRole('MEMBER')
  @Delete('help/ask/:id/share')
  @Reads('actorId')
  turnOffAskLink(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.links.turnOff(user.actorId, 'ASK', id);
  }

  /**
   * Every link the caller has made, ended ones included, each with its state and why. `kind` names
   * the kinds of root to list — joined with commas, or repeated — and without it the list is the
   * three kinds every shipped client knows (SESSION, TASK, PROJECT): a client asks for WIKI once it
   * can draw one.
   */
  @Get('share-links')
  @Reads('actorId', 'ownerId')
  list(@CurrentUser() user: AuthUser, @Query('kind') kind?: string | string[]) {
    return this.links.list(viewerOf(user), listParam(kind), user.actorId);
  }

  /**
   * Share one drive file (the Files page's Share): the owner's login only — a token, a terminal and a runner are refused by
   * the guards above, and no runner or MCP route reaches this service. The file's current version is scanned for
   * credentials first, and what the scan finds comes back as `warnings` naming the shape and line; it never stops the link.
   * The link is pinned to the version scanned. A second call moves the link to the file's current version.
   */
  @Post('share-links')
  @Reads('ownerId')
  async shareDriveFile(@CurrentUser() user: AuthUser, @Body() dto: ShareDriveFileDto) {
    if (!documentsEnabled()) throw documentsDisabledError();
    const version = await this.drive.shareableVersion(user.ownerId, dto.driveEntryId);
    const check = await this.driveContent.shareCheck(user.ownerId, version.id);
    const link = await this.links.putDriveFile(user.ownerId, dto.driveEntryId, version.id, dto.expiresAt);
    return { link, warnings: check.warnings, checkedBytes: check.checkedBytes, partial: check.partial };
  }

  /** Turn off the listed links in one request ("Turn off these N"). */
  @Post('share-links/turn-off')
  @HttpCode(HttpStatus.OK)
  @Reads('ownerId')
  turnOffMany(@CurrentUser() user: AuthUser, @Body() dto: TurnOffShareLinksDto) {
    return this.links.turnOffMany(user.ownerId, dto.shareLinkIds);
  }

  @Delete('share-links/:id')
  @Reads('ownerId')
  turnOff(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.links.turnOffById(user.ownerId, id);
  }
}
