import type { CSSProperties, ReactNode } from 'react';
import { DownOutlined } from '@ant-design/icons';
import {
  type CoordinatorFuseUsage,
  type CoordinatorWakeups,
  SessionLifecycleState,
  SessionRunState,
} from '@orbit/shared';
import { changeCopy, coordinatorFixLabel } from '../lib/coordinatorWorkspace';
import { CoordinatorProgressRows } from './ProjectProgressStatus';
import { Button } from './ui/Button';
import { Menu } from './ui/Menu';
import { useLocale, renderSegments } from '../lib/locale';
import { type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * A project's coordination session, drawn as the four states it can actually be in — and, inside
 * LIVE, the one thing the conversation itself can say that the pointer cannot: that it is over.
 *
 * Replaces the one-button Coordinator section ProjectsPage used to carry below the fields, which
 * drew one state: a button that said *Open coordinator* whatever the truth was. Pressing it when
 * the conversation was in Trash silently opened a blank new one; pressing it when the workspace
 * was disabled returned the same 409 forever behind a *Retry* that could never succeed; and the
 * first press bound the project to a workspace, permanently, without ever saying so.
 *
 * Reads `GET /projects/:id/coordinator/status`, whose shape is frozen in
 * `docs/project-coordinator-status-contract.md`. Every field this card renders comes from that
 * payload; the exception is the task tally (`openTaskCount`), which the payload deliberately does
 * not carry and the page passes in.
 *
 * Automatic is not on this card any more: it is how the project runs, not a property of the
 * conversation, and it lives in the project's "How it runs" block (`ProjectRunSettings`) with the
 * other settings the start card set.
 *
 * PRESENTATIONAL, ON PURPOSE. It issues no request and performs no navigation: it reports one
 * `CoordinatorAction` and lets the caller decide what that means. A static render cannot press a
 * button, so handing the whole payload in is the only way to assert what each of the four states
 * puts on screen.
 */

export type CoordinatorState = 'NEVER_OPENED' | 'LIVE' | 'TRASHED' | 'UNAVAILABLE';

export type CoordinatorRefusalDetail =
  | 'WORKSPACE_TRASHED'
  | 'WORKSPACE_DISABLED'
  | 'WORKSPACE_UNBOUND'
  | 'WORKSPACE_FORGOTTEN'
  | 'NO_TASK_ASSIGNEE';

/** The `coordination.session` object. Every field is emitted for every state — which of them a
 *  given state's layout reads is the contract's "What each state needs" table, not the wire. */
export interface CoordinatorSession {
  id: string;
  title: string;
  runStatus: string;
  runState: SessionRunState;
  lifecycleState: SessionLifecycleState;
  filingState: string;
  endReason: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  completedAt: string | null;
  deletedAt: string | null;
  /** The conversation's newest turn. Optional for one rolling deploy: a server from before it
   *  sends none, and "last active" then falls back to the lifecycle stamps. */
  lastTurnAt?: string | null;
  engineTurnActive: boolean;
  pendingApprovals: number;
}

export interface CoordinatorStatus {
  projectId: string;
  /** The clock the handler stamped once at the top of the read. Every relative time on this card
   *  is measured against it, so the card never disagrees with the payload it was handed. */
  readAt: string;
  state: CoordinatorState;
  coordination: {
    sessionId: string | null;
    sessionIdAbsentReason: string | null;
    session: CoordinatorSession | null;
    sessionAbsentReason: string | null;
    /** Decimal string, 0-based: a project's FIRST coordinator is generation "0". */
    coordinatorGeneration: string;
    workspaceId: string | null;
    workspaceIdAbsentReason: string | null;
    workspaceName: string | null;
    workspaceNameAbsentReason: string | null;
    agentId: string | null;
    agentIdAbsentReason: string | null;
    agentName: string | null;
    agentNameAbsentReason: string | null;
    /** Whether the platform's last word reached this conversation (§7.2 V7). Absent from a server
     *  that predates the read, and then the row is simply not drawn. */
    wakeups?: CoordinatorWakeups;
    /** What it has started on its own today against what it may (§7.2 V9). Absent likewise. */
    fuse?: CoordinatorFuseUsage;
  };
  openability: {
    canOpen: boolean;
    willCreate: boolean;
    refusalCode: 'COORDINATOR_UNAVAILABLE' | 'NO_LANDING_WORKSPACE' | null;
    refusalDetail: CoordinatorRefusalDetail | null;
    refusalCodeAbsentReason: string | null;
    requiredAction: string | null;
    requiredActionAbsentReason: string | null;
    landing: {
      workspaceId: string | null;
      workspaceIdAbsentReason: string | null;
      workspaceName: string | null;
      workspaceNameAbsentReason: string | null;
      agentId: null;
      agentName: null;
      /** True when the project already records a coordination workspace: the replacement has
       *  nowhere else it could open. */
      fixed: boolean;
    };
  };
}

/** What the card asks the page to do. One callback rather than six, because which of these a
 *  press means is decided here and what it costs is decided there. */
export type CoordinatorAction =
  | 'open'
  /** Leave this conversation behind and open the next one. `POST :id/coordinator/replace`, never
   *  the plain open — that one resolves, and would hand back the conversation being left. On a
   *  conversation that is still open the server COMPLETES it first, which is why the caller asks
   *  before it sends this one. */
  | 'replace'
  | 'start'
  | 'restore-session'
  | 'change-workspace'
  | 'enable-workspace'
  | 'restore-workspace'
  | 'bind-workspace'
  /** Change where the project is coordinated from: the conversation moves along, or a new one opens
   *  there (docs/mocks/coordinator-move-workspace/04-change). Also the way out of a workspace that
   *  broke: no separate rebind. */
  | 'change-coordinator-workspace';

/** The command-centre parent owns width. The layout marker remains part of the presentational
 *  contract so responsive variants can be introduced without making this card read the viewport. */
export type CoordinatorCardLayout = 'desktop' | 'narrow' | 'row';

type Tone = 'neutral' | 'brand' | 'warning' | 'error';

/** Colour NEVER travels alone: every pill carries its label as text, and the three glyphs let the
 *  four tones be told apart without reading colour at all — Orbit's own tokens do not separate
 *  under CVD (see ProjectPanoramaHeader's palette note). Tokens only, from index.css. */
const TONES: Record<Tone, { fg: string; bg: string; mark: string; border: string }> = {
  neutral: { fg: 'var(--text-2)', bg: 'var(--fill-muted)', mark: 'var(--text-4)', border: 'var(--border-subtle)' },
  brand: { fg: 'var(--brand-strong)', bg: 'var(--brand-tint)', mark: 'var(--brand)', border: 'var(--brand-border)' },
  warning: { fg: 'var(--warning)', bg: 'var(--warning-bg)', mark: 'var(--warning-solid)', border: 'var(--warning-border)' },
  error: { fg: 'var(--error)', bg: 'var(--error-bg)', mark: 'var(--error-solid)', border: 'var(--error-border)' },
};

type Glyph = 'disc' | 'ring' | 'diamond';

/**
 * The three sub-states a LIVE coordinator shows, exactly as the contract's "Card shows / Predicate"
 * table spells them.
 *
 * "Needs you" is `pendingApprovals > 0` and nothing else: the cards the conversation is being asked
 * plus the owner decisions drawn in it (a question it asked with `ask_owner`, an escalation, a merge
 * to approve), the count the session list puts on the same row. It is asked FIRST, because a pending
 * approval blocks *inside* the turn — the session is RUNNING while the card is up — and because
 * whatever waits on the reader is the one thing on this card they can act on. It is also what the
 * rest of the console already does (`WorkspaceView.tsx:659` puts "Waiting for approval" ahead of
 * "Running").
 *
 * A turn that ended on its own is not one of them. A coordinator parks at AWAITING_INPUT between
 * Orbit's wake-ups, so that is its resting state: it waits on the next message, whoever sends it,
 * and nothing in it waits on the reader. It reads "Idle" (owner decision, 2026-10-15).
 *
 * The third row's `lifecycleState !== "TRASH"` clause is not re-tested here: a trashed pointer is
 * the `TRASHED` state, never `LIVE` (the truth table's T column), so this is only ever asked about
 * a session that has already passed it. A COMPLETED one never reaches this function either — it is
 * decided before the sub-states, because every row here is about a conversation still going on.
 */
function liveSubState(session: CoordinatorSession, t: TranslateFn): { label: string; tone: Tone; glyph: Glyph } {
  if (session.pendingApprovals > 0) return { label: t('common.needsYou'), tone: 'warning', glyph: 'disc' };
  // `isSessionGenerating` — src/apiserver/src/common/session-generating.ts:17.
  if (
    session.runState === SessionRunState.RUNNING
    || (session.runState === SessionRunState.AWAITING_INPUT && session.engineTurnActive)
  ) {
    return { label: t('sessions.listSectionWorking'), tone: 'brand', glyph: 'disc' };
  }
  // AWAITING_INPUT between turns, QUEUED, SUCCEEDED, FAILED, INTERRUPTED, ENDED. FAILED sits here on
  // purpose: the server reuses a failed coordinator rather than replacing it, so it is a
  // conversation to reopen.
  return { label: t('sessions.displayIdle'), tone: 'neutral', glyph: 'ring' };
}

/** 1st, 2nd, 3rd, 4th — with the 11th/12th/13th exception a naive implementation gets wrong. */
function ordinal(n: number, t: TranslateFn): string {
  const teens = n % 100;
  const suffix = teens >= 11 && teens <= 13 ? 0 : n % 10;
  if (suffix === 1) return t('projects.projectOrdinalSt', { n: String(n) });
  if (suffix === 2) return t('projects.projectOrdinalNd', { n: String(n) });
  if (suffix === 3) return t('projects.projectOrdinalRd', { n: String(n) });
  return t('projects.projectOrdinalTh', { n: String(n) });
}

/** Which coordinator of this project a generation is, in words. Generation is 0-based. */
function nth(generation: string, t: TranslateFn, offset = 1): string {
  const n = Number(generation);
  return ordinal(Number.isFinite(n) ? n + offset : offset, t);
}

/**
 * "last active 12m ago", measured against the payload's own `readAt`.
 *
 * The newest of the session's stamps, and `lastTurnAt` is the one that moves: every turn the
 * conversation takes writes it, while `startedAt` is written once — read alone, it called a
 * coordinator that talked an hour ago a month idle. Null when none of them is set — a queued
 * coordinator that has never started has no activity to report, and inventing one would be this
 * card asserting a fact.
 */
function lastActive(session: CoordinatorSession, readAt: string, t: TranslateFn): string | null {
  const stamps = [session.lastTurnAt, session.startedAt, session.finishedAt, session.completedAt]
    .map((iso) => (iso ? new Date(iso).getTime() : Number.NaN))
    .filter((at) => Number.isFinite(at));
  const now = new Date(readAt).getTime();
  if (stamps.length === 0 || !Number.isFinite(now)) return null;

  const diff = now - Math.max(...stamps);
  const min = 60_000;
  const hour = 60 * min;
  const day = 24 * hour;
  if (diff < min) return t('projects.projectLastActiveNow');
  if (diff < hour) return t('projects.projectLastActiveMinutes', { count: String(Math.floor(diff / min)) });
  if (diff < day) return t('projects.projectLastActiveHours', { count: String(Math.floor(diff / hour)) });
  return t('projects.projectLastActiveDays', { count: String(Math.floor(diff / day)) });
}

/** The status pill. `data-tone` and the label live on the SAME element so that "which colour said
 *  what" is answerable from the rendered output rather than from two places that happen to agree. */
function StatusPill({ label, tone, glyph }: { label: string; tone: Tone; glyph: Glyph }) {
  const { t } = useLocale();
  const palette = TONES[tone];
  return (
    <span
      data-tone={tone}
      data-glyph={glyph}
      aria-label={t('projects.projectCoordinatorStatusLabel', { label })}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        flex: 'none',
        height: 22,
        padding: '0 9px 0 7px',
        borderRadius: 999,
        fontSize: 12,
        fontWeight: 600,
        whiteSpace: 'nowrap',
        background: palette.bg,
        color: palette.fg,
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: glyph === 'diamond' ? 7 : 8,
          height: glyph === 'diamond' ? 7 : 8,
          flex: 'none',
          borderRadius: glyph === 'diamond' ? 2 : '50%',
          transform: glyph === 'diamond' ? 'rotate(45deg)' : undefined,
          background: glyph === 'ring' ? 'transparent' : palette.mark,
          border: glyph === 'ring' ? `1.5px solid ${palette.mark}` : undefined,
        }}
      />
      {label}
    </span>
  );
}

