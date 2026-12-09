import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  type ClaimPermissionModeSubstitutionReason,
  PERMISSION_MODE_CORRECTED_EVENT_SUBTYPE,
  PERMISSION_MODE_CORRECTION_FAILED_EVENT_SUBTYPE,
  PermissionMode,
  type PermissionModeChangeCause,
  RunEventType,
  type SessionPermissionModeChange,
  type SessionPermissionModeChangePage,
  type SessionPermissionModeCorrectionRefusal,
  SESSION_PERMISSION_MODE_CHANGES_LIMIT,
} from '@orbit/shared';

/**
 * The mode a session's engine is actually running in (session.actual_permission_mode, migration 1805), kept apart
 * from `session.permission_mode`, the owner's intent, which only an explicit pick writes.
 *
 * Where it is read from:
 *  - a claim or reclaim records the mode it hands the runner (CLAIM). For Codex, Kimi, OpenCode and Antigravity,
 *    which report no mode, that is the whole answer. Not one that hands its turn to a Claude engine still running
 *    (claimRecordsMode): that engine is not spawned again in the claim's mode, so what it reported stands;
 *  - Claude Code's init frame, carried in the runner's Agent Tools report (`agentTools.permissionMode`), records what
 *    the engine itself says (ENGINE_REPORT, or RESPAWN when a reload re-spawned it since the last record);
 *  - a `setconfig` turn's acknowledgement, and a `reload` handed to the runner, record the mode they carried
 *    (OWNER_PICK, or ORBIT_CHANGE when Orbit made the change, which the turn's key says: configTurnKey). Claude's
 *    status frame confirming a setconfig's mode usually arrives first, as an ENGINE_REPORT; the acknowledgement then
 *    takes that row as its own (attributeEngineConfirmation), so the change is recorded once, as the pick;
 *  - a runner's `permission_mode_corrected` event records a correction it made by itself (RUNNER_CORRECTION).
 *
 * A runner's `permission_mode_correction_failed` event (Claude refused the Auto it was asked for) is no change: it is
 * written onto the change it answers (recordCorrectionRefusal), and the detail carries it while that change is the
 * newest (permissionModeChangesOfDetail).
 *
 * Every change is one row of session_permission_mode_change naming its cause; recording the mode already recorded
 * writes nothing. A claim that hands another mode than the session asked for says so on its row: the mode asked for
 * and why (migration 1807, queue/claim-permission-mode.ts).
 */

const KNOWN_MODES = new Set<string>(Object.values(PermissionMode));

/** Whether a value from a runner or a turn's payload is a mode this server knows. */
export function isKnownPermissionMode(mode: unknown): mode is PermissionMode {
  return typeof mode === 'string' && KNOWN_MODES.has(mode);
}

/**
 * Whether a claim or reclaim records the mode it hands the runner as the session's actual mode (CLAIM). Not when it
 * hands its turn to a Claude engine the runner names as still running (its claim's `residentEngines`, runner-go
 * sessionPool.residentEngineSessionIDs): that engine is not spawned again in the claim's mode, and the mode it last
 * reported is what runs until it reports again, or a re-spawn or a setconfig acknowledgement says otherwise. A claim
 * that spawns an engine is recorded, as is every claim of an engine that reports no mode of its own, for which the
 * mode handed is the whole answer. Should the engine be recycled after the runner named it, the one spawned in its
 * place reports the mode it settles on (its init frame), which is recorded then.
 */
export function claimRecordsMode(provider: string, engineResident: boolean): boolean {
  return !(engineResident && provider === CLAUDE_REPORT_ENGINE);
}

/** A claim's mode that is not the one the session asked for: the mode asked for, and why (claimPermissionMode). */
export interface ClaimedModeSubstitution {
  requestedMode: PermissionMode;
  reason: ClaimPermissionModeSubstitutionReason;
}

/**
 * Record that the session's engine now runs in `mode`, and why. One statement: it locks the session row, moves the
 * two columns only when the mode differs from the one recorded, and inserts the change row only then. Returns
 * whether anything changed. A mode this server does not know is ignored. clock_timestamp(), not now(): two changes
 * recorded in one transaction must not share a time, or the detail could not order them. `substitution` is a CLAIM's,
 * or a config turn's (OWNER_PICK, ORBIT_CHANGE; migration 1811), and rides on its row.
 */
