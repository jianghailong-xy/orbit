/**
 * The model tier table as migrations 2143, 2181, 2191 and 2193 seed it (docs/model-tier-table-design.md §4): the 19 starting
 * rows, in order, as ModelTierTable reads them, for routing specs that hold no database. model-tier-table.pg.spec.ts
 * checks the migrations write these same rows.
 */
import { modelRuleKey } from '../runner-api/model-identity';
import type { ModelTierRow, ModelTierSize } from '../tasks/model-tier-table';

type Tiers = Partial<Record<ModelTierSize, string>>;

const LH: Tiers = { L: 'high', XL: 'max' };
const LM: Tiers = { S: 'low', M: 'medium' };
const MEASURED = '2026-11-21';

const SECTION_4: Array<[string, Tiers, string[], string | null]> = [
  ['Claude Sonnet 5.5', LM, ['claude-sonnet-5-5'], null],
  ['Claude Fable 5.2', LH, ['claude-fable-5-2'], MEASURED],
  ['Claude Opus 5.5', LH, ['claude-opus-5-5'], null],
  ['Gemini 3.8 Flash', LM, ['gemini-3.8-flash'], null],
  ['Gemini 4 Neon', LH, ['gemini-4-neon'], null],
  ['Claude Haiku 5.5', { S: 'low' }, ['claude-haiku-5-5'], null],
  ['Kimi K3.1 Pro', LH, ['kimi-k3.1-pro', 'kimi-code/k3.1-pro'], null],
  ['Kimi K3', { S: 'low', M: 'high', L: 'high', XL: 'max' }, ['kimi-k3', 'kimi-code/k3'], null],
  ['Gemini Pro Orchestrator Neon', LH, ['gemini-pro-orchestrator-neon'], MEASURED],
  ['DeepSeek V4.1 Flash', LM, ['deepseek-v41-flash-1017', 'deepseek-v4-1-flash-free', 'deepseek-flash'], MEASURED],
  ['Grok 4.7', LM, ['grok-4.7'], MEASURED],
  ['GPT-6.2 Sol', LM, ['gpt-6.2-sol'], null],
  ['GPT-6.1 Terra', LM, ['gpt-6.1-terra'], null],
  ['GPT-6 Luna', LM, ['gpt-6-luna'], null],
  ['Gemini 4 Carbon', LH, ['gemini-4-carbon'], null],
  ['Gemini 4 Hydrogen', LM, ['gemini-4-hydrogen'], null],
  ['Gemini Pro Orchestrator', LH, ['gemini-pro-orchestrator'], null],
  ['Gemini Pro Orchestrator Argon', LH, ['gemini-pro-orchestrator-argon'], null],
  ['GPT-6.2 Astra', LH, ['gpt-6.2-astra'], null],
];

/** One row as the table holds it; `position` is its place in the table's one order. */
export function modelTierRow(position: number, name: string, tiers: Tiers, ids: string[], measuredOn: string | null = null): ModelTierRow {
  return {
    id: `00000000-0000-7000-8000-${String(position).padStart(12, '0')}`,
    position,
    name,
    ids,
    ruleKeys: ids.map(modelRuleKey),
    tiers,
    measuredOn,
    addedBy: 'initial',
    addedById: null,
    sourceUrl: null,
    updatedAt: new Date('2026-12-02T00:00:00Z'),
    autoLocked: false,
    baseTiers: null,
    adjustmentEventId: null,
    benchedAt: null,
    evidenceSince: null,
    trial: null,
    standing: null,
  };
}

export const STARTING_MODEL_TIERS: readonly ModelTierRow[] = SECTION_4.map(([name, tiers, ids, measured], index) =>
  modelTierRow(index + 1, name, tiers, ids, measured));

/** A table with GPT-5.6 Sol, Terra and Luna rows and no row for their successors or for Gemini 4 Carbon, Hydrogen or the
 *  orchestrators (the starting table before 2191): the specs' own fixture for what a later version inherits
 *  (matchCatalogue), whatever the migrations seed now. */
export const GPT_5_6_MODEL_TIERS: readonly ModelTierRow[] = [
  ...STARTING_MODEL_TIERS.slice(0, 11),
  modelTierRow(12, 'GPT-5.6 Sol', LM, ['gpt-5.6-sol'], MEASURED),
  modelTierRow(13, 'GPT-5.6 Terra', LM, ['gpt-5.6-terra'], MEASURED),
  modelTierRow(14, 'GPT-5.6 Luna', LM, ['gpt-5.6-luna'], MEASURED),
];

/** The starting table with `id` as a row an admin added at its end, serving every size, in place of any starting row of
 *  that id: for specs about what routing does with a model at several tiers, which no starting GPT row serves. */
export const startingTiersAndEverySize = (id: string): readonly ModelTierRow[] => [
  ...STARTING_MODEL_TIERS.filter((row) => !row.ruleKeys.includes(modelRuleKey(id))),
  modelTierRow(STARTING_MODEL_TIERS.length + 1, id, { S: 'low', M: 'medium', L: 'high', XL: 'xhigh' }, [id]),
];
