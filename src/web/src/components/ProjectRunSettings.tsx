import { useEffect, useState, type JSX } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  DeliveryMode,
  HardGuardrailSpec,
  IntegrationLine,
  LandingAuthority,
  ProjectIntegrationView,
  ProjectLandingPolicyDto,
  ProjectPauseState,
  PromotionState,
  UpdateProjectLandingPolicyBody,
} from '@orbit/shared';
import {
  landingPolicySettingsCopy,
  landingTransportLabel,
  projectLandingPolicyQuery,
  updateProjectLandingPolicy,
} from '../lib/landingPolicy';
import { api } from '../api';
import {
  DEFAULT_MAIN_BRANCH,
  RUN_DELIVERY_ANCHOR,
  mainBranchName,
  mainBranchRef,
  runAgentPushConfirmBody,
  runAgentPushConfirmTitle,
  runAutomaticHint,
  runAutomaticHintAgentPush,
  runAutomaticHintMainNoDelivery,
  runDeliveryAgentPushHint,
  runDeliveryNeedsMainLine,
  runDeliveryPlatformHint,
  runLineLocked,
  runLineMain,
  runLineMainHint,
  runLineMainHintAgentPush,
  runMainBranchLocked,
  runMainBranchRemembers,
  runPauseHint,
  runPausedSince,
  revealRunDelivery,
  runTasksAtATime,
  shortBranch,
} from '../lib/projectStart';
import { projectPromotionQuery } from '../lib/queries';
import { cardAgo } from '../lib/cardAgo';
import { useMayWork } from '../lib/accounts';
import { useAnswersToAnother } from './accounts/WorkInCharge';
import { useLocale } from '../lib/locale';
import { MainBranchSelect } from './MainBranchSelect';
import { START_MAX_CONCURRENT_TASKS } from './StartProjectCard';
import { Alert } from './ui/Alert';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { useConfirm } from './ui/ConfirmDialog';
import { Input } from './ui/Input';
import { NumberInput } from './ui/NumberInput';
import { Radio, RadioGroup } from './ui/Radio';
import { Segmented } from './ui/Segmented';
import { Spinner } from './ui/Spinner';
import { Textarea } from './ui/Textarea';
import { useProjectIntegration } from '../lib/pollOwner';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';
import './LandingPolicy.css';

/**
 * "How it runs" — every setting the start card set, in one block on the project page once the
 * project is started (mock board3 ③④): where its tasks land, what the coordinator does, how many
 * run at once, the merge check, how long an exception waits on the coordinator, and Pause project.
 * Every project is Automatic, so the coordinator's row is a sentence with no switch
 * (docs/mocks/all-projects-automatic ①), and the summary opens with where the work lands (②).
 *
 * ONE PLACE PER QUESTION. The line, the merge check and the escalation window used to sit behind
 * the integration row's "Integration settings" disclosure — which was not drawn at all until a line
 * had been decided, so a line could not be chosen before the default rule chose it. A question the start card asked is changed here
 * afterwards, and nowhere else.
 *
 * THE LINE IS THE ONE THING THAT LOCKS. Once anything has integrated, moving the line would orphan
 * what is already on it — the server refuses it 409 `INTEGRATION_LINE_LOCKED`, and so does a
 * database trigger (L4) — so the choice is drawn read-only with the reason written out. Until then
 * it can be chosen, a line nobody has decided included.
 *
 * HOW THE WORK REACHES MAIN DOES NOT LOCK (§10.5 O-L1). Orbit lands it, or the agent pushes it there
 * itself — which only a main line takes: on a project branch, or a line nobody decided, the agent's
 * way is drawn but not offered, with the reason (the door's 409 `DELIVERY_MODE_NEEDS_MAIN_LINE`), and a
 * line moved off main takes the delivery back to Orbit's in the same write.
 *
 * WHAT A SAVE WRITES, AND WHERE. The line, the merge check, the delivery mode and the escalation
 * window are the integration door's (`PATCH /projects/:id/integration`); the concurrency limit is
 * the authorization set's (`PATCH /projects/:id` with `maxConcurrentTasks`), fenced against the
 * `configRevision` this block was drawn from. Only what was changed is sent. Pause project is not a
 * setting but a press: it stops the project moving at once (`POST /projects/:id/pause`), and
 * Resume project undoes it.
 */

/** A merge into main the owner may still be asked, or has answered and is under way: what switching
 *  to the agent's way leaves standing, and so the one case the switch asks first. */
