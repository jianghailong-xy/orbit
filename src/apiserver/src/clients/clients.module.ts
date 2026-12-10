import { Module } from '@nestjs/common';
import { ClientsController } from './clients.controller';
import { ClientsService } from './clients.service';

@Module({
  controllers: [ClientsController],
  providers: [
    {
      provide: ClientsService,
      useFactory: () => new ClientsService(),
    },
  ],
})
export class ClientsModule {}
