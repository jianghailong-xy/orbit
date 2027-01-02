import { CheckOutlined } from '@ant-design/icons';
import {
  MANAGED_RUNNER_COPY_KEYS,
  managedSetupState,
  type LoginEngine,
  type ManagedRunnerDisplayKind,
} from '@orbit/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../../api';
import { AccountChip } from '../../components/accounts/AccountMark';
import { JoinLink } from '../../components/accounts/JoinLink';
import { CreateWorkspaceCard } from '../../components/CreateWorkspaceCard';
import { AskConversation, NewAsk } from '../../components/help/HelpAsk';
import { ENGINE_NAME, RunnerSignIn } from '../../components/RunnerSignIn';
import type { Runner } from '../../components/TasksSidePanel';
import { Button } from '../../components/ui/Button';
import { modelStepDone, type ModelStepChoice } from '../../lib/firstRunModelStep';
import { freeModelPolicyLine, freeModelTrialQuery, trialModelOf } from '../../lib/freeModelTrial';
import { useGuideAvailable } from '../../lib/guideSwitch';
import { useHelpDrawer } from '../../lib/helpDrawer';
import { encodeId, routeId } from '../../lib/idCodec';
import { useLocale } from '../../lib/locale';
import { installedLogins, machineName } from '../../lib/machineSetup';
import { managedFirst, useManagedRunner, useWakeForSignIn } from '../../lib/managedRunner';
import { providerPoolsQuery } from '../../lib/providerPools';
import { providersQuery, runnersQuery } from '../../lib/queries';
import { teamMembersQuery } from '../../lib/teamAccount';
import { isMyMachine, machineHolder, type WhoseMachine } from '../../lib/teamMachines';
import { INVITE_PATH, useTeamSetup } from '../../lib/teamSetup';
import { workspaceRunnerId } from '../../lib/workspaceOrder';
import '../../components/FirstRunGuide.css';
import './team.css';

type TeamGuideStep = 'model' | 'workspace' | 'invite' | 'share';
type TeamRunner = Runner & WhoseMachine & { managed?: boolean };

const TEAM_GUIDE_STEPS: ReadonlySet<string> = new Set(['model', 'workspace', 'invite', 'share']);

const CLOUD_STATE_LABEL_KINDS: ReadonlySet<ManagedRunnerDisplayKind> = new Set([
  'setup',
  'preparing',
  'waitingCapacity',
  'unresponsive',
  'failed',
  'waitingOperator',
  'removing',
  'removed',
]);

const teamModelStorageKey = (teamId: string) => `orbit.teamStart.modelStep.${teamId}`;

function readTeamModelChoice(teamId: string): ModelStepChoice | null {
  try {
    const value = localStorage.getItem(teamModelStorageKey(teamId));
    return value === 'skipped' || value === 'free' ? value : null;
  } catch {
    return null;
  }
}

function saveTeamModelChoice(teamId: string, choice: ModelStepChoice): void {
  try {
    localStorage.setItem(teamModelStorageKey(teamId), choice);
  } catch {
    // Storage unavailable: kept in component state for this visit.
  }
}

/**
 * Team Getting started (docs/team-onboarding-design.md §3, docs/mocks/team-get-started/board.html):
 * the guide-panel layout of FirstRunGuide tailored to a team's Cloud Machine 1, team-shared keys vs
 * personal engine logins, inline workspace creation, non-blocking group invite link, and first shared work.
 */
