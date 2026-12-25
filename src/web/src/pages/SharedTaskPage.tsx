import { CheckOutlined, FileOutlined } from '@ant-design/icons';
import type { createTranslator } from '@orbit/shared';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  fetchSharedAttachmentObjectUrl,
  sharedAttachmentUrl,
  type ShareInclude,
  type SharedScope,
  type SharedTask,
  type SharedTaskEdge,
  type SharedTaskRun,
} from '../api';
import { AppLink } from '../components/AppLink';
import { PublicShell } from '../components/PublicShell';
import { COMPLETION_CRITERION_CHIP, SESSION_STATE_META } from '../components/TaskDetailPanel';
import { TaskStatusPill } from '../components/TaskStatusPill';
import { AttachmentFolderContext, AttachmentResolverContext, MD, PublicLinkResolverCtx } from '../components/Transcript';
import { checkDuration } from '../lib/checkDuration';
import { encodeId } from '../lib/idCodec';
import { renderSegments, useLocale } from '../lib/locale';
import { projectLinkResolver, taskLinkResolver } from '../lib/publicLinks';
import { shortDate } from '../lib/shareLinks';
import { taskOutcomeChip } from '../lib/taskOutcome';
import { dateLocales, spanWords } from '../lib/timeWords';
import { titleFirstLine } from '../lib/title';
import { openUserFile } from '../lib/userFile';
import { Tooltip } from '../components/ui/Tooltip';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** What the declared judgment means, said to somebody who does not own the task. */
const JUDGED_HOW: Record<string, (task: SharedTask, t: TranslateFn) => string> = {
  EXECUTABLE: (task, t) => t('projects.taskSharedJudgedCommand', { code: String(task.acceptanceExpectedExitCode ?? 0) }),
  VERIFICATION: (_, t) => t('projects.taskSharedJudgedCheck'),
  EVIDENCE_JUDGMENT: (_, t) => t('projects.taskSharedJudgedEvidence'),
  OWNER_CONFIRMED: (_, t) => t('projects.taskSharedJudgedOwner'),
};