/** A workspace name. The square remains a quick visual cue while `IdentityRow` makes the role
 *  explicit instead of leaving the value as an unexplained label. */
function NameChip({ name, tone }: { name: string; tone: 'neutral' | 'brand' }) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        fontSize: 12.5,
        fontWeight: 600,
        minWidth: 0,
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: 9,
          height: 9,
          flex: 'none',
          borderRadius: 2.5,
          background: tone === 'brand' ? 'var(--brand)' : 'var(--text-3)',
        }}
      />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {name}
      </span>
    </span>
  );
}

function IdentityRow({
  label,
  name,
  tone,
  action,
}: {
  label: string;
  name: string;
  tone: 'neutral' | 'brand';
  /** A link at the row's end, such as the Workspace row's Move…. */
  action?: ReactNode;
}) {
  const { t } = useLocale();
  return (
    <div
      aria-label={t('projects.projectLabelledValue', { label, name })}
      style={{
        display: 'grid',
        gridTemplateColumns: action ? '72px minmax(0, 1fr) auto' : '72px minmax(0, 1fr)',
        alignItems: 'center',
        gap: 8,
        minWidth: 0,
      }}
    >
      <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{label}</span>
      <NameChip name={name} tone={tone} />
      {action}
    </div>
  );
}

const BODY: CSSProperties = { fontSize: 13.5, lineHeight: 1.62, color: 'var(--text-2)' };
const MUTED: CSSProperties = { fontSize: 12, lineHeight: 1.6, color: 'var(--text-3)' };
const ACTIONS: CSSProperties = { display: 'flex', gap: 8, marginTop: 'auto', paddingTop: 14 };

