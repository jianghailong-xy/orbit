import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { AccountKind } from '@prisma/client';
import type { CloneReport, CloneRequest, RunnerGitCredentialAnswer, WorkspaceCloneState } from '@orbit/shared';
import { redactSecrets } from '../common/secret-redaction';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { turnStateFilter } from '../sessions/session-turn-state';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { mirrorMachine, mirrorOntoWorkspace } from '../workspaces/workspace-machine';
import { GithubCallError, GithubClient } from './github-api.client';
import { GithubAppConfigService } from './github-app-config.service';
import { GithubConnectionService } from './github-connection.service';

/** The one host a git credential is answered for (docs/github-workspace-design.md §5.4). */
export const GITHUB_GIT_HOST = 'github.com';
/** A cached installation token is handed out again until this long before it expires (§5.4). */
export const INSTALLATION_TOKEN_REUSE_MARGIN_MS = 5 * 60_000;
/** How long one check that the owner can still see the repository on GitHub holds (§5.4). */
export const GITHUB_ACCESS_RECHECK_MS = 10 * 60_000;
/** The longest clone error kept, after redaction. */
export const CLONE_ERROR_MAX = 500;
/** The most clone requests one heartbeat answer carries. */
export const CLONE_REQUESTS_MAX = 50;

const CLONE_REPORT_STATES = new Set(['CLONING', 'READY', 'FAILED']);

/** `https://github.com/<owner>/<name>.git`: a GitHub workspace's repoUrl, without any credential. */
export function githubRepoUrl(fullName: string): string {
  return `https://${GITHUB_GIT_HOST}/${fullName}.git`;
}

/** `owner/name` out of what git asks about: a leading slash and a trailing `.git` or slash are not part of it. */
export function githubRepoPath(path: string): string {
  return path.trim().replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
}

const liveGithubWorkspace = { deletedAt: null, source: 'GITHUB', githubRepoId: { not: null } } as const;

const workspaceNotFound = () => new NotFoundException({ code: 'WORKSPACE_NOT_FOUND', message: 'No workspace of this runner by that id.' });
const credentialRefused = (message: string) => new ForbiddenException({ code: 'GIT_CREDENTIAL_REFUSED', message });
const repoForbidden = () =>
  new ForbiddenException({ code: 'GITHUB_REPO_FORBIDDEN', message: 'Your GitHub account cannot reach that repository through Orbit\'s GitHub App.' });
const installationForbidden = () =>
  new ForbiddenException({ code: 'GITHUB_REPO_FORBIDDEN', message: 'Orbit\'s GitHub App can no longer reach this workspace\'s repository. Add it to the App on GitHub.' });
const notConfigured = () =>
  new ConflictException({ code: 'GITHUB_NOT_CONFIGURED', message: 'GitHub is not set up on this Orbit. Ask an administrator.' });
const unavailable = () => new BadGatewayException({ code: 'GITHUB_UNAVAILABLE', message: "GitHub didn't answer. Try again in a moment." });

/** What says whether a workspace's account still reaches its repository: selected with the workspace. */
export const GITHUB_REPOSITORY_OF = { ownerId: true, githubRepoId: true, githubInstallationId: true, owner: { select: { kind: true } } } as const;
export interface GithubRepositoryOf {
  ownerId: string;
  githubRepoId: bigint | null;
  githubInstallationId: bigint | null;
  owner: { kind: AccountKind };
}

interface CachedToken {
  token: string;
  expiresAt: Date;
}

interface AccessCheck {
  at: number;
  fullName: string;
  installationId: string;
}

/**
 * The control plane's side of a GitHub workspace once it is made (docs/github-workspace-design.md §5.3, §5.4, §6, §7):
 * the installation tokens the runner's own git commands use, the clone each runner is asked for and reports on, and
 * the owner's Retry.
 *
 * Tokens live in this process's memory and nowhere else: not in the database, not in a log, not in an error. One is
 * minted for one repository (`repository_ids: [repoId]`) with contents:write and metadata:read, handed only to the
 * runner the workspace is on, and handed again until five minutes before it expires.
 */
