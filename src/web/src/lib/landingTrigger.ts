import type { IntegrationTimelineTrigger } from '@orbit/shared';
import { mainBranchName } from './projectStart';
import { sentenceParts, type SentencePart, type SentenceTranslator } from './landingSentence';
import { englishTranslator } from './locale';

/**
 * What put a landing's attempt on the queue, drawn as the opening message of its turn — the chat's user bubble, who it
 * came from on the muted line over it (owner 2026-11-11, docs/mocks/landings-chat-trigger). The words are these; the
 * facts are the section's `trigger` fields. Nothing is read out of a server sentence.
 */

export interface TriggerMessage {
  /** The muted line over the bubble: who. */
  from: string;
  /** The bubble: what was handed over. */
  parts: SentencePart[];
}

/** The message for one attempt's trigger. `task` is the task's name (or the round's title); `tasks` a merge round's
 *  task count; `main` the line a merge goes into; `attempt` the platform's Nth try, where the timeline says so. */
export function triggerMessage(trigger: IntegrationTimelineTrigger, context: {
  task: string;
  tasks?: number | null;
  main?: string | null;
  attempt?: { attempt: number; limit: number } | null;
}, { t, segments }: SentenceTranslator = englishTranslator): TriggerMessage {
  const say = (...args: Parameters<SentenceTranslator['segments']>) => sentenceParts(segments(...args));
  const branch = mainBranchName(trigger.sourceRef);
  const handed = (): SentencePart[] => trigger.sourceSha
    ? say('projects.landingFromBranchAt', { branch, sha: trigger.sourceSha.slice(0, 7) })
    : say('projects.landingFromBranch', { branch });
  const land = (): SentencePart[] => [...say('projects.landingFromLand', { task: context.task }), ...handed()];
  const main = context.main ?? 'main';
  switch (trigger.cause) {
    case 'DONE':
      return { from: t('projects.landingFromTaskDone'), parts: land() };
    case 'RETRY': {
      if (trigger.by === 'TASK') return { from: t('projects.landingFromTaskSessionFix'), parts: land() };
      const from = t(trigger.by === 'COORDINATOR' ? 'projects.landingFromCoordinatorRerun'
        : trigger.by === 'OWNER' ? 'projects.landingFromYouRerun' : 'projects.landingFromOrbitRerun');
      return { from, parts: trigger.reason ? [{ text: trigger.reason }] : land() };
    }
    case 'BACKFILL':
      return { from: t('projects.landingFromOrbit'), parts: [...land(), { text: t('projects.landingFromStartedIntegrating') }] };
    case 'BEHIND_WORK':
      return { from: t('projects.landingFromOrbit'), parts: [...land(), { text: t('projects.landingFromAnotherBranch') }] };
    case 'CHECK':
      return {
        from: t('projects.landingFromOrbit'),
        parts: trigger.sourceSha
          ? say('projects.landingFromCheckAt', { branch, sha: trigger.sourceSha.slice(0, 7), main })
          : say('projects.landingFromCheck', { branch, main }),
      };
    case 'CONFIRMED': {
      const what = context.tasks != null ? say('projects.landingFromMergeTasks', { count: context.tasks, main })
        : [{ text: t('projects.landingFromMerge', { main }) }];
      const attempt = context.attempt && trigger.by === 'AUTOMATIC'
        ? [{ text: t('projects.landingFromAttempt', { attempt: String(context.attempt.attempt), limit: String(context.attempt.limit) }) }] : [];
      return {
        from: t(trigger.by === 'AUTOMATIC' ? 'projects.landingFromOrbit' : 'projects.landingFromYou'),
        parts: [...what, ...handed(), ...attempt],
      };
    }
    case 'OBSERVE':
      return { from: t('projects.landingFromOrbit'), parts: say('projects.landingFromLookForWork', { branch }) };
  }
}
