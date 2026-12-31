import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { runnersIn } from '../runners/added-runner';
import {
  GIT_IDENTITY_KIND,
  GIT_IDENTITY_MISSING_CODE,
  gitIdentityTitle,
  gitIdentityWhy,
  type GitIdentityPausedWrite,
  type GitIdentityPayload,
} from '@orbit/shared';

/**
 * GIT_IDENTITY (migration 1911): the rules with no service in them — what pauses a write, and the one statement that
 * files a request or adds a write to the one already waiting.
 *
 * An unattended write — a session's commit (its Commit, a park checkpoint, the commit at its end), a merge, a task's
 * landing — that a runner refused with GIT_IDENTITY_MISSING is not a failure: git has no name or email for that
 * repository on that runner, and nothing was written. The write is recorded on the account owner's request for one,
 * and run again by `GitIdentityRequestsService.answer` once the answer is saved to the repository's .git/config.
 */

/** Whether a runner's result is the shared missing-identity refusal, naming the repository it is about. */
export function gitIdentityRefusal(code: unknown, root: unknown): { root: string } | null {
  if (code !== GIT_IDENTITY_MISSING_CODE || typeof root !== 'string') return null;
  const trimmed = root.trim();
  return trimmed ? { root: trimmed } : null;
}

/** The session line a paused write leaves where its failure used to be: what is missing, and what answers it. */
export function gitIdentityPausedLine(runnerName: string, root: string): string {
  return `Paused: git on ${runnerName} has no name or email for ${root}. Nothing was committed yet. `
    + 'Answer the request for a git name and email, and Orbit runs this again.';
}

export interface PauseForGitIdentity {
  ownerId: string;
  runnerId: string;
  /** The repository the runner named: the directory whose .git/config the answer is saved to. */
  root: string;
  /** The session the request shows in (requests show in the session that asked, not in an inbox). */
  askingSessionId: string;
  projectId: string | null;
  write: Omit<GitIdentityPausedWrite, 'pausedAt' | 'resumed'>;
}

export interface PausedForGitIdentity {
  requestId: string;
  /** True when this write filed the request; false when it joined the one already waiting. */
  created: boolean;
  /** The session the request shows in. */
  askedBySessionId: string;
  runnerName: string;
}

/** The same write twice — a redelivered result — is recorded once. */
function sameWrite(a: Pick<GitIdentityPausedWrite, 'kind' | 'sessionId' | 'jobId'>, b: typeof a): boolean {
  return a.kind === b.kind && a.sessionId === b.sessionId && (a.jobId ?? null) === (b.jobId ?? null);
}

/** A write whose resume is over: its door took it, or it no longer needs running. WAITING and unanswered are not. */
export function gitIdentityResumeSettled(write: GitIdentityPausedWrite): boolean {
  return write.resumed?.outcome === 'QUEUED' || write.resumed?.outcome === 'SETTLED';
}

/** The payload's paused writes; an unreadable payload has none. */
export function gitIdentityPausedWrites(payload: unknown): GitIdentityPausedWrite[] {
  const paused = (payload as Partial<GitIdentityPayload> | null)?.paused;
  return Array.isArray(paused) ? paused.filter((w) => w && typeof w.kind === 'string') : [];
}

/**
 * Pause one write on a missing identity, inside the caller's transaction (the one that records the runner's result):
 * file the owner's GIT_IDENTITY request for this runner and repository, or add the write to the one still PENDING. One
 * request per owner, runner and repository while it waits (`owner_request_git_identity_pending_key`): the insert is
 * `ON CONFLICT DO NOTHING`, and the loser of a race joins the winner's row, so a second paused write never raises a
 * second request. A request already answered or declined is history; the next paused write files a new one.
 *
 * Null when there is nothing to pause on: the runner, or a workspace of the repository on it, is gone.
 */
