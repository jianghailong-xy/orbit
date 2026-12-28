import type { IntegrationTimelineEntry, ProjectPromotionView, Segment, SessionLandingView } from '@orbit/shared';
import { mainBranchName } from './projectStart';
import type { LandingStep } from './landingSteps';
import { englishTranslator, type Translator } from './locale';

/** What a sentence is said with: plain text and the runs of a catalog sentence. */
export type SentenceTranslator = Pick<Translator, 't' | 'segments'>;

/**
 * A landing as a chat turn's reply (owner 2026-11-11, docs/mocks/landings-chat-turns): one plain sentence that says how the
 * landing ended — the task in bold, the line and the commit as code — under the turn's steps. The words are these, the same on
 * every client (OrbitKit `LandingSentenceCopy`, Kotlin `LandingSentenceCopy`); the facts are the landing view's fields: the
 * settled state, the result line's `landedSha`, the attempt's `targetRef`, the count of attempts. Nothing is read out of a
 * server sentence.
 *
 * Each case is one catalog sentence (`projects.landingSaid…`) with its bold run in `<0>` and its code runs in `<1>`; a
 * language orders the runs as it needs.
 */

/** One run of a sentence: plain, the task in bold, or a line or commit as code. */
export interface SentencePart {
  text: string;
  strong?: boolean;
  code?: boolean;
}

/** How a landing stands, for its sentence. */
export type SentenceKind = 'LANDED' | 'ALREADY_LANDED' | 'NOTHING_TO_LAND' | 'MERGED' | 'NOT_LANDED' | 'STOPPED' | 'RUNNING' | 'AWAITING_OWNER';

export interface SentenceFacts {
  kind: SentenceKind;
  /** The task's name, or the round's own title. */
  task: string;
  /** The line it landed on (`project/…`) and the commit; null where the landing's view was not read yet. */
  line?: string | null;
  sha?: string | null;
  /** How many attempts it took; 2 says `on the second try`. */
  tries?: number;
  /** A merge into main: its tasks, its commit, whether Orbit merged it, and main's name. */
  merge?: { tasks: number; sha: string | null; automatic: boolean; main: string } | null;
  /** Why it did not land: the card's own failure sentence. */
  reason?: string | null;
  nothingPushed?: boolean;
}

/** A catalog sentence as runs: `<0>` is bold and `<1>` is code. */
export function sentenceParts(segments: readonly Segment[]): SentencePart[] {
  return segments.map((segment) => segment.type === 'text' ? { text: segment.text }
    : segment.index === 0 ? { text: sentenceRunText(segment.children), strong: true }
      : { text: sentenceRunText(segment.children), code: true });
}

function sentenceRunText(segments: readonly Segment[]): string {
  return segments.map((segment) => segment.type === 'text' ? segment.text : sentenceRunText(segment.children)).join('');
}

/** The sentence, run by run. */
export function landingSentence(facts: SentenceFacts, { t, segments }: SentenceTranslator = englishTranslator): SentencePart[] {
  const { task } = facts;
  const say = (...args: Parameters<SentenceTranslator['segments']>) => sentenceParts(segments(...args));
  const where: SentencePart[] = facts.line && facts.sha ? say('projects.landingSaidOnLineAt', { line: facts.line, sha: facts.sha })
    : facts.line ? say('projects.landingSaidOnLine', { line: facts.line })
      : facts.sha ? say('projects.landingSaidAt', { sha: facts.sha }) : [];
  const end: SentencePart = { text: t('projects.landingSaidEnd') };
  switch (facts.kind) {
    case 'LANDED': {
      const tries = facts.tries ?? 1;
      const after = tries === 2 ? [{ text: t('projects.landingSaidSecondTry') }]
        : tries > 2 ? [{ text: t('projects.landingSaidOnTry', { tries: String(tries) }) }] : [];
      return [...say('projects.landingSaidLanded', { task }), ...where, ...after, end];
    }
    case 'MERGED': {
      const merge = facts.merge;
      if (!merge) return [...say('projects.landingSaidMergedInto', { task }), end];
      return [
        ...say('projects.landingSaidMerged', { count: merge.tasks, main: merge.main }),
        ...(merge.sha ? say('projects.landingSaidAt', { sha: merge.sha }) : []),
        { text: t(merge.automatic ? 'projects.landingSaidAutomatically' : 'projects.landingSaidByYou') }, end,
      ];
    }
    case 'ALREADY_LANDED':
      return say('projects.landingSaidAlreadyLanded', { task });
    case 'NOTHING_TO_LAND':
      return say('projects.landingSaidNothingToLand', { task });
    case 'NOT_LANDED': {
      // The card's failure sentence already says whether anything was pushed; only without one does the sentence say it.
      const reason = (facts.reason ?? '').replace(/[.。]+$/u, '');
      const why = reason ? lowerFirst(reason) : facts.nothingPushed ? t('projects.landingFixNothingPushed') : '';
      return why ? say('projects.landingSaidDidNotLandWhy', { task, why }) : say('projects.landingSaidDidNotLand', { task });
    }
    case 'STOPPED':
      return say('projects.landingSaidStopped', { task });
    case 'AWAITING_OWNER':
      return [...say('projects.landingSaidReadyToLand', { task }), ...where, { text: t('projects.landingSaidAwaitingApproval') }, end];
    case 'RUNNING':
      return [...say('projects.landingSaidLanding', { task }),
        ...(facts.line ? say('projects.landingSaidOnLine', { line: facts.line }) : []), { text: '…' }];
  }
}

