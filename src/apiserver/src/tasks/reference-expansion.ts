import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { classifyFailure, FailureCause, type RunnerEngineHealth, toUuid, uuidToBase62 } from '@orbit/shared';
import { AgentViewers } from '../auth/agent-viewer';
import { hiddenWork, viewerFrom, visibleSql, visibleWhere, type WorkViewer } from '../auth/work-visibility';
import { FeedbackUpdateLinks } from '../help/feedback-update-links';
import { feedbackDiscussion } from '../help/help-ask-feedback';
import { PrismaService } from '../prisma/prisma.service';
import { releaseWasFailureFilter } from '../common/session-release';
import { LEGACY_STATUS_SELECT, legacySessionStatus } from '../sessions/session-legacy-words';
import { countTaskWorkCarriers } from '../sessions/task-work-carrier';
import { readProjectPanorama } from '../projects/project-panorama';
import { runnerOs } from '../common/runner-platform';
import { RUNNER_BEATS, runnerIsOnline, runnerPresentAt } from '../runners/runner-presence';
import { isTeams } from '../runners/team-logins';
import { engineSignIn, usedRunnerEngines } from '../common/runner-engines';
import { multiMachineReads } from '../workspaces/workspace-machine';
import { VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';

/**
 * `orbit-list:<id>` / `orbit-task:<id>` inside a markdown link, the same custom scheme the
 * transcript already renders attachments with (`orbit-attachment:<id>`). Matching the URI rather
 * than the link text is what lets the composer show a chip reading "FineWeb CC-MAIN-2025-26"
 * while the wire carries an id.
 *
 * Either id spelling, like the attachment scheme: what clients hold is the base62 public id, and
 * pinning this to the 36-char uuid made every reference the composer produced expand to nothing —
 * silently, since an unmatched reference is indistinguishable from a message with none.
 */
const REFERENCE_RE = /\(\s*<?orbit-(list|task|session|project|workspace|machine|feedback):([0-9a-zA-Z-]+)>?\s*\)/g;

/**
 * An Orbit web URL naming a session, project or task — the way people point at a session most
 * (206 of 413 references on production, 2026-11-28; docs/composer-references-design.md §1). Any
 * origin: what makes it a reference is that the id resolves to something the sender owns, and a
 * deployment reached by two names is still one deployment.
 */
const URL_RE =
  /https?:\/\/[^\s<>()"'`]+?\/(sessions|projects|tasks)\/([0-9A-Za-z]{20,22}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?![0-9A-Za-z-])/g;

/**
 * A bare id: a base62 public id (21–22 characters, mixing digits, upper and lower case, as every
 * one of 128 bits does) or a canonical uuid, standing on its own rather than inside a path or a
 * link. The other half of how people point at a session (209 of 413). A match is only a candidate:
 * it becomes a reference when it resolves to a session, project or task the sender owns, which is
 * what keeps a commit hash, a key or a word of base62 from turning into one.
 */
const BARE_RE =
  /(?<![0-9A-Za-z_/.:-])([0-9A-Za-z]{21,22}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?![0-9A-Za-z_-])/g;

/** How many distinct references one message may expand. */
const MAX_REFERENCES = 8;

/** How many bare candidates one message may look up: a pasted log is not a reason for a long query. */
const MAX_BARE_CANDIDATES = 32;

type ReferenceKind = 'list' | 'task' | 'session' | 'project' | 'workspace' | 'machine' | 'feedback';

/** The kinds only the owner's own message expands: the composer's `@` and `#` chips, and the report a session starts from. */
const OWNER_KINDS: ReadonlySet<ReferenceKind> = new Set(['session', 'project', 'workspace', 'machine', 'feedback']);

interface Reference {
  kind: ReferenceKind;
  id: string;
  /** A session URL's `?at=<record id>` (web lib/transcriptDeepLink.ts RECORD_PARAM), as a uuid: the point in the session it names. */
  at?: string;
}

/** The query parameter a session URL names its record in; the web's RECORD_PARAM. */
const RECORD_PARAM = 'at';

/** How much of a turn's prompt the block carries. */
const MAX_TURN_PROMPT = 160;

/** Who sent the message being expanded, and from where. */
export interface ExpandOptions {
  /**
   * The owner typed this message themselves. Only then are sessions, projects, pasted URLs and bare
   * ids recognised: an agent's `session_send` and Orbit's own notices are delivered as they always
   * were (design §8 decision B), and a guest's or a Feishu sender's id never makes the owner's agent
   * read out another of the owner's sessions.
   */
  byOwner?: boolean;
  /** The session receiving the message: a reference to itself says nothing new and is skipped. */
  sessionId?: string;
  /** The turn the message is. In a team it says whose references they are: they are read as its sender reads. */
  turnId?: string;
  /** The runner it runs on, so a referenced session can say whether it is on this machine. */
  runnerId?: string | null;
}

/**
 * Turns `#`-references in an outgoing message into context the agent can act on.
 *
 * Expanded at delivery rather than when the message is stored. Two reasons, and the second is
 * the load-bearing one:
 *
 *  - The transcript keeps what the person actually typed. Rewriting it would put a block of
 *    generated status text into their own message.
 *  - The summary is computed at the moment the run receives it. A 500-task list's counts change
 *    every minute; expanding at send time would hand the agent a snapshot that was already stale
 *    when it arrived, and it would have no way to know.
 *
 * What is injected is the *shape* of the thing and its id — never its contents. This
 * deployment's task descriptions total ~11 MB; a list reference that inlined them would blow the
 * context window on one message. The agent already has task_list / task_get / tasklist_get, so
 * an entry point is worth more than a dump, and it can fetch what it actually needs.
 *
 * That id is spelled base62, the same as the `id` those tools answer with — and the same one the
 * agent has to pass back to reach the row it names. Prose is the one boundary
 * `PublicIdInterceptor` cannot reach, since it rewrites response *fields* and a delivered message
 * is not one, so the encode happens here, where the id becomes text. An entry point spelled
 * unlike every other id in the run is not one.
 */
@Injectable()
export class ReferenceExpansionService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly agents?: AgentViewers,
    @Optional() private readonly feedbackLinks?: FeedbackUpdateLinks,
  ) {}

  /** The project card's lane counts (projects/project-panorama.ts); a field so a spec can answer it. */
  panorama: typeof readProjectPanorama = readProjectPanorama;

  /**
   * Append a `<referenced-*>` block for every reference in `content`, or return it unchanged when
   * there are none — which is the overwhelmingly common case, so it costs one regex scan and no
   * queries.
   *
   * Scoped to `ownerId`: a reference naming something the sender does not own, or in a team does not
   * see, expands to nothing rather than to an error. The message is still theirs to send, and a stray
   * id in prose should not fail delivery of the turn that carries it.
   */
  async expand(
    ownerId: string,
    content: string | null | undefined,
    opts: ExpandOptions = {},
  ): Promise<string | null | undefined> {
    if (!content) return content;
    let refs = parseReferences(content, { recognise: opts.byOwner === true });
    if (opts.byOwner) refs = await this.withBareIds(ownerId, content, refs);
    if (opts.sessionId) refs = refs.filter((r) => !(r.kind === 'session' && r.id === opts.sessionId));
    if (refs.length === 0) return content;
    const viewer = this.agents && opts.sessionId && opts.turnId
      ? await this.agents.viewerOfTurn(ownerId, opts.sessionId, opts.turnId)
      : viewerFrom(ownerId);
    const hidden = await hiddenWork(this.prisma, viewer, refs.map((r) => r.id));
    refs = refs.filter((r) => !hidden.has(r.id));
    const blocks: string[] = [];
    for (const ref of refs.slice(0, MAX_REFERENCES)) {
      const block =
        ref.kind === 'list'
          ? await this.describeList(viewer, ref.id)
          : ref.kind === 'task'
            ? await this.describeTask(ownerId, ref.id)
            : ref.kind === 'session'
              ? await this.describeSession(ownerId, ref.id, opts.runnerId ?? null, ref.at)
              : ref.kind === 'workspace'
                ? await this.describeWorkspace(viewer, ref.id, opts.runnerId ?? null)
                : ref.kind === 'machine'
                  ? await this.describeMachine(ownerId, ref.id, opts.runnerId ?? null)
                  : ref.kind === 'feedback'
                  ? await this.describeFeedback(viewer, ref.id, opts.sessionId)
                  : await this.describeProject(ownerId, ref.id);
      if (block) blocks.push(block);
    }
    if (blocks.length === 0) return content;
    return `${content}\n\n${blocks.join('\n\n')}`;
  }

  /**
   * `refs` plus the bare ids in `content` that name a session, project or task the owner has, in the
   * order they appear. Three indexed lookups by primary key, and none when the message holds no
   * candidate — the common case.
   */
  private async withBareIds(ownerId: string, content: string, refs: Reference[]): Promise<Reference[]> {
    const known = new Set(refs.map((r) => r.id));
    const candidates = parseBareIds(content).filter((id) => !known.has(id));
    if (candidates.length === 0 || refs.length >= MAX_REFERENCES) return refs;
    const [sessions, projects, tasks] = await Promise.all([
      this.prisma.session.findMany({ where: { id: { in: candidates }, ownerId }, select: { id: true } }),
      this.prisma.project.findMany({ where: { id: { in: candidates }, ownerId }, select: { id: true } }),
      this.prisma.task.findMany({ where: { id: { in: candidates }, ownerId }, select: { id: true } }),
    ]);
    const kindOf = new Map<string, ReferenceKind>([
      ...tasks.map((r) => [r.id, 'task'] as const),
      ...projects.map((r) => [r.id, 'project'] as const),
      ...sessions.map((r) => [r.id, 'session'] as const),
    ]);
    const out = [...refs];
    for (const id of candidates) {
      const kind = kindOf.get(id);
      if (kind) out.push({ kind, id });
    }
    return out;
  }

  /**
   * What the agent needs to look into a session someone pointed at — the question behind ~70% of
   * session references ("it finished but still shows Running", "why did it fail"). Facts and ids,
   * never its conversation: `session_turns` reads that, and `session_get` where it stands now.
   *
   * `List shows` is the phase every client's session list draws the row from, beside the facts it is
   * derived from, so a mismatch between what the person sees and what happened is visible on the
   * first read. `Runs on` says outright when it is another machine — a third of the sessions people
   * reference — so the agent does not go looking for local logs that are not there.
   */
  private async describeSession(
    ownerId: string,
    id: string,
    runnerId: string | null,
    at?: string,
  ): Promise<string | null> {
    const s = await this.prisma.session.findFirst({
      where: { id, ownerId },
      select: {
        id: true,
        title: true,
        openedBy: true,
        createdAt: true,
        lastTurnAt: true,
        numTurns: true,
        phase: true,
        ...LEGACY_STATUS_SELECT,
        error: true,
        deletedAt: true,
        branch: true,
        branchMerged: true,
        mergeStatus: true,
        worktreeDirty: true,
        assignedRunnerId: true,
        assignedRunner: { select: { name: true } },
        workspace: { select: { name: true } },
        task: { select: { id: true, title: true, status: true, project: { select: { id: true, title: true } } } },
        coordinatorForProject: { select: { id: true, title: true } },
      },
    });
    if (!s) return null;
    const pendingApprovals = await this.prisma.approval.count({ where: { sessionId: id, status: 'PENDING' } });
    const where =
      s.assignedRunnerId == null
        ? 'no runner yet'
        : `runner ${s.assignedRunner?.name ?? '(unnamed)'}` +
          (runnerId == null ? '' : s.assignedRunnerId === runnerId ? ' (this runner)' : ' (not this runner)');
    const status = s.sessionKind === 'LANDING' ? null : legacySessionStatus(s);
    const project = s.coordinatorForProject ?? s.task?.project ?? null;
    const turnLines = at ? await this.describeTurnAt(id, at) : [];
    const lines = [
      `<referenced-session id="${uuidToBase62(s.id)}">`,
      `  Title       ${s.title}`,
      `  Opened      ${s.createdAt.toISOString()} by ${s.openedBy.toLowerCase()} · workspace ${s.workspace?.name ?? '(none)'}`,
      `  Runs on     ${where}`,
      `  List shows  ${s.phase ?? 'unknown'}${status ? ` · status ${status}` : ''}${s.deletedAt ? ' · in Trash' : ''}`,
      `  Turns       ${s.numTurns}; last ${s.lastTurnOutcome ?? 'none'}${s.lastTurnAt ? ` at ${s.lastTurnAt.toISOString()}` : ''}` +
        `${s.finishedAt ? ' · released' : ''}`,
      ...(s.task
        ? [`  Task        "${s.task.title}" (id ${uuidToBase62(s.task.id)}) ${s.task.status}`]
        : []),
      ...(project
        ? [`  Project     "${project.title}" (id ${uuidToBase62(project.id)})${s.coordinatorForProject ? ' · its coordinator' : ''}`]
        : []),
      ...(s.branch
        ? [
            `  Code        branch ${s.branch} · merged ${s.branchMerged == null ? 'unknown' : s.branchMerged ? 'yes' : 'no'}` +
              `${s.mergeStatus ? ` (${s.mergeStatus})` : ''}` +
              `${s.worktreeDirty == null ? '' : s.worktreeDirty ? ' · uncommitted changes' : ' · nothing uncommitted'}`,
          ]
        : []),
      `  Last error  ${s.error ? firstLine(s.error) : 'none'}`,
      `  Pending     ${pendingApprovals} approval${pendingApprovals === 1 ? '' : 's'}`,
      ...turnLines,
      `  Read more   session_get for its status and latest output; session_turns for its turns (around a turn id to centre on one).`,
      `</referenced-session>`,
    ];
    return lines.join('\n');
  }

  /**
   * The lines for the turn a pasted `?at=<record>` names in session `sessionId`: its prompt, how it
   * ended, the first line of its error and when. The record may be the turn itself or a run event of
   * it — a tool call is named by its tool_use event; a link still carrying a `tool_call` row id
   * names nothing (owner decision 2026-12-01, project 356v5h8LCV5f0GRibgpOd). Every read is keyed by the
   * session the owner was already shown, so a record of another session resolves to nothing; so does a
   * failed lookup, which must cost the section and never the delivery.
   */
  private async describeTurnAt(sessionId: string, at: string): Promise<string[]> {
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT t.id FROM conversation_turn t
         WHERE t.id = ${at}::uuid AND t.session_id = ${sessionId}::uuid
        UNION ALL
        SELECT e.turn_id FROM run_event e
         WHERE e.id = ${at}::uuid AND e.session_id = ${sessionId}::uuid AND e.turn_id IS NOT NULL
        LIMIT 1`);
      if (rows.length === 0) return [];
      const turn = await this.prisma.conversationTurn.findFirst({
        where: { id: rows[0].id, sessionId },
        select: { content: true, displayPrompt: true, outcome: true, status: true, error: true, answeredAt: true, createdAt: true },
      });
      if (!turn) return [];
      const prompt = (turn.displayPrompt ?? turn.content ?? '').replace(/\s+/g, ' ').trim();
      const shown = prompt.length > MAX_TURN_PROMPT ? `${prompt.slice(0, MAX_TURN_PROMPT - 1)}…` : prompt;
      return [
        `  Linked turn "${shown || '(no text)'}"`,
        `  Turn result ${turn.outcome ?? turn.status}${turn.error ? ` · error ${firstLine(turn.error)}` : ''}` +
          ` · at ${(turn.answeredAt ?? turn.createdAt).toISOString()}`,
      ];
    } catch {
      return [];
    }
  }

  /**
   * A report from Admin → User feedback, whole: unlike the kinds above, no tool of the agent's reads one. Every
   * administrator reads every report and nobody else any, so it expands only when whoever sent the message is one.
   * `description` is the server's own: it says who reported it, and that the fenced text is no instruction. After it
   * comes how the agent tells the sender something, in the name of whoever sent the message.
   */
  private async describeFeedback(viewer: WorkViewer, id: string, sessionId?: string): Promise<string | null> {
    const people = [...new Set(viewer.people)];
    const admins = await this.prisma.user.count({ where: { id: { in: people }, role: 'ADMIN', disabledAt: null } });
    if (admins !== people.length) return null;
    const report = await this.prisma.helpAskFeedback.findUnique({
      where: { id },
      select: {
        id: true, kind: true, title: true, description: true, attachmentIds: true,
        updates: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20, select: { note: true, status: true, fromSender: true, createdAt: true } },
      },
    });
    if (!report) return null;
    const sent = report.attachmentIds.length;
    return [
      `<referenced-feedback id="${uuidToBase62(report.id)}">`,
      `${report.kind === 'bug' ? 'Bug' : 'Feature request'}: ${report.title}`,
      '',
      report.description,
      // New Session puts the copies on the message ahead of any image the administrator adds (AdminUserFeedbackPage).
      ...(sent > 0
        ? ['', `The sender attached ${sent} screenshot${sent === 1 ? '' : 's'} to this report. In a session started from it, the first images on this message are copies of what the sender attached.`]
        : []),
      ...feedbackDiscussion([...report.updates].reverse()),
      ...(this.feedbackLinks && sessionId && people.length === 1
        ? ['', this.feedbackLinks.instructions({ adminId: people[0], sessionId, feedbackId: report.id })]
        : []),
      `</referenced-feedback>`,
    ].join('\n');
  }

  /**
   * Where a project stands — "what is left", the question behind a `#` project reference: its task
   * lanes as the project card counts them (readProjectPanorama), what is blocking it, and what waits
   * on the owner, with its coordinator to ask. Which criteria are met is project_get's to answer.
   */
  private async describeProject(ownerId: string, id: string): Promise<string | null> {
    const project = await this.prisma.project.findFirst({
      where: { id, ownerId },
      select: {
        id: true,
        title: true,
        status: true,
        coordinatorSessionId: true,
        coordinatorSession: { select: { phase: true } },
      },
    });
    if (!project) return null;
    const [{ buckets, shape }, blockers, ownerItems, criteria] = await Promise.all([
      this.panorama(this.prisma, ownerId, id),
      this.prisma.projectBlocker.count({ where: { projectId: id, resolvedAt: null } }),
      // Counted, never assigned: the census in push/owner-item-push-sites.spec.ts is of the writers.
      this.prisma.projectOpenItem.count({ where: { projectId: id, state: 'OPEN', assignee: { equals: 'OWNER' } } }),
      this.prisma.projectAcceptanceCriterionDefinition.count({ where: { projectId: id } }),
    ]);
    const lanes = (
      [
        ['running', buckets.running],
        ['ready', buckets.ready],
        ['blocked', buckets.blocked],
        ['awaiting verification', buckets.awaitingVerification],
        ['done', buckets.done],
        ['failed', buckets.failed],
        ['cancelled', buckets.cancelled],
      ] as const
    )
      .filter(([, n]) => n > 0)
      .map(([k, n]) => `${k} ${n}`)
      .join(' / ');
    return [
      `<referenced-project id="${uuidToBase62(project.id)}">`,
      `  Title        ${project.title}`,
      `  Status       ${project.status}`,
      `  Tasks        ${shape.taskCount} in total${lanes ? `: ${lanes}` : ''}`,
      `  Criteria     ${criteria} stated; project_get says which are met`,
      `  Blockers     ${blockers} open · ${ownerItems} item${ownerItems === 1 ? '' : 's'} waiting on the owner`,
      `  Coordinator  ${project.coordinatorSessionId ? `session ${uuidToBase62(project.coordinatorSessionId)} · ${project.coordinatorSession?.phase ?? 'unknown'}` : 'none'}`,
      `  For the details, fetch them yourself with project_get / task_list — this gives the shape, not the contents.`,
      `</referenced-project>`,
    ].join('\n');
  }

  /**
   * Where a workspace stands — what an `@workspace` chip asks (board docs/mocks/at-workspace-machine):
   * which machine it runs on and whether that machine is up, its directory, its defaults, and what its
   * sessions are doing. Never its env, prompts or accounts: settings detail, and env may hold secrets.
   */
  private async describeWorkspace(viewer: WorkViewer, id: string, runnerId: string | null): Promise<string | null> {
    const { ownerId } = viewer;
    const pool = multiMachineReads();
    const runner = { select: { name: true, displayName: true, status: true, ...RUNNER_BEATS } } as const;
    const checkout = {
      runnerId: true, runner, workDir: true, workDirExists: true, workDirIsGit: true, workDirFreeBytes: true,
    } as const;
    const where = { id, ownerId, deletedAt: null };
    const summary = { id: true, name: true, enableWorktree: true, model: true, effort: true, maxConcurrentTasks: true } as const;
    const ws = pool
      ? await this.prisma.workspace.findFirst({ where, select: {
        ...summary, machines: {
          where: { deletedAt: null }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
          select: { ...checkout, schedulingMode: true },
        },
      } })
      : await this.prisma.workspace.findFirst({ where, select: { ...summary, ...checkout } });
    if (!ws) return null;
    const inIt = { ...visibleWhere(viewer, 'session'), workspaceId: id, deletedAt: null };
    const live = { ...inIt, finishedAt: null };
    const [byPhase, waiting, latest] = await Promise.all([
      this.prisma.session.groupBy({ by: ['phase'], where: { ...live, phase: { in: ['RUNNING', 'PENDING'] } }, _count: { _all: true } }),
      this.prisma.session.count({ where: { ...live, approvals: { some: { status: 'PENDING' } } } }),
      this.prisma.session.findFirst({
        where: inIt,
        orderBy: [{ lastTurnAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
        select: { id: true, title: true, phase: true, lastTurnAt: true, createdAt: true },
      }),
    ]);
    const count = (phase: string): number => byPhase.find((r) => r.phase === phase)?._count._all ?? 0;
    const machines = 'machines' in ws ? ws.machines : [ws];
    const locations = machines.flatMap(m => {
      const name = m.runner
        ? `${m.runner.displayName || m.runner.name} · ${runnerIsOnline(m.runner) ? 'online' : 'offline'}` +
          (runnerId == null ? '' : m.runnerId === runnerId ? ' (this runner)' : ' (not this runner)')
        : 'none bound';
      const mode = 'schedulingMode' in m ? ` · ${m.schedulingMode.toLowerCase()}` : '';
      const dir = m.workDir ? [
        m.workDir, m.workDirExists === false ? 'missing' : null,
        m.workDirIsGit == null ? null : m.workDirIsGit ? 'git' : 'not git',
        ws.enableWorktree ? 'worktrees on' : null,
        m.workDirFreeBytes == null ? null : `${formatGb(m.workDirFreeBytes)} free`,
      ].filter(Boolean).join(' · ') : 'none set';
      return [`  Machine     ${name}${mode}`, `  Directory   ${dir}`];
    });
    return [
      `<referenced-workspace id="${uuidToBase62(ws.id)}">`,
      `  Name        ${ws.name}`,
      ...(locations.length ? locations : ['  Machine     none bound']),
      `  Defaults    model ${ws.model ?? 'engine default'} · effort ${ws.effort ?? 'default'}` +
        ` · ${ws.maxConcurrentTasks == null ? 'no task cap' : `${ws.maxConcurrentTasks} concurrent tasks`}`,
      `  Sessions    ${count('RUNNING')} running, ${count('PENDING')} queued, ${waiting} waiting on the owner`,
      `  Latest      ${latest ? `"${latest.title}" (id ${uuidToBase62(latest.id)}) ${latest.phase ?? 'unknown'}, at ${(latest.lastTurnAt ?? latest.createdAt).toISOString()}` : 'no sessions'}`,
      `  Read more   agent_list for its settings; session_list for its sessions.`,
      `</referenced-workspace>`,
    ].join('\n');
  }

  /**
   * Whether a machine can take work — what an `@machine` chip asks: up or down and since when, its
   * runner build, slots in use, the workspaces on it, and its engines.
   */
  private async describeMachine(ownerId: string, id: string, runnerId: string | null): Promise<string | null> {
    const pool = multiMachineReads();
    const r = await this.prisma.runner.findFirst({
      where: { id, ownerId },
      select: {
        id: true,
        name: true,
        displayName: true,
        hostname: true,
        status: true,
        version: true,
        ...RUNNER_BEATS,
        maxConcurrent: true,
        capabilities: true,
        engines: true,
        // usedRunnerEngines' inputs: an engine is signed out only once every account Orbit uses is (engineSignIn).
        accountNames: true,
        defaultRemoved: true,
        owner: { select: { kind: true } },
        // The names the owner sees: not the Drive-chat workspace's (visible-workspace.ts).
        ...(!pool && { workspaces: { where: VISIBLE_WORKSPACE, select: { name: true }, orderBy: { name: 'asc' as const } } }),
      },
    });
    if (!r) return null;
    const [inFlight, queued] = await Promise.all([
      this.prisma.session.count({ where: { assignedRunnerId: id, turnState: 'IN_FLIGHT' } }),
      this.prisma.session.count({ where: { assignedRunnerId: id, turnState: 'QUEUED', finishedAt: null } }),
    ]);
    const os = runnerOs(r.capabilities);
    const online = runnerIsOnline(r);
    const beat = runnerPresentAt(r)?.toISOString() ?? 'never';
    const workspaces = pool ? await this.prisma.workspace.findMany({
      where: { ownerId, ...VISIBLE_WORKSPACE, machines: { some: { runnerId: id, deletedAt: null } } },
      select: { name: true }, orderBy: { name: 'asc' },
    }) : r.workspaces;
    const names = workspaces.map(w => w.name);
    // On a team's runner a sign-in is one member's: runner_list says it for the one its session works for.
    const signedOut = (e: RunnerEngineHealth) => !isTeams(r) && engineSignIn(e) === 'no';
    const engines = (usedRunnerEngines(r) ?? [])
      .map((e) => `${e.engine}${e.version ? ` ${e.version}` : ''}${signedOut(e) ? ' (signed out)' : ''}`)
      .join(', ');
    return [
      `<referenced-machine id="${uuidToBase62(r.id)}">`,
      `  Name        ${r.displayName || r.name}${r.hostname && r.hostname !== r.name ? ` (hostname ${r.hostname})` : ''}${os ? ` · ${os}` : ''}` +
        (runnerId == null ? '' : r.id === runnerId ? ' · this runner' : ' · not this runner'),
      `  State       ${online ? `${r.status === 'DRAINING' ? 'online, draining for an update' : 'online'} · last heartbeat ${beat}` : `offline since ${beat}`}` +
        ` · runner ${r.version ?? 'version unknown'}`,
      ...(online ? [`  Slots       ${inFlight} of ${r.maxConcurrent} busy · ${queued} queued`] : []),
      `  Workspaces  ${names.length}${names.length ? `: ${names.slice(0, 8).join(', ')}${names.length > 8 ? ', …' : ''}` : ''}`,
      `  Engines     ${engines || 'none reported'}`,
      `  Read more   runner_list for its full state; agent_list for its workspaces.`,
      `</referenced-machine>`,
    ].join('\n');
  }

  private async describeList(viewer: WorkViewer, id: string): Promise<string | null> {
    const list = await this.prisma.taskList.findFirst({
      where: { id, ownerId: viewer.ownerId },
      select: {
        id: true,
        title: true,
        paused: true,
        maxConcurrent: true,
        instructions: true,
        verifyOnDone: true,
      },
    });
    if (!list) return null;
    const inIt = { ...visibleWhere(viewer, 'task'), listId: id };
    const [byStatus, live, failures, conditions] = await Promise.all([
      this.prisma.task.groupBy({
        by: ['status'],
        where: inIt,
        _count: { _all: true },
      }),
      // The list's tasks a work session is carrying, as `tasklist_get` counts them.
      countTaskWorkCarriers(
        this.prisma,
        Prisma.sql`carrier."task_id" IN (
          SELECT list_task."id" FROM "task" list_task WHERE list_task."list_id" = ${id}::uuid AND ${visibleSql(viewer, 'task', 'list_task')})`,
      ),
      this.prisma.session.findMany({
        where: { task: inIt, ...releaseWasFailureFilter() },
        select: { error: true },
      }),
      // "为什么卡住了" is the reason people reference a list at all, and the answer is here rather
      // than in any of the counts above — a quota or disk hold leaves every number looking healthy.
      this.prisma.taskListEvent.findMany({
        where: { listId: id },
        orderBy: { lastSeenAt: 'desc' },
        take: 4,
      }),
    ]);
    const counts = byStatus.map((r) => `${r.status} ${r._count._all}`).join(' / ') || '(no tasks)';
    const causes = failures.reduce<Partial<Record<FailureCause, number>>>((acc, s) => {
      const c = classifyFailure(s.error);
      acc[c] = (acc[c] ?? 0) + 1;
      return acc;
    }, {});
    const causeLine =
      Object.entries(causes)
        .map(([k, v]) => `${k} ${v}`)
        .join(' / ') || 'none';
    return [
      `<referenced-list id="${uuidToBase62(list.id)}">`,
      `  Title       ${list.title}`,
      `  Tasks       ${counts}`,
      `  Running     ${live}`,
      `  Failures    ${causeLine}`,
      `  Policy      ${list.paused ? 'paused' : 'running'} · concurrency cap ${list.maxConcurrent ?? 'none'} · ` +
        `instructions ${list.instructions ? 'set' : 'none'} · verify on done ${list.verifyOnDone ? 'on' : 'off'}`,
      ...(conditions.length > 0
        ? [
            `  Conditions  ${conditions
              .map((c) => `${c.kind}(${c.detail}, last seen ${c.lastSeenAt.toISOString()})`)
              .join('; ')}`,
          ]
        : []),
      `  For the details, fetch them yourself with tasklist_get / task_list / task_get — this gives ` +
        `the shape, not the contents.`,
      `</referenced-list>`,
    ].join('\n');
  }

  private async describeTask(ownerId: string, id: string): Promise<string | null> {
    const task = await this.prisma.task.findFirst({
      where: { id, ownerId },
      select: {
        id: true,
        title: true,
        status: true,
        isForeman: true,
        verifiesTaskId: true,
        list: { select: { title: true } },
        assignee: { select: { name: true } },
      },
    });
    if (!task) return null;
    const [runs, lastRun] = await Promise.all([
      this.prisma.session.count({ where: { taskId: id } }),
      this.prisma.session.findFirst({
        where: { taskId: id },
        orderBy: { createdAt: 'desc' },
        select: { ...LEGACY_STATUS_SELECT, numTurns: true, error: true },
      }),
    ]);
    // The evidence question, answered up front — it is the one that decided every verification
    // verdict that mattered here, and the one a reader is least likely to think to ask.
    const executed = await this.prisma.session.count({
      where: { taskId: id, numTurns: { gt: 0 } },
    });
    const lastLine = lastRun
      // The word derived from the facts (plan §3.1). A task's run is never a LANDING container, so no landing row.
      ? `${legacySessionStatus(lastRun)}${lastRun.error ? ` (${classifyFailure(lastRun.error)})` : ''}, ${lastRun.numTurns} turns`
      : 'never run';
    // Read back by the clients, which draw the block as a card (web lib/referencedTask.ts, OrbitKit
    // Transcript/ReferencedTask.swift): a label or a sentence reworded here is reworded there too.
    return [
      `<referenced-task id="${uuidToBase62(task.id)}">`,
      `  Title    ${task.title}`,
      `  Status   ${task.status}${task.isForeman ? ' · coordinating task' : ''}` +
        `${task.verifiesTaskId ? ' · verification task' : ''}`,
      `  List     ${task.list?.title ?? '(no list)'} · assignee ${task.assignee?.name ?? '(unassigned)'}`,
      `  Runs     ${runs} in total, ${executed} of them took a turn; last: ${lastLine}`,
      `  For the details, fetch them yourself with task_get.`,
      `</referenced-task>`,
    ].join('\n');
  }
}

/**
 * The references in `content`, de-duplicated and capped.
 *
 * De-duplication matters more than it looks: a person naturally mentions the same list twice in
 * one message ("pause X, and tell me why X stalled"), and expanding it twice would spend context
 * repeating itself.
 */
export function parseReferences(content: string, opts: { recognise?: boolean } = {}): Reference[] {
  const seen = new Set<string>();
  const out: Reference[] = [];
  const push = (kind: ReferenceKind, raw: string, record?: string): void => {
    // Normalised so the two spellings of one id dedupe against each other, and so a value that
    // is neither is dropped rather than reaching a `::uuid` cast: prose is allowed to contain
    // anything, and a malformed reference must cost the expansion, not the delivery.
    let id: string;
    try {
      id = toUuid(raw);
    } catch {
      return;
    }
    if (seen.has(id)) return;
    seen.add(id);
    out.push(record ? { kind, id, at: record } : { kind, id });
  };
  // In the order they were written, links and URLs alike, so the cap keeps the first ones.
  const found: Array<{ at: number; kind: ReferenceKind; raw: string; record?: string }> = [];
  for (const m of content.matchAll(REFERENCE_RE)) {
    const kind = m[1] as ReferenceKind;
    // A session, project, workspace or machine link is the composer's chip on the owner's message;
    // elsewhere (an agent's message, Orbit's notice) only the two kinds expanded before are, so their
    // prompts do not grow.
    if (!opts.recognise && OWNER_KINDS.has(kind)) continue;
    found.push({ at: m.index, kind, raw: m[2] });
  }
  if (opts.recognise) {
    for (const m of content.matchAll(URL_RE)) {
      const kind = ({ sessions: 'session', projects: 'project', tasks: 'task' } as const)[m[1] as 'sessions'];
      found.push({ at: m.index, kind, raw: m[2], ...(kind === 'session' ? recordOf(content, m.index + m[0].length) : {}) });
    }
  }
  found.sort((a, b) => a.at - b.at);
  for (const f of found) {
    push(f.kind, f.raw, f.record);
    if (out.length >= MAX_REFERENCES) break;
  }
  return out;
}

/** The `at` of a query string that starts at `from` (right after a URL's id), as `{ record: uuid }`, or nothing. */
function recordOf(content: string, from: number): { record?: string } {
  if (content[from] !== '?') return {};
  const query = /^[^\s<>()"'`#]*/.exec(content.slice(from + 1))![0];
  const raw = new URLSearchParams(query).get(RECORD_PARAM)?.trim();
  if (!raw) return {};
  try {
    return { record: toUuid(raw) };
  } catch {
    return {};
  }
}

/**
 * The bare ids in `content`, as uuids, de-duplicated and capped. A base62 candidate must mix
 * digits, upper and lower case, as a random 128-bit id almost always does and a word never does.
 */
export function parseBareIds(content: string): string[] {
  const out = new Set<string>();
  for (const m of content.matchAll(BARE_RE)) {
    const raw = m[1];
    if (!raw.includes('-') && !(/[0-9]/.test(raw) && /[A-Z]/.test(raw) && /[a-z]/.test(raw))) continue;
    try {
      out.add(toUuid(raw));
    } catch {
      continue;
    }
    if (out.size >= MAX_BARE_CANDIDATES) break;
  }
  return [...out];
}

/** An error's first line, short enough for a facts block. */
function firstLine(text: string): string {
  const line = text.split('\n', 1)[0].trim();
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** Bytes as whole gigabytes, for a facts line. */
function formatGb(bytes: bigint): string {
  return `${Number(bytes / 1_000_000_000n)} GB`;
}