@Injectable()
export class GithubWorkspaceService {
  private readonly log = new Logger('GithubWorkspace');
  /** `<installationId>:<repoId>` → the token minted for that repository alone. */
  private readonly tokens = new Map<string, CachedToken>();
  private readonly minting = new Map<string, Promise<CachedToken>>();
  /** `<ownerId>:<repoId>` → the last time GitHub said the owner, or the team's installation, can see it, and its name now. */
  private readonly access = new Map<string, AccessCheck>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: GithubAppConfigService,
    private readonly connections: GithubConnectionService,
    private readonly github: GithubClient,
    private readonly realtime: RealtimeService,
  ) {}

  /**
   * POST /runner/git-credential (§5.4). Answered only when every one of these holds, in this order:
   *   - the workspace is a live workspace on the calling runner (another runner's — the same account's included —,
   *     another account's, a deleted one and one that does not exist are the same 404), and it was cloned from GitHub
   *     (409 WORKSPACE_NOT_FROM_GITHUB otherwise);
   *   - `host` is github.com;
   *   - GitHub is set up, the owner's connection is one GitHub takes, and within the last ten minutes GitHub said the
   *     owner can see the repository (read again otherwise, with the owner's own user token); in a team, that the App's
   *     installation the workspace was made from still reaches it (docs/team-design.md §8.2), whoever picked it;
   *   - `path` is that repository as GitHub calls it now, found by its id, so a rename keeps working.
   * Then an installation token for that repository alone.
   */
  async gitCredential(runner: { id: string; ownerId: string }, input: { workspaceId: string; host: string; path: string }): Promise<RunnerGitCredentialAnswer> {
    const attachment = await this.prisma.workspaceMachine.findFirst({
      where: { workspaceId: input.workspaceId, runnerId: runner.id, deletedAt: null, workspace: { deletedAt: null } },
      select: { workspace: { select: { ...GITHUB_REPOSITORY_OF, source: true } } },
    });
    const workspace = attachment?.workspace;
    if (!workspace) throw workspaceNotFound();
    if (workspace.source !== 'GITHUB' || !workspace.githubRepoId) {
      throw new ConflictException({ code: 'WORKSPACE_NOT_FROM_GITHUB', message: 'This workspace was not cloned from GitHub: Orbit holds no credential for it.' });
    }
    if (input.host.trim().toLowerCase() !== GITHUB_GIT_HOST) throw credentialRefused(`Orbit answers git credentials for ${GITHUB_GIT_HOST} only.`);
    const repoId = workspace.githubRepoId.toString();
    const app = await this.config.credentials();
    if (!app) throw notConfigured();
    const seen = await this.accountSees(workspace);
    if (githubRepoPath(input.path) !== seen.fullName.toLowerCase()) {
      throw credentialRefused('That path is not this workspace\'s repository.');
    }
    const token = await this.installationToken(app, seen.installationId, repoId, seen.fullName);
    return { username: 'x-access-token', password: token.token, expiresAt: token.expiresAt.toISOString() };
  }

  /** The workspace's repository as GitHub calls it now, when its account can see it (§5.4's access check, shared by Push
   *  as me's credential door). */
  async repositoryFullName(workspace: GithubRepositoryOf): Promise<string> {
    return (await this.accountSees(workspace)).fullName;
  }

  /** `ownerSees` for a personal account, whose one person's connection it is; the installation's own view in a team. */
  private accountSees(workspace: GithubRepositoryOf): Promise<AccessCheck> {
    return workspace.owner.kind === 'TEAM' ? this.installationSees(workspace) : this.ownerSees(workspace.ownerId, String(workspace.githubRepoId));
  }

  /**
   * The team's workspace still reaches its repository through the installation it was made from, as GitHub said within
   * the last ten minutes. An ADMIN proved they could see the repository when they made the workspace; from then on it
   * is the installation's to give and to take away, and no member's connection is read.
   */
  private async installationSees(workspace: GithubRepositoryOf): Promise<AccessCheck> {
    const repoId = String(workspace.githubRepoId);
    if (workspace.githubInstallationId === null) throw installationForbidden();
    const installationId = String(workspace.githubInstallationId);
    const key = `${workspace.ownerId}:${installationId}:${repoId}`;
    const held = this.access.get(key);
    if (held && Date.now() - held.at < GITHUB_ACCESS_RECHECK_MS) return held;
    this.access.delete(key);
    const app = await this.config.credentials();
    if (!app) throw notConfigured();
    const { token } = await this.installationToken(app, installationId, repoId, 'this repository');
    const repo = await this.github.repositoryById(token, repoId).catch((error: unknown) => {
      if (error instanceof GithubCallError && [401, 403, 404].includes(error.status)) throw installationForbidden();
      throw unavailable();
    });
    const check = { at: Date.now(), fullName: repo.fullName, installationId };
    this.access.set(key, check);
    return check;
  }

  /** The owner can see the repository on GitHub, as GitHub said within the last ten minutes. */
  private async ownerSees(ownerId: string, repoId: string): Promise<AccessCheck> {
    const key = `${ownerId}:${repoId}`;
    const held = this.access.get(key);
    if (held && Date.now() - held.at < GITHUB_ACCESS_RECHECK_MS) return held;
    this.access.delete(key);
    const repo = await this.connections.reachableRepository(ownerId, repoId, { fresh: true });
    if (!repo) throw repoForbidden();
    const check = { at: Date.now(), fullName: repo.fullName, installationId: String(repo.installationId) };
    this.access.set(key, check);
    return check;
  }

  private async installationToken(
    app: { appId: string; privateKey: string },
    installationId: string,
    repoId: string,
    fullName: string,
  ): Promise<CachedToken> {
    const key = `${installationId}:${repoId}`;
    const cached = this.tokens.get(key);
    if (cached && cached.expiresAt.getTime() - INSTALLATION_TOKEN_REUSE_MARGIN_MS > Date.now()) return cached;
    let pending = this.minting.get(key);
    if (!pending) {
      pending = this.github
        .installationToken({ appId: app.appId, privateKey: app.privateKey, installationId, repoId })
        .then((minted) => {
          this.tokens.set(key, minted);
          return minted;
        })
        .catch((error: unknown) => {
          this.tokens.delete(key);
          if (error instanceof GithubCallError && (error.status === 404 || error.status === 422 || error.status === 403)) {
            throw new ConflictException({
              code: 'GITHUB_APP_NOT_INSTALLED',
              message: `Orbit's GitHub App is no longer installed on ${fullName}. Install it again or pick another repository.`,
            });
          }
          // The error's status only: a GitHub answer can quote what it was sent.
          this.log.warn(`installation token for repository ${repoId} not minted: ${error instanceof GithubCallError ? error.status : (error as Error)?.name}`);
          throw unavailable();
        })
        .finally(() => this.minting.delete(key));
      this.minting.set(key, pending);
    }
    return pending;
  }

  /**
   * `cloneRequests` (§5.4): every PENDING and CLONING GitHub workspace of the runner, for a runner that declared
   * clone-workdir/v1. Read on every full reconcile, so the list is the whole truth each time.
   */
  async cloneRequestsFor(runnerId: string): Promise<CloneRequest[]> {
    const rows = await this.prisma.workspaceMachine.findMany({
      where: { runnerId, deletedAt: null, cloneState: { in: ['PENDING', 'CLONING'] }, workDir: { not: '' }, workspace: liveGithubWorkspace },
      select: { id: true, workspaceId: true, workDir: true, cloneState: true, workspace: { select: { repoUrl: true, cloneRef: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: CLONE_REQUESTS_MAX,
    });
    return rows
      .filter((row) => !!row.workspace.repoUrl)
      .map((row) => ({
        workspaceId: row.workspaceId,
        workspaceMachineId: row.id,
        workDir: row.workDir,
        url: row.workspace.repoUrl as string,
        ref: row.workspace.cloneRef,
        state: row.cloneState as 'PENDING' | 'CLONING',
      }));
  }

  /**
   * `cloneReports` (§5.4): each moves its workspace's clone state, for this runner's own GitHub workspaces only.
   *   PENDING → CLONING, READY or FAILED; CLONING → READY or FAILED; a CLONING report on a CLONING row is progress.
   * READY and FAILED are where a clone ends: a report about either changes nothing (only Retry moves FAILED on).
   * Progress is relayed to the owner's clients and never stored. Answers how many rows moved.
   */
  async applyCloneReports(runner: { id: string; ownerId: string }, reports: unknown): Promise<number> {
    if (!Array.isArray(reports)) return 0;
    let moved = 0;
    for (const report of reports.slice(0, CLONE_REQUESTS_MAX) as Array<Partial<CloneReport>>) {
      if (!report || typeof report !== 'object' || typeof report.workspaceId !== 'string') continue;
      if (typeof report.state !== 'string' || !CLONE_REPORT_STATES.has(report.state)) continue;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(report.workspaceId)) continue;
      const progress = typeof report.progress === 'number' && Number.isFinite(report.progress)
        ? Math.max(0, Math.min(100, Math.round(report.progress)))
        : null;
      const now = new Date();
      const workspaceId = report.workspaceId;
      const machine = { workspaceId, runnerId: runner.id, deletedAt: null, workspace: liveGithubWorkspace };
      // The workspace's own account: a team's, on a runner added to it.
      const attached = await this.prisma.workspaceMachine.findFirst({ where: machine, select: { ownerId: true } });
      if (!attached) continue;
      const { ownerId } = attached;
      const { written, primary } = await withTransactionRetry(this.prisma, async (tx) => {
        // Serialize with attachment changes before taking any machine row locks.
        await tx.$queryRaw`SELECT id FROM "workspace" WHERE id = ${workspaceId}::uuid AND owner_id = ${ownerId}::uuid FOR UPDATE`;
        let written: number;
        if (report.state === 'CLONING') {
          written = (await tx.workspaceMachine.updateMany({
            where: { ...machine, cloneState: 'PENDING' },
            data: { cloneState: 'CLONING', cloneStartedAt: now, cloneError: null },
          })).count;
        } else if (report.state === 'READY') {
          written = (await tx.workspaceMachine.updateMany({
            where: { ...machine, cloneState: { in: ['PENDING', 'CLONING'] } },
            data: {
              cloneState: 'READY', cloneFinishedAt: now, cloneError: null,
              // Which credential it used (§6 step 4), for Settings → GitHub; a report that names none leaves it unknown.
              ...(report.credential === 'machine' || report.credential === 'github-app' ? { cloneCredential: report.credential } : {}),
            },
          })).count;
        } else {
          const said = typeof report.error === 'string' && report.error.trim() !== '' ? report.error.trim() : 'The clone failed.';
          written = (await tx.workspaceMachine.updateMany({
            where: { ...machine, cloneState: { in: ['PENDING', 'CLONING'] } },
            data: { cloneState: 'FAILED', cloneFinishedAt: now, cloneError: redactSecrets(said).text.slice(0, CLONE_ERROR_MAX) },
          })).count;
        }
        const primary = (written > 0 || (report.state === 'CLONING' && progress !== null))
          && (await mirrorMachine(tx, workspaceId))?.runnerId === runner.id;
        if (written > 0 && primary) await mirrorOntoWorkspace(tx, workspaceId);
        return { written, primary };
      }, loggedRetry(this.log, 'githubWorkspace.applyCloneReports'));
      moved += written;
      if (written > 0) {
        await this.announce(ownerId, workspaceId, report.state as WorkspaceCloneState, progress, primary);
      } else if (primary && report.state === 'CLONING' && progress !== null) {
        // Progress on a clone already CLONING: relayed, never stored. Only for this runner's own CLONING workspace.
        const own = await this.prisma.workspaceMachine.count({ where: { ...machine, cloneState: 'CLONING' } });
        if (own > 0) this.realtime.publishWorkspaceCloneChanged(ownerId, report.workspaceId, { state: 'CLONING', progress });
      }
    }
    return moved;
  }

  /**
   * POST /workspaces/:id/clone/retry (§5.3): FAILED → PENDING, its error cleared, and the runner told. Another
   * account's workspace and a deleted one are 404; one of the caller's whose clone has not failed — one not from
   * GitHub included — is 409 CLONE_NOT_FAILED, with nothing written.
   */
  async retryClone(ownerId: string, workspaceId: string): Promise<{ id: string; cloneState: WorkspaceCloneState }> {
    const { runnerId, primary } = await withTransactionRetry(this.prisma, async (tx) => {
      await tx.$queryRaw`SELECT id FROM "workspace" WHERE id = ${workspaceId}::uuid AND owner_id = ${ownerId}::uuid FOR UPDATE`;
      const workspace = await tx.workspace.findFirst({
        where: { id: workspaceId, ownerId, deletedAt: null },
        select: { id: true },
      });
      if (!workspace) throw new NotFoundException({ code: 'WORKSPACE_NOT_FOUND', message: 'No workspace of yours by that id.' });
      const machine = await tx.workspaceMachine.findFirst({
        where: { workspaceId, ownerId, deletedAt: null, cloneState: 'FAILED', workspace: liveGithubWorkspace },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, runnerId: true },
      });
      if (!machine) {
        throw new ConflictException({ code: 'CLONE_NOT_FAILED', message: 'Only a clone that failed can be retried.' });
      }
      await tx.workspaceMachine.update({
        where: { id: machine.id },
        data: { cloneState: 'PENDING', cloneError: null, cloneStartedAt: null, cloneFinishedAt: null },
      });
      const primary = (await mirrorMachine(tx, workspace.id))?.id === machine.id;
      if (primary) await mirrorOntoWorkspace(tx, workspace.id);
      return { runnerId: machine.runnerId, primary };
    }, loggedRetry(this.log, 'githubWorkspace.retryClone'));
    this.realtime.markRunnerChanged(runnerId);
    await this.announce(ownerId, workspaceId, 'PENDING', null, primary);
    return { id: workspaceId, cloneState: 'PENDING' };
  }

  /** A clone state moved: the owner's clients hear it, and the sessions it holds read their new queued reason. */
  private async announce(ownerId: string, workspaceId: string, state: WorkspaceCloneState, progress: number | null, primary = true): Promise<void> {
    // Existing clients key clone events by workspaceId and can only represent the primary clone.
    if (primary) this.realtime.publishWorkspaceCloneChanged(ownerId, workspaceId, { state, progress });
    const held = await this.prisma.session.findMany({
      where: { workspaceId, ownerId, deletedAt: null, ...turnStateFilter(['QUEUED']) },
      select: { id: true },
      take: 100,
    });
    for (const session of held) this.realtime.publishSessionUpdated(session.id);
  }
}
