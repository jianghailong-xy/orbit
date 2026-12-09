import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type ModelTier, type ModelTierAdaptiveState as StoredAdaptiveState, type ModelTierEvent as StoredEvent } from '@prisma/client';
import type {
  ModelTierAdaptiveState, ModelTierEvent, ModelTierEventKind, ModelTierOffered, ModelTiersResponse, ModelTierTableRow,
} from '@orbit/shared';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { modelRuleKey } from '../runner-api/model-identity';
import { offeredCatalogues } from '../runner-api/subagent-route';
import { EFFORT_ORDER, matchCatalogue } from '../tasks/model-routing';
import { EXPLORED_FROM_RUNS_A_DAY } from '../tasks/model-tier-evidence';
import { MODEL_TIER_SIZES, modelTierTableOf, tierMapOf, type ModelTierDb, type ModelTierRow } from '../tasks/model-tier-table';
import type { AddModelTierDto, CreateModelTierDto, UpdateModelTierAdaptiveDto, UpdateModelTierDto } from './dto';

const NO_SUCH_ROW = 'no such model tier row';

/** The one row of `model_tier_adaptive_state` (`model_tier_adaptive_state_one_row_chk`). */
const ADAPTIVE_ROW = 1;

/** How many entries of a row's history one read answers, newest first. */
const HISTORY_LIMIT = 200;

/**
 * Admin's reads and writes of `model_tier` (docs/model-tier-table-design.md §7.1). Every write holds one advisory
 * lock, so "a rule key is in one row" and the order are judged against the table as it stands, and re-reads this
 * process's copy once committed: the next routing decision here uses it, other processes' within REREAD_MS.
 *
 * With the adaptive tiers (docs/model-tier-adaptive-design.md §7.4) the same lock serializes a person's undo, lock,
 * unlock and put back with the daily job, and each of them writes one `model_tier_event`. A person's edit of a row's
 * tiers or ids makes those values the base: the job never contests it.
 */
@Injectable()
export class AdminModelTiersService {
  private readonly logger = new Logger(AdminModelTiersService.name);

  constructor(private readonly prisma: PrismaService) {}

  async list(adminId: string): Promise<ModelTiersResponse> {
    // Read now, not from the copy: another process's write shows on this page at once.
    const rows = await this.table().refresh();
    return { rows: await this.wire(rows), onServer: await this.onServer(adminId, rows), adaptive: await this.adaptive() };
  }

  async create(adminId: string, dto: CreateModelTierDto): Promise<ModelTierTableRow> {
    const data = {
      name: nameOf(dto.name),
      ...idsOf(dto.ids),
      tiers: tiersOf(dto.tiers),
      measuredOn: measuredOnOf(dto.measuredOn ?? null),
    };
    return this.append({ ...data, addedBy: 'admin', addedById: adminId });
  }

  /** `model_tier_add` (the runner door): one unmeasured row at the end of the table, with where its model was read of.
   *  `addedById` is the schedule the calling session serves, else that session. */
  async addBySchedule(addedById: string, dto: AddModelTierDto): Promise<ModelTierTableRow> {
    return this.append({
      name: nameOf(dto.name),
      ...idsOf(dto.ids),
      tiers: tiersOf(dto.tiers),
      measuredOn: null,
      addedBy: 'schedule',
      addedById,
      sourceUrl: sourceUrlOf(dto.sourceUrl),
    });
  }

