/**
 * The server-wide model tier table (`model_tier`, migration 2143, docs/model-tier-table-design.md §7.1), read into an
 * in-memory snapshot that routing takes as plain input.
 *
 * The table changes rarely (an admin's edit, the daily new-model schedule), and routing reads it on every decision, so
 * one process keeps a copy: a write in this process calls `refresh()` and the next read sees it at once; a write in
 * another apiserver process is seen once this copy is older than `REREAD_MS`. A read that fails keeps the copy it had
 * and is tried again on the next read; with no copy yet, the failure is the caller's.
 */

/** A size routing asks for. */
export type ModelTierSize = 'S' | 'M' | 'L' | 'XL';

export const MODEL_TIER_SIZES: readonly ModelTierSize[] = ['S', 'M', 'L', 'XL'];

/** Who added a row: migration 2143, an admin in Admin → Model tiers, or the daily new-model schedule. */
export type ModelTierAddedBy = 'initial' | 'admin' | 'schedule';

/** One model of the table, as routing reads it. */
export interface ModelTierRow {
  id: string;
  /** The table's one order: within a size the lower position is chosen first. */
  position: number;
  /** The name people read: `Kimi K3`. */
  name: string;
  /** The model's spellings as written: `['kimi-k3', 'kimi-code/k3']`. */
  ids: readonly string[];
  /** modelRuleKey of each id, in the same order. */
  ruleKeys: readonly string[];
  /** Size → effort, for the sizes the model serves. */
  tiers: Readonly<Partial<Record<ModelTierSize, string>>>;
  /** The day (`YYYY-MM-DD`) it was tested against the size benchmarks; null when it never was. */
  measuredOn: string | null;
  addedBy: ModelTierAddedBy;
  addedById: string | null;
  sourceUrl: string | null;
  updatedAt: Date;
}

/** The fields of the client this needs; a Prisma client or a double. */
export interface ModelTierDb {
  modelTier: {
    findMany(args: { orderBy: { position: 'asc' } }): PromiseLike<Array<{
      id: string;
      position: number;
      name: string;
      ids: string[];
      ruleKeys: string[];
      tiers: unknown;
      measuredOn: Date | null;
      addedBy: string;
      addedById: string | null;
      sourceUrl: string | null;
      updatedAt: Date;
    }>>;
  };
}

/** A copy older than this is read again: how long another process's write may take to be seen here. */
export const REREAD_MS = 30_000;

/** Reads `model_tier` into a snapshot ordered by position, and keeps it (see the header). */
export class ModelTierTable {
  private snapshot: readonly ModelTierRow[] | null = null;
  private readAt = 0;
  private loading: Promise<readonly ModelTierRow[]> | null = null;
  /** Bumped by every load started, so a load that a later one overtook does not store its older rows. */
  private generation = 0;

  constructor(
    private readonly db: ModelTierDb,
    private readonly now: () => number = Date.now,
  ) {}

  /** The table, ordered by position: the copy, unless it is older than REREAD_MS or there is none. */
  async rows(): Promise<readonly ModelTierRow[]> {
    if (this.snapshot && this.now() - this.readAt < REREAD_MS) return this.snapshot;
    return this.loading ?? this.load();
  }

  /** Read the table again now, whatever the copy's age: what a write in this process calls once it has committed. */
  refresh(): Promise<readonly ModelTierRow[]> {
    return this.load();
  }

  private load(): Promise<readonly ModelTierRow[]> {
    const generation = ++this.generation;
    const startedAt = this.now();
    const loading = this.read(generation, startedAt).finally(() => {
      if (this.loading === loading) this.loading = null;
    });
    this.loading = loading;
    return loading;
  }

  private async read(generation: number, startedAt: number): Promise<readonly ModelTierRow[]> {
    try {
      const rows = (await this.db.modelTier.findMany({ orderBy: { position: 'asc' } })).map(toRow);
      if (generation === this.generation) {
        this.snapshot = rows;
        this.readAt = startedAt;
      }
      return rows;
    } catch (error) {
      if (this.snapshot) return this.snapshot;
      throw error;
    }
  }
}

function toRow(row: Awaited<ReturnType<ModelTierDb['modelTier']['findMany']>>[number]): ModelTierRow {
  const tiers: Partial<Record<ModelTierSize, string>> = {};
  const stored = row.tiers && typeof row.tiers === 'object' ? row.tiers as Record<string, unknown> : {};
  for (const size of MODEL_TIER_SIZES) {
    const effort = stored[size];
    if (typeof effort === 'string') tiers[size] = effort;
  }
  return {
    id: row.id,
    position: row.position,
    name: row.name,
    ids: row.ids,
    ruleKeys: row.ruleKeys,
    tiers,
    measuredOn: row.measuredOn ? row.measuredOn.toISOString().slice(0, 10) : null,
    addedBy: row.addedBy as ModelTierAddedBy,
    addedById: row.addedById,
    sourceUrl: row.sourceUrl,
    updatedAt: row.updatedAt,
  };
}

/** One table per client: the apiserver's one PrismaService keeps one copy for the process; a transaction's client,
 *  which lives for that transaction only, reads the table once for it. */
const TABLES = new WeakMap<ModelTierDb, ModelTierTable>();

/** The copy of the table read through `db`, shared by every caller that reads through the same client. */
export function modelTierTableOf(db: ModelTierDb): ModelTierTable {
  let table = TABLES.get(db);
  if (!table) {
    table = new ModelTierTable(db);
    TABLES.set(db, table);
  }
  return table;
}
