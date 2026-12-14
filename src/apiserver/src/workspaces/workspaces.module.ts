import { Module } from '@nestjs/common';
import { GithubModule } from '../github/github.module';
import { SessionsModule } from '../sessions/sessions.module';
import { WorkspacesController } from './workspaces.controller';
import { WorkspacesService } from './workspaces.service';
import { MainCheckoutService } from './main-checkout.service';

import { WorkspaceMachinesController } from './workspace-machines.controller';
import { WorkspaceMachinesService } from './workspace-machines.service';

@Module({
  // Deleting a workspace ends the coordinator conversations that ran in it (`WorkspacesService.remove`).
  imports: [SessionsModule, GithubModule],
  controllers: [WorkspacesController, WorkspaceMachinesController],
  providers: [WorkspaceMachinesService, WorkspacesService, MainCheckoutService],
})
export class WorkspacesModule {}
