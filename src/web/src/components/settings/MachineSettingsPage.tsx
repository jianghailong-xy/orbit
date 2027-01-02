import { AgentFixButton, AgentFixLine } from '../AgentFix';
import { HelpForError } from '../help/HelpLearnMore';
import { ENGINE_UPDATE_FIX_TARGET, agentFixView, attentionFixTarget } from '../../lib/agentFix';
import {
  BranchesOutlined,
  CloudDownloadOutlined,
  CopyOutlined,
  DashboardOutlined,
  DeleteOutlined,
  DisconnectOutlined,
  EditOutlined,
  HddOutlined,
  KeyOutlined,
  LoginOutlined,
  MoreOutlined,
  PlusOutlined,
  ReloadOutlined,
  RightOutlined,
  SyncOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { engineUpdateFailedLines, engineUpdateLineFailed, type LoginEngine, type UiLanguage } from '@orbit/shared';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, cleanUpWorkspaceRepo } from '../../api';
import { encodeId, routeId } from '../../lib/idCodec';
import { machineDraftPath, machineName } from '../../lib/machineSetup';
import { formatResetTime } from '../../lib/providerPools';
import { managedRowOf, useManagedRunner, useTeamManagedRunner, useWakeForSignIn } from '../../lib/managedRunner';
import { RunnerBrowserSection } from './RunnerBrowserSection';
import { RunnerTeamsSection } from './RunnerTeamsSection';
import { MachineAssigneeSection, MemberLoginsSection, TeamMachineEngines, TeamMachinePower, TeamMachineSharedBy } from './TeamMachineSections';
import { useTeam } from '../../lib/accounts';
import { isMyMachine, TEAM_SIGN_INS_NOTE, useManagesMachines } from '../../lib/teamMachines';
import { ManagedRunnerNotice } from '../ManagedRunnerNotice';
import { ManagedUpdateCard } from '../ManagedUpdateCard';
import { BetaHeldCard } from '../BetaHeldCard';
import { managedVersionLine, readUpdateOutcome } from '../../lib/managedRunnerUpdate';
import { machineEmpty } from '../../lib/machineSetupCopy';
import { publishedRunnerVersionQuery, workspaceSessionCountsQuery } from '../../lib/queries';
import {
  MachineEngines,
  accountsGroup,
  ownSignInPanel,
  tildePath,
  useDismissEngineUpdateWarning,
  useOpenAccounts,
} from '../RunnerEngines';
import { EngineKeysFooter } from '../EngineKeysFooter';
import { useRunnerTokenRotation } from '../RunnerTokenRotation';
import type { Runner, RunnerQueuedHoldReason } from '../TasksSidePanel';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/ConfirmDialog';
import { Dialog } from '../ui/Dialog';
import { Input } from '../ui/Input';
import { Menu, type MenuItem } from '../ui/Menu';
import { NumberInput } from '../ui/NumberInput';
import { Select } from '../ui/Select';
import { Spinner } from '../ui/Spinner';
import { copyText } from '../../lib/clipboard';
import { REPO_CLEANUP_QUEUED, repoCleanupConfirm } from '../../lib/repoCleanup';
import {
  compareRunnerVersions,
  isReleaseVersion,
  keepFreeLabel,
  latestRunnerVersion,
  keepFreeTiers,
  runnerAttention,
  runnerCanUpdateNow,
  runnerDisk,
  runnerLocationLine,
  runnerVersionLine,
  workspacesOnRunner,
  type AttentionItem,
  type AttentionKind,
} from '../../lib/runnerAttention';
import {
  runnerUpdateNowConfirmTitle,
  runnerVersionInstallsWhenQuiet,
  attentionDismissUntilNextRelease,
  attentionQuotaResets,
  runnerOfflineLastSeen,
  runnerRunningOf,
  runnerRunningNow,
  runnerQueuedCount,
  runnerMaxBelowRunning,
  runnerVersionUpdatingTo,
  runnerWorkspaceRunning,
} from '../../lib/runnerCopy';
import { runnerQuietMinutes, runnerUpdateCard } from '../../lib/runnerUpdateCard';
import { RunnerUpdateLaterMenu } from '../RunnerUpdateLater';
import { RunnerUpdateNowButton } from '../RunnerUpdateNow';
import { runnerTakesUpdateNow } from '../../lib/runnerUpdateNow';
import { useClaudeRegionCheckAgain } from '../../lib/claudeRegion';
import { claudeRegionChecked } from '../../lib/claudeRegionCopy';
import { ago, ENGINE_CLI_NAME } from '../../lib/runnerEngines';
import { useToast } from '../../lib/toast';
import { renderSegments, useLocale } from '../../lib/locale';
import { dateLocales } from '../../lib/timeWords';
import { MachineResources } from './MachineResources';
import { DANGER_ZONE, SettingsCard, SettingsRow, SettingsSection } from './SettingsBlocks';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from '../ui/Tooltip';
import { type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];
import './Settings.css';

/** What this page reads of a workspace: its row, and what Needs Attention and the disk bar read. */
interface MachineWorkspace {
  id: string;
  name: string;
  runnerId?: string | null;
  workDir?: string | null;
  enabled?: boolean;
  workDirFreeBytes?: string | number | null;
  workDirTotalBytes?: string | number | null;
  machines?: { runnerId: string }[];
}

/** The engines a deep link (`?engine=`, from `/infrastructure?runner=…&engine=…`) may name. */
const LINK_ENGINES: readonly LoginEngine[] = ['claude', 'codex', 'kimi', 'antigravity', 'cursor', 'grok'];