export async function recordActualPermissionMode(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  sessionId: string,
  mode: unknown,
  cause: PermissionModeChangeCause,
  client?: string | null,
  substitution?: ClaimedModeSubstitution | null,
): Promise<boolean> {
  if (!isKnownPermissionMode(mode)) return false;
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    WITH "prev" AS (
      SELECT "id", "actual_permission_mode" AS "from_mode" FROM "session" WHERE "id" = ${sessionId}::uuid FOR UPDATE
    ), "moved" AS (
      UPDATE "session" AS s
      SET "actual_permission_mode" = ${mode}, "actual_permission_mode_at" = clock_timestamp()
      FROM "prev"
      WHERE s."id" = "prev"."id" AND "prev"."from_mode" IS DISTINCT FROM ${mode}
      RETURNING "prev"."from_mode"
    )
    INSERT INTO "session_permission_mode_change"
      ("id", "session_id", "from_mode", "to_mode", "cause", "client", "requested_mode", "reason", "created_at")
    SELECT ${randomUUID()}::uuid, ${sessionId}::uuid, "moved"."from_mode", ${mode}, ${cause}, ${client ?? null},
      ${substitution?.requestedMode ?? null}, ${substitution?.reason ?? null}, clock_timestamp()
    FROM "moved"
    RETURNING "id"
  `;
  return rows.length > 0;
}

/**
 * Put a setconfig's change down to whoever asked for it, when Claude's own report of the mode got there first. Claude
 * answers a set_permission_mode with a success and a status frame naming the mode it took, and the runner forwards the
 * status frame as an Agent Tools report (ENGINE_REPORT), flushing it before it acknowledges the turn. That report is
 * the engine confirming the mode it was just handed, not a change of its own, so the acknowledgement takes its row:
 * the first ENGINE_REPORT of `mode` recorded since the turn (`turnId`) was handed out becomes the turn's change, with
 * its cause (OWNER_PICK, or ORBIT_CHANGE), client and substitution. Other changes may lie in between, as when picks
 * are handed out back to back and each is confirmed in turn. An ack that finds no such row records its mode as before
 * (recordActualPermissionMode). The turn's delivered_at and the change rows' created_at are
 * both written by the database clock, and compared in SQL. Returns whether a row was put down to the turn.
 */
export async function attributeEngineConfirmation(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  sessionId: string,
  turnId: string,
  mode: unknown,
  cause: PermissionModeChangeCause,
  client?: string | null,
  substitution?: ClaimedModeSubstitution | null,
): Promise<boolean> {
  if (!isKnownPermissionMode(mode)) return false;
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    UPDATE "session_permission_mode_change" AS c
    SET "cause" = ${cause}, "client" = ${client ?? null},
      "requested_mode" = ${substitution?.requestedMode ?? null}, "reason" = ${substitution?.reason ?? null}
    FROM (
      SELECT "id" FROM "session_permission_mode_change"
      WHERE "session_id" = ${sessionId}::uuid AND "to_mode" = ${mode} AND "cause" = 'ENGINE_REPORT'
        AND "created_at" >= (
          SELECT t."delivered_at" FROM "conversation_turn" t WHERE t."id" = ${turnId}::uuid AND t."session_id" = ${sessionId}::uuid
        )
      ORDER BY "seq" ASC LIMIT 1
    ) AS first
    WHERE c."id" = first."id"
    RETURNING c."id"
  `;
  return rows.length > 0;
}

/**
 * Write a refused correction onto the change it answers: the session's newest, when that is Claude's own report
 * (ENGINE_REPORT, or RESPAWN) of the mode the engine stays in. Any other newest change has moved on from what was
 * refused, and the refusal is left to its event. A later refusal of the same report replaces the earlier one.
 * Returns whether a change took it.
 */
