import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  AGY_HOOKS_TRUST_MAX_BYTES,
  AGY_HOOKS_TRUST_TOOL_NAME,
  AgentProvider,
  PermissionMode,
  parseTrustableAgyHooks,
  permissionModeAvailableOnRunner,
  type AgyHookExecutable,
  type AgyHookTrust,
  type AgyHooksTrustCardInput,
} from '@orbit/shared';
import { createHash } from 'node:crypto';

import type { PrismaService } from '../prisma/prisma.service';
import { runnersIn } from '../runners/added-runner';

/**
 * The server's half of trusting a checkout's own `.agents/hooks.json` (@orbit/shared agyHookTrust.ts, runner-go
 * antigravity_hook_trust.go, docs/antigravity-runtime-contract.md §3.7).
 *
 *   - THE CARD'S FACTS ARE THE SERVER'S. The runner sends the file's bytes; the SHA-256 and the list of hooks are
 *     computed here ({@link agyHooksTrustCardInput}). Whoever filed the card, what the owner reads is what the bytes
 *     they approve say, and a file that is not purely PreToolUse command hooks is refused before a card exists.
 *   - TRUST IS WRITTEN BY ONE PRESS. {@link recordAgyHookTrust} runs inside the decision that lands
 *     (SessionsService.decideApproval), and only for an owner signed in to Orbit. No standing rule, coordinator or
 *     Feishu click reaches it (RunnerApiController.standingGrantCovers; decideApproval).
 *   - THE RUNNER TRUSTS THE ROW, NOT THE YES. A claim carries the account's rows for its runner
 *     ({@link agyHookTrustClaimFields}); an ALLOWED card's answer carries the one row that covers the card as it was
 *     asked ({@link agyHookTrustAnswer}), or nothing.
 *   - ONE ROW PER FILE, FOR ONE RUNNER. Keyed by owner, runner and real path; the SHA-256s are what a later check has
 *     to match, so approving a changed file replaces its row.
 */

export { AGY_HOOKS_TRUST_TOOL_NAME };

/** What an already-covered card is answered with, in place of a question (RunnerApiController.createApproval). */
export const AGY_HOOKS_ALREADY_TRUSTED_MESSAGE = 'Already trusted on this runner.';

/** The note a "Use Bypass for this session" answer leaves on the card. */
export const AGY_HOOKS_USE_BYPASS_MESSAGE = 'Not trusted. The session uses Bypass instead.';

const MAX_EXECUTABLES = 64;
const SHA256 = /^[0-9a-f]{64}$/;

type TrustDb = Pick<PrismaService, 'agyHookTrust'> | Pick<Prisma.TransactionClient, 'agyHookTrust'>;

const refuse = (why: string): never => {
  throw new BadRequestException(`this hooks.json cannot be trusted from a card: ${why}`);
};

/** An absolute path on the runner, POSIX or Windows, with nothing a path cannot hold. */
function absolutePath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096 || value.includes('\u0000')) return null;
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) ? value : null;
}

