import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ModelTierOffered, ModelTiersResponse, ModelTierTableRow } from '@orbit/shared';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { modelRuleKey } from '../runner-api/model-identity';
import { offeredCatalogues } from '../runner-api/subagent-route';
import { EFFORT_ORDER, matchCatalogue } from '../tasks/model-routing';
import { MODEL_TIER_SIZES, modelTierTableOf, type ModelTierDb, type ModelTierRow } from '../tasks/model-tier-table';
import type { AddModelTierDto, CreateModelTierDto, UpdateModelTierDto } from './dto';

const NO_SUCH_ROW = 'no such model tier row';

/**
 * Admin's reads and writes of `model_tier` (docs/model-tier-table-design.md §7.1). Every write holds one advisory
 * lock, so "a rule key is in one row" and the order are judged against the table as it stands, and re-reads this
 * process's copy once committed: the next routing decision here uses it, other processes' within REREAD_MS.
 */
@Injectable()
export class AdminModelTiersService {
  private readonly logger = new Logger(AdminModelTiersService.name);

  constructor(private readonly prisma: PrismaService) {}

  async list(adminId: string): Promise<ModelTiersResponse> {
    // Read now, not from the copy: another process's write shows on this page at once.
    const rows = await this.table().refresh();
    return { rows: rows.map(wireRow), onServer: await this.onServer(adminId, rows) };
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
      if (!rows.some((row) => row.id === id)) throw new NotFoundException(NO_SUCH_ROW);
      if (data.ids) refuseTakenIds(data.ids, rows.filter((row) => row.id !== id));
      await tx.modelTier.update({ where: { id }, data });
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
    return (await this.table().refresh()).map(wireRow);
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
    return wireRow(row);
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
async function lockedRows(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(4002143, 0)`;
  return tx.modelTier.findMany({ select: { id: true, position: true, name: true, ruleKeys: true } });
}

function wireRow(row: ModelTierRow): ModelTierTableRow {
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
