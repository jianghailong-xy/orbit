import type { ReactNode } from 'react';
import { t as englishT, type BranchCommit, type createTranslator } from '@orbit/shared';
import type { SessionChangedFile } from '../api';
import { cardAgo } from '../lib/cardAgo';
import { useLocale } from '../lib/locale';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * The worktree bar counted in commits (docs/mocks/session-commits-first): what the session did is
 * a list of commits, one intent each in the words of whoever made it, and the files sit under a
 * commit. These are the pieces SessionOutputs draws them with: the collapsed row's summary, the
 * expanded list above the composer, the drawer's commit rail and the head over a commit's diff.
 */

/** The runner lists at most this many (branch_commits.go branchCommitsMax). */
const COMMITS_MAX = 100;

export function commitCountLabel(n: number, t: TranslateFn = englishT): string {
  if (n >= COMMITS_MAX) return t('projects.branchCommitsAtLeast', { count: String(COMMITS_MAX) });
  return t('projects.branchCommits', { count: n });
}

/** What a runner-made commit is labelled, so it never reads as the agent's stated intent. Null for
 *  the agent's own commit. */
export function savedByLabel(savedBy?: string | null, t: TranslateFn = englishT): { label: string; title: string } | null {
  switch (savedBy) {
    case undefined:
    case null:
    case '':
      return null;
    case 'commit-button':
      return { label: t('projects.branchSavedWithCommit'), title: t('projects.branchSavedWithCommitTip') };
    case 'checkpoint':
      return { label: t('projects.branchAutoSaved'), title: t('projects.branchAutoSavedCheckpointTip') };
    default:
      return { label: t('projects.branchAutoSaved'), title: t('projects.branchAutoSavedTip') };
  }
}