const fmtTime = (d: string | null | undefined, language: UiLanguage): string =>
  d
    ? new Date(d).toLocaleString(dateLocales(language), {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '—';

/** A day, with the year only when it isn't this one: `Jun 18`, `Dec 3, 2025`. */
const fmtDate = (d: string | null | undefined, language: UiLanguage): string => {
  const at = d ? new Date(d) : null;
  if (!at || Number.isNaN(at.getTime())) return '—';
  return at.toLocaleDateString(dateLocales(language), {
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
  });
};

/** Each Needs Attention card's mark, by what it is about. */
const ATTENTION_ICON: Record<AttentionKind, ReactNode> = {
  offline: <DisconnectOutlined />,
  noCliSignedIn: <LoginOutlined />,
  engineSignedOut: <LoginOutlined />,
  claudeRegionUnsupported: <WarningOutlined />,
  checkoutStuck: <BranchesOutlined />,
  quotaNearLimit: <DashboardOutlined />,
  diskLow: <HddOutlined />,
  cannotSelfUpdate: <CloudDownloadOutlined />,
  engineNotUpdating: <SyncOutlined />,
};

/**
 * /settings/machines/:id — one machine, in Settings' single column (docs/mocks/settings-redesign,
 * board-3), most-handled first: its name with a status pill and a ⋯ holding the machine's actions, what
 * needs a person, then Engines, Capacity, the workspaces on it (listed and linked only: a workspace's
 * settings have one home, its own page), abandoned checkouts when there are any, About, and Delete.
 *
 * What was RunnerDetailPage's machine half; the rules and copy are runnerAttention's and runnerCopy's.
 */
const HOLD_REASON_KEYS = {
  runner_memory_low: 'settings.runnerHoldMemoryLow',
  disk_below_floor: 'settings.runnerHoldDiskLow',
  runner_updating: 'settings.runnerHoldUpdating',
  runner_stopping: 'settings.runnerHoldStopping',
  checkout_busy: 'settings.runnerHoldCheckoutBusy',
  limit_held: 'settings.runnerHoldLimitHeld',
  runner_at_capacity: 'settings.runnerHoldAtCapacity',
} as const satisfies Record<RunnerQueuedHoldReason, string>;

/**
 * How often the machine page re-reads the runners: every 4 s while an engine install or an account
 * removal on this machine is in flight, as the old engine card list did, since its progress lives on
 * the runner row; every 5 s while the runner is online with active or queued work; every 15 s
 * otherwise. A finished install (not an update) still counts: the row waits for the probe that
 * retires it. So does a removal the machine reported done while it still reports the account.
 */
export function machinePagePollMs(runners: Runner[] | undefined, runnerId: string | null): number {
  const r = runners?.find((one) => one.id === runnerId);
  const inFlight =
    !!r &&
    (r.install?.status === 'pending' ||
      r.install?.status === 'installing' ||
      (r.install?.status === 'done' && r.install?.mode !== 'update') ||
      r.accountRemove?.status === 'pending' ||
      (r.accountRemove?.status === 'done' && !!r.online &&
        !!r.engines?.some((e) => e.engine === r.accountRemove?.engine &&
          e.accounts?.some((a) => a.id === r.accountRemove?.account))));
  if (inFlight) return 4_000;
  const activeWork =
    !!r &&
    !!r.online &&
    (Boolean(r.hasActiveWork) ||
      (r.activeSessions ?? 0) > 0 ||
      (r.queuedSessions ?? 0) > 0 ||
      (r.integrationJobs?.running ?? 0) > 0 ||
      (r.integrationJobs?.queued ?? 0) > 0);
  return activeWork ? 5_000 : 15_000;
}

/** The lines of an update run that need the person reading it: the failures, and an install Orbit
 *  is not allowed to replace (only its owner can update it). Everything else — current, updated,
 *  pinned, waiting for sessions to finish, retried on the next pass — sorts itself out, and listing
 *  it buried the one line that mattered. Phrases are the runner's, src/runner-go/engineupdate.go. */
function engineUpdateReportLines(message: string | null | undefined, t: TranslateFn): string[] {
  if (!message) return [t('projects.machineUpdateNothing')];
  const lines = message
    .split('\n')
    .filter((line) => engineUpdateLineFailed(line) || line.includes('owned by another user'));
  return lines.length > 0 ? lines : [t('projects.machineUpdateAllFine')];
}

/** A managed runner's row tone as the pill's colour; a moving state carries a spinner on the neutral pill. */
const MANAGED_PILL = { ready: 'online', progress: 'offline', idle: 'offline', attention: 'attention' } as const;

export function MachineSettingsPage() {
  const { t, segments, resolved } = useLocale();
  const runnerId = routeId(useParams().id);
  // The Updated card's record is kept on this browser; the card says when it changes, so About's line follows.
  const [, setOutcomeRead] = useState(0);
  const refreshOutcome = useCallback(() => setOutcomeRead((n) => n + 1), []);
  const navigate = useNavigate();
  const [confirm, confirmation] = useConfirm();
  const message = useToast();
  const qc = useQueryClient();
  const team = useTeam();
  // A team's member signs in here for themselves and runs their own Cloud Machine; the rest is an admin's.
  const manages = useManagesMachines();

  const runners = useQuery({
    queryKey: ['runners'],
    queryFn: () => api<Runner[]>('/runners'),
    refetchInterval: (q) => machinePagePollMs(q.state.data, runnerId),
  });
  const runner = (runners.data ?? []).find((r) => r.id === runnerId) ?? null;
  // When this machine is the account's managed runner: its state in the shared words, and its notice on top.
  const { managed: accountManaged } = useManagedRunner();
  const teamShared = runner?.teamShared === true;
  const sharedManaged = useTeamManagedRunner(teamShared ? runner?.id : undefined);
  const ownedManaged = accountManaged?.status.runnerId && routeId(accountManaged.status.runnerId) === runnerId ? accountManaged : null;
  const managed = teamShared ? sharedManaged : ownedManaged;
  // Asleep while it waits for a login: opening its page, where it is signed in, wakes it.
  useWakeForSignIn(ownedManaged);

  const workspacesQ = useQuery({
    queryKey: ['workspaces'],
    meta: { entities: ['workspace', 'checkout'] },
    queryFn: () => api<MachineWorkspace[]>('/workspaces'),
  });
  const workspaces = runnerId ? workspacesOnRunner(workspacesQ.data ?? [], runnerId) : [];
  // Each workspace's sessions in flight, for its row's "N running" — the sidebar's own tallies.
  const sessionCounts = useQuery(workspaceSessionCountsQuery()).data ?? [];
  const runningIn = (workspaceId: string) => sessionCounts.find((count) => count.workspaceId === workspaceId)?.running ?? 0;
  // Those with something running first, then by name; never by how many, which would keep moving the rows.
  const listedWorkspaces = [...workspaces].sort(
    (a, b) => Number(runningIn(b.id) > 0) - Number(runningIn(a.id) > 0) || a.name.localeCompare(b.name),
  );
  // The newest runner release anyone can see: this instance's /dl/version.json, or any of the
  // account's runners, whichever is newer.
  const latestVersion = latestRunnerVersion(useQuery(publishedRunnerVersionQuery()).data, runners.data ?? []);

  const [renaming, setRenaming] = useState(false);
  const [renameVal, setRenameVal] = useState('');
  const renameInput = useRef<HTMLInputElement>(null);
  const actionsButton = useRef<HTMLButtonElement>(null);
  const renameMut = useMutation({
    mutationFn: (displayName: string) => api(`/runners/${runnerId}`, { method: 'PATCH', body: { displayName } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['runners'] });
      setRenaming(false);
    },
    onError: (e: Error) => message.error(t('projects.machineRenameFailed'), e.message),
  });

  // Max Concurrent's dialog, and what is typed into it. It saves as it changes, as the iOS sheet does
  // (docs/mocks/web-max-concurrent-dialog): 350 ms after the last press, and at once when it closes.
  // The ref is what a save reads: it is written the moment the field reports a value — including the
  // in-range one it corrects an out-of-range entry to — which the state would only have by the next render.
  const [maxOpen, setMaxOpen] = useState(false);
  const [maxDraft, setMaxDraft] = useState<number | null>(null);
  const maxTyped = useRef<number | null>(null);
  const maxSaved = useRef<number | null>(null);
  const maxSaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(maxSaveTimer.current), []);
  const maxButton = useRef<HTMLButtonElement>(null);
  // Capacity saves as it changes — Max Concurrent on its dialog's Save, dropdowns on pick. The value goes
  // into the runner list at once, so a control doesn't snap back to the old number while the save lands.
  const capacityMut = useMutation({
    mutationFn: (patch: { maxConcurrent?: number; minFreeDiskMb?: number | null }) =>
      api<{ notice?: string }>(`/runners/${runnerId}`, { method: 'PATCH', body: patch }),
    // A managed runner's Max Concurrent is at most what its memory allows: the server says when it lowered the value.
    onSuccess: (saved) => {
      if (saved?.notice) message.info(t('projects.machineMaxLowered'), saved.notice);
    },
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: ['runners'] });
      const previous = qc.getQueryData<Runner[]>(['runners']);
      if (previous) {
        qc.setQueryData<Runner[]>(
          ['runners'],
          previous.map((r) => (r.id === runnerId ? { ...r, ...patch } : r)),
        );
      }
      return { previous };
    },
    onError: (e: Error, _patch, context) => {
      if (context?.previous) qc.setQueryData(['runners'], context.previous);
      message.error(t('projects.machineCapacitySaveFailed'), e.message);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['runners'] });
    },
  });
  // Where the disk card's "Set a Reserve…" lands.
  const capacityRef = useRef<HTMLDivElement>(null);
  const keepFreeRef = useRef<HTMLButtonElement>(null);
  // The sign-in panel open in Engines — a row's own, or the one a Needs Attention card's Sign In
  // opens on that engine's row — and the row that card (or a deep link) brought into view.
  const [signIn, setSignIn] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const engineParam = searchParams.get('engine');
  const linkedEngine = LINK_ENGINES.find((engine) => engine === engineParam) ?? null;
  const [signInEngine, setSignInEngine] = useState<LoginEngine | null>(linkedEngine);
  const [openedAccounts, foldOpened] = useOpenAccounts();
  // In a team a member's own accounts are listed at once: every one of them is in a group.
  const [foldedInTeam, setFoldedInTeam] = useState<string[]>([]);
  const openAccounts = team && runnerId
    ? LINK_ENGINES.map((engine) => accountsGroup(runnerId, engine)).filter((group) => !foldedInTeam.includes(group))
    : openedAccounts;
  const foldAccounts = (group: string, open: boolean) => {
    if (!team) return foldOpened(group, open);
    setFoldedInTeam((folded) => [...folded.filter((one) => one !== group), ...(open ? [] : [group])]);
  };
  // A link that named an engine (a "Not signed in" row elsewhere in the app) opens that engine's
  // accounts and brings its row into view; the parameter goes, so a reload doesn't do it again.
  useEffect(() => {
    if (!runnerId || !linkedEngine) return;
    setSignInEngine(linkedEngine);
    foldAccounts(accountsGroup(runnerId, linkedEngine), true);
    setSearchParams((params) => {
      params.delete('engine');
      return params;
    }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runnerId, linkedEngine]);
  // Update Engines: POST /runners/:id/engine-update takes no engine — it updates every CLI on the
  // machine, so it is the machine's to offer: from the ⋯, and from a Needs Attention card.
  const engineUpdate = useMutation({
    mutationFn: () => api(`/runners/${runnerId}/engine-update`, { method: 'POST' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['runners'] }),
    onError: (e: Error) => message.error(t('projects.machineEngineUpdateFailed'), e.message),
  });
  // Dismiss until next <Engine> release: hides this card and that engine's row panel until a newer release.
  const dismissUpdateWarning = useDismissEngineUpdateWarning(runnerId ?? '');
  const dismissEngineUpdate = useMutation({
    mutationFn: () => api(`/runners/${runnerId}/install`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['runners'] }),
  });
  // The model picker lists what these CLIs report, re-read hourly by the runner — and on the spot
  // after it installs a newer engine. This asks for a pass now; the refreshed catalog simply arrives
  // on a heartbeat, which is why the toast promises a minute rather than showing progress.
  const refreshModels = useMutation({
    mutationFn: () => api(`/runners/${runnerId}/refresh-models`, { method: 'POST' }),
    onSuccess: () => {
      message.success(t('projects.machineModelsRefreshing'));
      void qc.invalidateQueries({ queryKey: ['runners'] });
    },
    onError: (e: Error) => message.error(t('projects.machineModelsRefreshFailed'), e.message),
  });
  // Update Runner Now: the runner checks for its release at once rather than at its next 10-minute
  // check, by the same rules — a turn in flight still holds the install.
  const runnerUpdate = useMutation({
    mutationFn: () => api(`/runners/${runnerId}/self-update`, { method: 'POST' }),
    onSuccess: () => {
      message.success(t('settings.runnerUpdateRunnerRequested'));
      void qc.invalidateQueries({ queryKey: ['runners'] });
    },
    onError: (e: Error) => message.error(t('projects.machineRunnerUpdateFailed'), e.message),
  });
  // Check again (docs/claude-region-check-contract.md §7), for a machine blocked for the Claude region.
  const regionCheck = useClaudeRegionCheckAgain({ id: runnerId ?? '', region: runner?.region });
  const rotation = useRunnerTokenRotation();
  // Repair a checkout stuck mid-merge — the same request and words as a session's merge bar.
  const repairMut = useMutation({
    mutationFn: (workspaceId: string) => cleanUpWorkspaceRepo(workspaceId),
    onSuccess: () => {
      message.success(t(REPO_CLEANUP_QUEUED));
      void qc.invalidateQueries({ queryKey: ['workspaces'] });
    },
    onError: (e: Error) => message.error(t('sessions.consoleCleanupFailed'), e.message),
  });
  const deleteMut = useMutation({
    mutationFn: () => api(`/runners/${runnerId}`, { method: 'DELETE' }),
    onSuccess: () => {
      // On to the next machine in the nav, or General when this was the last one.
      const next = (runners.data ?? []).find((r) => r.id !== runnerId);
      void qc.invalidateQueries({ queryKey: ['runners'] });
      navigate(next ? `/settings/machines/${next.id}` : '/settings/general', { replace: true });
    },
    onError: (e: Error) => message.error(t('projects.machineDeleteFailed'), e.message),
  });

  if (runners.isLoading) {
    return (
      <div style={{ padding: 48, textAlign: 'center' }}>
        <Spinner />
      </div>
    );
  }
  if (!runner) {
    return <p className="settings-empty">{t('projects.machineNotFound')}</p>;
  }

  // Whether this is the account's managed runner: its row says so, or (an older server) the managed status.
  const isManaged = !!managed || runner.managed === true;
  // The managed runner is Orbit Cloud, unless its owner named it (machineName).
  const shownName = machineName(runner, managed ? runnerId : null, t);
  const nowMs = Date.now();
  // The managed runner's state is its shared label and notice: its heartbeat's "offline" card is not repeated.
  const managedRow = managedRowOf(managed, runnerId, t);
  const attention = runnerAttention({ runner, workspaces, nowMs, latestVersion, managed: isManaged, team: !!team }, t).filter(
    (item) => !(managedRow && item.kind === 'offline')
      && !(teamShared && ['engineSignedOut', 'noCliSignedIn', 'quotaNearLimit'].includes(item.kind)),
  );

  // The tightest disk its workspaces sit on (Resources' Disk, for a runner that reads none itself), and the floor
  // it keeps free.
  const disk = runnerDisk(workspaces);
  const reserveMb = runner.minFreeDiskMb != null && runner.minFreeDiskMb > 0 ? runner.minFreeDiskMb : null;
  // Keep Free's picks, as minFreeDiskMb with 0 standing for Off (a Select value can't be null). A
  // floor set to something other than a tier is shown as it is, in order, rather than as "Off".
  const keepFreeOptions = [
    ...keepFreeTiers(t).map((tier) => ({ value: tier.mb ?? 0, label: tier.label })),
    ...(reserveMb !== null && !keepFreeTiers(t).some((tier) => tier.mb === reserveMb)
      ? [{ value: reserveMb, label: keepFreeLabel(reserveMb, t) }]
      : []),
  ].sort((a, b) => a.value - b.value);

  // Max Concurrent's use: how many of its slots are taken now — online only, as the head's count; amber when all are.
  const running =
    runner.online && typeof runner.maxConcurrent === 'number' && runner.maxConcurrent > 0
      ? (() => {
          const active = runner.activeSessions ?? 0;
          const max = runner.maxConcurrent;
          const queued = runner.queuedSessions ?? 0;
          const percent = Math.min(100, Math.max(0, Math.round((active / max) * 100)));
          const queuedPercent =
            queued > 0 ? Math.min(100 - percent, Math.max(0, Math.round((queued / max) * 100))) : 0;
          const full = active >= max;
          const holdReason =
            queued > 0 && active < max && runner.queuedHoldReason && HOLD_REASON_KEYS[runner.queuedHoldReason]
              ? t(HOLD_REASON_KEYS[runner.queuedHoldReason])
              : null;
          return { active, max, queued, percent, queuedPercent, full, holdReason };
        })()
      : null;
  const landingJobs =
    runner.online &&
    runner.integrationJobs &&
    runner.integrationJobs.running + runner.integrationJobs.queued > 0
      ? (() => {
          const { running: active, queued, maxConcurrent: max } = runner.integrationJobs!;
          const percent = max > 0 ? Math.min(100, Math.max(0, Math.round((active / max) * 100))) : 0;
          const queuedPercent =
            queued > 0 && active < max && max > 0
              ? Math.min(100 - percent, Math.max(0, Math.round((queued / max) * 100)))
              : 0;
          return { active, queued, max, percent, queuedPercent, full: active >= max };
        })()
      : null;
  // A managed runner's memory ceiling: the stepper stops there, as the server would lower anything above it.
  const maxCeiling = runner.maxConcurrentCeiling ?? undefined;
  // Below what runs now: the numeral turns amber and a warning card says the running ones carry on.
  const maxWarn = running !== null && maxDraft !== null && maxDraft < running.active;
  const openMaxConcurrent = () => {
    const start = Math.min(maxCeiling ?? Infinity, runner.maxConcurrent ?? 1);
    maxTyped.current = start;
    maxSaved.current = start;
    setMaxDraft(start);
    setMaxOpen(true);
  };
  const saveMaxConcurrent = () => {
    clearTimeout(maxSaveTimer.current);
    const next = maxTyped.current;
    const before = maxSaved.current;
    if (next === null || next === before) return;
    maxSaved.current = next;
    capacityMut.mutate(
      { maxConcurrent: next },
      {
        // The page's reading goes back by itself; an open dialog goes back with it.
        onError: () => {
          if (maxSaved.current !== next) return;
          maxSaved.current = before;
          maxTyped.current = before;
          setMaxDraft(before);
        },
      },
    );
  };
  const changeMaxConcurrent = (next: number | null) => {
    maxTyped.current = next;
    setMaxDraft(next);
    clearTimeout(maxSaveTimer.current);
    maxSaveTimer.current = setTimeout(saveMaxConcurrent, 350);
  };
  const stepMaxConcurrent = (by: number) =>
    changeMaxConcurrent(Math.min(maxCeiling ?? Infinity, Math.max(1, (maxTyped.current ?? runner.maxConcurrent ?? 1) + by)));
  const closeMaxConcurrent = () => {
    saveMaxConcurrent();
    setMaxOpen(false);
  };

  // About's version line: current, catching up by itself, or stuck until someone upgrades it. A
  // runner that reports where its updates stand says which; an older one is judged by runsAsRoot.
  const version = runner.version?.trim() || null;
  // The account's managed runner before it first reports (preparing, waiting for capacity, failed to
  // start): no version, no readings, no engines. Once it reports, the page is the ordinary one.
  const managedOutcome = managed && runnerId ? readUpdateOutcome(runnerId) : null;
  const managedWaiting = !!managedRow && managedRow.kind !== 'available' && !version;
  // Orbit Cloud's version line: the build it runs (`Build 95884b1 · Nov 16`), never "Kept up to date by Orbit".
  const managedBuild = isManaged ? managedVersionLine(managed, version, managedOutcome, t) : null;
  // `next`: the note names the release that waits, so it isn't read as being about the version beside it.
  const versionNote = ((): { text: string; warn: boolean; next?: boolean } | null => {
    // Orbit rolls the managed runner's image; its Update card (managed.status.update) says when one waits.
    if (isManaged) return managedBuild || isReleaseVersion(version) ? { text: t('settings.managedRunnerUpdatedByOrbit'), warn: false } : null;
    if (!version || !latestVersion) return null;
    const stuck = attention.find((item) => item.kind === 'cannotSelfUpdate');
    if (stuck) return { text: stuck.short, warn: true };
    // Held back from a newer beta by the account's Beta updates: its card says so, not that it installs when idle.
    if (runner.betaHeld) return null;
    if (compareRunnerVersions(version, latestVersion) >= 0) return { text: t('settings.runnerVersionLatest'), warn: false };
    // Draining or restarting for a release: `0.1.253 · updating to 0.1.254`, in the card's amber.
    const target = runner.selfUpdate?.targetVersion;
    const phase = runner.selfUpdate?.phase;
    if (target && (phase === 'draining' || phase === 'restarting')) {
      return { text: runnerVersionUpdatingTo(target, t), warn: true };
    }
    const state = runner.selfUpdate?.state;
    if (state === 'heldByRollout') return { text: `${latestVersion} ${t('settings.runnerVersionNotRolledOut')}`, warn: false, next: true };
    if (state === 'enabled' || state === 'waitingForIdle') {
      const quiet = runner.selfUpdate?.quietWindowSeconds;
      return {
        text: `${latestVersion} ${quiet ? runnerVersionInstallsWhenQuiet(runnerQuietMinutes(quiet), t) : t('settings.runnerVersionInstallsWhenIdle')}`,
        warn: false,
        next: true,
      };
    }
    if (state) return null;
    return runner.runsAsRoot ? { text: `${latestVersion} ${t('settings.runnerVersionInstallsWhenIdle')}`, warn: false, next: true } : null;
  })();
  // How it came to the version it runs, under Version, for a runner that reports the last update it
  // installed into itself. Nothing when it has been moved to another version by hand since.
  const lastUpdate = (() => {
    const report = runner.selfUpdate;
    // A managed runner never installs a release into itself: Orbit replaces its image.
    if (!report?.lastUpdatedAt || isManaged) return null;
    if (report.lastUpdatedTo && report.lastUpdatedTo !== version) return null;
    const updated = report.lastUpdatedFrom
      ? t('settings.runnerUpdatedFrom', { version: report.lastUpdatedFrom })
      : t('settings.runnerUpdated');
    return [updated, fmtTime(report.lastUpdatedAt, resolved)].join(t('settings.runnerLineSeparator'));
  })();
  // The Update card's Update Now… (interrupting the turns in flight) replaces About's Update Runner Now,
  // which only asks for an earlier check, on a runner that takes it.
  const takesUpdateNow = runnerTakesUpdateNow(runner);
  const canUpdateNow = !teamShared && runnerCanUpdateNow(runner, nowMs) && !takesUpdateNow;
  // Where a release it is behind stands, from a runner that says (null for one that doesn't).
  const updateCard = runnerUpdateCard(runner.selfUpdate, nowMs, runner.updateTurns, t);
  // A self-managed runner held back from a newer beta by the account's Beta updates; Orbit Cloud's hold comes on its managed status.
  const betaHeld = managed ? null : runner.betaHeld ?? null;
  // An engine update shares the runner's one relay slot with an engine's install. Only a run in
  // `update` mode is Engines' news; an install's belongs to the row that started it.
  const relay = runner.install;
  const updating = relay?.mode === 'update';
  const relayInFlight = relay?.status === 'pending' || relay?.status === 'installing';
  // A finished run with a failed line can be handed to an agent; the server reads the same lines.
  const updateFixView = updating && engineUpdateFailedLines(relay?.message).length > 0
    ? agentFixView(runner.agentFix, ENGINE_UPDATE_FIX_TARGET, 'report')
    : null;

  const openRename = () => {
    setRenameVal(shownName);
    setRenaming(true);
  };
  const focusKeepFree = () => {
    capacityRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    keepFreeRef.current?.focus({ preventScroll: true });
  };
  const copyCommand = (command: string) =>
    void copyText(command).then((ok) =>
      ok ? message.success(t('auth.enrollCommandCopied')) : message.error(t('auth.enrollCopyCommandFailed')),
    );
  const confirmDelete = () =>
    void confirm({
      title: t('projects.machineDeleteTitle', { name: shownName }),
      description: t('settings.runnerRemoveFooterApple'),
      confirmText: t('common.delete'),
      danger: true,
      cancelText: t('common.cancel'),
      onConfirm: () => deleteMut.mutateAsync(),
    });

  /** What a card offers, with Fix with an agent where its fix is work on this machine — after the card's own
   *  button, and before Update Engines Now's Dismiss link. */
  const attentionAction = (item: AttentionItem, fixButton: ReactNode): ReactNode => {
    if (!manages) return item.action?.kind === 'signIn' ? cardAction(item, null) : null;
    if (item.action?.kind === 'updateEngines') return cardAction(item, fixButton);
    const own = cardAction(item, null);
    return own || fixButton ? <>{own}{fixButton}</> : null;
  };

  /** The one thing a card offers, where it has one. */
  const cardAction = (item: AttentionItem, fixButton: ReactNode): ReactNode => {
    const action = item.action;
    switch (action?.kind) {
      case 'signIn': {
        // Signed in where the engine is listed, below: its row's sign-in opens — under Default, in
        // its group of accounts opened for it — and the row comes into view.
        const engine = action.engine;
        return engine && engine !== 'opencode' && engine !== 'dsh' && engine !== 'pi' ? (
          <Button
            size="small"
            onClick={() => {
              setSignIn(ownSignInPanel(runner, engine));
              setSignInEngine(engine);
              foldAccounts(accountsGroup(runner.id, engine), true);
            }}
          >
            {t('settings.runnerSignIn')}
          </Button>
        ) : null;
      }
      case 'repair': {
        const workspaceId = action.workspaceId;
        const root = typeof item.params.root === 'string' ? item.params.root : '';
        return workspaceId ? (
          <Button
            size="small"
            loading={repairMut.isPending}
            onClick={() => {
              const cleanup = repoCleanupConfirm(root, t);
              void confirm({
                title: cleanup.title,
                description: cleanup.content,
                confirmText: cleanup.okText,
                onConfirm: () => repairMut.mutateAsync(workspaceId).catch(() => {}),
              });
            }}
          >
            {t('settings.runnerRepair')}
          </Button>
        ) : null;
      }
      case 'setReserve':
        return (
          <Button size="small" onClick={focusKeepFree}>
            {t('settings.runnerSetAReserve')}
          </Button>
        );
      case 'copyCommand': {
        const command = action.command;
        return command ? (
          <Button size="small" icon={<CopyOutlined />} onClick={() => copyCommand(command)}>
            {t('settings.runnerCopyCommand')}
          </Button>
        ) : null;
      }
      case 'updateEngines': {
        const engine = action.engine;
        return (
          <>
            <Button size="small" disabled={engineUpdate.isPending} onClick={() => engineUpdate.mutate()}>
              {t('settings.runnerUpdateEnginesNow')}
            </Button>
            {fixButton}
            {/* Until the next release: only a warning against a known latest has one to wait for. */}
            {engine && item.params.latest && (
              <button
                className="re-link"
                type="button"
                disabled={dismissUpdateWarning.isPending}
                onClick={() => dismissUpdateWarning.mutate(engine)}
              >
                {attentionDismissUntilNextRelease(ENGINE_CLI_NAME[engine], t)}
              </button>
            )}
          </>
        );
      }
      case 'updateRunner':
        return (
          <Button size="small" disabled={runnerUpdate.isPending} onClick={() => runnerUpdate.mutate()}>
            {t('settings.runnerUpdateRunnerNow')}
          </Button>
        );
      case 'checkRegion':
        return (
          <Button size="small" disabled={!runner.online} loading={regionCheck.checking} onClick={regionCheck.checkAgain}>
            {t('settings.claudeRegionCheckAgain')}
          </Button>
        );
      default:
        return null;
    }
  };

  // A quota card says when the window resets first, in the reader's own time zone.
  const attentionDetail = (item: AttentionItem): string => {
    const resetsAt = item.params.resetsAt;
    return typeof resetsAt === 'string' ? `${attentionQuotaResets(formatResetTime(resetsAt, undefined, resolved, t), t)} ${item.detail}` : item.detail;
  };

  // The old page's Actions, and the escape hatches that sat in Engines' and About's heads (board-3 ①②):
  // Rename, Update runner now (where a check now can change something), Update engines and Refresh
  // models (while it is online, as before), Rotate token, Delete (neither on Orbit Cloud).
  const kebab: MenuItem[] = [
    { key: 'rename', icon: <EditOutlined />, label: t('settings.machineSetupCreatedRename'), onSelect: openRename },
    ...(canUpdateNow
      ? [
          {
            key: 'update-runner',
            icon: <CloudDownloadOutlined />,
            label: t('settings.runnerUpdateRunnerNow'),
            disabled: runnerUpdate.isPending,
            onSelect: () => runnerUpdate.mutate(),
          },
        ]
      : []),
    ...(runner.online
      ? [
          {
            key: 'update-engines',
            icon: <SyncOutlined />,
            label: relayInFlight && updating ? t('projects.machineUpdatingEngines') : t('projects.machineUpdateEngines'),
            disabled: relayInFlight || engineUpdate.isPending,
            onSelect: () => engineUpdate.mutate(),
          },
          {
            key: 'refresh-models',
            icon: <ReloadOutlined />,
            label: t('projects.machineRefreshModels'),
            disabled: refreshModels.isPending,
            onSelect: () => refreshModels.mutate(),
          },
        ]
      : []),
    // Orbit Cloud is part of the account: the server refuses both for it, so neither is offered.
    ...(isManaged
      ? []
      : ([
          {
            key: 'rotate',
            icon: <KeyOutlined />,
            label: t('projects.runnerTokenRotate'),
            onSelect: () => rotation.confirmRotate(runner, actionsButton),
          },
          { type: 'separator', key: 'divider' },
          {
            key: 'delete',
            icon: <DeleteOutlined />,
            label: t('common.delete'),
            danger: true,
            onSelect: () =>
              void confirm({
                title: t('projects.machineDeleteTitle', { name: shownName }),
                description: t('settings.runnerRemoveFooterApple'),
                confirmText: t('common.delete'),
                danger: true,
                cancelText: t('common.cancel'),
                onConfirm: () => deleteMut.mutateAsync(),
                returnFocus: actionsButton,
              }),
          },
        ] satisfies MenuItem[])),
  ];

  // The status pill: online and how many of its sessions are running, amber when something needs a
  // person (the nav's dot says the same), grey and when it was last seen while offline.
  // The managed runner's pill is its shared short label instead (asleep is Asleep, never Offline).
  const pillTone = managedRow
    ? MANAGED_PILL[managedRow.tone]
    : !runner.online ? 'offline' : attention.length > 0 ? 'attention' : 'online';
  const pillText = managedRow
    ? managedRow.label
    : runner.online
    ? [t('settings.runnerOnline'), typeof runner.maxConcurrent === 'number' ? runnerRunningOf(runner.activeSessions ?? 0, runner.maxConcurrent, t) : null]
        .filter(Boolean)
        .join(t('settings.runnerLineSeparator'))
    : runner.lastHeartbeatAt
      ? runnerOfflineLastSeen(fmtTime(runner.lastHeartbeatAt, resolved), t)
      : t('settings.runnerOffline');
  const metaline = [
    runner.hostname || null,
    managedBuild ?? runnerVersionLine(version, isManaged, t),
    runner.online && runner.lastHeartbeatAt ? `${t('settings.runnerAboutLastCheckIn')} ${ago(runner.lastHeartbeatAt, nowMs, t)}` : null,
  ].filter(Boolean) as string[];
  // The country its IP is in, ahead of the rest; hovering it says when it was checked.
  const location = runnerLocationLine(runner.region, t);

  const runsAs =
    runner.runsAsRoot === true ? t('settings.runnerRunsAsRoot') : runner.runsAsRoot === false ? t('settings.runnerRunsAsRegularUser') : '—';

  // New workspace with this machine already picked.
  const addWorkspace = () => navigate(`/settings/workspaces/new?machine=${runner.id}`);

  return (
    <div className="machine-page">
      <header className="machine-head">
        <div className="machine-title-row">
          <h1 className="machine-title">{shownName}</h1>
          <span className={`machine-pill machine-pill--${pillTone}`} data-testid="machine-status">
            {managedRow?.tone === 'progress' ? (
              <Spinner size="small" aria-hidden />
            ) : (
              <span className={`settings-dot settings-dot--${pillTone}`} aria-hidden />
            )}
            {pillText}
          </span>
          <div style={{ flex: 1 }} />
          {teamShared && managed && <TeamMachinePower runnerId={runner.id} status={managed.status} />}
          {manages && <Menu
            align="end"
            items={kebab}
            tooltip={t('common.actions')}
            trigger={
              <Button ref={actionsButton} className="machine-more" icon={<MoreOutlined />} aria-label={t('common.actions')} />
            }
          />}
        </div>
        {(location || metaline.length > 0) && (
          <div className="machine-metaline">
            {location && runner.region && (
              <Tooltip content={claudeRegionChecked(ago(runner.region.checkedAt, nowMs, t), runner.region.name, runner.region.viaProxy, t)} side="bottom" align="start" delay={TEXT_TOOLTIP_DELAY_MS}>
                <span
                  data-testid="machine-location"
                >
                  {location}
                </span>
              </Tooltip>
            )}
            {location && metaline.length > 0 && t('settings.runnerLineSeparator')}
            {metaline.join(t('settings.runnerLineSeparator'))}
          </div>
        )}
      </header>

      {teamShared ? <TeamMachineSharedBy /> : runner.assignedTo !== undefined && <MachineAssigneeSection runnerId={runner.id} machine={shownName} assignedTo={runner.assignedTo} />}

      {/* Other members' agents run on this machine too, and what that means for a private session. */}
      {runner.sharedNotice && <p className="machine-shared-notice">{runner.sharedNotice}</p>}

      {/* The managed runner's own state, Retry and the way to a model included; none while it is ready. */}
      {managed && managed.display.kind !== 'available' && !(teamShared && managed.display.kind === 'modelUnavailable') && (
        <ManagedRunnerNotice
          managed={teamShared && !manages ? { ...managed, display: { ...managed.display, retry: false } } : managed}
          sharedRunnerId={teamShared ? runner.id : undefined}
          className="machine-managed-notice"
        />
      )}

      {/* Orbit Cloud's own Update card (docs/managed-runner-update-now-design.md): its image is behind. */}
      {managed && (!teamShared || manages) && (
        <ManagedUpdateCard
          managed={managed}
          teamShared={teamShared}
          machine={shownName}
          runnerId={runnerId ?? ""}
          idle={runner.hasActiveWork != null ? !runner.hasActiveWork : (runner.activeSessions ?? 0) === 0}
          onChange={refreshOutcome}
        />
      )}

      {/* Held back from a newer beta by the account's Beta updates (docs/runner-beta-updates-design.md): that line, in the
          Update card's place, with no Update Now. Orbit Cloud's is drawn by ManagedUpdateCard from its managed status. */}
      {betaHeld && manages && <BetaHeldCard latest={betaHeld.latest} />}

      {/* The Update card (board 4): a release this runner is behind, in the phase it reports. */}
      {updateCard && !betaHeld && (
        <section className={`rd-update-card ${updateCard.tone}`} aria-label={updateCard.title} data-phase={updateCard.phase} data-help-error="runner.outdated">
          <div className="rd-update-head">
            <div className="rd-update-title">{updateCard.title}</div>
            <div className="rd-update-tag">{updateCard.tag}</div>
          </div>
          <div className="rd-update-body">{updateCard.body}</div>
          <div className="rd-attention-learn"><HelpForError object={{ objectKind: 'machine', objectId: runner.id }} error="runner.outdated" /></div>
          {updateCard.progress && (
            <>
              <div className="rd-update-progress-label">{updateCard.progress.label}</div>
              <div
                className="rd-update-progress"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(updateCard.progress.done * 100)}
              >
                <span style={{ width: `${updateCard.progress.done * 100}%` }} />
              </div>
            </>
          )}
          {updateCard.turns && updateCard.turns.length > 0 && (
            <ul className="rd-update-turns">
              {updateCard.turns.map((turn) => (
                <li key={turn.id}>
                  <Link to={`/sessions/${encodeId(turn.id)}`}>{turn.title}</Link>
                  {turn.running && <span>{turn.running}</span>}
                </li>
              ))}
            </ul>
          )}
          {/* Later ▾ while draining (board 3 ⑦), Change ▾ once postponed; Update Now… (board 3 ⑧) in every
              phase with a release waiting, on a runner that takes it. A runner too old for it keeps the
              postponed card's Update Now…, which asks for an earlier check. */}
          {manages && (updateCard.phase === 'draining' || updateCard.phase === 'postponed' || (updateCard.phase === 'available' && takesUpdateNow)) && (
            <div className="rd-update-actions">
              {updateCard.phase !== 'available' && (
                <RunnerUpdateLaterMenu runnerId={runner.id} change={updateCard.phase === 'postponed'} />
              )}
              {takesUpdateNow && <RunnerUpdateNowButton runner={runner} machine={shownName} />}
              {updateCard.phase === 'postponed' && !takesUpdateNow && (
                <Button
                  loading={runnerUpdate.isPending}
                  onClick={() =>
                    void confirm({
                      title: runnerUpdateNowConfirmTitle(runner.selfUpdate?.targetVersion ?? '', t),
                      description: t('settings.runnerUpdateNowConfirmBody'),
                      confirmText: t('settings.runnerUpdateNowConfirm'),
                      onConfirm: () => runnerUpdate.mutateAsync(),
                    })
                  }
                >
                  {t('settings.runnerUpdateNow')}
                </Button>
              )}
            </div>
          )}
        </section>
      )}

      {/* Only when something needs a person: each card says what happened, why it matters, and offers
          the one thing that fixes it. */}
      {attention.length > 0 && (
        <section className="rd-attention machine-attention" aria-label={t('settings.runnerNeedsAttention')}>
          {attention.map((item, index) => {
            // Fix with an agent, on the cards whose fix is work on this machine (lib/agentFix.ts).
            const fixTarget = attentionFixTarget(item);
            const fixView = fixTarget ? agentFixView(runner.agentFix, fixTarget, 'card') : null;
            const fixButton = fixTarget && fixView
              ? <AgentFixButton view={fixView} target={fixTarget} runnerId={runner.id} />
              : null;
            const action = attentionAction(item, fixButton);
            const error = item.kind === 'offline' ? 'runner.offline'
              : item.kind === 'engineSignedOut' || item.kind === 'noCliSignedIn' ? 'engine.signed-out'
              : item.kind === 'quotaNearLimit' && Number(item.params.percent) >= 100 ? 'account.quota-exhausted'
              : item.kind === 'cannotSelfUpdate' ? 'runner.outdated' : undefined;
            return (
              <div
                key={`${item.kind}:${index}`}
                className={`rd-attention-card ${item.tone}`}
                data-help-error={error}
              >
                <span className="rd-attention-icon">{ATTENTION_ICON[item.kind]}</span>
                <div className="rd-attention-main">
                  <div className="rd-attention-title">{item.title}</div>
                  <div className="rd-attention-detail">{attentionDetail(item)}</div>
                  {action && <div className="rd-attention-action">{action}</div>}
                  {error && (
                    <div className="rd-attention-learn">
                      <HelpForError object={{ objectKind: 'machine', objectId: runner.id }} error={error} />
                    </div>
                  )}
                  <AgentFixLine view={fixView} />
                </div>
              </div>
            );
          })}
        </section>
      )}

      {/* A managed runner that has not reported yet has no readings and no engines to show: one quiet
          line each, not "Update runner" badges and Install rows for a machine still being started. */}
      {managedWaiting ? (
        <>
          <SettingsSection title={t('settings.runnerResources')} className="machine-section-resources">
            <p className="machine-managed-waiting" data-testid="managed-waiting-resources">{t('settings.managedRunnerNotReported')}</p>
          </SettingsSection>
          {teamShared ? <TeamMachineEngines runner={runner} /> : (
            <SettingsSection title={t('settings.runnerEngines')} className="machine-section-engines">
              <p className="machine-managed-waiting" data-testid="managed-waiting-engines">{t('settings.managedRunnerNotReported')}</p>
            </SettingsSection>
          )}
        </>
      ) : (
      <>
      {/* The machine's CPU, memory and disk, and their last hour (MachineResources.tsx). */}
      <MachineResources
        runnerId={runner.id}
        online={!!runner.online}
        offlineLabel={managedRow?.label}
        capabilities={runner.capabilities}
        workspaceDisk={disk}
        reserveMb={reserveMb}
        nowMs={nowMs}
      />

      {/* A row per engine, each with what can be done there now — Sign in, Sign out, Install, Update —
          and its accounts under it: the rows of this machine's card in Infrastructure. */}
      {teamShared ? <TeamMachineEngines runner={runner} /> : <SettingsSection
        title={t('settings.runnerEngines')}
        className="machine-section-engines"
        action={<span className="machine-section-note">{team ? TEAM_SIGN_INS_NOTE : t('projects.machineEnginesNote')}</span>}
      >
        {/* The run's report. Unlike an install it is not retired by the next probe: the summary —
            what moved, what was skipped and why — exists nowhere else once it's gone. */}
        {updating && relay?.status && (
          <div className="rd-engine-relay">
            {relay.status === 'pending' || relay.status === 'installing' ? (
              <div className="rd-engine-relay-row">
                {relay.status === 'pending'
                  ? t('projects.machineEngineUpdateQueued')
                  : t('projects.machineEngineUpdateRunning')}
              </div>
            ) : (
              // Only the engines that need someone, and the failed ones in red: a whole red card
              // made six engines that were fine read as broken beside the one that wasn't.
              engineUpdateReportLines(relay.message, t).map((line, index) => (
                <div key={index} className={`rd-engine-relay-row${engineUpdateLineFailed(line) ? ' bad' : ''}`}>
                  {line}
                </div>
              ))
            )}
            {relay.status !== 'pending' && relay.command && (
              <div className="rd-engine-relay-hint">
                {renderSegments(segments('projects.runnerInstallRan', { command: relay.command }), {
                  0: (command) => <code className="re-cmd">{command}</code>,
                })}
              </div>
            )}
            {manages && (relay.status === 'done' || relay.status === 'failed') && (
              <div className="rd-engine-relay-hint agent-fix-row">
                {/* Fix with an agent, before Dismiss, while the report has a failed line (lib/agentFix.ts). */}
                {updateFixView && updateFixView.state !== 'fixing' && (
                  <AgentFixButton view={updateFixView} target={ENGINE_UPDATE_FIX_TARGET} runnerId={runner.id} />
                )}
                {updateFixView?.state === 'fixing' && <AgentFixLine view={updateFixView} />}
                <button className="re-link" type="button" onClick={() => dismissEngineUpdate.mutate()}>
                  {t('common.dismiss')}
                </button>
              </div>
            )}
            {(relay.status === 'done' || relay.status === 'failed') && updateFixView?.state !== 'fixing' && (
              <AgentFixLine view={updateFixView} />
            )}
          </div>
        )}
        <div className={`re-card re-runner-card machine-engines${runner.online ? '' : ' offline'}`}>
          <MachineEngines
            runner={runner}
            signIn={signIn}
            onSignIn={setSignIn}
            focusEngine={signInEngine}
            openAccounts={openAccounts}
            onFoldAccounts={(engine, open) => foldAccounts(accountsGroup(runner.id, engine), open)}
            machinePage
            fleet={runners.data}
          />
          {runner.engines && <EngineKeysFooter runner={runner} />}
        </div>
        {runner.engines && (
          <div className="rd-hint">{!runner.online ? t('settings.runnerEnginesOfflineFooter') : managed ? t('settings.runnerEnginesManagedFooter') : t('settings.runnerEnginesFooter')}</div>
        )}
      </SettingsSection>}
      </>
      )}

      {!teamShared && runner.memberLogins && <MemberLoginsSection logins={runner.memberLogins} />}

      {/* Orbit Cloud's browser: Open browser, saved logins, Clear saved logins. Nothing while the server has it off. */}
      {isManaged && isMyMachine(runner) && <RunnerBrowserSection runnerId={runner.id} />}

      <div ref={capacityRef} className="machine-capacity" inert={!manages}>
        <SettingsSection title={t('settings.runnerCapacity')} className="machine-section-capacity">
          <SettingsCard>
            {/* A meter — the name and `3 of 16 running` on a line, a bar across the row under them. The
                limit is changed from Edit, in a dialog. */}
            <CapacityMeter
              title={t('settings.runnerMaxConcurrent')}
              value={running ? runnerRunningOf(running.active, running.max, t) : String(runner.maxConcurrent ?? '—')}
              queuedLabel={running && running.queued > 0 ? runnerQueuedCount(running.queued, t) : null}
              percent={running?.percent}
              queuedPercent={running?.queuedPercent}
              warn={running?.full}
              holdNote={running?.holdReason}
              action={
                <Button
                  ref={maxButton}
                  variant="link"
                  size="small"
                  className="machine-max-edit"
                  aria-label={`${t('settings.runnerEdit')} ${t('settings.runnerMaxConcurrent')}`}
                  onClick={openMaxConcurrent}
                >
                  {t('settings.runnerEdit')}
                </Button>
              }
            />
            {landingJobs && (
              <CapacityMeter
                title={t('settings.runnerLandingJobs')}
                value={runnerRunningOf(landingJobs.active, landingJobs.max, t)}
                queuedLabel={landingJobs.queued > 0 ? runnerQueuedCount(landingJobs.queued, t) : null}
                percent={landingJobs.percent}
                queuedPercent={landingJobs.queuedPercent}
                warn={landingJobs.full}
              />
            )}
            <SettingsRow
              title={t('settings.runnerKeepFree')}
              control={
                <Select
                  ref={keepFreeRef}
                  className="rd-keep-free"
                  aria-label={t('settings.runnerKeepFree')}
                  size="small"
                  value={String(reserveMb ?? 0)}
                  options={keepFreeOptions.map((option) => ({ value: String(option.value), label: option.label }))}
                  onValueChange={(value) => {
                    if (value === null) return;
                    const mb = Number(value);
                    capacityMut.mutate({ minFreeDiskMb: mb === 0 ? null : mb });
                  }}
                  matchTriggerWidth={false}
                />
              }
            />
          </SettingsCard>
          <div className="rd-hint">{t('settings.runnerCapacityFooter')}</div>
        </SettingsSection>
      </div>

      {/* Listed and linked only (board-3 ③): a workspace's settings have one home, its own page. */}
      <SettingsSection
        title={t('projects.machineWorkspacesOn')}
        className="machine-section-workspaces"
        action={
          manages && <Button size="small" icon={<PlusOutlined />} onClick={addWorkspace}>
            {t('projects.machineAddWorkspace')}
          </Button>
        }
      >
        {workspacesQ.isLoading ? (
          <div style={{ padding: 24, textAlign: 'center' }}>
            <Spinner />
          </div>
        ) : workspaces.length === 0 ? (
          <SettingsCard>
            <div className="rd-empty machine-empty">
              {machineEmpty(shownName, t)}
              {manages && <div className="rd-empty-action">
                <Button variant="primary" onClick={() => navigate(machineDraftPath(runner.id))}>
                  {t('settings.machineSetupStartASession')}
                </Button>
              </div>}
            </div>
          </SettingsCard>
        ) : (
          <SettingsCard>
            {listedWorkspaces.map((workspace) => {
              const running = runningIn(workspace.id);
              return (
                <Link
                  key={workspace.id}
                  to={`/settings/workspaces/${workspace.id}`}
                  className="machine-workspace-row"
                  data-row-focus=""
                  data-workspace-id={workspace.id}
                >
                  <SettingsRow
                    title={
                      <>
                        {workspace.name}
                        {workspace.enabled === false && <Badge style={{ marginLeft: 8 }}>{t('sessions.listDisabledBadge')}</Badge>}
                      </>
                    }
                    description={
                      workspace.workDir ? <code className="machine-workdir">{tildePath(workspace.workDir)}</code> : undefined
                    }
                    control={
                      <span className="machine-workspace-end">
                        {running > 0 && <span className="rd-workspace-running">{runnerWorkspaceRunning(running, t)}</span>}
                        <RightOutlined />
                      </span>
                    }
                  />
                </Link>
              );
            })}
          </SettingsCard>
        )}
      </SettingsSection>

      <RunnerTeamsSection runnerId={runner.id} />

      <SettingsSection title={t('settings.runnerAbout')} className="machine-section-about">
        <SettingsCard>
          <SettingsRow
            anchor="name"
            title={t('settings.runnerAboutName')}
            control={
              <span className="machine-about-value">
                {shownName}
                {manages && <button type="button" className="rd-inline-link" onClick={openRename}>
                  {t('settings.machineSetupCreatedRename')}
                </button>}
              </span>
            }
          />
          <SettingsRow
            title={t('settings.runnerAboutVersion')}
            description={lastUpdate ?? undefined}
            control={
              <span className="machine-about-value">
                {managedBuild ?? (isManaged && !isReleaseVersion(version) ? '—' : (version ?? '—'))}
                {versionNote && <small className={versionNote.warn ? 'warn' : versionNote.next ? 'next' : undefined}>{versionNote.text}</small>}
              </span>
            }
          />
          <SettingsRow
            title={t('settings.runnerAboutRunsAs')}
            description={runner.runsAsRoot ? t('settings.runnerRootNoBypassHere') : undefined}
            control={<span className="machine-about-value">{runsAs}</span>}
          />
          <SettingsRow
            title={t('settings.runnerAboutReposFolder')}
            control={
              <span className="machine-about-value">
                {runner.reposRoot ? <code className="machine-workdir">{tildePath(runner.reposRoot)}</code> : '—'}
              </span>
            }
          />
          <SettingsRow anchor="hostname" title={t('settings.runnerAboutHostname')} control={<span className="machine-about-value">{runner.hostname || '—'}</span>} />
          <SettingsRow
            title={t('settings.runnerAboutRegistered')}
            control={<span className="machine-about-value">{fmtDate(runner.enrolledAt, resolved)}</span>}
          />
        </SettingsCard>
      </SettingsSection>

      {!isManaged && manages && (
        <SettingsSection title={DANGER_ZONE} danger className="machine-section-delete">
          <SettingsCard>
            <SettingsRow
              title={t('projects.machineDelete')}
              description={t('settings.runnerRemoveFooterApple')}
              control={
                <Button danger loading={deleteMut.isPending} onClick={confirmDelete}>
                  {t('common.delete')}
                </Button>
              }
            />
          </SettingsCard>
        </SettingsSection>
      )}

      <Dialog
        className="runner-dialog machine-max-dialog"
        title={t('settings.runnerMaxConcurrent')}
        width={360}
        open={maxOpen}
        onClose={closeMaxConcurrent}
        returnFocus={maxButton}
      >
        {/* (−)  8  (+), centred, as the iOS sheet; then `sessions at once · 3 running` and, below what runs now, the warning card. */}
        <div className="machine-max-stepper">
          <Button
            aria-label={t('settings.runnerMaxConcurrentDecrease')}
            disabled={(maxDraft ?? 1) <= 1}
            onClick={() => stepMaxConcurrent(-1)}
          >
            −
          </Button>
          <NumberInput
            className={`rd-max-concurrent${maxWarn ? ' warn' : ''}`}
            aria-label={t('settings.runnerMaxConcurrent')}
            min={1}
            max={maxCeiling}
            precision={0}
            value={maxDraft}
            onValueChange={changeMaxConcurrent}
            onPressEnter={closeMaxConcurrent}
          />
          <Button
            aria-label={t('settings.runnerMaxConcurrentIncrease')}
            disabled={maxCeiling !== undefined && (maxDraft ?? 1) >= maxCeiling}
            onClick={() => stepMaxConcurrent(1)}
          >
            +
          </Button>
        </div>
        <div className="machine-max-concurrent-caption">
          <span className="machine-max-concurrent-unit">
            {maxDraft === 1 ? t('projects.machineSessionAtOnce') : t('settings.runnerMaxConcurrentUnit')}
          </span>
          {running && (
            <>
              {t('settings.runnerLineSeparator')}
              <span className="machine-max-concurrent-now">{runnerRunningNow(running.active, t)}</span>
              {running.queued > 0 && (
                <>
                  {t('settings.runnerLineSeparator')}
                  <span className="machine-max-concurrent-queued">{runnerQueuedCount(running.queued, t)}</span>
                </>
              )}
            </>
          )}
        </div>
        {maxWarn && running && maxDraft !== null && (
          <div className="machine-max-concurrent-hint warn">{runnerMaxBelowRunning(running.active, maxDraft, t)}</div>
        )}
      </Dialog>
      <Dialog
        className="runner-dialog"
        title={t('projects.machineRenameTitle')}
        open={renaming}
        onClose={() => setRenaming(false)}
        initialFocus={renameInput}
        returnFocus={actionsButton}
        footer={
          <>
            <Button onClick={() => setRenaming(false)}>{t('common.cancel')}</Button>
            <Button variant="primary" loading={renameMut.isPending} onClick={() => renameMut.mutate(renameVal.trim())}>
              {t('common.save')}
            </Button>
          </>
        }
      >
        <Input
          ref={renameInput}
          value={renameVal}
          onChange={(e) => setRenameVal(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) renameMut.mutate(renameVal.trim());
          }}
          placeholder={machineName({ ...runner, displayName: null }, managed ? runnerId : null, t)}
          maxLength={60}
        />
        <div style={{ marginTop: 8, color: 'var(--text-3)', fontSize: 12 }}>
          {t('projects.machineRenameHint', { machine: machineName({ ...runner, displayName: null }, managed ? runnerId : null, t) })}
        </div>
      </Dialog>

      {confirmation}
      {rotation.dialogs}
    </div>
  );
}