/** The one sentence and the one fix that `refusalDetail` picks out. `WORKSPACE_FORGOTTEN` has no
 *  workspace to name — the id was hard-deleted — which is exactly why it has no fix to offer. */
function unavailableCopy(
  detail: CoordinatorRefusalDetail | null,
  workspaceName: string | null,
  requiredAction: string | null,
  t: TranslateFn,
  segments: ReturnType<typeof useLocale>['segments'],
): { sentence: ReactNode; fix: { label: string; action: CoordinatorAction } | null } {
  const bold = { 0: (children: ReactNode) => <b style={{ color: 'var(--text-1)' }}>{children}</b> };
  const fixLabel = coordinatorFixLabel(t);
  switch (detail) {
    case 'WORKSPACE_DISABLED':
      return {
        sentence: workspaceName
          ? renderSegments(segments('projects.projectUnavailableDisabled', { workspace: workspaceName }), bold)
          : t('projects.projectUnavailableDisabledUnnamed'),
        fix: workspaceName ? { label: fixLabel.WORKSPACE_DISABLED(workspaceName), action: 'enable-workspace' } : null,
      };
    case 'WORKSPACE_TRASHED':
      return {
        sentence: workspaceName
          ? renderSegments(segments('projects.projectUnavailableTrashed', { workspace: workspaceName }), bold)
          : t('projects.projectUnavailableTrashedUnnamed'),
        fix: workspaceName ? { label: fixLabel.WORKSPACE_TRASHED(workspaceName), action: 'restore-workspace' } : null,
      };
    case 'WORKSPACE_UNBOUND':
      return {
        sentence: workspaceName
          ? renderSegments(segments('projects.projectUnavailableUnbound', { workspace: workspaceName }), bold)
          : t('projects.projectUnavailableUnboundUnnamed'),
        fix: workspaceName ? { label: fixLabel.WORKSPACE_UNBOUND(workspaceName), action: 'bind-workspace' } : null,
      };
    case 'WORKSPACE_FORGOTTEN':
      return {
        sentence: <>{t('projects.projectUnavailableForgotten')}</>,
        fix: null,
      };
    default:
      // A refusal this build does not know by name still gets the server's own sentence rather
      // than a shrug.
      return { sentence: <>{requiredAction ?? t('projects.projectUnavailableNow')}</>, fix: null };
  }
}

