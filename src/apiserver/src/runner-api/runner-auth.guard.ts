import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import type { Runner } from '@prisma/client';
import { CALLER_SESSION_HEADER, sessionHosted } from '../auth/agent-viewer';
import { accountDisabled } from '../auth/disabled-accounts';
import { sha256 } from '../common/crypto.util';
import { MACHINE_PROTOCOL } from '../common/machine-protocol';
import { isRunnerLinkCall } from '../common/runner-link-call';
import {
  ACCEPTS_DRIVE_MOUNT_CREDENTIAL,
  authorizeDriveMount,
  driveMountCredentialOutsideDrive,
  isDriveMountToken,
} from '../drive/drive-mount-credential';
import { authorizeManagedRunnerInstance } from '../managed-runners/managed-runner-instance';
import { PrismaService } from '../prisma/prisma.service';
import { RUNNER_NOT_ADDED } from '../runners/added-runner';
import {
  assertAfterSeqStored,
  parseRunnerLinkGatewayId,
  parseRunnerLinkRequest,
  RUNNER_LINK_TOKEN_HEADER,
  type RunnerLinkContext,
} from './runner-link-call';
import {
  RUNNER_LINK,
  runnerLinkCredential,
  runnerLinkNotConfigured,
  RunnerLinkTokenRefused,
  verifyRunnerLinkToken,
  type RunnerLinkClaims,
  type RunnerLinkState,
} from './runner-link-token';

/** What the runner a credential names is read with: whether its owner's account is disabled, too. */
export const RUNNER_OWNER_STATE = { owner: { select: { user: { select: { disabledAt: true } } } } } as const;

/**
 * The runner a credential named, read with RUNNER_OWNER_STATE, once its owner's account is known not
 * to be disabled (docs/google-sign-in-design.md §5.5). A disabled account's runner is refused 403
 * ACCOUNT_DISABLED rather than 401: the credential is not wrong, and it works again once the account
 * is enabled.
 */
export function admitRunner({ owner, ...runner }: Runner & { owner: { user: { disabledAt: Date | null } | null } }): Runner {
  if (owner.user?.disabledAt) throw accountDisabled();
  return runner;
}

/**
 * The runner as an agent's call acts on it (docs/team-design.md §6.1): in the account of the session it is made from. On a
 * member's own runner that is the team the session is of, never the member's own account, which this runner is also of.
 * What was running there when the runner was taken back finishes with its tools, unless its person has left the team. The
 * daemon's protocol acts in no account: it is about the rows it names.
 */
export async function actingRunner(prisma: PrismaService, runner: Runner, context: ExecutionContext): Promise<Runner> {
  const { headers } = context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>();
  const hosted = sessionHosted(runner.id, headers['x-orbit-session-id'] ?? headers[CALLER_SESSION_HEADER]);
  if (!hosted || Reflect.getMetadata(MACHINE_PROTOCOL, context.getClass()) === true) return runner;
  const session = await prisma.session.findFirst({ where: hosted, select: { ownerId: true, turnState: true } });
  if (!session || session.ownerId === runner.ownerId) return runner;
  const person = await prisma.accountMember.findFirst({
    where: { accountId: session.ownerId, userId: runner.ownerId, removedAt: null },
    select: { addedRunners: { where: { runnerId: runner.id }, select: { runnerId: true } } },
  });
  if (!person || (person.addedRunners.length === 0 && session.turnState !== 'IN_FLIGHT')) {
    throw new ForbiddenException({
      code: RUNNER_NOT_ADDED,
      message: "This runner is not added to the session's team any more, so nothing on it reads or changes the team's work.",
    });
  }
  return { ...runner, ownerId: session.ownerId };
}

/** The metadata AdmitsLinkCallItself sets. */
export const LINK_ADMISSION_IN_ROUTE = 'orbit:runner-link-admission-in-route';

/**
 * A runner route that admits a call the link gateway forwarded itself. RunnerAuthGuard still checks the link token —
 * its signature, audience and lifetime, which read nothing — and the link's headers, and leaves the three reads it
 * would make for any other link call to the route: the runner and the credential it still holds, its owner's account,
 * and whether it is a managed runner. The route makes them in the statement it runs anyway, before it writes anything,
 * and refuses exactly as readAdmittedLinkRunner does: RUNNER_LINK_TOKEN_REVOKED, then ACCOUNT_DISABLED. A managed
 * runner it admits as the guard would, through readAdmittedLinkRunner and its instance's authorization. Until then
 * `req.runner` is only the token's word (`id`, `ownerId`), and `req.runnerLink.admission` says the admission is the
 * route's.
 *
 * So revocation stays exact on every call: the credential is compared with the runner row's in that statement, as the
 * guard compares it. Only the heartbeat does this (runner-api/link-heartbeat.ts); an HTTPS call never does.
 */
export const AdmitsLinkCallItself = (): MethodDecorator => SetMetadata(LINK_ADMISSION_IN_ROUTE, true);

/** The refusal of a link token whose runner is gone or no longer holds the credential the token was minted with. */
export function runnerLinkTokenRevoked(): UnauthorizedException {
  return new UnauthorizedException({
    code: 'RUNNER_LINK_TOKEN_REVOKED',
    message: 'The runner credential this link token was minted with was revoked.',
  });
}

/**
 * The runner a link token names, admitted as RunnerAuthGuard admits any link call: read by its id, refused
 * RUNNER_LINK_TOKEN_REVOKED unless it still holds the credential the token was minted with, then ACCOUNT_DISABLED
 * when its owner's account is disabled.
 */
