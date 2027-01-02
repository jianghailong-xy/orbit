import { timingSafeEqual } from 'node:crypto';

import {
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';

import { ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { sha256 } from '../common/crypto.util';
import { SERVICE_DOMAINS, type ServiceDomains } from './service-domains';

export const ENTRY_SECRET_INVALID = 'ENTRY_SECRET_INVALID';

/**
 * Protects `GET /api/app-domains/entry/allowed` with `ORBIT_SERVICE_DOMAIN_ENTRY_SECRET` (docs/app-domains-design.md §6.5).
 * Answers 404 when app domains or the entry secret are not configured, and 401 when the bearer secret is missing or wrong.
 */
@Injectable()
export class ServiceDomainEntryGuard implements CanActivate {
  constructor(
    @Optional() @Inject(SERVICE_DOMAINS) private readonly domains: ServiceDomains | null = null,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const secret = this.domains?.config.entrySecret;
    if (!this.domains || !secret) {
      throw new NotFoundException('App domain entry list is not enabled on this server.');
    }
    const req = context.switchToHttp().getRequest<{ headers?: Record<string, string | string[] | undefined> }>();
    const rawAuth = req.headers?.authorization;
    const auth = typeof rawAuth === 'string' ? rawAuth : Array.isArray(rawAuth) ? rawAuth[0] : '';
    const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    if (!match) {
      throw new UnauthorizedException({ code: ENTRY_SECRET_INVALID, message: 'Entry bearer secret is required.' });
    }
    const expected = Buffer.from(sha256(secret), 'hex');
    const actual = Buffer.from(sha256(match[1]!), 'hex');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw new UnauthorizedException({ code: ENTRY_SECRET_INVALID, message: 'Invalid entry bearer secret.' });
    }
    return true;
  }
}

/**
 * Allowed-names list for Orbit's entry proxy (`via = entry`, docs/app-domains-design.md §6.5).
 * Answered directly from PostgreSQL — never triggers any DNS lookup.
 */
@UseGuards(ServiceDomainEntryGuard)
@Controller('app-domains/entry')
export class ServiceDomainEntryController {
  constructor(
    @Optional() @Inject(SERVICE_DOMAINS) private readonly domains: ServiceDomains | null = null,
  ) {}

  @Get('allowed')
  @ReadsNeither()
  async allowed(@Res({ passthrough: true }) res: Response): Promise<{ hosts: string[] }> {
    res.setHeader('Cache-Control', 'no-store');
    const hosts = await this.domains!.listAllowedEntryHosts();
    return { hosts };
  }
}