export function ProjectCoordinatorCard({
  status,
  layout = 'desktop',
  openTaskCount,
  onAction,
}: {
  status: CoordinatorStatus;
  layout?: CoordinatorCardLayout;
  /** Open tasks in this project. Not in the payload — the card is told, so it can say what the
   *  conversation is FOR. Omitted while the page's own tally is still loading. */
  openTaskCount?: number;
  onAction?: (action: CoordinatorAction) => void;
}) {
  const { t } = useLocale();
  const { coordination } = status;
  const session = coordination.session;
  // The state the payload's four do not separate, because it is a property of the CONVERSATION and
  // not of the pointer: `state` stays LIVE for a coordinator somebody completed. Reading it off
  // `lifecycleState` is what keeps a finished conversation from being drawn as one that is merely
  // between turns — the run state alone says AWAITING_INPUT or ENDED, which reads "Idle", as though
  // a conversation that is over could still be picked up.
  const finished =
    status.state === 'LIVE' && session?.lifecycleState === SessionLifecycleState.COMPLETED;
  const live = status.state === 'LIVE' && session && !finished ? liveSubState(session, t) : null;

  const needsYou = live !== null && (session?.pendingApprovals ?? 0) > 0;

  const pill: { label: string; tone: Tone; glyph: Glyph } =
    live
    ?? (finished
      ? { label: t('common.statusCompleted'), tone: 'neutral', glyph: 'diamond' }
      : status.state === 'NEVER_OPENED'
        ? { label: t('projects.projectCoordinatorNotStarted'), tone: 'neutral', glyph: 'ring' }
        : status.state === 'TRASHED'
          ? { label: t('projects.projectCoordinatorDeleted'), tone: 'neutral', glyph: 'diamond' }
          : { label: t('projects.projectCoordinatorUnavailable'), tone: 'error', glyph: 'diamond' });

  // The whole card used to turn amber while it needed a reply, then sat beside a second amber
  // dispatch warning. A slim semantic accent preserves the state without making two large warning
  // surfaces compete. An actual refusal still owns the full error surface because no press can
  // succeed until it is repaired.
  const unavailableSurface = status.state === 'UNAVAILABLE' ? TONES.error : null;
  const liveAccent = live && live.tone !== 'neutral' ? TONES[live.tone] : null;

  // The project page's coordinator row: a conversation that exists, live or completed, is one line
  // under the status — where it runs, its state, and the same split button. Every other state (never
  // opened, in Trash, cannot be opened) keeps the whole card, because each of those is a fix the
  // owner has to make and the card is where its sentence and its button already are.
  if (layout === 'row' && status.state === 'LIVE' && session) {
    return (
      <LiveRow
        session={session}
        coordination={coordination}
        pill={pill}
        accent={liveAccent?.mark ?? null}
        needsYou={needsYou}
        finished={finished}
        onAction={onAction}
      />
    );
  }

  return (
    <section
      data-state={status.state}
      data-layout={layout}
      aria-label={t('projects.projectCoordinator')}
      style={{
        boxSizing: 'border-box',
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: unavailableSurface ? unavailableSurface.bg : 'var(--bg-raised)',
        border: `1px solid ${unavailableSurface ? unavailableSurface.border : 'var(--border-subtle)'}`,
        boxShadow: liveAccent ? `inset 3px 0 0 ${liveAccent.mark}` : undefined,
        borderRadius: 10,
        padding: '18px 18px 16px',
      }}
    >
      <header
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}
      >
        <span style={{ fontSize: 16, fontWeight: 600, letterSpacing: '-0.01em', color: 'var(--text-1)' }}>
          {t('projects.projectCoordinator')}
        </span>
        <StatusPill {...pill} />
      </header>

      {status.state === 'NEVER_OPENED' ? (
        <NeverOpened status={status} onAction={onAction} />
      ) : status.state === 'LIVE' && session ? (
        <Live
          session={session}
          coordination={coordination}
          readAt={status.readAt}
          openTaskCount={openTaskCount}
          needsYou={needsYou}
          finished={finished}
          onAction={onAction}
        />
      ) : status.state === 'TRASHED' ? (
        <Trashed status={status} onAction={onAction} />
      ) : (
        <Unavailable status={status} onAction={onAction} />
      )}
    </section>
  );
}

