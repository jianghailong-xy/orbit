import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { PublicIdPipe } from '../common/public-id';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { CreateSessionTagDto, UpdateSessionTagDto } from './dto';
import { SessionTagsService } from './session-tags.service';
import { Reads } from '../auth/owner-actor-reads.decorator';

@UseGuards(JwtAuthGuard)
@Controller('session-tags')
export class SessionTagsController {
  constructor(private readonly tags: SessionTagsService) {}

  /** The caller's tag library (system tags seeded + always included). */
  @PatScope('sessions:read', { workspaceConfinable: false })
  @Get()
  @Reads('ownerId')
  list(@CurrentUser() user: AuthUser) {
    return this.tags.list(user.ownerId);
  }

  @PatScope('sessions:write', { workspaceConfinable: false })
  @Post()
  @Reads('ownerId')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateSessionTagDto) {
    return this.tags.create(user.ownerId, dto);
  }

  /** Rename or recolor a custom tag (system tags are rejected). */
  @PatScope('sessions:write', { workspaceConfinable: false })
  @Patch(':id')
  @Reads('ownerId')
  update(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: UpdateSessionTagDto) {
    return this.tags.update(user.ownerId, id, dto);
  }

  /** Delete a custom tag (system tags are rejected); its links cascade away. */
  @PatScope('sessions:write', { workspaceConfinable: false })
  @Delete(':id')
  @Reads('ownerId')
  remove(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.tags.remove(user.ownerId, id);
  }
}