/** The plain text of a sentence: what a screen reader and a copy hear. */
export function sentenceText(parts: readonly SentencePart[]): string {
  return parts.map((part) => part.text).join('');
}

function lowerFirst(text: string): string {
  // A sentence's own clause after a colon: `Merge check exited 1` reads `merge check exited 1`.
  return /^[A-Z][a-z]/u.test(text) ? `${text[0].toLowerCase()}${text.slice(1)}` : text;
}

/** The result line of the landing's newest attempt, where it has one. */
function lastResult(landing: SessionLandingView): IntegrationTimelineEntry | null {
  const sections = landing.timeline?.sections ?? [];
  for (let i = sections.length - 1; i >= 0; i -= 1) {
    const entries = sections[i].entries;
    for (let j = entries.length - 1; j >= 0; j -= 1) {
      if (entries[j].kind === 'RESULT' || entries[j].kind === 'RESULT_FALLBACK') return entries[j];
    }
  }
  return null;
}

const CANDIDATE_SECTION_KINDS = new Set<string>([
  'PREPARE_CANDIDATE',
  'LANDING_STEP_SHELL',
  'LAND_CANDIDATE',
]);

/** The kind a settled landing's `settledAs` (or Agent-First candidate state) says. */
export function settledSentenceKind(
  settledAs: string | null | undefined,
  candidateState?: string | null,
): SentenceKind {
  switch (settledAs) {
    case 'LANDED': return 'LANDED';
    case 'MERGED': return 'MERGED';
    case 'ALREADY_LANDED': return 'ALREADY_LANDED';
    case 'NOTHING_TO_LAND': return 'NOTHING_TO_LAND';
    case 'AWAITING_OWNER': return 'AWAITING_OWNER';
    default:
      switch (candidateState) {
        case 'LANDED': return 'LANDED';
        case 'AWAITING_OWNER': return 'AWAITING_OWNER';
        case 'PREPARING':
        case 'PLANNING':
        case 'VERIFYING':
        case 'JUDGING':
        case 'QUEUED_TO_LAND':
        case 'LANDING':
        case 'PULL_REQUEST':
          return 'RUNNING';
        case 'FAILED':
        case 'CONFLICT':
          return 'NOT_LANDED';
        default:
          return 'STOPPED';
      }
  }
}

/** The facts a landing's sentence takes from its own view (when read) and its round's merged record. */
export function sentenceFacts(input: {
  kind: SentenceKind;
  task: string;
  landing: SessionLandingView | null;
  promotion?: ProjectPromotionView | null;
  reason?: string | null;
  nothingPushed?: boolean;
}): SentenceFacts {
  const landing = input.landing;
  const result = landing ? lastResult(landing) : null;
  const sha = typeof result?.data?.landedSha === 'string' ? result.data.landedSha
    : typeof result?.data?.targetShaBefore === 'string' ? result.data.targetShaBefore
      : landing?.candidate?.landedSha ?? null;
  const targetRef = landing?.currentAttempt?.targetRef ?? landing?.candidate?.upstreamRef ?? null;
  const promotion = input.promotion ?? null;
  const sections = landing?.timeline?.sections ?? [];
  const isCandidate = landing?.subject === 'CANDIDATE'
    || sections.some((section) => CANDIDATE_SECTION_KINDS.has(section.kind));
  const tries = isCandidate
    ? Math.max(1, sections.filter((section) => section.kind === 'LAND_CANDIDATE').length)
    : (sections.length || 1);
  return {
    kind: input.kind,
    task: input.task,
    line: targetRef ? mainBranchName(targetRef) : null,
    sha: sha ? sha.slice(0, 7) : null,
    tries,
    merge: promotion ? {
      tasks: promotion.taskIds.length,
      sha: promotion.merged ? promotion.merged.sha.slice(0, 7) : null,
      automatic: promotion.merged?.automatic === true,
      main: mainBranchName(promotion.upstreamRef),
    } : null,
    reason: input.reason ?? null,
    nothingPushed: input.nothingPushed ?? false,
  };
}

/** The steps line of one attempt, as the chat's `ran 8 shell commands`: `5 steps`; `Generation 2 · 5 steps` when a task's
 *  landing took several; a merge round's own section title (`Merge check · 1 · 2 steps`), since its sections are its check and
 *  its merge. The failed count rides beside it, in red, as the chat's `· 1 failed`. */
export function stepsLabel(steps: readonly LandingStep[], section: { generation: number; title: string; kind: string },
  several: boolean, t: Translator['t'] = englishTranslator.t): string {
  const count = t('projects.landingSaidSteps', { count: steps.length });
  if (!several) return count;
  return section.kind === 'LAND_TASK' ? t('projects.landingSaidGeneration', { number: String(section.generation), steps: count }) : `${section.title} · ${count}`;
}