/** Nothing has ever coordinated this project. The fact that has to land before the button does is
 *  that the first press decides the workspace forever. */
function NeverOpened({
  status,
  onAction,
}: {
  status: CoordinatorStatus;
  onAction?: (action: CoordinatorAction) => void;
}) {
  const { t, segments } = useLocale();
  const { landing, refusalCode, refusalDetail, requiredAction } = status.openability;
  const noLanding = refusalCode === 'NO_LANDING_WORKSPACE' || !landing.workspaceName;

  return (
    <>
      <p style={{ ...BODY, margin: '10px 0 0' }}>
        {renderSegments(segments('projects.projectCoordinatorPurpose'), {
          0: (children) => <b style={{ color: 'var(--text-1)', fontWeight: 600 }}>{children}</b>,
        })}
      </p>

      <div
        style={{
          background: 'var(--fill-inset)',
          borderRadius: 8,
          padding: '11px 12px',
          margin: '12px 0 0',
        }}
      >
        {noLanding ? (
          // Nothing to borrow: no task here has an assignee. Said before the press rather than as
          // the 400 after it — and said in the words of the choice the reader is being offered,
          // because the server's own sentence is addressed to a caller who can pass a field.
          <p style={{ ...BODY, margin: 0 }}>
            {refusalDetail === 'NO_TASK_ASSIGNEE'
              ? t('projects.projectCoordinatorNoAssignee')
              : requiredAction ?? t('projects.projectCoordinatorNoWorkspace')}
          </p>
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <span style={{ fontSize: 12.5, color: 'var(--text-2)' }}>{t('projects.projectCoordinatorOpensIn')}</span>
                <NameChip name={landing.workspaceName as string} tone="neutral" />
              </span>
              <Button variant="link" size="small" style={{ padding: 0, height: 'auto' }} onClick={() => onAction?.('change-workspace')}>
                {t('projects.projectChangeLink')}
              </Button>
            </div>
            <p style={{ ...MUTED, margin: '5px 0 0' }}>
              {t('projects.projectCoordinatorMoveLater')}
            </p>
          </>
        )}
      </div>

      <div style={ACTIONS}>
        {noLanding ? (
          // Not a disabled Start: the press would 400, and what clears that refusal is naming a
          // workspace, which is a thing this card can ask for. The name travels with the open,
          // so this button decides the landing and opens the conversation in one press.
          <Button variant="primary" style={{ width: '100%' }} onClick={() => onAction?.('change-workspace')}>
            {t('projects.projectChooseWorkspace')}
          </Button>
        ) : (
          <Button variant="primary" style={{ width: '100%' }} onClick={() => onAction?.('start')}>
            {t('projects.projectStartCoordinator')}
          </Button>
        )}
      </div>
    </>
  );
}