const when = (iso: string, locales: string[]): string =>
  new Date(iso).toLocaleString(locales, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const humanSize = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : bytes >= 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${bytes} B`;

function Card({ block, title, hint, children }: { block: string; title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="share-card" data-block={block}>
      <div className="share-card-head">
        <h2 className="share-card-title">{title}</h2>
        {hint != null && <span className="share-card-hint">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

/** A task this one is connected to. Its title is a link only where the link shares that task. */
function EdgeRow({ relation, edge }: { relation: string; edge: SharedTaskEdge }) {
  return (
    <div className="share-dep">
      <span className="share-dep-relation">{relation}</span>
      <Tooltip content={edge.title} truncatedOnly>
        <span className="share-dep-title">
          <AppLink to={`/tasks/${encodeId(edge.id)}`}>{edge.title}</AppLink>
        </span>
      </Tooltip>
      <TaskStatusPill status={edge.status} />
    </div>
  );
}

function Dependencies({ dependencies }: { dependencies: SharedTask['dependencies'] }) {
  const { t } = useLocale();
  const upstream = dependencies.prerequisites.length + dependencies.prerequisitesInOtherProjects;
  const downstream = dependencies.dependents.length + dependencies.dependentsInOtherProjects;
  const connected = upstream + downstream;
  return (
    <Card
      block="dependencies"
      title={t('sessions.approvalDagDependencies')}
      hint={connected > 0 ? t('projects.taskSharedConnected', { connected: String(connected), upstream: String(upstream), downstream: String(downstream) }) : undefined}
    >
      {connected === 0 ? (
        <div className="share-muted">{t('projects.taskNoDependencies')}</div>
      ) : (
        <div className="share-deps">
          {dependencies.prerequisites.map((edge) => (
            <EdgeRow key={`needs-${edge.id}`} relation={t('projects.taskNeeds')} edge={edge} />
          ))}
          {dependencies.prerequisitesInOtherProjects > 0 && (
            <div className="share-dep is-elsewhere">
              <span className="share-dep-relation">{t('projects.taskNeeds')}</span>
              <span className="share-dep-title">
                {t('projects.taskSharedNeedsElsewhere', { count: dependencies.prerequisitesInOtherProjects })}
              </span>
            </div>
          )}
          {dependencies.dependents.map((edge) => (
            <EdgeRow key={`unblocks-${edge.id}`} relation={t('projects.taskUnblocks')} edge={edge} />
          ))}
          {dependencies.dependentsInOtherProjects > 0 && (
            <div className="share-dep is-elsewhere">
              <span className="share-dep-relation">{t('projects.taskUnblocks')}</span>
              <span className="share-dep-title">
                {t('projects.taskSharedUnblocksElsewhere', { count: dependencies.dependentsInOtherProjects })}
              </span>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

/**
 * The description, folded to its first lines when it runs past them. Measured rather than counted:
 * how much fits depends on the script and the width, not on how many characters there are.
 */
function Description({ text }: { text: string }) {
  const { t } = useLocale();
  const body = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    if (el) setLong(el.scrollHeight > el.clientHeight + 1);
  }, [text]);
  return (
    <Card block="description" title={t('sessions.approvalWorkspaceDescription')}>
      <div ref={body} className={`share-prose${open ? '' : ' is-folded'}${long && !open ? ' is-fading' : ''}`}>
        <MD breaks>{text}</MD>
      </div>
      {long && (
        <button type="button" className="share-more" onClick={() => setOpen((v) => !v)}>
          {open ? t('common.showLess') : t('sessions.messageShowMore')}
        </button>
      )}
    </Card>
  );
}

function Acceptance({ task }: { task: SharedTask }) {
  const { t, segments } = useLocale();
  const judged = JUDGED_HOW[task.completionCriterion]?.(task, t);
  return (
    <Card block="acceptance" title={t('projects.taskAcceptanceTitle')}>
      {task.acceptanceCriteria ? (
        <div className="share-prose">
          <MD breaks>{task.acceptanceCriteria}</MD>
        </div>
      ) : (
        <div className="share-muted">{t('projects.taskAcceptanceEmpty')}</div>
      )}
      {task.acceptanceCommand && task.acceptanceExpectedExitCode != null && (
        <div className="share-acceptance-pair">
          <code className="share-acceptance-command">{task.acceptanceCommand}</code>
          <span className="share-muted">
            {renderSegments(segments('projects.taskAcceptanceExitsCode', { code: String(task.acceptanceExpectedExitCode) }), {
              0: (children) => <code>{children}</code>,
            })}
          </span>
        </div>
      )}
      {judged && <div className="share-card-note">{judged}</div>}
    </Card>
  );
}

/** One input file: opened through the link's own attachment route, never the owner's. */
function InputFile({ token, input }: { token: string; input: NonNullable<SharedTask['inputs']>[number] }) {
  const { t } = useLocale();
  const open = () => openUserFile(sharedAttachmentUrl(token, input.id), input.mimeType, input.fileName ?? t('projects.taskInputAttachment'));
  return (
    <Tooltip content={t('projects.taskSharedOpenFile')}>
      <button type="button" className="share-input" onClick={open}>
        <FileOutlined />
        <span className="share-input-name">{input.fileName ?? t('projects.taskInputAttachment')}</span>
        <span className="share-muted">{humanSize(input.sizeBytes)}</span>
      </button>
    </Tooltip>
  );
}

function RunRow({ token, run }: { token: string; run: SharedTaskRun }) {
  const { t, resolved } = useLocale();
  const known = SESSION_STATE_META[run.state as keyof typeof SESSION_STATE_META];
  const meta = known ? { label: t(known.label), tone: known.tone } : { label: run.state, tone: 'muted' };
  const duration = run.durationMs != null ? ` · ${spanWords(checkDuration(run.durationMs), t)}` : '';
  return (
    <div className="share-run">
      <span className={`tdp-badge tone-${meta.tone}`}>{meta.label}</span>
      <span className="share-run-when">
        {when(run.startedAt, dateLocales(resolved))}
        {duration}
      </span>
      {run.sessionId ? (
        <Link className="share-run-open" to={`/s/${encodeURIComponent(token)}/c/${encodeId(run.sessionId)}`}>
          {t('projects.taskSharedViewConversation')}
        </Link>
      ) : (
        <span className="share-run-open share-muted">{t('projects.taskSharedNotShared')}</span>
      )}
    </div>
  );
}

function Comments({ comments }: { comments: NonNullable<SharedTask['comments']> }) {
  const { t, resolved } = useLocale();
  const [all, setAll] = useState(false);
  const earlier = comments.length - 1;
  const shown = all || earlier <= 0 ? comments : comments.slice(-1);
  return (
    <Card block="comments" title={t('settings.shareLayerCommentsChip')} hint={comments.length}>
      {comments.length === 0 ? (
        <div className="share-muted">{t('projects.taskSharedNoComments')}</div>
      ) : (
        <>
          {shown.map((comment, i) => (
            <div key={`${comment.createdAt}-${i}`} className="share-comment">
              <div className="share-comment-head">
                <span className="share-comment-avatar" aria-hidden>
                  {comment.author.trim().charAt(0).toLowerCase()}
                </span>
                <span className="share-comment-author">{comment.author}</span>
                <span className="share-muted">{when(comment.createdAt, dateLocales(resolved))}</span>
              </div>
              <div className="share-prose">
                <MD breaks>{comment.body}</MD>
              </div>
            </div>
          ))}
          {!all && earlier > 0 && (
            <button type="button" className="share-more" onClick={() => setAll(true)}>
              {t('projects.taskSharedShowEarlier', { count: earlier })}
            </button>
          )}
        </>
      )}
    </Card>
  );
}

/**
 * The public page of a task link (`/s/<token>`, kind TASK): the task as its layers show it, inside
 * the frame every public page shares, in the order the app's task panel draws the same blocks
 * (docs/share-links-design.md §7) — the header (how it ended, how that is judged, when), then
 * Dependencies, Description, Acceptance and Runs; the layers add theirs where the panel has them,
 * the input files under Acceptance and the comments last. Nothing on it links into the app: the
 * task's own name and its runs resolve to this link's pages, everything else is words
 * (lib/publicLinks taskLinkResolver). Images in its text come through the link's attachment route.
 *
 * Under a project link (`/s/<token>/t/<id>`, `scope` given) it is one of the project's tasks: the
 * breadcrumb leads back to the project's page, and its links go where the project link sends them
 * — the project's other tasks and conversations it opens to their pages (projectLinkResolver).
 */
export function SharedTaskPage({
  token,
  data,
  scope,
}: {
  token: string;
  data: { include: ShareInclude; root: SharedTask };
  scope?: SharedScope;
}) {
  const { t, segments, resolved } = useLocale();
  const task = data.root;
  const resolve = useMemo(
    () =>
      scope
        ? projectLinkResolver(token, {
            projectId: scope.projectId,
            taskIds: scope.tasks.map((other) => other.id),
            sessionIds: scope.conversations.map((c) => c.id),
          })
        : taskLinkResolver(token, {
            taskId: task.id,
            runSessionIds: task.runs.flatMap((run) => (run.sessionId ? [run.sessionId] : [])),
          }),
    [token, task, scope],
  );
  const attachment = useMemo(() => (id: string) => fetchSharedAttachmentObjectUrl(token, id), [token]);

  useEffect(() => {
    const prev = document.title;
    document.title = `${titleFirstLine(task.title)} — Orbit`;
    return () => {
      document.title = prev;
    };
  }, [task.title]);

  const outcome = taskOutcomeChip({ status: task.status, terminalReason: outcomeReason(task.outcome) }, t);
  const judged = COMPLETION_CRITERION_CHIP[task.completionCriterion];
  return (
    <PublicShell
      crumbs={[
        // The project it is filed under, by name: a task link does not share it, so it is words;
        // a project link's task page leads back to the project's.
        ...(task.project
          ? [{ label: titleFirstLine(task.project.title), ...(scope ? { to: `/s/${encodeURIComponent(token)}` } : {}) }]
          : []),
        { label: titleFirstLine(task.title) },
      ]}
    >
      <PublicLinkResolverCtx.Provider value={resolve}>
        <AttachmentResolverContext.Provider value={attachment}>
          <AttachmentFolderContext.Provider value={null}>
            <article className="share-task">
              <header className="share-task-head" data-block="header">
                <h1 className="share-task-title">{task.title}</h1>
                <div className="share-task-meta">
                  <span className={`tdp-badge tone-${outcome.tone}`}>{outcome.label}</span>
                  {judged && (
                    <span className="share-task-judged">
                      <CheckOutlined />
                      {t(judged)}
                    </span>
                  )}
                  <span className="share-muted">{t('projects.taskSharedCreated', { date: shortDate(task.createdAt, resolved) })}</span>
                </div>
                {task.supersededBy && (
                  <div className="share-task-superseded">
                    {renderSegments(segments('projects.taskSharedSupersededBy', { title: task.supersededBy.title }), {
                      0: (children) =>
                        task.supersededBy?.id ? (
                          <AppLink to={`/tasks/${encodeId(task.supersededBy.id)}`}>{children}</AppLink>
                        ) : (
                          children
                        ),
                    })}
                  </div>
                )}
              </header>
              {/* The app task panel's order: what done means and the brief, then the plan. */}
              <Acceptance task={task} />
              {task.description && <Description text={task.description} />}
              <Dependencies dependencies={task.dependencies} />
              {task.inputs && task.inputs.length > 0 && (
                <Card block="inputs" title={t('projects.taskSharedInputs')} hint={task.inputs.length}>
                  <div className="share-inputs">
                    {task.inputs.map((input) => (
                      <InputFile key={input.id} token={token} input={input} />
                    ))}
                  </div>
                </Card>
              )}
              <Card block="runs" title={t('projects.taskRuns')} hint={task.runs.length}>
                {task.runs.length === 0 ? (
                  <div className="share-muted">{t('projects.taskNoRuns')}</div>
                ) : (
                  <div className="share-runs">
                    {task.runs.map((run, i) => (
                      <RunRow key={run.sessionId ?? `${run.startedAt}-${i}`} token={token} run={run} />
                    ))}
                  </div>
                )}
              </Card>
              {task.comments && <Comments comments={task.comments} />}
            </article>
          </AttachmentFolderContext.Provider>
        </AttachmentResolverContext.Provider>
      </PublicLinkResolverCtx.Provider>
    </PublicShell>
  );
}

/** The terminal reason an outcome word stands for, so the app's own chip draws it. */
function outcomeReason(outcome: string): string | null {
  return outcome === 'SUPERSEDED' || outcome === 'ABANDONED' ? outcome : null;
}