export function GetStartedPage() {
  const { t } = useLocale();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const help = useHelpDrawer();
  const guideAvailable = useGuideAvailable();
  const setup = useTeamSetup();

  const [pickedStep, setPickedStep] = useState<TeamGuideStep | null>(null);
  const [highlightedStep, setHighlightedStep] = useState<TeamGuideStep | null>(null);
  const [pickedModel, setPickedModel] = useState<ModelStepChoice | null>(null);
  const [signingIn, setSigningIn] = useState<LoginEngine | null>(null);
  const [conversation, setConversation] = useState<string | null>(null);
  const location = useLocation();

  useEffect(() => {
    const raw = location.hash.replace(/^#/, '');
    if (!TEAM_GUIDE_STEPS.has(raw)) return;
    const target = raw as TeamGuideStep;
    setPickedStep(target);
    setHighlightedStep(target);
    const frame = requestAnimationFrame(() => {
      document.querySelector(`[data-step="${target}"]`)?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    });
    const timer = setTimeout(() => setHighlightedStep((prev) => (prev === target ? null : prev)), 1500);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [location.hash, location.key]);

  const invites = useQuery({ ...teamMembersQuery(), enabled: !!setup }).data?.invites ?? [];
  const runners = useQuery({ ...runnersQuery(), enabled: !!setup });
  const managedState = useManagedRunner(!!setup);
  const managed = managedState.managed;
  const managedOffered = !!managed && managed.display.kind !== 'notOffered';

  const runnerList = (runners.data ?? []) as TeamRunner[];
  const myManagedId =
    runnerList.find((r) => r.managed === true && isMyMachine(r))?.id ?? managed?.status.runnerId ?? null;
  const sharedRunner = runnerList.find((r) => r.teamShared);
  const orderedRunners = managedFirst(managedFirst(runnerList, sharedRunner?.id ?? null), myManagedId);
  const cloudRunner =
    (myManagedId ? runnerList.find((r) => routeId(r.id) === routeId(myManagedId)) : undefined) ??
    sharedRunner ?? runnerList.find((r) => r.managed === true);
  const setupRunner =
    cloudRunner ?? orderedRunners.find((r) => r.online || managedSetupState(r.id, managed?.status) !== null);
  const signInRunner = !setupRunner?.teamShared ? setupRunner : undefined;
  const probeRunnerId = setupRunner?.teamShared ? null : signInRunner?.id ?? managed?.status.runnerId ?? null;

  const trial = useQuery({
    ...freeModelTrialQuery(probeRunnerId ?? '', setup?.workspace?.id ?? null),
    enabled: !!setup && !!probeRunnerId,
  });
  const providers = useQuery({ ...providersQuery(), enabled: !!setup && !probeRunnerId });
  const pools = useQuery({ ...providerPoolsQuery(), enabled: !!setup && !probeRunnerId });

  const modelDone =
    modelStepDone(trial.data) ||
    ((providers.data as unknown[] | undefined)?.length ?? 0) > 0 ||
    (pools.data?.length ?? 0) > 0;
  const needsModel = !modelDone && !trial.isError;
  const wake = useWakeForSignIn(!!setup && needsModel && trial.isFetched ? managed : null);

  const ensureCloud = useMutation({
    mutationFn: () => api('/managed-runner/ensure', { method: 'POST', body: {} }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['managed-runner'] }),
        qc.invalidateQueries({ queryKey: ['runners'] }),
      ]);
    },
  });

  if (!setup) return <Navigate to="/" replace />;

  const { team, people, workspace, shared } = setup;
  const modelChoice = pickedModel ?? readTeamModelChoice(team.id);
  const chooseModel = (choice: ModelStepChoice) => {
    saveTeamModelChoice(team.id, choice);
    setPickedModel(choice);
    setPickedStep(null);
  };
  const stepOnePast = modelDone || modelChoice !== null;
  const defaultStep: TeamGuideStep | 'done' = !stepOnePast && !workspace
    ? 'model'
    : !workspace
      ? 'workspace'
      : !people
        ? 'invite'
        : !shared
          ? 'share'
          : 'done';
  const activeStep = pickedStep ?? defaultStep;

  const waiting = invites.filter((invite) => Date.parse(invite.expiresAt) > Date.now()).length;
  const joinRequests = team.joinRequests ?? 0;
  const freeModel = trial.data?.eligible ? trialModelOf(trial.data) : null;
  const signInEngines = installedLogins(signInRunner?.engines);

  const primaryMachine = cloudRunner ?? setupRunner ?? runnerList[0];
  const primaryMachineName = primaryMachine
    ? machineName(primaryMachine, myManagedId, t)
    : t('settings.managedRunnerLabel');
  const workspaceName = workspace?.name?.trim() || 'workspace';
  const workspaceRunner = workspace
    ? runnerList.find((r) => routeId(r.id) === routeId(workspaceRunnerId(workspace) ?? ''))
    : undefined;
  const workspaceMachineName = workspaceRunner ? machineName(workspaceRunner, myManagedId, t) : null;

  // Managed runner status pill (mirrors FirstRunGuide's wake/sleep handling, localized).
  const kind = managed?.display.kind ?? 'notOffered';
  const asleep = kind === 'sleeping' || kind === 'stopping';
  const stateLabel = kind !== 'notOffered' && kind !== 'available' && (!needsModel || CLOUD_STATE_LABEL_KINDS.has(kind));
  const wakeable =
    asleep && !!managed?.display.signIn && managed.status.actions.canWake && managed.status.desiredState === 'SLEEPING';
  const wakingNow =
    !stateLabel && (kind === 'waking' || wake.pending || (asleep && wakeable && !wake.asked && !wake.refused));
  const wakeAgain = !stateLabel && !wakingNow && asleep && wakeable && (wake.asked || wake.refused);

  const cloudStatusText = modelDone
    ? t('settings.teamGuideModelReady')
    : stateLabel
      ? t(MANAGED_RUNNER_COPY_KEYS.short[kind as Exclude<ManagedRunnerDisplayKind, 'notOffered'>])
      : wakingNow
        ? `${t('settings.teamGuideNeedsModel')} · ${t('settings.teamGuideCloudWaking')}`
        : asleep
          ? `${t('settings.teamGuideNeedsModel')} · ${t(MANAGED_RUNNER_COPY_KEYS.short[kind])}`
          : t('settings.teamGuideNeedsModel');

  const cloudSubtitle = cloudRunner
    ? cloudRunner.teamShared
      ? t('settings.sharedByTeam')
      : isMyMachine(cloudRunner)
        ? t('settings.teamGuideCloudMine')
        : t('settings.teamGuideCloudHolder', { holder: machineHolder(cloudRunner, t) ?? '' })
    : t('settings.teamGuideCloudSub');

  const showMachineBar = !workspace || activeStep === 'model' || activeStep === 'workspace';
  const hasCloud = !!cloudRunner || managedOffered;

  const introText = workspace && activeStep !== 'model' && activeStep !== 'workspace'
    ? t('settings.teamGuideSayWorkspaceReady', { workspace: workspaceName })
    : hasCloud
      ? t('settings.teamGuideSayIntroCloud', { team: team.name, machine: primaryMachineName })
      : primaryMachine
        ? t('settings.teamGuideSayIntroMachine', { team: team.name, machine: primaryMachineName })
        : t('settings.teamGuideSayIntroNoMachine', { team: team.name });

  const setupQuestions = !workspace || activeStep === 'model' || activeStep === 'workspace'
    ? [
        t('settings.teamGuideAskKeyVsLogin'),
        t('settings.teamGuideAskSeatsMachine'),
        t('settings.teamGuideAskOwnServer'),
      ]
    : [
        t('settings.teamGuideAskRoles'),
        t('settings.teamGuideAskDefaultVisibility'),
      ];

  const stepItems: Array<{ key: TeamGuideStep; num: number; label: string; done: boolean }> = [
    { key: 'model', num: 1, label: t('settings.teamGuideStepModel'), done: modelDone },
    { key: 'workspace', num: 2, label: t('settings.teamGuideStepWorkspace'), done: !!workspace },
    { key: 'invite', num: 3, label: t('settings.teamGuideStepInvite'), done: people },
    { key: 'share', num: 4, label: t('settings.teamGuideStepShare'), done: shared },
  ];

  const inviteSummary = joinRequests > 0
    ? t('settings.teamAskCount', { count: joinRequests })
    : waiting > 0
      ? t('settings.teamStartInviteWaiting', { count: waiting })
      : people
        ? t('settings.teamGuideInviteDoneSub', { count: team.memberCount })
        : t('settings.teamGuideInviteFoldedSub');

  return (
    <section className="first-run-guide team-get-started panel">
      <header>
        <h1>
          <span className="guide-mark" aria-hidden>✦</span>
          <span>{t('settings.teamStartTitle', { team: team.name })}</span>
          <AccountChip account={team} />
        </h1>
        {workspace ? (
          <Link className="team-guide-inline-link" to={`/workspaces/${encodeId(workspace.id)}`}>
            {t('settings.teamGuideOpenWorkspace', { name: workspaceName })}
          </Link>
        ) : (
          <Link to="/" state={{ setUp: true, skipSetup: true }} replace>
            {t('settings.teamGuideSkip')}
          </Link>
        )}
      </header>

      <div className="first-run-thread">
        <ol className="team-guide-steps" aria-label={t('settings.teamGuideProgress')}>
          {stepItems.map((item) => {
            const current = activeStep === item.key;
            return (
              <li
                key={item.key}
                className={item.done ? 'done' : undefined}
                aria-current={current ? 'step' : undefined}
              >
                <button
                  type="button"
                  className="team-guide-step-btn"
                  aria-label={`${item.label} — ${t(item.done ? 'settings.teamStartDone' : 'settings.teamStartToDo')}`}
                  onClick={() => setPickedStep(item.key)}
                >
                  {item.done && <CheckOutlined aria-hidden />}
                  <span>{item.num} · {item.label}</span>
                </button>
              </li>
            );
          })}
        </ol>

        {showMachineBar && (
          <div className="first-run-cloud" data-testid="team-machine-bar">
            <span className="first-run-cloud-ic" aria-hidden>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                <path d="M18.5 18H7a5 5 0 0 1-.7-9.95A6.5 6.5 0 0 1 19 9.5a4.25 4.25 0 0 1-.5 8.5Z" />
              </svg>
            </span>
            {hasCloud ? (
              <>
                <strong>{primaryMachineName}</strong>
                <span>{cloudSubtitle}</span>
                <strong
                  role="status"
                  className="team-guide-status-pill"
                  data-tone={modelDone ? 'ready' : 'attention'}
                >
                  {cloudStatusText}
                </strong>
                {wakeAgain && (
                  <Button size="small" onClick={() => wake.retry()}>
                    {t('settings.teamGuideCloudWake')}
                  </Button>
                )}
              </>
            ) : primaryMachine ? (
              <>
                <strong>{primaryMachineName}</strong>
                <span>{t(primaryMachine.online ? 'settings.teamGuideMachineOnline' : 'settings.teamGuideMachineOffline')}</span>
                <strong
                  role="status"
                  className="team-guide-status-pill"
                  data-tone={modelDone ? 'ready' : 'attention'}
                >
                  {t(modelDone ? 'settings.teamGuideModelReady' : 'settings.teamGuideNeedsModel')}
                </strong>
              </>
            ) : (
              <>
                <strong>{t('settings.teamGuideNoMachineTitle')}</strong>
                <span>{t('settings.teamGuideNoMachineSub')}</span>
                <Link className="team-guide-inline-link" to="/settings/machines/new">
                  {t('settings.teamGuideConnectMachine')}
                </Link>
              </>
            )}
          </div>
        )}

        {/* Folded Step 1 when past or viewing a later step */}
        {activeStep !== 'model' && (stepOnePast || !!workspace) && (
          <FoldedRow
            num={1}
            done={modelDone}
            title={t('settings.teamGuideModelTitle')}
            subtitle={
              modelDone
                ? t('settings.teamGuideModelDoneSub')
                : modelChoice === 'free'
                  ? t('settings.teamGuideModelFreeSub')
                  : t('settings.teamGuideModelSkippedSub')
            }
            actions={
              <Button variant="link" size="small" onClick={() => setPickedStep('model')}>
                {t(modelDone ? 'settings.teamGuideModelManage' : 'settings.teamGuideModelConnect')}
              </Button>
            }
          />
        )}

        {/* Folded Step 2 when workspace exists (or user jumped ahead to invite/share before creating one) */}
        {activeStep !== 'workspace' && (!!workspace || ((activeStep === 'invite' || activeStep === 'share') && stepOnePast)) && (
          <FoldedRow
            num={2}
            done={!!workspace}
            title={t('settings.teamGuideWorkspaceTitle')}
            subtitle={
              workspace
                ? workspaceMachineName
                  ? t('settings.teamGuideWorkspaceDoneWithMachine', { name: workspaceName, machine: workspaceMachineName })
                  : t('settings.teamGuideWorkspaceDoneSub', { name: workspaceName })
                : t('settings.teamGuideWorkspaceFoldedSub')
            }
            actions={
              workspace ? (
                <Link className="team-guide-inline-link" to={`/workspaces/${encodeId(workspace.id)}`}>
                  {t('settings.teamGuideOpenWorkspaceLink')}
                </Link>
              ) : (
                <Button variant="link" size="small" onClick={() => setPickedStep('workspace')}>
                  {t('settings.teamGuideExpand')}
                </Button>
              )
            }
          />
        )}

        {/* Folded Step 3 when viewing Step 4 or All Done */}
        {(activeStep === 'share' || activeStep === 'done') && (
          <FoldedRow
            num={3}
            done={people}
            title={t('settings.teamStartInvite')}
            subtitle={inviteSummary}
            actions={
              <>
                {!people && <JoinLink compact />}
                <Button variant="link" size="small" onClick={() => setPickedStep('invite')}>
                  {t('settings.teamGuideExpand')}
                </Button>
              </>
            }
          />
        )}

        {/* Folded Step 4 when All Done */}
        {activeStep === 'done' && (
          <FoldedRow
            num={4}
            done={shared}
            title={t('settings.teamStartShare')}
            subtitle={t('settings.teamGuideShareDoneSub')}
            actions={
              <Button variant="link" size="small" onClick={() => setPickedStep('share')}>
                {t('settings.teamGuideExpand')}
              </Button>
            }
          />
        )}

        {activeStep !== 'done' && (
          <div className="first-run-say">
            <div className="first-run-say-who">
              <span className="guide-mark" aria-hidden>✦</span> {t('common.guideTitle')}
            </div>
            <p>{introText}</p>
          </div>
        )}

        {/* STEP 1: Connect a model for the team */}
        {activeStep === 'model' && (
          <section
            className="first-run-workspace team-guide-card"
            aria-label={t('settings.teamGuideModelTitle')}
            data-step="model"
            data-highlighted={highlightedStep === 'model' || undefined}
          >
            <h2>
              <span>{t('settings.teamGuideModelTitle')}</span>
              <small>{t('settings.teamGuideStepOf', { step: '1' })}</small>
            </h2>

            {signingIn && probeRunnerId ? (
              <RunnerSignIn
                runnerId={probeRunnerId}
                engine={signingIn}
                onSignedIn={() => {
                  setSigningIn(null);
                  void qc.invalidateQueries({ queryKey: ['free-model-trial'] });
                  setPickedStep(null);
                }}
                onCancel={() => setSigningIn(null)}
                autoStart
              />
            ) : (
              <>
                <div className="team-guide-group-cap">
                  <span>{t('settings.teamGuideModelSharedGroup')}</span>
                  <span className="team-guide-cap-badge">{t('settings.teamGuideModelSharedBadge')}</span>
                </div>

                <div className="team-guide-opt-row is-first">
                  <div className="team-guide-opt-text">
                    <strong>{t('settings.teamGuideModelAddKey')} ↗</strong>
                    <span>{t('settings.teamGuideModelAddKeyDesc')}</span>
                  </div>
                  <Button variant={modelDone ? 'default' : 'primary'} size="small" onClick={() => navigate('/settings/providers/new')}>
                    {t('settings.teamGuideModelAddKeyAction')}
                  </Button>
                </div>

                <div className="team-guide-opt-row">
                  <div className="team-guide-opt-text">
                    <strong>{t('settings.teamGuideModelPool')}</strong>
                    <span>{t('settings.teamGuideModelPoolDesc')}</span>
                  </div>
                  <Button size="small" onClick={() => navigate('/settings/providers/pools')}>
                    {t('settings.teamGuideModelPoolAction')}
                  </Button>
                </div>

                {probeRunnerId && (
                  <>
                    <div className="team-guide-group-cap is-spaced">{t('settings.teamGuideModelOwnGroup')}</div>
                    {signInEngines.length > 0 ? (
                      signInEngines.map((engine, index) => (
                        <div key={engine} className={index === 0 ? 'team-guide-opt-row is-first' : 'team-guide-opt-row'}>
                          <div className="team-guide-opt-text">
                            <strong>{ENGINE_NAME[engine]}</strong>
                            <span>{t('settings.teamGuideModelOwnDesc', { machine: primaryMachineName })}</span>
                          </div>
                          <Button size="small" onClick={() => setSigningIn(engine)}>
                            {t('settings.teamGuideModelSignIn')}
                          </Button>
                        </div>
                      ))
                    ) : (
                      <p className="first-run-fine">
                        {t('settings.teamGuideModelOwnWaiting', { machine: primaryMachineName })}
                      </p>
                    )}
                  </>
                )}

                {!modelDone && (!probeRunnerId || trial.isFetched) && (freeModel ? (
                  <div className="first-run-way-past" data-variant="free">
                    <div className="first-run-way-past-row">
                      <p>{t('settings.teamGuideModelFreePrompt', { model: freeModel.label })}</p>
                      <Button variant="primary" size="small" onClick={() => chooseModel('free')}>
                        {t('settings.teamGuideModelUseFree')}
                      </Button>
                      <Button variant="text" size="small" onClick={() => chooseModel('skipped')}>
                        {t('settings.teamGuideModelSkip')}
                      </Button>
                    </div>
                    <p className="first-run-fine">{freeModelPolicyLine(freeModel)}</p>
                  </div>
                ) : (
                  <div className="first-run-way-past" data-variant="coming">
                    <div className="first-run-way-past-row">
                      <p>{t('settings.teamGuideModelSkipPrompt')}</p>
                      <Button variant="text" size="small" onClick={() => chooseModel('skipped')}>
                        {t('settings.teamGuideModelSkip')}
                      </Button>
                    </div>
                  </div>
                ))}
              </>
            )}
          </section>
        )}

        {/* STEP 2: Inline workspace creation */}
        {activeStep === 'workspace' && (
          <section
            className="first-run-workspace team-guide-card"
            aria-label={t('settings.teamGuideWorkspaceTitle')}
            data-step="workspace"
            data-highlighted={highlightedStep === 'workspace' || undefined}
          >
            <h2>
              <span>{t('settings.teamGuideWorkspaceTitle')}</span>
              <span className="team-guide-card-head-right">
                <Link className="team-guide-inline-link" to="/settings/machines/new">
                  {t('settings.teamGuideAddMachine')}
                </Link>
                <small>{t('settings.teamGuideStepOf', { step: '2' })}</small>
              </span>
            </h2>

            {setupRunner ? (
              <>
                <CreateWorkspaceCard
                  runner={setupRunner}
                  runners={orderedRunners}
                  managed={managedOffered ? managed : null}
                  preferGithub
                  onCreated={(id) => {
                    if (people && shared) navigate(`/workspaces/${encodeId(id)}`);
                    else setPickedStep(null);
                  }}
                />
                <p className="team-guide-ws-foot">{t('settings.teamGuideWorkspacePrivateMachineNote')}</p>
              </>
            ) : runnerList.length === 0 ? (
              <div>
                <p className="first-run-fine">{t('settings.teamGuideWorkspaceNoMachineBody', { team: team.name })}</p>
                <div className="team-guide-share-actions">
                  {managed?.status.actions.canEnsure && (
                    <Button variant="primary" size="small" loading={ensureCloud.isPending} onClick={() => ensureCloud.mutate()}>
                      {t('settings.teamGuideEnableCloud')}
                    </Button>
                  )}
                  <Button
                    variant={managed?.status.actions.canEnsure ? 'default' : 'primary'}
                    size="small"
                    onClick={() => navigate('/settings/machines/new')}
                  >
                    {t('settings.teamGuideConnectMachine')}
                  </Button>
                </div>
                <p className="team-guide-ws-foot">{t('settings.teamGuideWorkspacePrivateMachineNote')}</p>
              </div>
            ) : (
              <div>
                <p className="first-run-fine">
                  {t('settings.teamGuideWorkspaceOfflineBody', { machine: machineName(runnerList[0], myManagedId, t) })}
                </p>
                <div className="team-guide-share-actions">
                  <Button variant="primary" size="small" onClick={() => navigate(`/settings/machines/${encodeId(runnerList[0].id)}`)}>
                    {t('settings.teamGuideViewMachine')}
                  </Button>
                  <Button size="small" onClick={() => navigate('/settings/machines/new')}>
                    {t('settings.teamGuideConnectMachine')}
                  </Button>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Non-blocking quick-invite folded bar during Step 1 & Step 2 (inviting never waits for a workspace) */}
        {(activeStep === 'model' || activeStep === 'workspace') && (
          <FoldedRow
            num={3}
            done={people}
            title={t('settings.teamStartInvite')}
            subtitle={inviteSummary}
            actions={
              <>
                <JoinLink compact />
                <Button variant="link" size="small" onClick={() => navigate(INVITE_PATH)}>
                  {t('settings.teamInviteByEmail')}
                </Button>
              </>
            }
          />
        )}

        {/* STEP 3: Expanded Invite people */}
        {activeStep === 'invite' && (
          <section
            className="first-run-workspace team-guide-card"
            aria-label={t('settings.teamStartInvite')}
            data-step="invite"
            data-highlighted={highlightedStep === 'invite' || undefined}
          >
            <h2>
              <span>{t('settings.teamGuideInviteTitle', { team: team.name })}</span>
              <small>{t('settings.teamGuideStepOf', { step: '3' })}</small>
            </h2>
            <p className="first-run-fine">{t('settings.teamLinkText')}</p>
            <JoinLink primary={!people} />

            {(joinRequests > 0 || waiting > 0) && (
              <div className="team-guide-pending" role="status">
                <div className="team-guide-pending-text">
                  <span className="team-guide-pending-dot" aria-hidden />
                  <span>
                    {[
                      joinRequests > 0 ? t('settings.teamAskCount', { count: joinRequests }) : null,
                      waiting > 0 ? t('settings.teamStartInviteWaiting', { count: waiting }) : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
                {joinRequests > 0 && (
                  <Button size="small" onClick={() => navigate('/settings/team/members')}>
                    {t('settings.teamGuideInviteApprove')}
                  </Button>
                )}
              </div>
            )}

            <div className="first-run-way-past">
              <div className="first-run-way-past-row">
                <p>{t('settings.teamGuideInviteEmailPrompt')}</p>
                <Button size="small" onClick={() => navigate(INVITE_PATH)}>
                  {t('settings.teamInviteByEmail')}
                </Button>
              </div>
            </div>
          </section>
        )}

        {/* STEP 4: Share first work (shown unlocked alongside Step 3 once workspace exists, or when Step 4 is selected) */}
        {(activeStep === 'share' || (activeStep === 'invite' && !!workspace && !shared)) && (
          <section
            className="first-run-workspace team-guide-card"
            aria-label={t('settings.teamStartShare')}
            data-step="share"
            data-highlighted={highlightedStep === 'share' || undefined}
          >
            <h2>
              <span>{t('settings.teamStartShare')}</span>
              <small>{workspace ? t('settings.teamGuideStepUnlocked') : t('settings.teamGuideStepOf', { step: '4' })}</small>
            </h2>
            {workspace ? (
              <>
                <p className="first-run-fine">{t('settings.teamGuideShareBody')}</p>
                <div className="team-guide-share-actions">
                  <Button
                    variant="primary"
                    size="small"
                    onClick={() => navigate(`/workspaces/${encodeId(workspace.id)}/new?visibility=team`)}
                  >
                    {workspace.name
                      ? t('settings.teamGuideShareSessionIn', { workspace: workspace.name })
                      : t('settings.teamNewSession')}
                  </Button>
                  <Button size="small" onClick={() => navigate('/projects')}>
                    {t('settings.teamGuideShareProjects')}
                  </Button>
                  <Link className="team-guide-inline-link" to="/tasks">
                    {t('settings.teamGuideShareTasks')}
                  </Link>
                </div>
              </>
            ) : (
              <>
                <p className="first-run-fine">{t('settings.teamGuideShareNoWorkspaceBody')}</p>
                <div className="team-guide-share-actions">
                  <Button variant="primary" size="small" onClick={() => setPickedStep('workspace')}>
                    {t('settings.teamGuideShareCreateWorkspaceFirst')}
                  </Button>
                  <Button size="small" onClick={() => navigate('/projects')}>
                    {t('settings.teamGuideShareProjects')}
                  </Button>
                  <Link className="team-guide-inline-link" to="/tasks">
                    {t('settings.teamGuideShareTasks')}
                  </Link>
                </div>
              </>
            )}
          </section>
        )}

        {/* Folded Step 4 when viewing Step 3 and shared work is already done */}
        {activeStep === 'invite' && shared && (
          <FoldedRow
            num={4}
            done
            title={t('settings.teamStartShare')}
            subtitle={t('settings.teamGuideShareDoneSub')}
            actions={
              <Button variant="link" size="small" onClick={() => setPickedStep('share')}>
                {t('settings.teamGuideExpand')}
              </Button>
            }
          />
        )}

        {/* ALL DONE celebration state */}
        {activeStep === 'done' && (
          <section className="team-guide-done-card" data-step="done">
            <h2>
              <CheckOutlined aria-hidden />
              <span>{t('settings.teamGuideAllDoneTitle', { team: team.name })}</span>
            </h2>
            <p>{t('settings.teamGuideAllDoneBody')}</p>
            <div className="team-guide-share-actions">
              {workspace && (
                <Button variant="primary" size="small" onClick={() => navigate(`/workspaces/${encodeId(workspace.id)}`)}>
                  {t('settings.teamGuideAllDoneEnter', { workspace: workspaceName })}
                </Button>
              )}
              <Button size="small" onClick={() => navigate('/settings/team/members')}>
                {t('settings.teamGuideAllDoneSettings')}
              </Button>
            </div>
          </section>
        )}

        {guideAvailable && (
          conversation ? (
            <AskConversation
              askId={conversation}
              guide={{ flow: 'team', step: activeStep }}
              embedded
              onOpenArticle={(slug) => help.openHelp({ slug })}
            />
          ) : (
            <NewAsk
              article={null}
              query={null}
              pageChip={false}
              guide={{ flow: 'team', step: activeStep }}
              setupQuestions={setupQuestions}
              onAsked={setConversation}
            />
          )
        )}
      </div>
    </section>
  );
}

function FoldedRow({
  num,
  done,
  title,
  subtitle,
  actions,
}: {
  num: number;
  done: boolean;
  title: string;
  subtitle: string;
  actions?: ReactNode;
}) {
  const { t } = useLocale();
  return (
    <div className="team-guide-folded" data-done={done || undefined}>
      <span
        className="team-guide-folded-mark"
        role="img"
        aria-label={t(done ? 'settings.teamStartDone' : 'settings.teamStartToDo')}
      >
        {done ? <CheckOutlined aria-hidden /> : num}
      </span>
      <span className="team-guide-folded-title">{title}</span>
      <span className="team-guide-folded-sub">{subtitle}</span>
      {actions && <div className="team-guide-folded-actions">{actions}</div>}
    </div>
  );
}