function executablesOf(raw: unknown): AgyHookExecutable[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_EXECUTABLES) {
    return refuse('the runner named no programs for its hooks, or too many');
  }
  const seen = new Set<string>();
  const out: AgyHookExecutable[] = [];
  for (const item of raw) {
    const path = absolutePath((item as { path?: unknown } | null)?.path);
    const sha256 = (item as { sha256?: unknown } | null)?.sha256;
    if (!path || typeof sha256 !== 'string' || !SHA256.test(sha256) || seen.has(path)) {
      return refuse('a program its hooks run is not named by an absolute path and a SHA-256');
    }
    seen.add(path);
    out.push({ path, sha256 });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * The input an `orbit_agy_hooks_trust` card is stored with, or null for every other card: the file's path and bytes
 * as the runner sent them, the SHA-256 and the hooks as this server read them, and the runner the trust is for.
 * A file this cannot read completely is refused (400) and no card is filed, so the session keeps its plain refusal.
 */
export async function agyHooksTrustCardInput(
  prisma: Pick<PrismaService, 'runner'>,
  asker: { ownerId: string; runnerId: string },
  toolName: string,
  raw: unknown,
): Promise<AgyHooksTrustCardInput | null> {
  if (toolName !== AGY_HOOKS_TRUST_TOOL_NAME) return null;
  const input = (raw ?? {}) as { path?: unknown; content?: unknown; executables?: unknown };
  const path = absolutePath(input.path) ?? refuse('its path is not absolute');
  if (typeof input.content !== 'string') return refuse('the runner sent no file');
  const bytes = Buffer.from(input.content, 'utf8');
  if (bytes.length > AGY_HOOKS_TRUST_MAX_BYTES) return refuse('it is larger than a card can show');
  const hooks = parseTrustableAgyHooks(input.content)
    ?? refuse('it is not only PreToolUse command hooks, which is all that can be trusted');
  const runner = await prisma.runner.findFirst({
    where: { id: asker.runnerId, ...runnersIn(asker.ownerId) },
    select: { id: true, name: true, displayName: true, runsAsRoot: true },
  });
  if (!runner) return refuse('its runner is not this account’s');
  return {
    path,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    content: input.content,
    hooks,
    executables: executablesOf(input.executables),
    runnerId: runner.id,
    runnerName: runner.displayName || runner.name,
    // A root runner is never handed Bypass (claimPermissionMode): the card says so instead of offering it.
    ...(permissionModeAvailableOnRunner(PermissionMode.BYPASS, runner.runsAsRoot) ? {} : { bypassUnavailable: true }),
  };
}

function storedExecutables(raw: unknown): AgyHookExecutable[] {
  return Array.isArray(raw)
    ? raw.filter((e): e is AgyHookExecutable => typeof e?.path === 'string' && typeof e?.sha256 === 'string')
    : [];
}

function sameExecutables(a: AgyHookExecutable[], b: AgyHookExecutable[]): boolean {
  if (a.length !== b.length) return false;
  const pinned = new Map(a.map((e) => [e.path, e.sha256]));
  return b.every((e) => pinned.get(e.path) === e.sha256);
}

/** The row that covers a card exactly as it was asked: the same file bytes and the same programs. */
async function coveringRow(db: TrustDb, ownerId: string, card: AgyHooksTrustCardInput): Promise<AgyHookTrust | null> {
  const row = await (db as Pick<PrismaService, 'agyHookTrust'>).agyHookTrust.findUnique({
    where: { ownerId_runnerId_path: { ownerId, runnerId: card.runnerId, path: card.path } },
    select: { path: true, sha256: true, executables: true },
  });
  if (!row || row.sha256 !== card.sha256) return null;
  const executables = storedExecutables(row.executables);
  return sameExecutables(executables, card.executables) ? { path: row.path, sha256: row.sha256, executables } : null;
}

/** Whether the owner has already approved exactly this, so the card need not be asked again. */
export async function agyHooksAlreadyTrusted(db: TrustDb, ownerId: string, card: AgyHooksTrustCardInput): Promise<boolean> {
  return (await coveringRow(db, ownerId, card)) !== null;
}

/** Write the approval the owner just gave on `card`, replacing an earlier one for the same file. */
export async function recordAgyHookTrust(
  tx: Pick<Prisma.TransactionClient, 'agyHookTrust'>,
  ownerId: string,
  approvalId: string,
  card: AgyHooksTrustCardInput,
): Promise<void> {
  const data = {
    sha256: card.sha256,
    executables: card.executables as unknown as Prisma.InputJsonValue,
    approvalId,
  };
  await tx.agyHookTrust.upsert({
    where: { ownerId_runnerId_path: { ownerId, runnerId: card.runnerId, path: card.path } },
    create: { ownerId, runnerId: card.runnerId, path: card.path, ...data },
    update: { ...data, createdAt: new Date() },
  });
}

/** What an ALLOWED card's answer tells the runner: the row covering the card, read back from the table. */
export async function agyHookTrustAnswer(
  db: TrustDb,
  ownerId: string,
  card: AgyHooksTrustCardInput,
): Promise<{ agyHookTrust?: AgyHookTrust }> {
  const row = await coveringRow(db, ownerId, card);
  return row ? { agyHookTrust: row } : {};
}

/**
 * `agyHookTrust` for an Antigravity session's claim: the account's approvals on the claiming runner. Absent for every
 * other engine and for an account with none, so every other claim keeps the shape it had.
 */
export async function agyHookTrustClaimFields(
  db: TrustDb,
  ownerId: string,
  runnerId: string | null | undefined,
  provider: string,
): Promise<{ agyHookTrust?: AgyHookTrust[] }> {
  if (provider !== AgentProvider.ANTIGRAVITY || !runnerId) return {};
  const rows = await (db as Pick<PrismaService, 'agyHookTrust'>).agyHookTrust.findMany({
    where: { ownerId, runnerId },
    select: { path: true, sha256: true, executables: true },
    orderBy: { path: 'asc' },
  });
  if (rows.length === 0) return {};
  return {
    agyHookTrust: rows.map((row) => ({ path: row.path, sha256: row.sha256, executables: storedExecutables(row.executables) })),
  };
}