  async update(id: string, dto: UpdateModelTierDto): Promise<ModelTierTableRow> {
    const data = {
      ...(dto.name !== undefined ? { name: nameOf(dto.name) } : {}),
      ...(dto.ids !== undefined ? idsOf(dto.ids) : {}),
      ...(dto.tiers !== undefined ? { tiers: tiersOf(dto.tiers) } : {}),
      ...(dto.measuredOn !== undefined ? { measuredOn: measuredOnOf(dto.measuredOn) } : {}),
    };
    await withTransactionRetry(this.prisma, async (tx) => {
      const rows = await lockedRows(tx);
      const stored = rows.find((row) => row.id === id);
      if (!stored) throw new NotFoundException(NO_SUCH_ROW);
      if (data.ids) refuseTakenIds(data.ids, rows.filter((row) => row.id !== id));
      // A person's change of the tiers, efforts or ids makes those values the base (adaptive design §7.4): the mark of
      // an automatic change goes, an open tier trial ends, and only first runs from now on count for the row. A save
      // that leaves both as they were (a rename, a measured date) is not one.
      const theirs = (data.tiers !== undefined && !sameTiers(data.tiers, stored.tiers))
        || (data.ids !== undefined && [...data.ids].sort().join('\n') !== [...stored.ids].sort().join('\n'));
      await tx.modelTier.update({
        where: { id },
        data: theirs ? { ...data, ...PERSONS_CHANGE, baseTiers: Prisma.DbNull, adjustmentEventId: null, evidenceSince: new Date() } : data,
      });
    }, loggedRetry(this.logger, 'modelTiers.update'));
    return this.written(id);
  }

  async remove(id: string): Promise<{ ok: true }> {
    await withTransactionRetry(this.prisma, async (tx) => {
      const rows = await lockedRows(tx);
      if (!rows.some((row) => row.id === id)) throw new NotFoundException(NO_SUCH_ROW);
      await tx.modelTier.delete({ where: { id } });
    }, loggedRetry(this.logger, 'modelTiers.remove'));
    await this.table().refresh();
    return { ok: true };
  }

  async order(ids: string[]): Promise<ModelTierTableRow[]> {
    await withTransactionRetry(this.prisma, async (tx) => {
      const rows = await lockedRows(tx);
      const known = new Set(rows.map((row) => row.id));
      if (ids.length !== rows.length || new Set(ids).size !== ids.length || !ids.every((id) => known.has(id))) {
        throw new BadRequestException(`the order must name each of the ${rows.length} rows exactly once`);
      }
      // `position` is unique and checked row by row: move every row out of the way before numbering them.
      await tx.modelTier.updateMany({ data: { position: { multiply: -1 } } });
      for (const [index, id] of ids.entries()) {
        await tx.modelTier.update({ where: { id }, data: { position: index + 1 } });
      }
    }, loggedRetry(this.logger, 'modelTiers.order'));
    return this.wire(await this.table().refresh());
  }

  /**
   * Undo (adaptive design §7.4): reverses the row's newest applied change while the row's tiers are still the ones
   * that change left. The tiers it replaced come back (a bench is lifted), the change is marked undone, and the job
   * leaves the row alone for its wait, counting only first runs from now on. Refused 409 once a person has edited the
   * row: its tiers are theirs, and an earlier change is undone by editing them.
   */
  async undo(adminId: string, id: string): Promise<ModelTierTableRow> {
    await withTransactionRetry(this.prisma, async (tx) => {
      const row = await lockedRow(tx, id);
      const change = row.adjustmentEventId ? await tx.modelTierEvent.findUnique({ where: { id: row.adjustmentEventId } }) : null;
      if (!change || !undoable(row, change)) {
        throw new ConflictException(`"${row.name}" has no automatic change to undo: its tiers are as a person set them`);
      }
      await reverse(tx, adminId, row, change);
    }, loggedRetry(this.logger, 'modelTiers.undo'));
    return this.written(id);
  }

