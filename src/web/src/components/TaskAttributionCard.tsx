import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CheckOutlined, CopyOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { copyText } from '../lib/clipboard';
import { taskAttributionQuery } from '../lib/queries';
import {
  ABSENT_REASON_KEY,
  CROSSING_STATE_LABEL_KEY,
  CROSSING_STATE_MEANING_KEY,
  MOVE_TASK_STATE_MEANING_KEY,
  publicIdOf,
  wordsFor,
  type AttributionProjectRef,
  type TaskAttribution,
} from '../lib/attribution';
import { renderSegments, useLocale } from '../lib/locale';
import { dateLocales } from '../lib/timeWords';
import { Alert } from './ui/Alert';
import { Badge } from './ui/Badge';
import { Card } from './ui/Card';
import { Skeleton } from './ui/Skeleton';
import { Tooltip } from './ui/Tooltip';
import './ui/Typography.css';

/**
 * Unit L7: where this task's work counts, and everything that follows from that.
 *
 * The reason this card exists is that every fact on it already existed and none of it was
 * readable. A task's project was an id on a page that never showed it; "where this work was
 * noticed" was four columns nothing read back; a PASS from before a reopen looked exactly like one
 * from after. So the boundary was only ever met by being refused by it — which is the wrong moment
 * to learn where your work is being filed.
 *
 * THREE RULES THIS FILE KEEPS
 *
 *  - **Nothing here is decided here.** Every value is computed by the server
 *    (`project-attribution-surface.ts`) and rendered. The one thing this file owns is what a code
 *    is CALLED, and an unknown code renders as itself rather than as blank.
 *  - **No state is carried by colour or by prose alone** (AC5). Every chip has a word, every code
 *    is printed as the code, and a stale conclusion says WHICH of the two ways it went stale.
 *  - **An absent fact says why it is absent.** "No crossing touches this task" and "this
 *    build cannot tell you" are different answers, and an empty section says neither.
 */

/** A labelled line. `title`/`aria-label` carry the long form when the value is an id or a chip. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={{ display: 'flex', gap: 12, padding: '6px 0', alignItems: 'flex-start' }}>
      <span className="orbit-typography orbit-typography-secondary" style={{ minWidth: 132, flexShrink: 0 }}>
        {label}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
    </div>
  );
}

/** How long the copy mark says Copied (the replaced text control's own beat). */
const COPIED_MS = 3000;

/** The id, in code, with its copy mark inside the code box after it: a link-coloured icon that says
 *  what it does on hover, and turns into a check for a few seconds once the id is on the clipboard. */
function CopyableId({ id }: { id: string }) {
  const { t } = useLocale();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = () =>
    void copyText(id).then((ok) => {
      if (!ok) return;
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), COPIED_MS);
    });
  const label = copied ? t('sessions.ownerRequestStepCopied') : t('sessions.ownerRequestStepCopy');
  return (
    <span className="orbit-typography">
      <code>
        {id}
        <span className="orbit-typography-actions">
          <Tooltip content={label}>
            <button
              type="button"
              className={`orbit-typography-copy${copied ? ' orbit-typography-copy-success' : ''}`}
              aria-label={label}
              onClick={copy}
            >
              {copied ? <CheckOutlined aria-hidden /> : <CopyOutlined aria-hidden />}
            </button>
          </Tooltip>
        </span>
      </code>
    </span>
  );
}

/**
 * A project, as the reader has to be able to act on it: the title they recognise and the Base62 id
 * they paste. Both, always — a title alone cannot be looked up and an id alone cannot be read, and
 * AC1 asks for the pair before anything is submitted.
 */
export function ProjectIdentity({ project }: { project: AttributionProjectRef }) {
  const { t } = useLocale();
  return (
    <span>
      <span className="orbit-typography"><strong>{project.title}</strong></span>{' '}
      <CopyableId id={publicIdOf(project)} />{' '}
      <Badge aria-label={t('projects.taskAttrProjectStatus', { status: project.status })} title={t('projects.taskAttrProjectStatus', { status: project.status })}>
        {project.status}
      </Badge>
    </span>
  );
}

/** Why a section is empty, in a sentence. Falls back to the raw reason so a code this build has
 *  never heard of is still visible rather than silently rendering as nothing at all. */
function Absent({ reason }: { reason: string | null }) {
  const { t } = useLocale();
  return (
    <span className="orbit-typography orbit-typography-secondary">
      {reason ? wordsFor(ABSENT_REASON_KEY, reason, t) : t('projects.taskAttrNotReported')}
    </span>
  );
}