/** The conversation exists and is reachable: what it is doing, who is doing it and where, and what
 *  is waiting on it. */
function Live({
  session,
  coordination,
  readAt,
  openTaskCount,
  needsYou,
  finished,
  onAction,
}: {
  session: CoordinatorSession;
  coordination: CoordinatorStatus['coordination'];
  readAt: string;
  openTaskCount?: number;
  /** Something in this conversation waits on the reader: `session.pendingApprovals` of it. */
  needsYou: boolean;
  /** The conversation was COMPLETED. It is still this project's coordinator and still readable —
   *  what changed is that it is over, so the card offers the next one instead of a reply. */
  finished: boolean;
  onAction?: (action: CoordinatorAction) => void;
}) {
  const { t, segments } = useLocale();
  const age = lastActive(session, readAt, t);
  const which = t('projects.projectCoordinatorNth', { nth: nth(coordination.coordinatorGeneration, t) });
  const dispatchCopy =
    typeof openTaskCount !== 'number'
      ? t('projects.projectDispatchUnknown')
      : openTaskCount === 0
        ? t('projects.projectDispatchNone')
        : t('projects.projectDispatchOpen', { count: openTaskCount });
  // The same tally, said the other way round. "Coordinated from this conversation" is what the open
  // card claims and it is no longer true here: nothing is being coordinated from a conversation that
  // is over — the work is merely still POINTED at it, which is the reason to start the next one.
  const finishedCopy =
    typeof openTaskCount !== 'number'
      ? t('projects.projectFinishedUnknown')
      : openTaskCount === 0
        ? t('projects.projectFinishedNone')
        : t('projects.projectFinishedOpen', { count: openTaskCount });

  return (
    <>
      <p style={{ margin: '10px 0 0', fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>
        {session.title}
      </p>
      <p style={{ ...MUTED, margin: '3px 0 0' }}>{age ? `${age} · ${which}` : which}</p>

      {finished ? (
        // The same sentence the TRASHED card makes before its Start button, and for the same
        // reason: the press below does not carry this conversation over. What differs is that this
        // one is not going anywhere — it stays where it is, out of the coordinator's seat.
        <p style={{ ...BODY, margin: '10px 0 0' }}>
          {renderSegments(segments('projects.projectFinishedReplace'), {
            0: (children) => <b style={{ color: 'var(--text-1)', fontWeight: 600 }}>{children}</b>,
          })}
        </p>
      ) : null}

      <div style={{ height: 1, background: 'var(--border-subtle)', margin: '12px 0' }} />

      <div style={{ display: 'grid', gap: 7 }}>
        {coordination.workspaceName ? (
          <IdentityRow
            label={t('common.workspace')}
            name={coordination.workspaceName}
            tone="neutral"
            action={
              <Button variant="link" size="small" style={{ padding: 0, height: 'auto' }} onClick={() => onAction?.('change-coordinator-workspace')}>
                {t('projects.projectChangeLink')}
              </Button>
            }
          />
        ) : null}
      </div>

      {/* Whether Orbit's last word got through, and how much of today's own initiative is left
          (§7.2 V7, mock 2 ③). Under the workspace because they are the same kind of fact — what
          this conversation IS — and above the dispatch box, which is about the work. A server that
          does not report them draws neither row rather than two zeroes. */}
      {coordination.wakeups && coordination.fuse ? (
        <CoordinatorProgressRows
          wakeups={coordination.wakeups}
          fuse={coordination.fuse}
          now={Date.parse(readAt)}
        />
      ) : null}

      <div
        style={{
          marginTop: 12,
          padding: '10px 12px',
          borderRadius: 8,
          background: 'var(--fill-inset)',
        }}
      >
        <div style={{ fontSize: 11.5, lineHeight: 1.4, color: 'var(--text-3)', marginBottom: 2 }}>
          {/* Not "Completed" a second time — the pill says that. What this box is for is the work
              standing behind the conversation, which is the reason to start the next one. */}
          {finished ? t('projects.projectOpenWork') : t('projects.projectManualDispatch')}
        </div>
        <div style={{ ...BODY, lineHeight: 1.5 }}>{finished ? finishedCopy : dispatchCopy}</div>
      </div>

      <div style={ACTIONS}>
        {/*
          ONE control in every state of a reachable conversation, rather than a button here and two
          buttons there: what the card offers stops moving around as the conversation's state
          changes, and the way to the next coordinator is in the same place whether or not this one
          is finished.

          The lead press is the safe one — go to the conversation. Starting the next coordinator is
          a ONE-WAY door (the pointer moves, the generation advances, and an open conversation is
          completed on the way), so it sits behind the caret, where it is chosen rather than hit.
          The menu states the consequence, and the page asks again before ending a live one.
        */}
        <CoordinatorSplit needsYou={needsYou} pending={session.pendingApprovals} finished={finished} onAction={onAction} />
      </div>
    </>
  );
}

/**
 * The pointer names a conversation in Trash, or one that was purged out of it.
 *
 * The button deliberately does not say *Open*: there is nothing to open, and the old spelling is
 * how a whole project's discussion used to disappear behind a blank new session.
 */
function Trashed({
  status,
  onAction,
}: {
  status: CoordinatorStatus;
  onAction?: (action: CoordinatorAction) => void;
}) {
  const { t, segments } = useLocale();
  const { coordination, openability } = status;
  const restorable = coordination.sessionId !== null;
  const title = coordination.session?.title;

  return (
    <>
      <p style={{ ...BODY, margin: '10px 0 0' }}>
        {restorable && title ? t('projects.projectCoordinatorInTrash', { title }) : t('projects.projectCoordinatorGone')}{' '}
        {renderSegments(segments('projects.projectCoordinatorNoCarryOver'), {
          0: (children) => <b style={{ color: 'var(--text-1)', fontWeight: 600 }}>{children}</b>,
        })}
      </p>

      {openability.landing.workspaceName ? (
        <p style={{ ...MUTED, margin: '8px 0 0' }}>
          {t('projects.projectReplacementOpensIn', { workspace: openability.landing.workspaceName })}{' '}
          <Button variant="link" size="small" style={{ padding: 0, height: 'auto' }} onClick={() => onAction?.('change-coordinator-workspace')}>
            {t('projects.projectChangeLink')}
          </Button>
        </p>
      ) : null}

      <div style={ACTIONS}>
        <Button variant="primary" style={{ flex: 1 }} onClick={() => onAction?.('start')}>
          {t('projects.projectStartNthCoordinator', { nth: nth(coordination.coordinatorGeneration, t, 2) })}
        </Button>
        {restorable ? <Button onClick={() => onAction?.('restore-session')}>{t('projects.projectRestoreSession')}</Button> : null}
      </div>
    </>
  );
}

/**
 * The landing is unusable, so no press can succeed.
 *
 * No *Retry*: the refusal is a property of committed rows, and pressing again returns the same 409
 * forever. Two ways out instead — repair the workspace this project is bound to, or start the
 * next coordinator in a different one.
 */
function Unavailable({
  status,
  onAction,
}: {
  status: CoordinatorStatus;
  onAction?: (action: CoordinatorAction) => void;
}) {
  const { t, segments } = useLocale();
  const { coordination, openability } = status;
  const { sentence, fix } = unavailableCopy(
    openability.refusalDetail,
    coordination.workspaceName,
    openability.requiredAction, t, segments,
  );

  return (
    <>
      <p style={{ ...BODY, margin: '10px 0 0', color: 'var(--text-1)' }}>{sentence}</p>

      <div style={ACTIONS}>
        {fix ? (
          <Button variant="primary" size="small" onClick={() => onAction?.(fix.action)}>
            {fix.label}
          </Button>
        ) : null}
        <Button size="small" onClick={() => onAction?.('change-coordinator-workspace')}>
          {changeCopy(t).button}
        </Button>
      </div>
    </>
  );
}

/** A coordinator conversation that exists, as the project page's one-line row. */
function LiveRow({
  session,
  coordination,
  pill,
  accent,
  needsYou,
  finished,
  onAction,
}: {
  session: CoordinatorSession;
  coordination: CoordinatorStatus['coordination'];
  pill: { label: string; tone: Tone; glyph: Glyph };
  accent: string | null;
  needsYou: boolean;
  finished: boolean;
  onAction?: (action: CoordinatorAction) => void;
}) {
  const { t } = useLocale();
  return (
    <section
      data-state="LIVE"
      data-layout="row"
      aria-label={t('projects.projectCoordinator')}
      className="project-coordinator-row"
      style={{ boxShadow: accent ? `inset 3px 0 0 ${accent}` : undefined }}
    >
      <span style={{ ...MUTED, fontSize: 13 }}>{t('projects.projectCoordinator')}</span>
      {coordination.workspaceName ? <NameChip name={coordination.workspaceName} tone="neutral" /> : null}
      <StatusPill {...pill} />
      <span className="project-coordinator-row-title" title={session.title}>{session.title}</span>
      <CoordinatorSplit
        needsYou={needsYou}
        pending={session.pendingApprovals}
        finished={finished}
        changeWorkspace
        onAction={onAction}
      />
    </section>
  );
}

/**
 * The one control a reachable conversation offers, on the card and on the row alike. The lead press
 * is the safe one — go to the conversation, or review what it waits on. Starting the next
 * coordinator is a one-way door (the pointer moves, the generation advances, and an open
 * conversation is completed on the way), so it sits behind the caret, where it is chosen rather than
 * hit; the menu states the consequence, and the page asks again before ending a live one. On the row
 * the caret also holds Change workspace…, which the card keeps as its Workspace row's link.
 */
function CoordinatorSplit({
  needsYou,
  pending,
  finished,
  changeWorkspace = false,
  onAction,
}: {
  needsYou: boolean;
  pending: number;
  finished: boolean;
  changeWorkspace?: boolean;
  onAction?: (action: CoordinatorAction) => void;
}) {
  const { t } = useLocale();
  const item = (title: string, line: string) => (
    <div style={{ padding: '3px 0', maxWidth: 300 }}>
      <div style={{ fontSize: 13.5, fontWeight: 600 }}>{title}</div>
      <div style={{ ...MUTED, whiteSpace: 'normal' }}>{line}</div>
    </div>
  );
  return (
    <div className="project-coordinator-split">
      <Button variant="primary" className="project-coordinator-lead" style={{ flex: 1 }} onClick={() => onAction?.('open')}>
        {finished || !needsYou ? t('projects.projectOpenCoordinator') : t('projects.projectReviewRequests', { count: pending })}
      </Button>
      <Menu
        align="end"
        popupStyle={{ width: 330 }}
        items={[
          ...(changeWorkspace
            ? [{
                key: 'change-workspace',
                textValue: changeCopy(t).button,
                label: item(changeCopy(t).button, changeCopy(t).foot),
                onSelect: () => onAction?.('change-coordinator-workspace'),
              }]
            : []),
          {
            key: 'replace',
            textValue: t('sessions.composerNewCoordinator'),
            label: item(
              t('sessions.composerNewCoordinator'),
              finished
                ? t('projects.projectSplitReplaceFinished')
                : t('projects.projectSplitReplaceOpen'),
            ),
            onSelect: () => onAction?.('replace'),
          },
        ]}
        trigger={<Button variant="primary" className="project-coordinator-caret" aria-label={t('projects.projectMoreCoordinatorActions')} icon={<DownOutlined />} />}
      />
    </div>
  );
}
