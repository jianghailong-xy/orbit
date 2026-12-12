import { BadRequestException } from '@nestjs/common';
import {
  AgentProvider,
  GROK_PERMISSION_MODES,
  PermissionMode,
  ROOT_FALLBACK_PERMISSION_MODE,
  autoAvailable,
  permissionModeAvailableOnRunner,
} from '@orbit/shared';
import type { RunnerModelCatalog } from '@orbit/shared';
import { assertCursorPermissionMode, assertDshPermissionMode, assertPiPermissionMode } from './permission-semantics';
import { runtimeCatalogReasoningLevels } from './runtime-model';

// Closed CLI enums. An account default last picked in an OpenCode session (whose variants are
// model-defined and open-ended) must degrade to runtime Default rather than make these fail.
// Claude's `ultra` is Claude Code's ultracode (xhigh plus standing workflow orchestration); the
// runner spells it the way the CLI does.
const CLAUDE_EFFORTS = new Set(['', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const CODEX_EFFORTS = new Set([
  '',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
]);
// agy's `--effort` is a closed set of three (docs/antigravity-runtime-contract.md §9.2). A level
// carried in from another runtime — an account default last picked on Claude or Codex — lands on
// the nearer end of that range rather than reaching agy as a name it does not have; anything this
// table does not know is Default.
const ANTIGRAVITY_EFFORTS = new Set(['', 'low', 'medium', 'high']);
const ANTIGRAVITY_EFFORT_ALIASES: Readonly<Record<string, string>> = {
  none: 'low',
  minimal: 'low',
  xhigh: 'high',
  max: 'high',
  ultra: 'high',
};

/**
 * Turn a persisted provider identity into a built-in runner runtime.
 *
 * Configured-provider slugs are resolved before dispatch; callers using this helper are handling
 * built-in session state, so an unknown/stale identity keeps the historical Claude fallback.
 */
export function normalizeRuntimeProvider(
  value?: string | null,
  providerBuiltin = true,
): AgentProvider {
  if (value === AgentProvider.CODEX) return AgentProvider.CODEX;
  if (value === AgentProvider.OPENCODE) return AgentProvider.OPENCODE;
  // Like `opencode`, needs no providerBuiltin discriminator: migration 0367 moved any configured
  // provider or pool that held the slug aside before the keyword became a runtime, as 0426 did `cursor`.
  if (value === AgentProvider.ANTIGRAVITY) return AgentProvider.ANTIGRAVITY;
  if (value === AgentProvider.GROK) return AgentProvider.GROK;
  if (value === AgentProvider.CURSOR) return AgentProvider.CURSOR;
  if (value === AgentProvider.PI) return AgentProvider.PI;
  if (value === AgentProvider.KIMI && providerBuiltin) return AgentProvider.KIMI;
  if (value === AgentProvider.DSH && providerBuiltin) return AgentProvider.DSH;
  return AgentProvider.CLAUDE;
}

/** Runtimes that learn their durable conversation id only after process initialization. agy mints
 *  its conversation id itself and reports it in the `init` event of each process it starts; Cursor
 *  CLI's comes back from ACP `session/new`. */
export function initializesRuntimeDynamically(provider?: string | null): boolean {
  return (
    provider === AgentProvider.CODEX ||
    provider === AgentProvider.KIMI ||
    provider === AgentProvider.DSH ||
    provider === AgentProvider.OPENCODE ||
    provider === AgentProvider.ANTIGRAVITY ||
    provider === AgentProvider.CURSOR ||
    provider === AgentProvider.GROK ||
    provider === AgentProvider.PI
  );
}

/** Prevent a runner from receiving a model/permission combination its built-in CLI rejects.
 *
 * This is the ONE place the constraint is enforced. The pickers only describe it (via
 * derivePermissionSemantics, off the same table), because a client-side gate is not a boundary:
 * an account default, an MCP-created session and an older client all reach dispatch without
 * passing through one. Same division as modelForProvider.
 *
 * `customProvider` is true when the model came from an enabled configured ModelProvider row; its
 * model space is vendor-defined, so neither the assigned runner's Claude catalogue nor the static
 * fallback list can police it and the CLI decides for itself (it accepts Auto for any model it
 * doesn't recognize as unsupported).
 *
 * `runsAsRoot` is the assigned runner's report about itself. It gates Bypass, which Claude Code
 * refuses under root by exiting during startup — so unlike the Auto case this is not a mode that
 * merely goes unenforced, it is a session that never runs at all. Substituting here rather than
 * rejecting is what keeps an *account-level* Bypass default from failing every session on a root
 * runner; a caller that named Bypass explicitly is told instead (assertPermissionModeRunnable).
 *
 * `modelCatalog` is that same runner's, and is what decides Auto: its row for this model lists the
 * modes the CLI installed there accepts. Pass it wherever the assigned runner is known — without
 * it this falls back to a list in the repo, which is how Auto came to be withheld from a model
 * whose CLI would have honored it.
 *
 * A claim and a reclaim do not come here (queue/claim-permission-mode.ts): they hand Auto as asked,
 * and the mode the engine settles on is read from the engine, which the runner corrects at once
 * when it is lower. */
export function normalizeBuiltinPermissionMode(
  provider: AgentProvider,
  model: string,
  permissionMode: PermissionMode,
  customProvider = false,
  runsAsRoot?: boolean | null,
  modelCatalog?: unknown,
): PermissionMode {
  // dsh enforces its own file sandbox, measured per mode; root and per-model Auto are Claude's.
  if (provider === AgentProvider.DSH) return assertDshPermissionMode(permissionMode);
  // Cursor CLI keeps the modes measured on it (docs/cursor-runtime-contract.md §5.4); `--force` runs as root.
  if (provider === AgentProvider.GROK) {
    if (!GROK_PERMISSION_MODES.includes(permissionMode)) {
      throw new BadRequestException(`Grok Build does not support permission mode "${permissionMode}"`);
    }
    return permissionMode;
  }
  if (provider === AgentProvider.CURSOR) return assertCursorPermissionMode(permissionMode);
  if (provider === AgentProvider.PI) return assertPiPermissionMode(permissionMode);
  const runnable = permissionModeAvailableOnRunner(permissionMode, runsAsRoot)
    ? permissionMode
    : ROOT_FALLBACK_PERMISSION_MODE;
  if (runnable !== PermissionMode.AUTO) return runnable;
  return autoAvailable(provider, model, customProvider, modelCatalog as RunnerModelCatalog | null)
    ? runnable
    : PermissionMode.DEFAULT;
}

/**
 * Keep persisted effort values valid when a session changes runtime or is resumed from an older
 * client. Kimi's vocabulary tops out at `max` and has no `minimal`/`medium`; Antigravity's is
 * low/medium/high, so the levels either side of it land on its ends. Which levels a Codex, Kimi or
 * Antigravity model actually accepts is per-model (K2.7 Coding accepts none at all, Gemini 3.1 Pro
 * has no medium), so this maps the vocabulary and `normalizeEffortForRuntimeModel` applies the
 * model's own list. OpenCode variants are model/provider-defined and stay open-ended, so only the
 * closed CLI enums are clamped.
 */
export function normalizeEffortForProvider(
  provider: AgentProvider,
  effort?: string | null,
): string | undefined {
  if (effort == null) return undefined;
  // ACP configuration values are opaque; the live catalog below validates dsh's and Cursor CLI's selection.
  if (
    provider === AgentProvider.OPENCODE ||
    provider === AgentProvider.DSH ||
    provider === AgentProvider.CURSOR ||
    provider === AgentProvider.GROK ||
    provider === AgentProvider.PI
  ) {
    return effort;
  }
  if (provider === AgentProvider.KIMI) {
    if (effort === 'minimal') return 'low';
    if (effort === 'medium') return 'high';
    if (effort === 'xhigh') return 'max';
    return effort;
  }
  if (provider === AgentProvider.CODEX) {
    return CODEX_EFFORTS.has(effort) ? effort : '';
  }
  if (provider === AgentProvider.ANTIGRAVITY) {
    const normalized = ANTIGRAVITY_EFFORT_ALIASES[effort] ?? effort;
    return ANTIGRAVITY_EFFORTS.has(normalized) ? normalized : '';
  }
  return CLAUDE_EFFORTS.has(effort) ? effort : '';
}

/** Runtimes whose reasoning levels are per-model, so only the assigned runner's catalog can say
 *  whether one is valid. OpenCode's variants are model/provider-defined; Kimi's are declared by
 *  each model's `supportEfforts` and rejected with invalid_params when they are not; Antigravity's
 *  are the levels `agy models` lists for each base model, which the runner folds into that row's
 *  `reasoningLevels` (contract §9.1–9.2). */
const MODEL_DEFINED_EFFORT_RUNTIMES: AgentProvider[] = [
  AgentProvider.CODEX,
  AgentProvider.OPENCODE,
  AgentProvider.KIMI,
  AgentProvider.ANTIGRAVITY,
  AgentProvider.DSH,
  AgentProvider.CURSOR,
  AgentProvider.GROK,
  AgentProvider.PI,
];

/** Claude Code's effort levels, lowest first: the scale a declared list is read against, and the
 *  only names a configured model may declare (ProvidersService). */
export const CLAUDE_EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];

/**
 * An effort moved onto the levels a configured model declares it accepts (declaredReasoningLevels in
 * providers/custom-provider.ts).
 *
 * Always a level, never "the default": the default is Claude Code's own pick — `high` for a model it
 * does not recognise — made without reading any declaration, so a model whose list leaves `high` out
 * would be sent it anyway. No effort is therefore read as the `high` the CLI would have sent, and a
 * level the model lacks moves to the nearest one it has; of two equally near, the higher, so a session
 * is not handed less reasoning than it asked for while more is on offer at the same distance. `ultra`
 * is Claude Code's ultracode, which runs at xhigh: it stays itself where xhigh is accepted and moves as
 * xhigh would where it is not. An empty list is a model that takes no effort, and yields none — the CLI
 * is told to send none at all (injectedEnv).
 */
export function effortWithinDeclaredLevels(effort: string | undefined, levels: string[]): string {
  const accepted = CLAUDE_EFFORT_ORDER.filter((level) => levels.includes(level));
  if (accepted.length === 0) return '';
  const asked = !effort ? 'high' : effort === 'ultra' ? 'xhigh' : effort;
  if (accepted.includes(asked)) return effort === 'ultra' ? effort : asked;
  const rank = CLAUDE_EFFORT_ORDER.indexOf(asked);
  const distance = (level: string) => Math.abs(CLAUDE_EFFORT_ORDER.indexOf(level) - rank);
  // `accepted` runs lowest first, so `<=` leaves the higher of two equally near levels standing.
  return accepted.reduce((nearest, level) => (distance(level) <= distance(nearest) ? level : nearest));
}

/**
 * The dispatch-time variant check, applied once the assigned runner's model catalog is known.
 *
 * These runtimes' levels are model-defined, so `normalizeEffortForProvider` alone cannot police
 * them: an account-level default picked in a Claude session (`max`) would otherwise reach OpenCode
 * as `--variant=max` and fail the turn, or reach Kimi's K2.7 Coding, which declares no levels at
 * all, or hand agy a `--effort medium` for Gemini 3.1 Pro, whose levels are only low and high.
 * Mirrors the web picker's rule — an exact catalog row is authoritative even when it lists no
 * variants, while a model the runner-wide catalog does not report may be project-scoped (or come
 * from a runner too old to probe its CLI) and keeps its value.
 *
 * `declaredLevels` is what a configured provider's row says its model accepts (resolveProviderExec's
 * `reasoningLevels`). No runner catalogue describes such a model, so when the row speaks it is the
 * whole answer (effortWithinDeclaredLevels).
 */
export function normalizeEffortForRuntimeModel(
  provider: AgentProvider,
  effort: string | null | undefined,
  model: string,
  modelCatalog: unknown,
  declaredLevels?: string[],
): string | undefined {
  const normalized = normalizeEffortForProvider(provider, effort);
  if (declaredLevels) return effortWithinDeclaredLevels(normalized, declaredLevels);
  if (!MODEL_DEFINED_EFFORT_RUNTIMES.includes(provider) || !normalized) return normalized;
  const levels = runtimeCatalogReasoningLevels(modelCatalog, provider, model);
  if (levels === undefined) return normalized;
  return levels.includes(normalized) ? normalized : '';
}
