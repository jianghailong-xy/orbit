import type { JSX } from 'react';
import { t as englishT, type createTranslator, type CriteriaChangesSinceConfirmed } from '@orbit/shared';
import { criteriaChangeKind, criteriaChangeWas } from '../lib/projectStart';
import { useLocale } from '../lib/locale';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** One row of "What changed": its mark, which criterion and what happened, and the words. */
export interface CriteriaChangeRow {
  key: string;
  mark: string;
  tone: 'is-new' | 'is-stricter' | 'is-revised';
  kind: string;
  text: string;
  was: string | null;
}

/** The rows a set of changes draws, new first, then stricter, then changed, each by ordinal. Removed
 *  criteria have no words left to show and are counted elsewhere. */
export function criteriaChangeRows(
  changes: CriteriaChangesSinceConfirmed,
  t: TranslateFn = englishT,
): CriteriaChangeRow[] {
  const byOrdinal = <T extends { ordinal: number }>(list: T[]): T[] =>
    [...list].sort((a, b) => a.ordinal - b.ordinal);
  return [
    ...byOrdinal(changes.added).map((change): CriteriaChangeRow => ({
      key: `new:${change.key}`,
      mark: '+',
      tone: 'is-new',
      kind: criteriaChangeKind(change.ordinal, t('projects.criteriaChangeNew')),
      text: change.text,
      was: null,
    })),
    ...byOrdinal(changes.stricter).map((change): CriteriaChangeRow => ({
      key: `stricter:${change.key}`,
      mark: '↑',
      tone: 'is-stricter',
      kind: criteriaChangeKind(change.ordinal, t('projects.criteriaChangeStricter')),
      text: change.verificationMethod,
      was: criteriaChangeWas(change.confirmedVerificationMethod, t),
    })),
    ...byOrdinal(changes.revised).map((change): CriteriaChangeRow => ({
      key: `revised:${change.key}`,
      mark: '~',
      tone: 'is-revised',
      kind: criteriaChangeKind(change.ordinal, t('projects.criteriaChangeRevised')),
      text: change.text,
      was: null,
    })),
  ];
}

/**
 * "What changed", as the "Confirm the new criteria?" card asks it and as the receipt of that
 * confirmation records it — one component, so the question and its record read the same.
 */
export function CriteriaChangeList({ rows }: { rows: CriteriaChangeRow[] }): JSX.Element | null {
  const { t } = useLocale();
  if (rows.length === 0) return null;
  return (
    <ul className="criteria-change-list" aria-label={t('projects.criteriaChangeWhatChanged')}>
      {rows.map((row) => (
        <li key={row.key} className={row.tone}>
          <span className="criteria-change-mark" aria-hidden="true">{row.mark}</span>
          <span className="criteria-change-kind">{row.kind}</span>
          <span className="criteria-change-text">
            {row.text}
            {row.was ? <span className="criteria-change-was">{row.was}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}