const LIVE_PROMOTION_STATES: readonly PromotionState[] = ['CHECKING', 'READY', 'CONFIRMED', 'RECHECKING'];

/**
 * What `PATCH /projects/:id/integration` accepts (§1.2 L5). Sent as one object so the server
 * validates the whole choice at once.
 */
interface IntegrationSettingsBody {
  line?: IntegrationLine;
  /** The main branch as a full ref; sent only while the line can still move (L4 locks both). */
  upstreamRef?: string;
  /** How the work reaches main (§10.5 O-L1); AGENT_PUSH only with a main line. */
  deliveryMode?: DeliveryMode;
}

function updateProjectIntegration(
  projectId: string,
  settings: IntegrationSettingsBody,
): Promise<ProjectIntegrationView> {
  return api<ProjectIntegrationView>(
    `/projects/${encodeURIComponent(projectId)}/integration`,
    { method: 'PATCH', body: settings },
  );
}

/** The concurrency limit, as the project's own PATCH takes it. */
interface AuthorizationBody {
  maxConcurrentTasks?: number;
  expectedConfigRevision: string;
}

function updateProjectAuthorization(projectId: string, body: AuthorizationBody): Promise<unknown> {
  return api(`/projects/${encodeURIComponent(projectId)}`, { method: 'PATCH', body });
}

/** `POST /projects/:id/pause` or `/resume` — the owner's alone. */
export function moveProject(projectId: string, door: 'pause' | 'resume'): Promise<ProjectPauseState> {
  return api<ProjectPauseState>(`/projects/${encodeURIComponent(projectId)}/${door}`, { method: 'POST' });
}

/** The project document's half of the block: the limit, the revision a Save fences against, and
 *  whether it is paused. */
export interface RunSettingsProject {
  maxConcurrentTasks: number;
  configRevision: string;
  pausedAt?: string | null;
}

/** The block as the reader edits it: the number box can be empty mid-edit,
 *  and a line nobody has decided is no line until somebody picks one. */
interface RunSettingsDraft {
  line: IntegrationLine | null;
  /** The main branch by name; null for a project with no repository, which has none to choose. */
  upstream: string | null;
  maxConcurrentTasks: number | null;
  /** How the work reaches main, as last chosen in this block; it counts only on a main line. */
  deliveryMode: DeliveryMode;
}

/** The main branch the project stands on, by name — before it is bound to its repository, the one
 *  binding gives it: the owner's last choice there, else main (L6) — and null for a project with no
 *  repository. */
function storedUpstream(
  view: Pick<ProjectIntegrationView, 'repository' | 'upstreamRef' | 'lastMainBranch'>,
): string | null {
  return view.repository ? mainBranchName(view.upstreamRef ?? view.lastMainBranch?.branch) : null;
}

/** What is stored, as a draft: where the edits are measured from. */
function storedDraft(view: ProjectIntegrationView, project: RunSettingsProject): RunSettingsDraft {
  return {
    line: view.line,
    upstream: storedUpstream(view),
    maxConcurrentTasks: project.maxConcurrentTasks,
    deliveryMode: view.deliveryMode ?? 'PLATFORM',
  };
}

/** The delivery a draft stands for: the agent pushes only on a main line (O-L1), so on any other —
 *  a project branch, or none decided — it is Orbit's, whatever was chosen while the line was main. */
function draftDelivery(draft: Pick<RunSettingsDraft, 'line' | 'deliveryMode'>): DeliveryMode {
  return draft.line === 'MAIN' ? draft.deliveryMode : 'PLATFORM';
}

/** The two writes a Save makes, each holding only what changed; null for a door with nothing to
 *  say. The line and the main branch only while they can still move: sending the value a locked
 *  line already holds is refused 409 by the trigger. A main branch saved here is the owner's choice,
 *  and the one their next project in the repository starts with. */