export async function readAdmittedLinkRunner(prisma: PrismaService, claims: Pick<RunnerLinkClaims, 'runnerId' | 'credential'>): Promise<Runner> {
  const runner = await prisma.runner.findUnique({
    where: { id: claims.runnerId },
    include: RUNNER_OWNER_STATE,
  });
  if (!runner || runnerLinkCredential(runner.tokenHash) !== claims.credential) throw runnerLinkTokenRevoked();
  return admitRunner(runner);
}

@Injectable()
export class RunnerAuthGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    /**
     * The runner link (runner-link-token.ts), which says who a link call's runner is. Optional for the
     * specs that build this guard by hand: they make no link calls, and a link call without it is
     * refused as the link being off.
     */
    @Optional() @Inject(RUNNER_LINK) private readonly link?: RunnerLinkState,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    if (isRunnerLinkCall(req)) return this.admitLinkCall(context, req);
    const header: string | undefined = req.headers['authorization'];
    const token =
      header && header.startsWith('Bearer ')
        ? header.slice('Bearer '.length)
        : (req.headers['x-runner-token'] as string | undefined);

    if (!token) throw new UnauthorizedException('missing runner token');

    // The mount daemon's credential (docs/drive-technical-design.md §4.3): the runner drive door only.
    if (isDriveMountToken(token)) {
      if (Reflect.getMetadata(ACCEPTS_DRIVE_MOUNT_CREDENTIAL, context.getClass()) !== true) throw driveMountCredentialOutsideDrive();
      const { runner, instance, mount } = await authorizeDriveMount(this.prisma, token, req.headers, admitRunner);
      req.managedRunnerInstance = instance;
      req.driveMount = mount;
      req.runner = runner;
      return true;
    }

    const runner = await this.prisma.runner.findFirst({
      where: { tokenHash: sha256(token) },
      include: RUNNER_OWNER_STATE,
    });
    if (!runner) throw new UnauthorizedException('invalid runner token');

    // A disabled account's runner first: 403 ACCOUNT_DISABLED, whichever instance asks. Then a managed
    // runner's credential is accepted only from the instance the manager authorized
    // (managed-runner-instance.ts); a self-managed runner is not asked.
    const admitted = admitRunner(runner);
    req.managedRunnerInstance = await authorizeManagedRunnerInstance(this.prisma, admitted.id, req.headers);
    req.runner = await actingRunner(this.prisma, admitted, context);
    return true;
  }

  /**
   * A call the link gateway forwarded (runner-link-call.ts). The internal listener has already taken the
   * gateway's secret; the runner is the one the link token names, read by its id, and only while it still
   * holds the credential the token was minted with — the revocation the gateway learns of by polling is
   * exact here, since the row is read anyway. Then the same account and managed-instance checks as a
   * runner token's, and the events the call waits for.
   *
   * Only the daemon protocol (`@MachineProtocol()`, RunnerApiController) is served over the link: the
   * agent tool API under /api/runner stays on HTTPS (docs/runner-link-design.md D14).
   */
  private async admitLinkCall(
    context: ExecutionContext,
    req: { headers: Record<string, string | string[] | undefined> } & Record<string, unknown>,
  ): Promise<boolean> {
    const config = this.link?.config;
    if (!config) throw runnerLinkNotConfigured();
    if (Reflect.getMetadata(MACHINE_PROTOCOL, context.getClass()) !== true) {
      throw new NotFoundException({
        code: 'RUNNER_LINK_ROUTE_NOT_ON_LINK',
        message: 'This route is not part of the runner link; runners call it over HTTPS.',
      });
    }
    const token = req.headers[RUNNER_LINK_TOKEN_HEADER];
    let claims;
    try {
      claims = verifyRunnerLinkToken(typeof token === 'string' ? token : '', config.publicKey, new Date());
    } catch (error) {
      if (!(error instanceof RunnerLinkTokenRefused)) throw error;
      throw new UnauthorizedException({
        code: 'RUNNER_LINK_TOKEN_REFUSED',
        message: `The runner's link token was refused (${error.reason}).`,
      });
    }
    const handler = context.getHandler();
    if (handler && Reflect.getMetadata(LINK_ADMISSION_IN_ROUTE, handler) === true) {
      // The route admits the caller in its own statement (AdmitsLinkCallItself).
      const { requestId, afterSeq } = parseRunnerLinkRequest(req.headers);
      req.runner = { id: claims.runnerId, ownerId: claims.ownerId };
      req.runnerLink = {
        leaseOwner: claims.leaseOwner,
        tokenMintedAt: claims.iat,
        requestId,
        afterSeq,
        gatewayId: parseRunnerLinkGatewayId(req.headers),
        admission: { credential: claims.credential, ownerId: claims.ownerId },
      } satisfies RunnerLinkContext;
      if (afterSeq) await assertAfterSeqStored(this.prisma, claims.runnerId, afterSeq);
      return true;
    }
    const admitted = await readAdmittedLinkRunner(this.prisma, claims);
    const { requestId, afterSeq } = parseRunnerLinkRequest(req.headers);
    req.managedRunnerInstance = await authorizeManagedRunnerInstance(this.prisma, admitted.id, req.headers);
    req.runner = admitted;
    req.runnerLink = {
      leaseOwner: claims.leaseOwner,
      tokenMintedAt: claims.iat,
      requestId,
      afterSeq,
      gatewayId: parseRunnerLinkGatewayId(req.headers),
    } satisfies RunnerLinkContext;
    if (afterSeq) await assertAfterSeqStored(this.prisma, admitted.id, afterSeq);
    return true;
  }
}
