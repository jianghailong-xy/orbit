import { All, Controller, NotFoundException, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ACCOUNT_DISABLED, ACCOUNT_DISABLED_MESSAGE } from '../auth/disabled-accounts';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { headerToken } from './anthropic-gateway.controller';
import { anthropicGatewayAllows, anthropicGatewayPath, refuseAnthropic } from './anthropic-gateway.service';
import { ORBIT_MODELS_GATEWAY_PATH, orbitModelsEnabled } from './orbit-models';
import { OrbitModelsGatewayService } from './orbit-models-gateway.service';
import { bearerToken } from './pool-gateway.service';

/**
 * `/api/gw/models/*` — a session on Orbit's own models (docs/orbit-models-design.md §5.2), beside `/api/gw/anthropic`.
 * No guard: the caller's only credential is the `orbit-gwm-` session token the gateway checks, and every path under
 * the prefix reaches the handler, so one outside the gateway's two is refused in Anthropic's error shape. With
 * ORBIT_MODELS_ENABLED off, every path answers what Nest answers for a route that does not exist.
 */
@Controller('gw/models')
@ReadsNeither()
export class OrbitModelsGatewayController {
  constructor(private readonly gateway: OrbitModelsGatewayService) {}

  @All(['', '{*path}'])
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    if (!orbitModelsEnabled()) throw new NotFoundException(`Cannot ${req.method} ${req.originalUrl ?? req.url}`);
    const token = bearerToken(req.headers.authorization) ?? headerToken(req.headers['x-api-key']);
    const caller = await this.gateway.caller(token, headerToken(req.headers['x-orbit-session-id']));
    if (!caller) {
      refuseAnthropic(res, 401, 'authentication_error', 'This Orbit session token is not valid any more: the session ended or moved.');
      return;
    }
    if (caller === ACCOUNT_DISABLED) {
      refuseAnthropic(res, 403, 'permission_error', ACCOUNT_DISABLED_MESSAGE);
      return;
    }
    const path = anthropicGatewayPath(req.originalUrl ?? req.url, ORBIT_MODELS_GATEWAY_PATH);
    if (!anthropicGatewayAllows(req.method, path)) {
      refuseAnthropic(res, 404, 'not_found_error', 'The Orbit gateway does not forward this path.');
      return;
    }
    return this.gateway.forward(req, res, caller);
  }
}
