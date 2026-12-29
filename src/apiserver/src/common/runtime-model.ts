import {
  AgentProvider,
  decodeCursorModel,
  type RunnerModelCatalog,
  type RuntimeDefaultModels,
} from '@orbit/shared';

/** Normalize the heartbeat snapshot before it reaches clients or dispatch. Invalid/stale entries
 * are dropped independently so one malformed runtime cannot hide the other reported defaults. */
export function sanitizeRuntimeDefaultModels(value: unknown): RuntimeDefaultModels {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  const result: RuntimeDefaultModels = {};
  for (const runtime of Object.values(AgentProvider)) {
    const model = source[runtime];
    if (typeof model !== 'string') continue;
    const trimmed = model.trim();
    if (trimmed) result[runtime] = runtime === AgentProvider.DSH ? model : trimmed;
  }
  return result;
}

/** The model a session on `engine` runs on this runner: the one it names, else the runner's default, else the
 *  first its catalogue lists. Undefined when nothing says. */
export function runModelOn(
  engine: `${AgentProvider}`,
  model: string | null | undefined,
  runner: { runtimeDefaultModels?: unknown; modelCatalog?: unknown } | null | undefined,
): string | undefined {
  return model?.trim() || savedRuntimeDefaultModel(runner?.runtimeDefaultModels, engine as AgentProvider)
    || firstRuntimeCatalogModel(runner?.modelCatalog, engine as AgentProvider);
}

export function savedRuntimeDefaultModel(value: unknown, runtime: AgentProvider): string | undefined {
  return sanitizeRuntimeDefaultModels(value)[runtime];
}

/** The runner reports catalogs in preference order. The first usable row is the fallback when the
 * Runtime cannot report its effective default directly. */
export function firstRuntimeCatalogModel(value: unknown, runtime: AgentProvider): string | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const rows = (value as RunnerModelCatalog)[runtime];
  if (!Array.isArray(rows)) return undefined;
  for (const row of rows) {
    if (row && typeof row.value === 'string' && row.value.trim()) {
      return runtime === AgentProvider.DSH ? row.value : row.value.trim();
    }
  }
  return undefined;
}

/** The models a runner currently reports for one runtime, or undefined when it has reported no
 * catalog for it — the list a stored model is judged against before being treated as retired. */
export function runtimeCatalogModels(
  value: unknown,
  runtime: AgentProvider,
): Array<{ value: string }> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const rows = (value as RunnerModelCatalog)[runtime];
  if (!Array.isArray(rows)) return undefined;
  return rows
    .filter((row) => !!row && typeof row.value === 'string' && !!row.value.trim())
    .map((row) => ({ value: runtime === AgentProvider.DSH ? row.value : row.value.trim() }));
}

/** The reasoning levels/variants a runner reports for one runtime model, or undefined when the
 * heartbeat catalog has no exact row for it. The heartbeat catalog is deliberately runner-wide,
 * so "no row" means "possibly project-scoped", not "unsupported". A Cursor CLI variant the catalog
 * does not list as it stands (`claude-opus-5-5[context=1m]`) takes its model's levels: its settings
 * leave the effort alone. */
export function runtimeCatalogReasoningLevels(
  value: unknown,
  runtime: AgentProvider,
  model: string,
): string[] | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const rows = (value as RunnerModelCatalog)[runtime];
  if (!Array.isArray(rows)) return undefined;
  const row = rows.find((entry) => entry && entry.value === model) ??
    (runtime === AgentProvider.CURSOR ? rows.find((entry) => entry && entry.value === decodeCursorModel(model).model) : undefined);
  if (!row) return undefined;
  return Array.isArray(row.reasoningLevels)
    ? row.reasoningLevels.filter((level): level is string => typeof level === 'string')
    : [];
}