export async function recordCorrectionRefusal(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  sessionId: string,
  refusal: { mode?: unknown; requested?: unknown; reason?: unknown },
): Promise<boolean> {
  if (!isKnownPermissionMode(refusal.mode)) return false;
  const requested = isKnownPermissionMode(refusal.requested) ? refusal.requested : PermissionMode.AUTO;
  const reason = typeof refusal.reason === 'string' ? refusal.reason.trim() : '';
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    UPDATE "session_permission_mode_change" AS c
    SET "refusal_requested_mode" = ${requested}, "refusal_reason" = ${reason}, "refused_at" = clock_timestamp()
    FROM (
      SELECT "id" FROM "session_permission_mode_change" WHERE "session_id" = ${sessionId}::uuid ORDER BY "seq" DESC LIMIT 1
    ) AS newest
    WHERE c."id" = newest."id" AND c."cause" IN ('ENGINE_REPORT', 'RESPAWN') AND c."to_mode" = ${refusal.mode}
    RETURNING c."id"
  `;
  return rows.length > 0;
}

/**
 * What a batch of runner events says about the mode the engine runs in, recorded in seq order:
 *  - Claude Code's init frame, which the runner forwards as the Agent Tools report's `permissionMode` (runner-go
 *    agent_tools_report.go) and sends again whenever it changes. ENGINE_REPORT, or RESPAWN when the batch said
 *    before it that the runner restarted the engine (`resumed`). Only Claude's: the other engines' reports restate
 *    the mode they were handed, which the claim recorded already;
 *  - a runner's own correction (`permission_mode_corrected`, carrying `mode`): RUNNER_CORRECTION;
 *  - a correction Claude refused (`permission_mode_correction_failed`): onto the report it answers.
 * Returns whether any of it was written: the session's mode and its changes then read differently, which no event
 * of the batch says to a client holding its detail, so the batch announces the row (IngestOutcome.sessionUpdated).
 */
export async function recordEngineReportedModes(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  sessionId: string,
  events: ReadonlyArray<{ type: string; seq: number; payload?: unknown }>,
): Promise<boolean> {
  let respawned = false;
  let written = false;
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.type !== RunEventType.SYSTEM) continue;
    const payload = (e.payload ?? {}) as {
      subtype?: unknown; agentTools?: unknown; mode?: unknown; requested?: unknown; reason?: unknown;
    };
    if (payload.subtype === 'resumed') {
      respawned = true;
    } else if (payload.subtype === 'agent_tools') {
      const report = payload.agentTools as { engine?: unknown; permissionMode?: unknown } | null | undefined;
      if (report?.engine !== CLAUDE_REPORT_ENGINE) continue;
      if (await recordActualPermissionMode(db, sessionId, report.permissionMode, respawned ? 'RESPAWN' : 'ENGINE_REPORT')) {
        written = true;
      }
    } else if (payload.subtype === PERMISSION_MODE_CORRECTED_EVENT_SUBTYPE) {
      if (await recordActualPermissionMode(db, sessionId, payload.mode, 'RUNNER_CORRECTION')) written = true;
    } else if (payload.subtype === PERMISSION_MODE_CORRECTION_FAILED_EVENT_SUBTYPE) {
      if (await recordCorrectionRefusal(db, sessionId, payload)) written = true;
    }
  }
  return written;
}

/** The engine name a Claude Code Agent Tools report carries (runner-go providerClaude). */
const CLAUDE_REPORT_ENGINE = 'claude';

/** Who asked for a config change (SessionsService.updateConfig): the owner, or Orbit itself. */
export type ConfigChangeOrigin = 'OWNER' | 'ORBIT';

/**
 * The key a setconfig/reload turn of updateConfig is filed under. Orbit's own changes carry ORBIT_CONFIG_TURN_PREFIX,
 * so the mode change they cause is not put down to the owner; the payload the runner reads stays as it was. Only the
 * server writes control turns: no door takes a client's key for one.
 */
export function configTurnKey(origin: ConfigChangeOrigin): string {
  return origin === 'ORBIT' ? `${ORBIT_CONFIG_TURN_PREFIX}${randomUUID()}` : randomUUID();
}
const ORBIT_CONFIG_TURN_PREFIX = 'orbit-config:';

/** The cause a delivered or acknowledged config turn is recorded with, read off its key. */
export function causeOfConfigTurn(clientTurnId: string | null | undefined): PermissionModeChangeCause {
  return clientTurnId?.startsWith(ORBIT_CONFIG_TURN_PREFIX) ? 'ORBIT_CHANGE' : 'OWNER_PICK';
}

/** A control turn's payload, or {} when it is not a JSON object. `permissionModeSubstitution` is what updateConfig
 *  writes beside the mode when it is not the one asked for (configTurnSubstitution reads it). */
export function configTurnPayload(
  content: string | null | undefined,
): { permissionMode?: unknown; permissionModeSubstitution?: unknown } {
  try {
    const parsed: unknown = JSON.parse(content ?? '');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** The session detail's mode changes as its `include` reads them: the newest SESSION_PERMISSION_MODE_CHANGES_LIMIT, and
 *  one more, which says only whether older ones are recorded (permissionModeChangePageOf). By `seq`, the order they were
 *  recorded in: two can share a time (migration 1810). */
export const PERMISSION_MODE_CHANGES_INCLUDE = {
  orderBy: { seq: 'desc' },
  take: SESSION_PERMISSION_MODE_CHANGES_LIMIT + 1,
  select: {
    fromMode: true, toMode: true, cause: true, client: true, requestedMode: true, reason: true, createdAt: true, seq: true,
    refusalRequestedMode: true, refusalReason: true, refusedAt: true,
  },
} satisfies Prisma.Session$permissionModeChangesArgs;

type ModeChangeRow = {
  fromMode: string | null;
  toMode: string;
  cause: string;
  client: string | null;
  requestedMode?: string | null;
  reason?: string | null;
  createdAt: Date;
  seq: bigint;
  refusalRequestedMode?: string | null;
  refusalReason?: string | null;
  refusedAt?: Date | null;
};

/** Rows read newest first, `limit` and one more, as a page: those `limit`, oldest first, and whether one more was read.
 *  None read (an older row shape) is none. A claim's substitution is carried only on the row that made one, so every
 *  other row keeps the shape it had. */
function permissionModeChangePageOf(
  rows: ReadonlyArray<ModeChangeRow> | undefined,
  limit = SESSION_PERMISSION_MODE_CHANGES_LIMIT,
): SessionPermissionModeChangePage {
  const read = rows ?? [];
  return {
    changes: read.slice(0, limit).reverse().map((row) => ({
      fromMode: row.fromMode,
      toMode: row.toMode,
      cause: row.cause as PermissionModeChangeCause,
      client: row.client,
      at: row.createdAt.toISOString(),
      ...(row.requestedMode && row.reason
        ? { requestedMode: row.requestedMode, reason: row.reason as ClaimPermissionModeSubstitutionReason }
        : {}),
      seq: Number(row.seq),
    })),
    hasMore: read.length > limit,
  };
}

/** The detail's read of them as it answers it: the newest, oldest first, whether older ones are recorded, and the
 *  refused correction that still stands. */
export function permissionModeChangesOfDetail(rows: ReadonlyArray<ModeChangeRow> | undefined): {
  permissionModeChanges: SessionPermissionModeChange[];
  permissionModeChangesHasMore: boolean;
  permissionModeCorrectionRefusal: SessionPermissionModeCorrectionRefusal | null;
} {
  const page = permissionModeChangePageOf(rows);
  return {
    permissionModeChanges: page.changes,
    permissionModeChangesHasMore: page.hasMore,
    permissionModeCorrectionRefusal: correctionRefusalOf(rows?.[0]),
  };
}

/** The refusal written on the newest change (rows are read newest first), if any: a later change supersedes it by
 *  being newer, so nothing else ever clears it. */
function correctionRefusalOf(newest: ModeChangeRow | undefined): SessionPermissionModeCorrectionRefusal | null {
  if (!newest?.refusedAt || !newest.refusalRequestedMode) return null;
  return {
    mode: newest.toMode,
    requestedMode: newest.refusalRequestedMode,
    reason: newest.refusalReason ?? '',
    at: newest.refusedAt.toISOString(),
  };
}

/**
 * One page of a session's mode changes (GET /sessions/:id/permission-mode-changes): the `limit` recorded just before
 * the change numbered `before`, or the newest `limit` without it, oldest first. The caller has checked the session is
 * the owner's. A limit outside 1..SESSION_PERMISSION_MODE_CHANGES_LIMIT is held to it.
 */
export async function readPermissionModeChangePage(
  db: Pick<Prisma.TransactionClient, 'sessionPermissionModeChange'>,
  sessionId: string,
  opts: { before?: number; limit?: number },
): Promise<SessionPermissionModeChangePage> {
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? SESSION_PERMISSION_MODE_CHANGES_LIMIT), 1), SESSION_PERMISSION_MODE_CHANGES_LIMIT);
  const rows = await db.sessionPermissionModeChange.findMany({
    where: { sessionId, ...(opts.before !== undefined ? { seq: { lt: BigInt(Math.trunc(opts.before)) } } : {}) },
    orderBy: { seq: 'desc' },
    take: limit + 1,
    select: PERMISSION_MODE_CHANGES_INCLUDE.select,
  });
  return permissionModeChangePageOf(rows, limit);
}
