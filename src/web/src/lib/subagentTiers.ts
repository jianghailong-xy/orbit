import { queryOptions } from '@tanstack/react-query';
import type { ModelQuality, ProviderModelTier, ProviderTierRow, SubagentSize, SubagentTiersResponse } from '@orbit/shared';
import { api } from '../api';
import { englishTranslator, type Translator } from './locale';

export type { ProviderModelTier, ProviderTierRow };

const enTranslator = englishTranslator;
const resolveT = (t?: Translator['t']): Translator['t'] => (typeof t === 'function' ? t : enTranslator.t);

/** Every provider SubAgents may be routed onto, each with its models' tiers (docs/subagent-design.md §7). */
export const subagentTiersQuery = () =>
  queryOptions({
    queryKey: ['providers', 'subagent-tiers'] as const,
    meta: { entities: ['provider'] },
    queryFn: () => api<SubagentTiersResponse>('/providers/subagent-tiers'),
  });

export const TIER_LEVELS: readonly SubagentSize[] = ['S', 'M', 'L', 'XL'];

/** A model's Tier cell: "Not set" with none, "S–XL by effort" when one model spans every tier, else the tiers. */
export function tierText(levels: readonly SubagentSize[], t?: Translator['t']): string {
  const tr = resolveT(t);
  if (levels.length === 0) return tr('settings.subagentsNotSet');
  if (levels.length === TIER_LEVELS.length) return tr('settings.subagentsAllLevels');
  return levels.join(' · ');
}

/** Whether a model takes its tiers from a model tier table row as a later version (docs/model-tier-table-design.md §6). */
export function inheritsTiers(model: ProviderModelTier): boolean {
  return model.levels.length > 0 && !!model.inheritedFrom;
}

/** A model's Tier cell text: `tierText`, and for a later version that inherits its row's tiers,
 *  "<tiers> · Inherits <row> · Unmeasured". */
export function modelTierText(model: ProviderModelTier, t?: Translator['t']): string {
  const tr = resolveT(t);
  const text = tierText(model.levels, tr);
  return inheritsTiers(model) ? tr('settings.subagentsInheritsUnmeasured', { tiers: text, row: model.inheritedFrom! }) : text;
}

/** The mark of a tier performance set (docs/model-tier-adaptive-design.md §7.6, board model-tier-adaptive part 6):
 *  "L · learned from 32 runs", or "XL removed · learned from 16 runs". None for a model without `learned`. */
export function learnedTexts(model: ProviderModelTier, t?: Translator['t']): string[] {
  const tr = resolveT(t);
  return (model.learned ?? []).map(({ tier, removed, runs }) =>
    tr(removed ? 'settings.subagentsLearnedRemoved' : 'settings.subagentsLearnedAdded', { tier, count: runs }),
  );
}

/** A model's Price / M out cell. */
export function priceText(model: ProviderModelTier, billing: ProviderTierRow['billing'], t?: Translator['t']): string {
  const tr = resolveT(t);
  if (model.outputPricePerMTok != null) return `$${model.outputPricePerMTok.toFixed(2)}`;
  return billing === 'subscription' ? tr('settings.subagentsSubscription') : '—';
}

/**
 * A model's Quality cell (docs/subagent-design.md §7.1, board docs/mocks/model-quality/01-board.png, owner's A1·B1·C1):
 * two lines, SubAgents and Tasks, each its figure or why there is none; one "No runs yet" when the model has
 * neither a SubAgent run nor a done task. `raters` is the SubAgents line's tooltip, null when there is none to show.
 */
export interface QualityLines {
  empty: boolean;
  subagents: { text: string; muted: boolean; raters: string | null };
  tasks: { text: string; muted: boolean };
}

export function qualityLines(quality: ModelQuality, t?: Translator['t']): QualityLines {
  const tr = resolveT(t);
  const { subagent, tasks } = quality;
  const rated = subagent.averageRating !== null;
  const passed = tasks.firstPassRate !== null;
  const raters = subagent.raters.map((rater) => `${rater.label ?? rater.provider} (${rater.count})`).join(' · ');
  return {
    empty: subagent.runCount === 0 && tasks.completedTaskCount === 0,
    subagents: {
      text: rated
        ? tr('settings.subagentsQualitySubagentsLine', {
            rating: subagent.averageRating!.toFixed(1),
            rated: String(subagent.ratedCount),
            runs: String(subagent.runCount),
          })
        : tr('settings.subagentsNotEnoughRatings'),
      muted: !rated,
      raters: rated && raters ? tr('settings.subagentsQualityRatedBy', { raters }) : null,
    },
    tasks: {
      text: passed
        ? tr('settings.subagentsQualityTasksLine', {
            percent: String(Math.round(tasks.firstPassRate! * 100)),
            count: String(tasks.completedTaskCount),
          })
        : tr('settings.subagentsNotEnoughTasks'),
      muted: !passed,
    },
  };
}

/**
 * The Quality cell of Settings → Model routing on one line: the figures there are ("Rated 4.1 (18) · 47% first pass ·
 * 91 tasks"), "Not enough data" with neither, "No runs yet" with no run at all. `detail` is its tooltip: both lines in
 * full, and who rated.
 */
export function qualitySummary(quality: ModelQuality, t?: Translator['t']): { text: string; muted: boolean; detail: string | null } {
  const tr = resolveT(t);
  const lines = qualityLines(quality, tr);
  if (lines.empty) return { text: tr('settings.subagentsNoRunsYet'), muted: true, detail: null };
  const { subagent, tasks } = quality;
  const parts = [
    ...(subagent.averageRating !== null
      ? [tr('settings.subagentsQualityRatedShort', { rating: subagent.averageRating.toFixed(1), count: String(subagent.ratedCount) })]
      : []),
    ...(tasks.firstPassRate !== null
      ? [tr('settings.subagentsQualityTasksLine', { percent: String(Math.round(tasks.firstPassRate * 100)), count: String(tasks.completedTaskCount) })]
      : []),
  ];
  const detail = [
    tr('settings.subagentsQualityDetailSubagents', { text: lines.subagents.text }),
    tr('settings.subagentsQualityDetailTasks', { text: lines.tasks.text }),
    ...(lines.subagents.raters ? [lines.subagents.raters] : []),
  ].join('\n');
  return parts.length > 0 ? { text: parts.join(' · '), muted: false, detail } : { text: tr('settings.subagentsNotEnoughData'), muted: true, detail };
}

/** What the Quality column means, under the table. */
export const QUALITY_FOOT = enTranslator.t('settings.subagentsQualityFoot');

/** The SubAgents Providers row's line: how many of the listed providers SubAgents may use. */
export function providersCountText(providers: readonly { slug: string }[], blocked: readonly string[], t?: Translator['t']): string {
  const tr = resolveT(t);
  const allowed = providers.filter((provider) => !blocked.includes(provider.slug)).length;
  return tr('settings.subagentsProvidersAllowedCount', { allowed: String(allowed), total: String(providers.length) });
}