function runSettingsWrites(
  view: Pick<
    ProjectIntegrationView,
    'line' | 'repository' | 'upstreamRef' | 'lastMainBranch' | 'locked' | 'deliveryMode'
  >,
  project: RunSettingsProject,
  draft: RunSettingsDraft,
): { integration: IntegrationSettingsBody | null; authorization: AuthorizationBody | null } {
  const integration: IntegrationSettingsBody = {
    ...(!view.locked && draft.line !== null && draft.line !== view.line ? { line: draft.line } : {}),
    ...(!view.locked && draft.upstream !== null && draft.upstream !== storedUpstream(view)
      ? { upstreamRef: mainBranchRef(draft.upstream) }
      : {}),
    // Only to a server that reads it, and only when it moves — in the same write as the line that
    // moves it, which is what the door asks of a line leaving main.
    ...(view.deliveryMode !== undefined && draftDelivery(draft) !== view.deliveryMode
      ? { deliveryMode: draftDelivery(draft) }
      : {}),
  };
  const authorization = {
    ...(draft.maxConcurrentTasks !== null && draft.maxConcurrentTasks !== project.maxConcurrentTasks
      ? { maxConcurrentTasks: draft.maxConcurrentTasks }
      : {}),
  };
  return {
    integration: Object.keys(integration).length > 0 ? integration : null,
    authorization: Object.keys(authorization).length > 0
      ? { ...authorization, expectedConfigRevision: project.configRevision }
      : null,
  };
}

interface LandingPolicyDraft {
  upstream: string;
  authority: LandingAuthority;
  policyText: string;
  hardGuardrails: HardGuardrailSpec[];
}

function storedPolicyDraft(policy: ProjectLandingPolicyDto): LandingPolicyDraft {
  return {
    upstream: mainBranchName(policy.upstreamRef),
    authority: policy.authority,
    policyText: policy.policyText,
    hardGuardrails: policy.hardGuardrails.map((g) => (g.kind === 'SHELL' ? { ...g } : { kind: 'REQUIRE_GITHUB_PR' })),
  };
}