export function commitStat(commit: BranchCommit): { add: number; del: number } {
  let add = 0;
  let del = 0;
  for (const f of commit.files) {
    add += Math.max(0, f.additions);
    del += Math.max(0, f.deletions);
  }
  return { add, del };
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/** A commit's files as the drawer's file list takes them. */
export function commitChangedFiles(commit: BranchCommit): SessionChangedFile[] {
  return commit.files.map((f) => ({ ...f, status: '' }));
}

/** The collapsed row's lead: the count, "+ uncommitted" while there is work no commit holds, and
 *  the newest subject (alone when it is the only commit). No commit yet reads as uncommitted files. */
export function CommitSummary({
  commits,
  dirty,
  fileCount,
}: {
  commits: BranchCommit[];
  dirty: boolean;
  fileCount: number;
}) {
  const { t } = useLocale();
  if (commits.length === 0) {
    return (
      <span className="wt-commits-lead">
        <span className="wt-commits-count">{t('projects.branchUncommitted')}</span>
        <span className="wt-dim">
          · {t('projects.checkoutFiles', { count: fileCount })}
        </span>
      </span>
    );
  }
  const latest = commits[0];
  return (
    <span className="wt-commits-lead">
      {commits.length > 1 && <span className="wt-commits-count">{commitCountLabel(commits.length, t)}</span>}
      {dirty && <span className="wt-commit-tag wt-commit-tag-pending">{t('projects.branchPlusUncommitted')}</span>}
      <Tooltip content={latest.subject} truncatedOnly>
        <span className="wt-commits-subject">
          {commits.length > 1 && <span className="wt-dim">{t('projects.branchLatest')}</span>}
          {latest.subject}
        </span>
      </Tooltip>
    </span>
  );
}

function CommitRow({
  commit,
  now,
  active,
  onOpen,
}: {
  commit: BranchCommit;
  now: number;
  active?: boolean;
  onOpen: () => void;
}) {
  const { t } = useLocale();
  const { add, del } = commitStat(commit);
  const saved = savedByLabel(commit.savedBy, t);
  const n = commit.files.length;
  return (
    <Tooltip content={commit.body ? `${commit.subject}\n\n${commit.body}` : commit.subject}>
      <button
        type="button"
        className={`wt-commit-row${active ? ' active' : ''}`}
        data-row-focus=""
        onClick={(e) => {
          e.stopPropagation();
          onOpen();
        }}
      >
        <span className={`wt-commit-dot${saved ? ' wt-commit-dot-auto' : ''}`} aria-hidden="true" />
        <span className="wt-commit-text">
          <span className="wt-commit-subject">{commit.subject || t('projects.branchNoMessage')}</span>
          <span className="wt-commit-meta">
            <code className="wt-commit-sha">{shortSha(commit.sha)}</code>
            <span>
              · {cardAgo(commit.committedAt, now, t)} ·{' '}
              {t(commit.filesTruncated ? 'projects.branchFilesAtLeast' : 'projects.checkoutFiles', { count: n })}
            </span>
            {saved && (
              <Tooltip content={saved.title} delay={TEXT_TOOLTIP_DELAY_MS}>
                <span className="wt-commit-tag">
                  {saved.label}
                </span>
              </Tooltip>
            )}
          </span>
        </span>
        <span className="wt-commit-stat">
          <span className="wt-add">+{add}</span>
          <span className="wt-del">−{del}</span>
        </span>
      </button>
    </Tooltip>
  );
}

/** What the pending row says when the list is not the worktree bar's (the Main checkout bar names its own files). */
export interface PendingRowText {
  meta: string;
  add?: number;
  del?: number;
}

function PendingRow({ active, onOpen, text }: { active?: boolean; onOpen: () => void; text?: PendingRowText }) {
  const { t } = useLocale();
  return (
    <Tooltip content={t('projects.branchPendingTip')}>
      <button
        type="button"
        className={`wt-commit-row${active ? ' active' : ''}`}
        data-row-focus=""
        onClick={(e) => {
          e.stopPropagation();
          onOpen();
        }}
      >
        <span className="wt-commit-dot wt-commit-dot-pending" aria-hidden="true" />
        <span className="wt-commit-text">
          <span className="wt-commit-subject">{t('projects.branchPendingTitle')}</span>
          <span className="wt-commit-meta">{text ? text.meta : t('projects.branchPendingMeta')}</span>
        </span>
        {text && (text.add || text.del) ? (
          <span className="wt-commit-stat">
            <span className="wt-add">+{text.add ?? 0}</span>
            <span className="wt-del">−{text.del ?? 0}</span>
          </span>
        ) : null}
      </button>
    </Tooltip>
  );
}

/** The expanded bar: uncommitted work first, then the commits newest first, then the whole-branch view. */
export function CommitList({
  commits,
  dirty,
  fileCount,
  baseLabel,
  onOpenCommit,
  onOpenAll,
  pending,
  foot,
}: {
  commits: BranchCommit[];
  dirty: boolean;
  fileCount: number;
  /** Replaces the pending row's words, and with `foot` the whole-branch footer (the Main checkout bar). */
  pending?: PendingRowText;
  foot?: ReactNode;
  /** "develop @ e9f1c07": what All changes is measured against. */
  baseLabel?: string | null;
  onOpenCommit: (sha: string) => void;
  onOpenAll: () => void;
}) {
  const { t } = useLocale();
  const now = Date.now();
  return (
    <div className="wt-commits-panel" onClick={(e) => e.stopPropagation()}>
      {(dirty || (commits.length === 0 && !foot)) && <PendingRow onOpen={onOpenAll} text={pending} />}
      {commits.map((c) => (
        <CommitRow key={c.sha} commit={c} now={now} onOpen={() => onOpenCommit(c.sha)} />
      ))}
      {foot ?? (
        <div className="wt-commits-foot">
          <button type="button" className="wt-commits-all" onClick={onOpenAll}>
            {t('projects.branchAllChanges')}
          </button>
          <span className="wt-dim">
            · {t('projects.checkoutFiles', { count: fileCount })}
          </span>
          <span className="wt-spacer" />
          {baseLabel && <span className="wt-dim">{t('projects.branchBasedOn', { base: baseLabel })}</span>}
        </div>
      )}
    </div>
  );
}

/** The drawer rail's heading when only commits are listed (the Main checkout's commits not pushed). */
export function CommitRailTitle({ children }: { children: ReactNode }) {
  return <div className="wt-rail-title">{children}</div>;
}

/** The drawer rail's switch between one commit at a time and the whole branch. */
export function CommitRailTabs({
  commitCount,
  fileCount,
  showingCommits,
  onCommits,
  onAll,
}: {
  commitCount: number;
  fileCount: number;
  showingCommits: boolean;
  onCommits: () => void;
  onAll: () => void;
}) {
  const { t } = useLocale();
  return (
    <div className="wt-rail-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={showingCommits}
        className={`wt-rail-tab${showingCommits ? ' on' : ''}`} onClick={onCommits}>
        {t('projects.branchCommitsTab', { count: commitCount >= COMMITS_MAX ? `${COMMITS_MAX}+` : String(commitCount) })}
      </button>
      <button type="button" role="tab" aria-selected={!showingCommits}
        className={`wt-rail-tab${showingCommits ? '' : ' on'}`} onClick={onAll}>
        {t('projects.branchAllChangesCount', { count: String(fileCount) })}
      </button>
    </div>
  );
}

/** The drawer rail's commit list, the open one marked. */
export function CommitRail({
  commits,
  activeSha,
  onSelect,
}: {
  commits: BranchCommit[];
  activeSha: string | null;
  onSelect: (sha: string) => void;
}) {
  const now = Date.now();
  return (
    <div className="wt-rail-commits">
      {commits.map((c) => (
        <CommitRow key={c.sha} commit={c} now={now} active={c.sha === activeSha} onOpen={() => onSelect(c.sha)} />
      ))}
    </div>
  );
}

/** Over a commit's diff: its message first, the why, then what the diff below shows. */
export function CommitHead({ commit, mixed }: { commit: BranchCommit; mixed: boolean }) {
  const { t } = useLocale();
  const { add, del } = commitStat(commit);
  const saved = savedByLabel(commit.savedBy, t);
  return (
    <div className="wt-commit-head">
      <div className="wt-commit-head-subject">{commit.subject || t('projects.branchNoMessage')}</div>
      <div className="wt-commit-meta">
        <code className="wt-commit-sha">{shortSha(commit.sha)}</code>
        <span>· {cardAgo(commit.committedAt, Date.now(), t)}</span>
        <span className="wt-add">+{add}</span>
        <span className="wt-del">−{del}</span>
        <span>
          · {t('projects.checkoutFiles', { count: commit.files.length })}
        </span>
        {saved && (
          <Tooltip content={saved.title} delay={TEXT_TOOLTIP_DELAY_MS}>
            <span className="wt-commit-tag">
              {saved.label}
            </span>
          </Tooltip>
        )}
      </div>
      {commit.body && <div className="wt-commit-head-body">{commit.body}</div>}
      {mixed && (
        <div className="wt-commit-head-note">
          {t('projects.branchMixedNote')}
        </div>
      )}
    </div>
  );
}
