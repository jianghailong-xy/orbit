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

/** A row's tiers: size → effort, for the sizes the model serves. */
export type ModelTierMap = Readonly<Partial<Record<ModelTierSize, string>>>;

/** What the daily job last found of one tier of a row (docs/model-tier-adaptive-design.md §6.7, §7.2). */
export interface ModelTierCellStanding {
  /** Fewer own-tier first runs than the minimum, in its tier's share, or shown worse than the tier's other models. */
  state: 'below' | 'share' | 'worse';
  /** Since when it is in that state (ISO). */
  since: string;
  /** Its place in its tier's exploration queue, 1 first; null when it is not in it. */
  queue: number | null;
  /** The part of the queue it stands in, as the job counted it with its open runs (explorationQueue): owed runs, or
   *  keeping a share (§6.8). Absent where the job wrote none: dispatch then reads it off the state and the counts. */
  part?: 'below' | 'share';
  /** First runs that passed and first runs counted, as they were, and weighted by age. */
  passes: number;
  samples: number;
  effectivePasses: number;
  effectiveSamples: number;
  /** Runs that have started and have no outcome yet. */
  open: number;
  /** The tier's other models' first runs the cell was compared with; absent without a bar. */
  bar?: { passes: number; samples: number };
  /** The cell headed its tier's queue for 14 days and got no run while cells behind it did (§6.8). */
  unreached?: boolean;
}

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
  tiers: ModelTierMap;
  /** The day (`YYYY-MM-DD`) it was tested against the size benchmarks; null when it never was. */
  measuredOn: string | null;
  addedBy: ModelTierAddedBy;
  addedById: string | null;
  sourceUrl: string | null;
  updatedAt: Date;
  // The adaptive tiers' state of the row (migration 2198, docs/model-tier-adaptive-design.md §7.2).
  /** The lock: the daily job neither tries nor moves the row. */
  autoLocked: boolean;
  /** The tiers a person last set, while an automatic change is in effect; null when none is. */
  baseTiers: ModelTierMap | null;
  /** The newest applied change that has not been undone (a `model_tier_event`). */
  adjustmentEventId: string | null;
  /** Set while the row is benched: routing removes every candidate it would give (§4.6). */
  benchedAt: Date | null;
  /** Only samples after this count for the row. */
  evidenceSince: Date | null;
  /** The open tier-trial episode, if any. */
  trial: { tier: ModelTierSize; startedAt: Date } | null;
  /** Per tier of the row, what the daily job last found; null until its first evaluation. */
  standing: Readonly<Partial<Record<ModelTierSize, ModelTierCellStanding>>> | null;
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
      autoLocked: boolean;
      baseTiers: unknown;
      adjustmentEventId: string | null;
      benchedAt: Date | null;
      evidenceSince: Date | null;
      trialTier: string | null;
      trialStartedAt: Date | null;
      standing: unknown;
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

/** A stored tier → effort map as a row's tiers: the sizes whose effort is a string, in size order. */
export function tierMapOf(stored: unknown): Partial<Record<ModelTierSize, string>> {
  const tiers: Partial<Record<ModelTierSize, string>> = {};
  const map = stored && typeof stored === 'object' ? stored as Record<string, unknown> : {};
  for (const size of MODEL_TIER_SIZES) {
    const effort = map[size];
    if (typeof effort === 'string') tiers[size] = effort;
  }
  return tiers;
}

/** A stored cell's bar, when it has both counts. */
function barOf(stored: unknown): { passes: number; samples: number } | null {
  const bar = stored && typeof stored === 'object' ? stored as Record<string, unknown> : {};
  return typeof bar.passes === 'number' && typeof bar.samples === 'number' ? { passes: bar.passes, samples: bar.samples } : null;
}

/** A stored `standing` as routing reads it: per size, a cell with one of the three states; anything else is dropped. */
function standingOf(stored: unknown): ModelTierRow['standing'] {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return null;
  const standing: Partial<Record<ModelTierSize, ModelTierCellStanding>> = {};
  const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  for (const size of MODEL_TIER_SIZES) {
    const cell = (stored as Record<string, unknown>)[size] as Record<string, unknown> | null | undefined;
    if (!cell || typeof cell !== 'object') continue;
    if (cell.state !== 'below' && cell.state !== 'share' && cell.state !== 'worse') continue;
    standing[size] = {
      state: cell.state,
      since: typeof cell.since === 'string' ? cell.since : '',
      queue: typeof cell.queue === 'number' ? cell.queue : null,
      ...(cell.part === 'below' || cell.part === 'share' ? { part: cell.part } : {}),
      passes: count(cell.passes),
      samples: count(cell.samples),
      effectivePasses: count(cell.effectivePasses),
      effectiveSamples: count(cell.effectiveSamples),
      open: count(cell.open),
      ...(barOf(cell.bar) ? { bar: barOf(cell.bar)! } : {}),
      ...(cell.unreached === true ? { unreached: true } : {}),
    };
  }
  return standing;
}

function toRow(row: Awaited<ReturnType<ModelTierDb['modelTier']['findMany']>>[number]): ModelTierRow {
  const trialTier = MODEL_TIER_SIZES.find((size) => size === row.trialTier);
  return {
    id: row.id,
    position: row.position,
    name: row.name,
    ids: row.ids,
    ruleKeys: row.ruleKeys,
    tiers: tierMapOf(row.tiers),
    measuredOn: row.measuredOn ? row.measuredOn.toISOString().slice(0, 10) : null,
    addedBy: row.addedBy as ModelTierAddedBy,
    addedById: row.addedById,
    sourceUrl: row.sourceUrl,
    updatedAt: row.updatedAt,
    autoLocked: row.autoLocked,
    baseTiers: row.baseTiers === null || row.baseTiers === undefined ? null : tierMapOf(row.baseTiers),
    adjustmentEventId: row.adjustmentEventId,
    benchedAt: row.benchedAt,
    evidenceSince: row.evidenceSince,
    trial: trialTier && row.trialStartedAt ? { tier: trialTier, startedAt: row.trialStartedAt } : null,
    standing: standingOf(row.standing),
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