  /** Put back (adaptive design §7.4): the undo of a bench. The row is routed automatically again. */
  async putBack(adminId: string, id: string): Promise<ModelTierTableRow> {
    await withTransactionRetry(this.prisma, async (tx) => {
      const row = await lockedRow(tx, id);
      if (!row.benchedAt) throw new ConflictException(`"${row.name}" is not benched`);
      const bench = await tx.modelTierEvent.findFirst({
        where: { tierRowId: id, kind: 'BENCH', undoneAt: null },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      await reverse(tx, adminId, row, bench);
    }, loggedRetry(this.logger, 'modelTiers.putBack'));
    return this.written(id);
  }

  /** Lock (adaptive design §7.4): the job neither tries nor moves the row until it is unlocked. An open tier trial
   *  ends. Locking a locked row changes nothing and writes no entry. */
  async lock(adminId: string, id: string): Promise<ModelTierTableRow> {
    await withTransactionRetry(this.prisma, async (tx) => {
      const row = await lockedRow(tx, id);
      if (row.autoLocked) return;
      await tx.modelTier.update({ where: { id }, data: { autoLocked: true, ...PERSONS_CHANGE } });
      await tx.modelTierEvent.create({ data: personsEvent(row, 'LOCK', adminId) });
    }, loggedRetry(this.logger, 'modelTiers.lock'));
    return this.written(id);
  }

  /** Unlock: the job judges the row again, with the first runs gathered meanwhile. */
  async unlock(adminId: string, id: string): Promise<ModelTierTableRow> {
    await withTransactionRetry(this.prisma, async (tx) => {
      const row = await lockedRow(tx, id);
      if (!row.autoLocked) return;
      await tx.modelTier.update({ where: { id }, data: { autoLocked: false } });
      await tx.modelTierEvent.create({ data: personsEvent(row, 'UNLOCK', adminId) });
    }, loggedRetry(this.logger, 'modelTiers.unlock'));
    return this.written(id);
  }

  /** A row's history, newest first (adaptive design §7.2). It outlives the row, so an id no row holds answers what
   *  was recorded under it, which is nothing for an id that never was a row. */
  async history(id: string): Promise<ModelTierEvent[]> {
    return this.wireEvents(await this.prisma.modelTierEvent.findMany({
      where: { tierRowId: id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: HISTORY_LIMIT,
    }));
  }

  /** Sets the switches named (adaptive design §7.1); one left out stays as it is. */
  async setAdaptive(adminId: string, dto: UpdateModelTierAdaptiveDto): Promise<ModelTierAdaptiveState> {
    const switches = {
      ...(typeof dto.enabled === 'boolean' ? { enabled: dto.enabled } : {}),
      ...(typeof dto.tierTrials === 'boolean' ? { tierTrials: dto.tierTrials } : {}),
      ...(typeof dto.exploration === 'boolean' ? { exploration: dto.exploration } : {}),
    };
    if (Object.keys(switches).length === 0) {
      throw new BadRequestException('name at least one switch: enabled, tierTrials or exploration');
    }
    const data = { ...switches, updatedById: adminId };
    return wireAdaptive(await this.prisma.modelTierAdaptiveState.upsert({
      where: { id: ADAPTIVE_ROW }, create: { id: ADAPTIVE_ROW, ...data }, update: data,
    }));
  }

  /** The switches and what the job last counted. Migration 2198 seeds the row; without it every switch reads on, as
   *  its columns default. */
  private async adaptive(): Promise<ModelTierAdaptiveState> {
    return wireAdaptive(await this.prisma.modelTierAdaptiveState.findUnique({ where: { id: ADAPTIVE_ROW } }));
  }

  /** One new row after every other, refusing an id another row holds. */
  private async append(data: Omit<Prisma.ModelTierCreateInput, 'position' | 'ids'> & { ids: string[] }): Promise<ModelTierTableRow> {
    const id = await withTransactionRetry(this.prisma, async (tx) => {
      const rows = await lockedRows(tx);
      refuseTakenIds(data.ids, rows);
      const position = Math.max(0, ...rows.map((row) => row.position)) + 1;
      const added = await tx.modelTier.create({ data: { ...data, position }, select: { id: true } });
      return added.id;
    }, loggedRetry(this.logger, 'modelTiers.append'));
    return this.written(id);
  }

  private table() {
    return modelTierTableOf(this.prisma as unknown as ModelTierDb);
  }

  /** This process's copy read again after a committed write, and the written row as it now stands. */
  private async written(id: string): Promise<ModelTierTableRow> {
    const row = (await this.table().refresh()).find((entry) => entry.id === id);
    if (!row) throw new NotFoundException(NO_SUCH_ROW);
    return (await this.wire([row]))[0];
  }

  /** The rows as the wire gives them: each with its newest applied change and, when locked, the entry that locked it. */
  private async wire(rows: readonly ModelTierRow[]): Promise<ModelTierTableRow[]> {
    const changes = rows.flatMap((row) => (row.adjustmentEventId ? [row.adjustmentEventId] : []));
    const locked = rows.filter((row) => row.autoLocked).map((row) => row.id);
    const events = changes.length + locked.length === 0 ? [] : await this.wireEvents(await this.prisma.modelTierEvent.findMany({
      where: { OR: [{ id: { in: changes } }, { kind: 'LOCK', tierRowId: { in: locked } }] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
    return rows.map((row) => {
      const adjustment = events.find((event) => event.id === row.adjustmentEventId) ?? null;
      return {
        id: row.id,
        position: row.position,
        name: row.name,
        ids: [...row.ids],
        tiers: { ...row.tiers },
        measuredOn: row.measuredOn,
        addedBy: row.addedBy,
        addedById: row.addedById,
        sourceUrl: row.sourceUrl,
        updatedAt: row.updatedAt.toISOString(),
        autoLocked: row.autoLocked,
        lock: row.autoLocked ? events.find((event) => event.kind === 'LOCK' && event.tierRowId === row.id) ?? null : null,
        baseTiers: row.baseTiers ? { ...row.baseTiers } : null,
        adjustedBy: adjustment ? 'performance' : null,
        adjustment,
        canUndo: adjustment !== null && undoable(row, adjustment),
        benchedAt: row.benchedAt?.toISOString() ?? null,
        evidenceSince: row.evidenceSince?.toISOString() ?? null,
        trial: row.trial ? { tier: row.trial.tier, startedAt: row.trial.startedAt.toISOString() } : null,
        standing: row.standing ? { ...row.standing } : null,
      };
    });
  }

  /** History entries as the wire gives them, each admin by name. */
  private async wireEvents(events: readonly StoredEvent[]): Promise<ModelTierEvent[]> {
    const actors = [...new Set(events.flatMap((event) => (event.actorId ? [event.actorId] : [])))];
    const names = new Map((actors.length === 0 ? [] : await this.prisma.user.findMany({
      where: { id: { in: actors } }, select: { id: true, name: true },
    })).map((user) => [user.id, user.name]));
    return events.map((event) => ({
      id: event.id,
      tierRowId: event.tierRowId,
      rowName: event.rowName,
      kind: event.kind as ModelTierEventKind,
      tier: MODEL_TIER_SIZES.find((size) => size === event.tier) ?? null,
      tiersBefore: tierMapOf(event.tiersBefore),
      tiersAfter: tierMapOf(event.tiersAfter),
      evidence: event.evidence && typeof event.evidence === 'object' && !Array.isArray(event.evidence)
        ? event.evidence as Record<string, unknown> : null,
      actorId: event.actorId,
      actorName: event.actorId ? names.get(event.actorId) ?? null : null,
      undoneAt: event.undoneAt?.toISOString() ?? null,
      undoneById: event.undoneById,
      createdAt: event.createdAt.toISOString(),
    }));
  }

  /** Every model id offered to the admin now (offeredCatalogues), who offers it, and the row routing gives it: its
   *  own, or one it inherits as a later version in some catalogue that offers it (matchCatalogue). */
  private async onServer(adminId: string, rows: readonly ModelTierRow[]): Promise<ModelTierOffered[]> {
    const offered = new Map<string, ModelTierOffered>();
    for (const catalogue of await offeredCatalogues(this.prisma, adminId, rows)) {
      const matches = matchCatalogue(catalogue.models, rows, catalogue.engine);
      for (const [index, model] of catalogue.models.entries()) {
        const entry = offered.get(model) ?? { model, offeredBy: [], row: null, inherited: false };
        const { row, inheritedFrom } = matches[index];
        if (row && !entry.row) {
          entry.row = { id: row.id, name: row.name };
          entry.inherited = inheritedFrom !== null;
        }
        if (!entry.offeredBy.some((by) => by.slug === catalogue.slug)) {
          entry.offeredBy.push({ slug: catalogue.slug, label: catalogue.label });
        }
        offered.set(model, entry);
      }
    }
    return [...offered.values()];
  }
}

/** The write lock, then the rows as they stand under it. */
async function lockedRows(tx: Prisma.TransactionClient): Promise<ModelTier[]> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(4002143, 0)`;
  return tx.modelTier.findMany();
}

/** The write lock, then the row named as it stands under it. */
async function lockedRow(tx: Prisma.TransactionClient, id: string): Promise<ModelTier> {
  const row = (await lockedRows(tx)).find((entry) => entry.id === id);
  if (!row) throw new NotFoundException(NO_SUCH_ROW);
  return row;
}

/** What every change by a person does to a row's state: an open tier trial ends. */
const PERSONS_CHANGE = { trialTier: null, trialStartedAt: null } as const;

/** Whether two tier → effort maps name the same sizes at the same efforts, as stored or as read. */
function sameTiers(a: unknown, b: unknown): boolean {
  return JSON.stringify(tierMapOf(a)) === JSON.stringify(tierMapOf(b));
}

/** Whether Undo can reverse `change` on the row as it stands: not undone yet, and the row's tiers (for a bench, the
 *  bench itself) are still what the change left. */
function undoable(
  row: { tiers: unknown; benchedAt: Date | null },
  change: { kind: string; tiersAfter: unknown; undoneAt: Date | string | null },
): boolean {
  return !change.undoneAt && sameTiers(row.tiers, change.tiersAfter) && (change.kind !== 'BENCH' || row.benchedAt !== null);
}

/** A person's history entry on a row as it stands. A tier trial the action ended is named in its evidence. */
function personsEvent(
  row: ModelTier,
  kind: 'UNDO' | 'LOCK' | 'UNLOCK' | 'PUT_BACK',
  adminId: string,
  change: { tier?: string | null; tiersAfter?: Prisma.InputJsonValue } = {},
): Prisma.ModelTierEventCreateInput {
  const ended = kind !== 'UNLOCK' && row.trialTier && row.trialStartedAt
    ? { endedTrial: { tier: row.trialTier, startedAt: row.trialStartedAt.toISOString() } }
    : null;
  return {
    tierRowId: row.id,
    rowName: row.name,
    kind,
    tier: change.tier ?? null,
    tiersBefore: row.tiers as Prisma.InputJsonValue,
    tiersAfter: change.tiersAfter ?? (row.tiers as Prisma.InputJsonValue),
    actorId: adminId,
    ...(ended ? { evidence: ended } : {}),
  };
}

/**
 * Reverses `change` on `row`, under the write lock (adaptive design §7.4). When it is the row's newest applied change
 * the tiers it replaced come back, and what marks the row as adjusted goes with it unless an earlier automatic change
 * is still in effect: the newest one before it, not undone, that left the tiers now restored. A bench is lifted. A
 * bench that outlived a person's edit of the row (`change` is then not the row's newest change, or there is no entry
 * at all) is lifted and nothing else: the tiers are theirs. Either way the change is marked undone, an open tier trial
 * ends, only first runs from now on count for the row, and one entry records it: PUT_BACK for a bench, else UNDO.
 */
async function reverse(tx: Prisma.TransactionClient, adminId: string, row: ModelTier, change: StoredEvent | null): Promise<void> {
  const now = new Date();
  const newest = change !== null && change.id === row.adjustmentEventId;
  const restored = newest ? tierMapOf(change.tiersBefore) : tierMapOf(row.tiers);
  let marks: Prisma.ModelTierUpdateInput = {};
  if (newest) {
    const earlier = row.baseTiers === null || sameTiers(restored, row.baseTiers) ? null : await tx.modelTierEvent.findFirst({
      where: { tierRowId: row.id, kind: { in: ['PROMOTE', 'DEMOTE'] }, undoneAt: null, createdAt: { lt: change.createdAt } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const kept = earlier && sameTiers(earlier.tiersAfter, restored) ? earlier : null;
    marks = kept ? { adjustmentEventId: kept.id } : { adjustmentEventId: null, baseTiers: Prisma.DbNull };
  }
  const bench = change === null || change.kind === 'BENCH';
  await tx.modelTier.update({
    where: { id: row.id },
    data: { tiers: restored, ...(bench ? { benchedAt: null } : {}), ...marks, ...PERSONS_CHANGE, evidenceSince: now },
  });
  if (change) await tx.modelTierEvent.update({ where: { id: change.id }, data: { undoneAt: now, undoneById: adminId } });
  await tx.modelTierEvent.create({
    data: personsEvent(row, bench ? 'PUT_BACK' : 'UNDO', adminId, { tier: change?.tier ?? null, tiersAfter: restored }),
  });
}

function wireAdaptive(row: StoredAdaptiveState | null): ModelTierAdaptiveState {
  const runs: Partial<Record<(typeof MODEL_TIER_SIZES)[number], number>> = {};
  const counted = row?.eligibleFirstRuns && typeof row.eligibleFirstRuns === 'object' ? row.eligibleFirstRuns as Record<string, unknown> : null;
  for (const size of MODEL_TIER_SIZES) {
    const perDay = counted?.[size];
    if (typeof perDay === 'number') runs[size] = perDay;
  }
  return {
    enabled: row?.enabled ?? true,
    tierTrials: row?.tierTrials ?? true,
    exploration: row?.exploration ?? true,
    lastEvaluatedAt: row?.lastEvaluatedAt?.toISOString() ?? null,
    ruleVersion: row?.ruleVersion ?? null,
    eligibleFirstRuns: counted ? runs : null,
    exploredFromRunsADay: EXPLORED_FROM_RUNS_A_DAY,
  };
}

function nameOf(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) throw new BadRequestException('a model needs a name');
  return name;
}

/** The ids as written, trimmed and without repeats, with the rule key of each in the same order. */
function idsOf(value: unknown): { ids: string[]; ruleKeys: string[] } {
  const ids = Array.isArray(value)
    ? [...new Set(value.map((id) => (typeof id === 'string' ? id.trim() : '')))]
    : [];
  if (ids.length === 0 || ids.includes('')) throw new BadRequestException('a model needs at least one id, none of them blank');
  return { ids, ruleKeys: ids.map(modelRuleKey) };
}

function tiersOf(value: unknown): Record<string, string> {
  const entries = value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : [];
  if (entries.length === 0) throw new BadRequestException('a model needs at least one tier');
  for (const [size, effort] of entries) {
    if (!(MODEL_TIER_SIZES as readonly string[]).includes(size)) {
      throw new BadRequestException(`"${size}" is not a size: ${MODEL_TIER_SIZES.join(', ')}`);
    }
    if (typeof effort !== 'string' || !EFFORT_ORDER.includes(effort)) {
      throw new BadRequestException(`the effort of ${size} must be one of ${EFFORT_ORDER.join(', ')}`);
    }
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

function sourceUrlOf(value: unknown): string {
  const url = typeof value === 'string' ? value.trim() : '';
  if (!/^https?:\/\/\S+$/.test(url)) throw new BadRequestException('sourceUrl must be the http(s) address the model was read of');
  return url;
}

function measuredOnOf(value: unknown): Date | null {
  if (value === null) return null;
  const date = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  // A day that does not exist (2026-02-30) rolls over: it must come back as written.
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException('measuredOn must be a date written YYYY-MM-DD, or null');
  }
  return date;
}

/** An id whose rule key another row holds is refused, naming that row: routing reads one row per key. */
function refuseTakenIds(ids: readonly string[], others: ReadonlyArray<{ name: string; ruleKeys: string[] }>): void {
  for (const id of ids) {
    const taken = others.find((row) => row.ruleKeys.includes(modelRuleKey(id)));
    if (taken) throw new ConflictException(`"${id}" is already in "${taken.name}"`);
  }
}