export async function pauseForGitIdentity(
  tx: Prisma.TransactionClient,
  input: PauseForGitIdentity,
  now: Date = new Date(),
): Promise<PausedForGitIdentity | null> {
  const runner = await tx.runner.findFirst({
    where: { id: input.runnerId, ...runnersIn(input.ownerId) },
    select: { name: true, displayName: true },
  });
  if (!runner) return null;
  const runnerName = runner.displayName ?? runner.name;
  const write: GitIdentityPausedWrite = { ...input.write, pausedAt: now.toISOString() };
  const blocks = write.taskId ? [write.taskId] : [];

  const joinPending = async (): Promise<PausedForGitIdentity | null> => {
    const [pending] = await tx.$queryRaw<Array<{ id: string; askedBySessionId: string; payload: Prisma.JsonValue; blocks: string[] }>>`
      SELECT "id", "asked_by_session_id" AS "askedBySessionId", "payload", "blocks_task_ids"::text[] AS "blocks"
        FROM "owner_request"
       WHERE "owner_id" = ${input.ownerId}::uuid AND "kind" = ${GIT_IDENTITY_KIND} AND "state" = 'PENDING'
         AND "payload" ->> 'runnerId' = ${input.runnerId} AND "payload" ->> 'root' = ${input.root}
         FOR UPDATE`;
    if (!pending) return null;
    const paused = gitIdentityPausedWrites(pending.payload);
    if (!paused.some((w) => !gitIdentityResumeSettled(w) && sameWrite(w, write))) {
      const blocksTaskIds = [...new Set([...(pending.blocks ?? []), ...blocks])];
      await tx.ownerRequest.update({
        where: { id: pending.id },
        data: {
          payload: { ...(pending.payload as object), paused: [...paused, write] } as unknown as Prisma.InputJsonValue,
          blocksTaskIds,
        },
        select: { id: true },
      });
    }
    return { requestId: pending.id, created: false, askedBySessionId: pending.askedBySessionId, runnerName };
  };

  const joined = await joinPending();
  if (joined) return joined;

  // The workspace the main-checkout relay addresses the answer through: the paused session's, else the asking one's.
  const sessions = await tx.session.findMany({
    where: { id: { in: [...new Set([write.sessionId, input.askingSessionId].filter((id): id is string => !!id))] } },
    select: { id: true, workspaceId: true },
  });
  // A landing's or a promotion's session may be a record with no workspace: any workspace of the owner on that runner
  // serves, since the action is addressed to the repository by its root.
  const workspaceId = sessions.find((s) => s.id === write.sessionId)?.workspaceId
    ?? sessions.find((s) => s.id === input.askingSessionId)?.workspaceId
    ?? (await tx.workspace.findFirst({
      where: { ownerId: input.ownerId, deletedAt: null, machines: { some: { runnerId: input.runnerId, deletedAt: null } } },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    }))?.id
    ?? null;
  if (!workspaceId) return null;
  const payload: GitIdentityPayload = {
    runnerId: input.runnerId,
    runnerName,
    root: input.root,
    workspaceId,
    paused: [write],
  };
  const id = randomUUID();
  const inserted = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO "owner_request"
      ("id", "owner_id", "asked_by_session_id", "project_id", "kind", "state", "title", "why", "blocks_task_ids",
       "workspace_id", "payload", "created_at", "updated_at")
    VALUES (${id}::uuid, ${input.ownerId}::uuid, ${input.askingSessionId}::uuid, ${input.projectId}::uuid,
            ${GIT_IDENTITY_KIND}, 'PENDING', ${gitIdentityTitle(runnerName, input.root)},
            ${gitIdentityWhy(runnerName, input.root)}, ${blocks}::uuid[], ${workspaceId}::uuid,
            ${JSON.stringify(payload)}::jsonb, ${now}, ${now})
    ON CONFLICT ("owner_id", ("payload" ->> 'runnerId'), ("payload" ->> 'root'))
      WHERE "kind" = 'GIT_IDENTITY' AND "state" = 'PENDING'
    DO NOTHING
    RETURNING "id"`;
  if (inserted.length === 1) {
    return { requestId: id, created: true, askedBySessionId: input.askingSessionId, runnerName };
  }
  // Another write on the same repository filed it a moment ago: join that one.
  return joinPending();
}