/** The body, split out so a test can render it against a fixture without a query client. */
export function TaskAttributionBody({ view }: { view: TaskAttribution }) {
  const { t, segments, resolved } = useLocale();
  return (
    <div>
      <Row label={t('projects.taskAttrCountsTowards')}>
        {view.owning ? (
          <ProjectIdentity project={view.owning} />
        ) : (
          <Absent reason={view.owningAbsentReason} />
        )}
      </Row>

      <Row label={t('projects.taskAttrNoticedIn')}>
        {view.discovery.recorded ? (
          <div>
            {/* SC7, on the screen and not only in the payload: this is where the work was
                FOUND, and finding it grants nothing about where it may be filed. The chip is
                rendered from the server's own `authority` value so it cannot be dropped by a
                client that forgets the rule. */}
            <Badge aria-label={t('projects.taskAttrEvidenceOnlyHint')}>
              {view.discovery.authority === 'EVIDENCE_ONLY' ? t('projects.taskAttrEvidenceOnly') : view.discovery.authority}
            </Badge>
            {view.discovery.project ? (
              <div style={{ marginTop: 4 }}>
                <ProjectIdentity project={view.discovery.project} />
              </div>
            ) : null}
            {view.discovery.triggerEvent ? (
              <div>
                {renderSegments(segments('projects.taskAttrTriggerEvent', { event: view.discovery.triggerEvent }), {
                  0: (children) => <span className="orbit-typography orbit-typography-secondary">{children}</span>,
                  1: (children) => <span className="orbit-typography"><code>{children}</code></span>,
                })}
              </div>
            ) : null}
            {view.discovery.task ? <div>{t('projects.taskAttrTask', { title: view.discovery.task.title })}</div> : null}
            {view.discovery.session ? (
              <div>{t('projects.taskAttrSession', { title: view.discovery.session.title ?? t('projects.taskAttrUntitled') })}</div>
            ) : null}
          </div>
        ) : (
          <Absent reason={view.discovery.absentReason} />
        )}
      </Row>

      <Row label={t('projects.taskAttrCrossing')}>
        {view.crossing ? (
          <div>
            <Badge aria-label={t('projects.taskAttrCrossingState', { state: view.crossing.state })}>{view.crossing.state}</Badge>
            <span className="orbit-typography">
              <strong>{wordsFor(CROSSING_STATE_LABEL_KEY, view.crossing.state, t)}</strong>
            </span>
            <div>
              {/* A request to MOVE a task that already exists is read as a move: the task stays
                  in its project until the owner answers, and confirming moves it, so a filing's
                  "not filed anywhere" would be false of it. The crossings card's own words, so
                  the two places that show the same request say the same thing. */}
              <span className="orbit-typography orbit-typography-secondary">
                {wordsFor(
                  view.crossing.kind === 'MOVE_TASK' ? MOVE_TASK_STATE_MEANING_KEY : CROSSING_STATE_MEANING_KEY,
                  view.crossing.state,
                  t,
                )}
              </span>
            </div>
            {view.crossing.from && view.crossing.to ? (
              <div style={{ marginTop: 4 }}>
                <ProjectIdentity project={view.crossing.from} />
                <span className="orbit-typography orbit-typography-secondary"> → </span>
                <ProjectIdentity project={view.crossing.to} />
              </div>
            ) : null}
            {view.crossing.code ? (
              <div>
                <span className="orbit-typography"><code>{view.crossing.code}</code></span>{' '}
                <span className="orbit-typography"><code>{view.crossing.requiredAction}</code></span>
              </div>
            ) : null}
          </div>
        ) : (
          <Absent reason={view.crossingAbsentReason} />
        )}
      </Row>

      <Row label={t('projects.taskAttrBlockedBy')}>
        {view.blocker ? (
          <div>
            <Badge aria-label={t('projects.taskAttrBlocker', { kind: view.blocker.kind })}>{view.blocker.kind}</Badge>
            <span className="orbit-typography"><code>{view.blocker.code ?? 'UNKNOWN'}</code></span>{' '}
            <span className="orbit-typography orbit-typography-secondary">{t('projects.taskAttrOwner', { owner: view.blocker.owner })}</span>
            <div>{view.blocker.requiredAction}</div>
            <span className="orbit-typography orbit-typography-secondary">
              {t('projects.taskAttrNextChecked', { time: new Date(view.blocker.nextCheckAt).toLocaleString(dateLocales(resolved)) })}
            </span>
          </div>
        ) : (
          <Absent reason={view.blockerAbsentReason} />
        )}
      </Row>
    </div>
  );
}

/**
 * The card, fetching its own read.
 *
 * A server that does not know this route answers 404, and that is drawn as "this build does not
 * report it" rather than as an error the reader can act on — a mixed-version deployment must not
 * make a task page look broken (AC3).
 */
export function TaskAttributionCard({ taskId }: { taskId: string }) {
  const { t } = useLocale();
  const attribution = useQuery({ ...taskAttributionQuery(taskId), enabled: Boolean(taskId) });
  return (
    <Card title={t('projects.taskAttrCard')} size="small" style={{ marginTop: 16 }}>
      {attribution.isPending ? (
        <Skeleton rows={3} />
      ) : attribution.isError ? (
        <Alert
          type="warning"
          title={t('projects.taskAttrLoadFailed')}
          description={
            attribution.error instanceof Error ? attribution.error.message : undefined
          }
        />
      ) : attribution.data ? (
        <TaskAttributionBody view={attribution.data} />
      ) : null}
    </Card>
  );
}

/**
 * Whether the card says anything the task page does not already: a crossing or a blocker, or work
 * that counts towards a project other than the one the page's header names. Everything else on it
 * is that header's project again, and empty rows.
 */
export function attributionNeedsCard(view: TaskAttribution, projectId: string | null | undefined): boolean {
  if (view.crossing || view.blocker) return true;
  const owning = view.owning;
  return owning != null && owning.projectId !== projectId && owning.projectPublicId !== projectId;
}

/**
 * The card on the task page, drawn only when `attributionNeedsCard` says so. The same read as the
 * card; while it loads, or if it fails, nothing is drawn, because the quiet case is the usual one.
 */
export function TaskAttributionNotice({ taskId, projectId }: { taskId: string; projectId: string | null | undefined }) {
  const { t } = useLocale();
  const attribution = useQuery({ ...taskAttributionQuery(taskId), enabled: Boolean(taskId) });
  if (!attribution.data || !attributionNeedsCard(attribution.data, projectId)) return null;
  return (
    <Card title={t('projects.taskAttrCard')} size="small" style={{ marginTop: 16 }}>
      <TaskAttributionBody view={attribution.data} />
    </Card>
  );
}
