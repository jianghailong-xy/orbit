import { CLAUDE_REGION_UNSUPPORTED, CLAUDE_REGIONS_SOURCE_URL, claudeRegionRefusedError } from '@orbit/shared';
import { englishTranslator, type Translator } from './locale';

const resolveT = (t?: Translator['t']): Translator['t'] => (typeof t === 'function' ? t : englishTranslator.t);

/**
 * The words of the Claude region check on the web (docs/claude-region-check-contract.md, "Copy of
 * record"; board 02 and board 04 of docs/mocks/claude-region-check). `{machine}` is the runner's name
 * and `{region}` is `runner.region.name`, never a place read out of a sentence.
 *
 * Kept apart from runnerCopy.ts, which OrbitKit's and Android's copy tests read line by line.
 */

/** Anthropic's own page, linked wherever a sentence says Anthropic doesn't offer Claude somewhere. */
export const CLAUDE_REGION_SUPPORTED_REGIONS = englishTranslator.t('settings.claudeRegionSupportedRegions');
export const CLAUDE_REGION_SUPPORTED_REGIONS_URL = CLAUDE_REGIONS_SOURCE_URL;

/** The session card's why. */
export const claudeRegionCantUseAnthropicOn = (machine: string, t?: Translator['t']): string =>
  resolveT(t)('settings.claudeRegionCantUseOn', { machine });

/** The session card's body: the refusal sentence behind its code (contract §9), from the one shared
 *  writer in English and translated via the catalog when a translator is supplied. */
export const claudeRegionConnectionIsIn = (machine: string, region: string, t?: Translator['t']): string =>
  typeof t === 'function'
    ? t('settings.claudeRegionConnectionIsIn', { machine, region })
    : claudeRegionRefusedError(machine, region).slice(`${CLAUDE_REGION_UNSUPPORTED}: `.length);

/** The session card's subject line: the code and the place's ISO code. */
export const claudeRegionSubject = (code: string | null): string =>
  code ? `${CLAUDE_REGION_UNSUPPORTED} · ${code}` : CLAUDE_REGION_UNSUPPORTED;

/** When the region was last checked, and where Claude's connection came out: the session card's
 *  machine words, and the second line under the machine page's note. */
export const claudeRegionChecked = (when: string, region: string, viaProxy: boolean, t?: Translator['t']): string =>
  resolveT(t)(viaProxy ? 'settings.claudeRegionCheckedProxy' : 'settings.claudeRegionCheckedNoProxy', { when, region });

/** The session card's three ways out. */
export const CLAUDE_REGION_USE_ANOTHER_PROVIDER = englishTranslator.t('settings.claudeRegionUseAnotherProvider');
export const CLAUDE_REGION_MOVE_TO_ANOTHER_MACHINE = englishTranslator.t('settings.claudeRegionMoveToAnotherMachine');
export const CLAUDE_REGION_CHECK_AGAIN = englishTranslator.t('settings.claudeRegionCheckAgain');

/** A held session's status words, in the session list and the header; and the new session hero's
 *  reason when the draft moved off an Anthropic credential (board new-session-usable-default ②). */
export const anthropicUnavailableOn = (machine: string, t?: Translator['t']): string =>
  resolveT(t)('settings.claudeRegionAnthropicUnavailableOn', { machine });

/** The machine page: the attention line, the Claude Code row's badge and the note under the row. */
export const CLAUDE_REGION_ATTENTION = englishTranslator.t('settings.claudeRegionAttention');
export const CLAUDE_REGION_NOT_SUPPORTED = englishTranslator.t('settings.claudeRegionNotSupported');
export const claudeRegionMachineNote = (region: string, t?: Translator['t']): string =>
  resolveT(t)('settings.claudeRegionMachineNote', { region });
/** The attention item's detail, as a machine page's Needs Attention card says it (board 03). */
export const claudeRegionAttentionDetail = (region: string, t?: Translator['t']): string =>
  resolveT(t)('settings.claudeRegionAttentionDetail', { region });
/** How many Claude accounts the machine keeps, on a row none of them can run on. */
export const claudeRegionAccounts = (count: number, t?: Translator['t']): string =>
  resolveT(t)('settings.claudeRegionAccountsCount', { count });

/** The new session hero's link where nothing on the page fixes the reason: it explains instead. */
export const CLAUDE_REGION_DETAILS = englishTranslator.t('settings.claudeRegionDetails');

/** Check again could not be asked for (the runner went offline, or is too old to check). */
export const CLAUDE_REGION_CHECK_FAILED = englishTranslator.t('settings.claudeRegionCheckFailed');