/** A Capacity reading: its name, how much is used of how much (`3 of 16 running`) and an action on one
 *  line, and a bar of the share across the row under them — amber when warn, with an optional
 *  35%-opacity amber queued segment and a single-line hold explanation beneath. No bar without a share. */
function CapacityMeter({
  title,
  value,
  queuedLabel,
  percent,
  queuedPercent,
  warn,
  holdNote,
  action,
}: {
  title: string;
  value: string;
  queuedLabel?: string | null;
  percent?: number;
  queuedPercent?: number;
  warn?: boolean;
  holdNote?: string | null;
  action?: ReactNode;
}) {
  const { t } = useLocale();
  return (
    <div className="settings-row machine-meter">
      <div className="machine-meter-line">
        <div className="settings-row-title">{title}</div>
        <div className="machine-meter-value">
          {value}
          {queuedLabel && (
            <>
              {t('settings.runnerLineSeparator')}
              <span className="machine-meter-queued-count">{queuedLabel}</span>
            </>
          )}
        </div>
        {action}
      </div>
      {percent != null && (
        <div className={`rd-disk-bar machine-meter-bar${warn ? ' warn' : ''}`}>
          <span style={{ width: `${percent}%` }} />
          {queuedPercent != null && queuedPercent > 0 && (
            <span className="machine-meter-queued" style={{ width: `${queuedPercent}%` }} />
          )}
        </div>
      )}
      {holdNote && (
        <div className="machine-meter-hold">
          <span className="machine-meter-hold-dot" aria-hidden="true" />
          <span>{holdNote}</span>
        </div>
      )}
    </div>
  );
}
