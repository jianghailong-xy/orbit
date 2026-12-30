import { Controller, Get, Header } from '@nestjs/common';
import type { LatestClientsResponse } from '@orbit/shared';
import { ClientsService } from './clients.service';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';

/**
 * Public client download metadata (`GET /api/clients/latest`): unauthenticated, as `/download`
 * opens signed out as well as signed in. Returns only the stable channel and App Store link.
 */
@Controller('clients')
@ReadsNeither()
export class ClientsController {
  constructor(private readonly clients: ClientsService) {}

  @Get('latest')
  @Header('Cache-Control', 'public, max-age=60')
  latest(): Promise<LatestClientsResponse> {
    return this.clients.getLatest();
  }
}