function landingPolicyPatch(
  policy: ProjectLandingPolicyDto,
  draft: LandingPolicyDraft,
): UpdateProjectLandingPolicyBody | null {
  const stored = storedPolicyDraft(policy);
  const patch: UpdateProjectLandingPolicyBody = {};
  if (draft.upstream.trim() && draft.upstream !== stored.upstream) {
    patch.upstreamRef = mainBranchRef(draft.upstream.trim());
  }
  if (draft.authority !== stored.authority) {
    patch.authority = draft.authority;
  }
  if (draft.policyText.trim() !== stored.policyText.trim()) {
    patch.policyText = draft.policyText.trim();
  }
  if (JSON.stringify(draft.hardGuardrails) !== JSON.stringify(stored.hardGuardrails)) {
    patch.hardGuardrails = draft.hardGuardrails.map((g) =>
      g.kind === 'SHELL'
        ? { ...g, name: g.name.trim(), command: g.command.trim() }
        : { kind: 'REQUIRE_GITHUB_PR' },
    );
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

function policyGuardrailsComplete(guardrails: readonly HardGuardrailSpec[]): boolean {
  return guardrails.every((g) => g.kind === 'REQUIRE_GITHUB_PR' || (g.name.trim() !== '' && g.command.trim() !== ''));
}

function LandingPolicyTextView({ text }: { text: string }): JSX.Element {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const allBullets = lines.length > 0 && lines.every((line) => /^[-•*]\s+/.test(line));
  if (allBullets) {
    return (
      <ul className="landing-policy-body landing-policy-bullets">
        {lines.map((line, idx) => (
          <li key={idx}>{line.replace(/^[-•*]\s+/, '')}</li>
        ))}
      </ul>
    );
  }
  return <div className="landing-policy-body">{text}</div>;
}

export function ProjectRunSettings({
  projectId,
  project,
}: {
  projectId: string;
  project: RunSettingsProject;
}): JSX.Element {
  const { t } = useLocale();
  const policyCopy = landingPolicySettingsCopy(t);
  const qc = useQueryClient();
  // The same read the integration row above makes, by the same key: one request for both.
  const integration = useProjectIntegration(projectId);
  const view = integration.data ?? null;
  const policyQ = useQuery({
    ...projectLandingPolicyQuery(projectId),
    enabled: Boolean(projectId),
  });
  const policy = policyQ.isError ? null : (policyQ.data ?? null);
  // The merge on offer, read only where the Delivery row is drawn: switching to the agent's way while
  // one is live asks first (owner decision 2026-11-10). Same key as the card's own read.
  const promotion = useQuery({
    ...projectPromotionQuery(projectId),
    enabled: Boolean(projectId) && view?.deliveryMode !== undefined,
  });
  const [confirm, confirmation] = useConfirm();

  // The reader's changes, over what is stored. A background refetch that lands mid-edit must not
  // fight the typing, but must not leave the reader editing settings from before somebody else
  // changed them either: the edits go when anything stored moves, and an unchanged payload
  // re-renders without touching them.
  const [edits, setEdits] = useState<Partial<RunSettingsDraft>>({});
  const [policyEdits, setPolicyEdits] = useState<Partial<LandingPolicyDraft>>({});
  const [editingPolicy, setEditingPolicy] = useState(false);
  const [guardrailsOpen, setGuardrailsOpen] = useState(false);
  const storedKey = view ? JSON.stringify(storedDraft(view, project)) : null;
  const policyKey = policy ? JSON.stringify(storedPolicyDraft(policy)) : null;
  useEffect(() => setEdits((current) => (Object.keys(current).length > 0 ? {} : current)), [storedKey]);
  useEffect(() => setPolicyEdits((current) => (Object.keys(current).length > 0 ? {} : current)), [policyKey]);
  // Arrived from the merge card's "Let the agent push instead…" on another page: once the block is
  // drawn, the Delivery row is brought into view.
  const drawn = view !== null;
  useEffect(() => {
    if (drawn && window.location.hash === `#${RUN_DELIVERY_ANCHOR}`) revealRunDelivery();
  }, [drawn]);

  const reread = () => {
    void qc.invalidateQueries({ queryKey: ['project', projectId] });
    void qc.invalidateQueries({ queryKey: ['project-landing-policy', projectId] });
  };
  const save = useMutation({
    mutationFn: async (writes: ReturnType<typeof runSettingsWrites> & { policyPatch: UpdateProjectLandingPolicyBody | null }) => {
      // The line first: it is the one a Save can find locked since the block was drawn, and a
      // refusal there leaves the rest unwritten rather than half of the reader's choice.
      if (writes.integration) await updateProjectIntegration(projectId, writes.integration);
      if (writes.policyPatch) await updateProjectLandingPolicy(projectId, writes.policyPatch);
      if (writes.authorization) await updateProjectAuthorization(projectId, writes.authorization);
    },
    onSuccess: () => setEditingPolicy(false),
    onSettled: () => reread(),
  });
  const move = useMutation({
    mutationFn: (door: 'pause' | 'resume') => moveProject(projectId, door),
    onSettled: () => reread(),
  });

  const paused = Boolean(project.pausedAt);
  const mayChange = useMayWork() && !useAnswersToAnother();
  const head = (
    <header className="project-open-items-head">
      <span className="project-open-items-title">{t('projects.startHowItRuns')}</span>
      <span className="project-open-items-hint">{t('projects.startRunAppliesFromNextTask')}</span>
    </header>
  );

  if (!view) {
    return (
      <section className="project-open-items project-run-settings" aria-label={t('projects.startHowItRuns')}>
        {head}
        {integration.isError ? (
          <Alert
            type="error"
            title={t('projects.projectRunSettingsLoadFailed')}
            description={integration.error instanceof Error ? integration.error.message : undefined}
          />
        ) : (
          <div className="project-run-settings-loading">
            <Spinner size="small" aria-busy="true" />
          </div>
        )}
      </section>
    );
  }

  const stored = storedDraft(view, project);
  const draft: RunSettingsDraft = { ...stored, ...edits };
  const set = (patch: Partial<RunSettingsDraft>) => setEdits((current) => ({ ...current, ...patch }));
  const baseWrites = runSettingsWrites(view, project, draft);
  const effectivePolicy: ProjectLandingPolicyDto = policy ?? {
    id: null,
    projectId,
    upstreamRef: mainBranchRef(stored.upstream ?? DEFAULT_MAIN_BRANCH),
    pendingUpstreamRef: null,
    authority: 'ASK_OWNER',
    policyText: '',
    hardGuardrails: [],
    legacyMergeCheckGuardrail: view.mergeCheckCommand
      ? { kind: 'SHELL', name: 'Legacy merge check', command: view.mergeCheckCommand }
      : null,
    policyRevision: 0,
    confirmedAt: null,
    confirmedByUserId: null,
    updatedAt: null,
  };
  const policyDraft: LandingPolicyDraft = { ...storedPolicyDraft(effectivePolicy), ...policyEdits };
  const setPolicy = (patch: Partial<LandingPolicyDraft>) => setPolicyEdits((current) => ({ ...current, ...patch }));
  const policyPatch = landingPolicyPatch(effectivePolicy, policyDraft);
  const writes = {
    integration: baseWrites.integration,
    authorization: baseWrites.authorization,
    policyPatch,
  };
  const dirty = writes.integration !== null || writes.authorization !== null || writes.policyPatch !== null;
  const complete = draft.maxConcurrentTasks !== null && policyGuardrailsComplete(policyDraft.hardGuardrails);
  const effectiveGuardrailCount = policyDraft.hardGuardrails.length
    + (effectivePolicy.legacyMergeCheckGuardrail ? 1 : 0);
  // The server names the project branch, the line's own or the default it would choose; a server
  // that predates `defaultProjectBranch` named it `project/<id>`.
  const branch = view.line === 'PROJECT_BRANCH' && view.ref
    ? view.ref
    : view.defaultProjectBranch ?? `project/${projectId}`;
  const now = Date.now();
  // The branch the sentences about where work goes name: the one being chosen, or main for a project
  // with no repository. Pausing is about the project as it stands, so its sentence names that one.
  const main = draft.upstream ?? DEFAULT_MAIN_BRANCH;
  const repository = view.repository || null;
  const delivery = draftDelivery(draft);
  // A folder that is not a git repository: nothing lands, so there is no line, delivery, branch or policy to set.
  const notGit = view.folderNotGit === true;
  const pauseHint = notGit ? t('projects.startRunNotGitPauseHint') : runPauseHint(stored.upstream ?? DEFAULT_MAIN_BRANCH, t);
  // Moving a project Orbit lands for to the agent's way, while a merge into main is live, asks first:
  // the waiting card stays, and the reader is told so. Cancel leaves the choice where it was.
  const chooseDelivery = async (deliveryMode: DeliveryMode) => {
    const live = promotion.data != null && LIVE_PROMOTION_STATES.includes(promotion.data.state);
    if (deliveryMode === 'AGENT_PUSH' && view.deliveryMode === 'PLATFORM' && live) {
      const confirmed = await confirm({
        title: runAgentPushConfirmTitle(main, t),
        description: runAgentPushConfirmBody(main, t),
        confirmText: t('projects.startRunAgentPushConfirm'),
        cancelText: t('common.cancel'),
        onConfirm: () => undefined,
      });
      if (!confirmed) return;
    }
    set({ deliveryMode });
  };

  return (
    <section className="project-open-items project-run-settings" aria-label={t('projects.startHowItRuns')}>
      {head}

      <div className="project-run-settings-summary">
        <span className="project-run-settings-summary-dot" aria-hidden="true" />
        <div>
          {/* Where the work lands is the headline; how many run at once is the line under it. */}
          <strong>
            {notGit ? t('projects.startRunNotGit') : draft.line === null
              ? view.repository === null ? t('projects.startRunNotCode') : t('projects.startNoLine')
              : draft.line === 'MAIN'
                ? runLineMain(main, t)
                : `${t('projects.startRunLineProjectBranch')} · ${shortBranch(branch)}`}
          </strong>
          <span>
            {notGit ? t('projects.startRunNotGitHint') : draft.maxConcurrentTasks !== null
              ? `${draft.maxConcurrentTasks} ${runTasksAtATime(draft.maxConcurrentTasks, t)}`
              : ''}
          </span>
        </div>
      </div>

      <div className={notGit ? 'project-run-settings-grid is-single' : 'project-run-settings-grid'}>
        <div className="project-run-settings-group">
          <div className="project-run-settings-group-head">{t('projects.startRunExecution')}</div>

          {notGit ? null : (
          <div className="project-integration-setting">
            <div className="project-integration-setting-label">{t('projects.startRunTasksLandOn')}</div>
            <div>
              {/* An empty value checks neither line: the project has not decided one. */}
              <RadioGroup<IntegrationLine | ''>
                className="project-run-lines"
                aria-label={t('projects.startRunTasksLandOn')}
                value={draft.line ?? ''}
                disabled={view.locked}
                onValueChange={(line) => set({ line: line || null })}
              >
                <Radio value="PROJECT_BRANCH">
                  <b>{t('projects.startRunLineProjectBranch')}</b> · <Tooltip content={branch} delay={TEXT_TOOLTIP_DELAY_MS} mono>
                    <code className="start-card-branch">{shortBranch(branch)}</code>
                  </Tooltip>
                  {/* What each line means, while it can still be chosen. Once it is locked the choice
                      is history, and the sentence under the two — or under Main branch, on a project
                      that shows one — says why it cannot move. */}
                  {view.locked ? null : (
                    <div className="project-integration-setting-hint">{t('projects.startRunLineProjectBranchHint')}</div>
                  )}
                </Radio>
                <Radio value="MAIN">
                  <b>{runLineMain(main, t)}</b>
                  {/* While the agent pushes, no merge into main asks anybody (O-L2): its own words. */}
                  {view.locked ? null : delivery === 'AGENT_PUSH' ? (
                    <div className="project-integration-setting-hint">{runLineMainHintAgentPush(main, t)}</div>
                  ) : (
                    <div className="project-integration-setting-hint">{runLineMainHint(main, t)}</div>
                  )}
                </Radio>
              </RadioGroup>
              {view.locked && repository === null ? (
                <div className="project-integration-setting-hint">
                  {runLineLocked(view.startedAt ? cardAgo(view.startedAt, now, t) : null, t)}
                </div>
              ) : null}
            </div>
          </div>
          )}

          {/* How the work reaches main (§10.5 O-L1): a choice only a main line has, and one that does not
              lock. A server that predates it reports no mode, and draws no row. */}
          {!notGit && view.deliveryMode !== undefined ? (
            <div className="project-integration-setting" id={RUN_DELIVERY_ANCHOR} tabIndex={-1}>
              <div className="project-integration-setting-label">{t('projects.startRunDelivery')}</div>
              <div>
                <RadioGroup<DeliveryMode>
                  className="project-run-lines project-run-delivery"
                  aria-label={t('projects.startRunDelivery')}
                  value={delivery}
                  onValueChange={(deliveryMode) => void chooseDelivery(deliveryMode)}
                >
                  <Radio value="PLATFORM">
                    <b>{t('projects.startRunDeliveryPlatform')}</b>
                    <div className="project-integration-setting-hint">{runDeliveryPlatformHint(main, t)}</div>
                  </Radio>
                  <Radio value="AGENT_PUSH" disabled={draft.line !== 'MAIN'}>
                    <b>{t('projects.startRunDeliveryAgentPush')}</b>
                    <div className="project-integration-setting-hint">
                      {draft.line === 'MAIN' ? runDeliveryAgentPushHint(main, t) : runDeliveryNeedsMainLine(main, t)}
                    </div>
                  </Radio>
                </RadioGroup>
              </div>
            </div>
          ) : null}

          {/* Which branch "main" is for this project: where its tasks start and its work ends up. It
              locks with the line — both are what landed work stands on — so once they lock, the
              sentence saying why sits under the second of the two. A project with no repository has
              no branch to name, and no row. */}
          {repository !== null && draft.upstream !== null ? (
            <div className="project-integration-setting">
              <div className="project-integration-setting-label">{t('projects.startRunMainBranch')}</div>
              <div>
                <MainBranchSelect
                  value={draft.upstream}
                  branches={view.branches ?? null}
                  remembered={view.lastMainBranch?.branch ?? null}
                  disabled={view.locked}
                  onChange={(upstream) => set({ upstream })}
                />
                <div className="project-integration-setting-hint">
                  {view.locked
                    ? runMainBranchLocked(view.startedAt ? cardAgo(view.startedAt, now, t) : null, main, t)
                    : `${t('projects.startRunMainBranchHint')} ${runMainBranchRemembers(repository, t)}`}
                </div>
              </div>
            </div>
          ) : null}

          <div className="project-integration-setting">
            <div className="project-integration-setting-label">{t('projects.startRunCoordinator')}</div>
            <div>
              {/* What the coordinator does, for the line the project is on — or the one being chosen:
                  what it does with a merge into main depends on it, and on who delivers the work. */}
              {notGit ? (
                <div className="project-integration-setting-hint">{t('projects.startRunNotGitCoordinator')}</div>
              ) : delivery === 'AGENT_PUSH' ? (
                <div className="project-integration-setting-hint">{runAutomaticHintAgentPush(main, t)}</div>
              ) : view.deliveryMode === undefined && draft.line === 'MAIN' ? (
                // A server with no Delivery row: there is nowhere to point the reader, so the older
                // sentence stands.
                <div className="project-integration-setting-hint">{runAutomaticHintMainNoDelivery(main, t)}</div>
              ) : (
                <div className="project-integration-setting-hint">{runAutomaticHint(draft.line ?? 'PROJECT_BRANCH', main, t)}</div>
              )}
            </div>
          </div>

          <div className="project-integration-setting">
            <div className="project-integration-setting-label">{t('projects.startRunAtMost')}</div>
            <div className="start-card-inline">
              <NumberInput
                className="start-card-count"
                min={1}
                max={START_MAX_CONCURRENT_TASKS}
                precision={0}
                value={draft.maxConcurrentTasks}
                aria-label={t('projects.startRunAtMost')}
                onValueChange={(value) => set({ maxConcurrentTasks: value })}
              />
              <span>{runTasksAtATime(draft.maxConcurrentTasks, t)}</span>
            </div>
          </div>
        </div>

        {notGit ? null : (
        <div className="project-run-settings-group" data-landing-settings="agent-first">
          <div className="project-run-settings-group-head">{policyCopy.SECTION}</div>

          <div className="project-integration-setting">
            <div className="project-integration-setting-label">{policyCopy.TARGET}</div>
            <div>
              <div className="landing-target-row">
                <MainBranchSelect
                  value={policyDraft.upstream}
                  branches={view.branches ?? null}
                  remembered={view.lastMainBranch?.branch ?? null}
                  disabled={view.locked}
                  onChange={(upstream) => setPolicy({ upstream })}
                />
                <span className="landing-transport-chip">
                  {landingTransportLabel({ hardGuardrails: policyDraft.hardGuardrails }, view, t)}
                </span>
              </div>
              <div className="project-integration-setting-hint">{policyCopy.TARGET_HINT}</div>
            </div>
          </div>

          <div className="project-integration-setting">
            <div className="project-integration-setting-label">
              {policyCopy.INTO_BRANCH(policyDraft.upstream || DEFAULT_MAIN_BRANCH)}
            </div>
            <div>
              <Segmented<LandingAuthority>
                aria-label={policyCopy.INTO_BRANCH(policyDraft.upstream || DEFAULT_MAIN_BRANCH)}
                value={policyDraft.authority}
                onValueChange={(authority) => setPolicy({ authority })}
                options={[
                  { value: 'AUTOMATIC', label: policyCopy.AUTHORITY_AUTOMATIC },
                  { value: 'ASK_OWNER', label: policyCopy.AUTHORITY_ASK_OWNER },
                ]}
              />
              <div className="project-integration-setting-hint">
                {policyDraft.authority === 'AUTOMATIC'
                  ? policyCopy.AUTHORITY_AUTOMATIC_HINT
                  : policyCopy.AUTHORITY_ASK_OWNER_HINT}
              </div>
            </div>
          </div>

          <div className="project-integration-setting">
            <div className="project-integration-setting-label">{policyCopy.POLICY_LABEL}</div>
            <div>
              <div className="landing-policy-card">
                {editingPolicy ? (
                  <Textarea
                    value={policyDraft.policyText}
                    aria-label={policyCopy.POLICY_LABEL}
                    placeholder={policyCopy.POLICY_PLACEHOLDER}
                    autoSize={{ minRows: 3, maxRows: 10 }}
                    onChange={(event) => setPolicy({ policyText: event.target.value })}
                  />
                ) : (
                  <LandingPolicyTextView
                    text={policyDraft.policyText || policyCopy.POLICY_PLACEHOLDER}
                  />
                )}
                <div className="landing-policy-card-foot">
                  <span className="landing-policy-provenance">
                    <span className="landing-policy-badge">{policyCopy.YOUR_POLICY}</span>
                    <span>
                      {effectivePolicy.confirmedAt
                        ? `${policyCopy.CONFIRMED_AT_START} · ${cardAgo(effectivePolicy.confirmedAt, now, t)}`
                        : policyCopy.UNCONFIRMED_DRAFT}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="landing-policy-edit-btn"
                    onClick={() => setEditingPolicy((open) => !open)}
                  >
                    {editingPolicy
                      ? policyCopy.DONE_EDITING
                      : policyCopy.EDIT_POLICY}
                  </button>
                </div>
              </div>
              <div className="project-integration-setting-hint">{policyCopy.POLICY_HINT}</div>
            </div>
          </div>

          <div className="project-integration-setting" data-hard-guardrails="true">
            <div className="project-integration-setting-label">{policyCopy.HARD_GUARDRAILS}</div>
            <div>
              <button
                type="button"
                className="landing-guardrails-toggle"
                aria-expanded={guardrailsOpen}
                onClick={() => setGuardrailsOpen((open) => !open)}
              >
                <span>{policyCopy.HARD_GUARDRAILS_HINT}</span>
                <span className="landing-guardrails-count">
                  {effectiveGuardrailCount === 0
                    ? `${policyCopy.HARD_GUARDRAILS_NONE} ${guardrailsOpen ? '⌄' : '›'}`
                    : `${policyCopy.HARD_GUARDRAILS_COUNT(effectiveGuardrailCount)} ${guardrailsOpen ? '⌄' : '›'}`}
                </span>
              </button>
              {guardrailsOpen ? (
                <div className="landing-guardrails-panel">
                  {effectivePolicy.legacyMergeCheckGuardrail && effectivePolicy.legacyMergeCheckGuardrail.kind === 'SHELL' ? (
                    <div className="project-integration-setting-hint">
                      <code>{effectivePolicy.legacyMergeCheckGuardrail.command}</code>
                      {' — '}
                      {policyCopy.LEGACY_MERGE_CHECK_NOTE}
                    </div>
                  ) : null}
                  <label className="landing-guardrail-pr">
                    <Checkbox
                      checked={policyDraft.hardGuardrails.some((g) => g.kind === 'REQUIRE_GITHUB_PR')}
                      onCheckedChange={(checked) => {
                        const withoutPr = policyDraft.hardGuardrails.filter((g) => g.kind !== 'REQUIRE_GITHUB_PR');
                        setPolicy({
                          hardGuardrails: checked ? [{ kind: 'REQUIRE_GITHUB_PR' }, ...withoutPr] : withoutPr,
                        });
                      }}
                    />
                    <span>{policyCopy.GUARDRAIL_REQUIRE_PR}</span>
                  </label>
                  {policyDraft.hardGuardrails.map((guardrail, index) => (
                    guardrail.kind === 'SHELL' ? (
                      <div key={`shell-${index}`} className="landing-guardrail-shell-row">
                        <div className="landing-guardrail-shell-head">
                          <Input
                            value={guardrail.name}
                            aria-label={t('projects.projectGuardrailName')}
                            placeholder={policyCopy.GUARDRAIL_NAME_PLACEHOLDER}
                            onChange={(event) => {
                              const next = policyDraft.hardGuardrails.map((entry, idx) =>
                                idx === index && entry.kind === 'SHELL'
                                  ? { ...entry, name: event.target.value }
                                  : entry,
                              );
                              setPolicy({ hardGuardrails: next });
                            }}
                          />
                          <button
                            type="button"
                            className="landing-policy-edit-btn"
                            onClick={() => {
                              setPolicy({
                                hardGuardrails: policyDraft.hardGuardrails.filter((_, idx) => idx !== index),
                              });
                            }}
                          >
                            {policyCopy.GUARDRAIL_REMOVE}
                          </button>
                        </div>
                        <Input
                          className="start-card-mono"
                          value={guardrail.command}
                          aria-label={t('projects.projectGuardrailCommand')}
                          placeholder={policyCopy.GUARDRAIL_COMMAND_PLACEHOLDER}
                          onChange={(event) => {
                            const next = policyDraft.hardGuardrails.map((entry, idx) =>
                              idx === index && entry.kind === 'SHELL'
                                ? { ...entry, command: event.target.value }
                                : entry,
                            );
                            setPolicy({ hardGuardrails: next });
                          }}
                        />
                      </div>
                    ) : null
                  ))}
                  <div>
                    <Button
                      size="small"
                      onClick={() => setPolicy({
                        hardGuardrails: [
                          ...policyDraft.hardGuardrails,
                          { kind: 'SHELL', name: '', command: '' },
                        ],
                      })}
                    >
                      {policyCopy.GUARDRAIL_ADD_COMMAND}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
        )}
      </div>

      <div className="project-integration-setting-actions">
        {mayChange && <Button
          variant="primary"
          size="small"
          disabled={!dirty || !complete}
          loading={save.isPending}
          onClick={() => save.mutate(writes)}
        >
          {t('common.save')}
        </Button>}
        {mayChange && <Button
          size="small"
          className="project-run-pause"
          loading={move.isPending}
          onClick={() => move.mutate(paused ? 'resume' : 'pause')}
        >
          {paused ? t('projects.startRunResume') : t('projects.startRunPause')}
        </Button>}
      </div>
      <div className="project-integration-setting-hint project-run-pause-hint">
        {paused && project.pausedAt
          ? `${runPausedSince(cardAgo(project.pausedAt, now, t), t)} ${pauseHint}`
          : pauseHint}
      </div>

      {/* A refused press, in the door's own words: a 409 STALE_CONFIG_REVISION is not a Retry —
          the settings moved under the reader, and the block has been read again to show where. */}
      {save.error ? (
        <Alert
          className="project-run-settings-error"
          type="error"
          title={t('projects.startRunNotSaved')}
          description={save.error.message}
        />
      ) : null}
      {move.error ? (
        <Alert
          className="project-run-settings-error"
          type="error"
          title={move.variables === 'resume' ? t('projects.startRunNotResumed') : t('projects.startRunNotPaused')}
          description={move.error.message}
        />
      ) : null}
      {confirmation}
    </section>
  );
}
