import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException, ForbiddenException, type Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import {
  PERSONAL_SETTINGS,
  PREVIEW_MOUNT_V1,
  type SandboxPreviewFilesReason,
  type SandboxPreviewFilesStep,
  type SandboxPreviewView,
  settingLink,
} from '@orbit/shared';
import type { ManagedSandbox, ManagedSandboxRoute, Prisma, PrismaClient } from '@prisma/client';

export type { SandboxPreviewFilesReason, SandboxPreviewFilesStep, SandboxPreviewView } from '@orbit/shared';

import type { SessionEndedRow } from '../common/session-release';
import { accountPreviewHost, PREVIEW_ACCOUNT_SITE, previewSignupSite } from '../preview/preview-domain';
import { keptMountTryAgain, keptMountWaitOverdue, routeNamesWorktree } from './kept-mount';
import type { KubeExec, NetworkPolicy, SandboxKubeClient } from './kube-client';
import type { ManagedRunnerSandboxProfile } from './managed-runner-profile';
import {
  accountSandboxesEnabled,
  inSandboxAccount,
  isSandboxUnkept,
  SANDBOX_NO_COMPUTE_STATES,
  SANDBOX_NOT_WAKEABLE,
  SANDBOX_SWITCH,
  SANDBOX_UNKEPT_WHERE,
} from './managed-sandbox-capacity';
import { SANDBOX_APP_LABEL_VALUE, SANDBOX_DEPLOYMENT_LABEL, SANDBOX_ID_LABEL, SANDBOX_INIT, SANDBOX_POD_LABEL, sandboxRunPodName } from './managed-sandbox-pods';
import { MOUNT_DIRECT_PORT, writeMountPeerPolicy } from './sandbox-mount-direct';
import { SESSION_END_SELECT, sessionStopsSandbox } from './sandbox-session-end';

/**
 * Sandbox preview routes (docs/cloud-services-design.md §2.3, §3.3, §4.1): an HTTPS host for one port of a Linux
 * sandbox. The apiserver only records the route and opens the path to it; the bytes go from `orbit-preview-edge` to the
 * run Pod's supervisor, never through here.
 *
 *   - A route is a `managed_sandbox_route` row: made by expose, kept while its sandbox is kept, gone with it. It serves
 *     only while the sandbox is RUNNING.
 *   - Opening it on a running sandbox takes three steps, in this order: `ctl expose <port> --edge-key <the edge's key>`
 *     over `pods/exec`, which lets the port through the supervisor's forwarder on TCP 7421 and answers with this run's
 *     public key; the NetworkPolicy `expose-<sandbox id>`, which lets the edge's Pods, and nothing else, reach 7421 of
 *     that run Pod; and the key on the row, with the run it is of. A route whose key is not of the present run is not
 *     open (`previewIsLive`), so a key left from before a stop opens nothing.
 *   - The policy is owned by the run Pod and goes with it. A wake makes a new Pod with a new key, so `restore` takes the
 *     three steps again; the sweep retries what failed, closes ports no live route names and deletes policies no live
 *     route backs (`reconcile`, `settle`).
 *   - `sandbox-egress` is never written or read. The admission webhook admits the manager this one policy, exactly as
 *     buildExposePolicy makes it from a live route (`decideExposePolicyAdmission`, managed-runner-admission.ts).
 *   - Nothing here writes `visibility: PUBLIC`: a request for it sets `pendingPublicApproval`, and the owner's card
 *     (§3.2) decides.
 */

/** The supervisor's preview forwarder in the run Pod (src/sandbox-init/ingress.go). */
export const PREVIEW_INGRESS_PORT = 7421;
export const PREVIEW_PORT_MIN = 1024;
export const PREVIEW_PORT_MAX = 65535;
/** The labels of the edge's Pods (deploy/managed-runner/preview/deployment.template.json). */
export const PREVIEW_EDGE_LABELS = { 'app.kubernetes.io/name': 'orbit-preview-edge', 'orbit.dev/preview-edge': 'true' } as const;
const EXPOSE_PREFIX = 'expose-';

export const SANDBOX_PREVIEWS_OFF = 'SANDBOX_PREVIEWS_OFF';
export const PREVIEW_PORT_INVALID = 'PREVIEW_PORT_INVALID';
export const PREVIEW_PUBLIC_OFF = 'PREVIEW_PUBLIC_OFF';
export const PREVIEW_PUBLIC_MINUTES_INVALID = 'PREVIEW_PUBLIC_MINUTES_INVALID';
export const PUBLIC_PREVIEW_DEFAULT_MINUTES = 24 * 60;
export const PUBLIC_PREVIEW_MAX_MINUTES = 7 * 24 * 60;
export const PREVIEW_BASE_IMAGE_TOO_OLD = 'PREVIEW_BASE_IMAGE_TOO_OLD';
/** An administrator revoked the route: neither expose nor unexpose brings it back. */
export const PREVIEW_REVOKED = 'PREVIEW_REVOKED';
export const PREVIEW_NOT_FOUND = 'PREVIEW_NOT_FOUND';
/** The running sandbox could not be opened to the edge; nothing was kept of a new route. */
export const PREVIEW_EXPOSE_FAILED = 'PREVIEW_EXPOSE_FAILED';
export const PREVIEW_COMMAND_MAX = 4096;
export const PREVIEW_CWD_MAX = 4096;
export const PREVIEW_COMMAND_INVALID = 'PREVIEW_COMMAND_INVALID';
export const PREVIEW_CWD_INVALID = 'PREVIEW_CWD_INVALID';
/** Another unrevoked preview route on the same sandbox already supervises a start command. */
export const PREVIEW_COMMAND_CONFLICT = 'PREVIEW_COMMAND_CONFLICT';
/** The preview's supervised app exited or failed to bind its port within the startup budget. */
export const PREVIEW_START_FAILED = 'PREVIEW_START_FAILED';

/** How long `ctl expose`, `ctl unexpose` and `ctl configure-service` may take. */
const CTL_TIMEOUT_MS = 15_000;
/**
 * How long an app that is running may take to listen, after `ctl configure-service` returns `starting`. One that exits
 * fails at once, so only an app that is up and silent waits this long. A small live-edit Vite app took 0.5 s warm, 18 s
 * on its first start after a wake and 78 s with a twentieth of a core: 180 s is about twice the last two together
 * (docs/sandbox-operations.md).
 */
export const DEFAULT_START_TIMEOUT_MS = 180_000;
/**
 * How long an expose call, and the wake that restores a preview, wait for a start before they answer STARTING and leave
 * it to go on: below the runner's 90 s limit on the call (`sandboxExposeTimeout`, src/runner-go/sandbox_tools.go), which
 * released runners have, and the 100 to 120 s of the proxies in front of this server.
 */
export const EXPOSE_ANSWER_MS = 60_000;
/**
 * A start's claim, renewed while its holder polls: long enough for the slowest step between two renewals (three `ctl`
 * calls), and all that another apiserver waits for when the holder died.
 */
const START_LEASE_MS = 75_000;
const START_RENEW_MS = 15_000;
const DEFAULT_START_POLL_MS = 250;

/** Runs `$1` under `bash -lc` (keeping the image's PATH ahead of `/etc/profile`), falling back to `sh -c`. */
const PREVIEW_SHELL_SCRIPT =
  'if command -v bash >/dev/null 2>&1; then export ORBIT_IMAGE_PATH="$PATH"; '
  + 'exec bash -lc \'PATH="${ORBIT_IMAGE_PATH:+$ORBIT_IMAGE_PATH:}$PATH"; unset ORBIT_IMAGE_PATH; eval "set --; $1"\' bash "$1"; '
  + 'fi; exec sh -c "$1"';

/** How much of the supervisor's log is read for a failed start's own lines. */
const START_LOG_BYTES = 256 * 1024;

/** The line a start writes before anything else, on both of its streams: where its part of the log begins. */
const startMark = (claimId: string) => `orbit-preview-start ${claimId}`;

/**
 * What the supervisor runs for a start. The directory is entered here rather than by the supervisor, so that the error
 * of a missing one is written after the mark.
 */
export function previewStartArgv(claimId: string, command: string, cwd: string | null): string[] {
  const mark = `echo '${startMark(claimId)}'; echo '${startMark(claimId)}' >&2; `;
  return cwd === null
    ? ['/bin/sh', '-c', `${mark}mkdir -p /work && cd /work || exit; ${PREVIEW_SHELL_SCRIPT}`, 'orbit-preview', command]
    : ['/bin/sh', '-c', `${mark}cd "$1" || exit 126; shift; ${PREVIEW_SHELL_SCRIPT}`, 'orbit-preview', cwd, command];
}

/** What `work` came to, or null when it is not over by `at`; it goes on then. */
async function endedBy<T>(work: Promise<T>, at: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), Math.max(0, at - Date.now()));
    })]);
  } finally {
    clearTimeout(timer);
  }
}

class PreviewStartFailedError extends Error {}
class PreviewStartSupersededError extends Error {
  constructor(port: number) {
    super(`Port ${port} was reconfigured by a newer expose request while its app was starting.`);
  }
}

// ---- the policy --------------------------------------------------------------------------------------------------

export function exposePolicyName(sandboxId: string): string {
  return `${EXPOSE_PREFIX}${sandboxId}`;
}

/** The sandbox an expose policy's name is for, or null for a name no expose policy has. */
export function sandboxOfExposePolicy(name: string | undefined): string | null {
  const match = /^expose-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(name ?? '');
  return match ? match[1] : null;
}

/** What a sandbox's expose policy is made from. */
export interface ExposePeer {
  namespace: string;
  deploymentId: string;
  sandboxId: string;
  runPodUid: string;
  /** The namespace `orbit-preview-edge` runs in (the profile's `sandbox.preview.edgeNamespace`). */
  edgeNamespace: string;
}

/** The sandbox's expose policy (§3.3): the run Pod's forwarder, open to the edge's Pods alone. */
export function buildExposePolicy(peer: ExposePeer): NetworkPolicy {
  return {
    apiVersion: 'networking.k8s.io/v1',
    kind: 'NetworkPolicy',
    metadata: {
      name: exposePolicyName(peer.sandboxId),
      namespace: peer.namespace,
      labels: { 'app.kubernetes.io/name': SANDBOX_APP_LABEL_VALUE, [SANDBOX_DEPLOYMENT_LABEL]: peer.deploymentId, [SANDBOX_ID_LABEL]: peer.sandboxId },
      ownerReferences: [{ apiVersion: 'v1', kind: 'Pod', name: sandboxRunPodName(peer.sandboxId), uid: peer.runPodUid }],
    },
    spec: {
      podSelector: { matchLabels: { [SANDBOX_ID_LABEL]: peer.sandboxId, [SANDBOX_POD_LABEL]: 'run' } },
      policyTypes: ['Ingress'],
      ingress: [
        {
          from: [
            {
              namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': peer.edgeNamespace } },
              podSelector: { matchLabels: { ...PREVIEW_EDGE_LABELS } },
            },
          ],
          ports: [{ protocol: 'TCP', port: PREVIEW_INGRESS_PORT }],
        },
      ],
    },
  };
}

// ---- the route ---------------------------------------------------------------------------------------------------

/** The account's own switch (Settings → Sandboxes, `previewsEnabled`): on unless its owner turned it off. */
export function accountPreviewsEnabled(
  account: { preferences: unknown; user?: { preferences: unknown } | null } | null,
): boolean {
  const prefs = ((account?.user ?? account)?.preferences ?? {}) as { previewsEnabled?: unknown };
  return prefs.previewsEnabled !== false;
}

/**
 * The route's hostname: one label under the preview domain, the same for a (sandbox, port) across stops and wakes. The
 * sandbox's id is written in hex: DNS and browsers fold case, and the base62 public id does not survive that.
 */
export function previewHost(sandboxId: string, port: number, domain: string): string {
  return `p-${port}-${sandboxId.replace(/-/g, '')}.${domain}`;
}

type RunOf = Pick<ManagedSandbox, 'state' | 'runStartedAt'>;

/** Whether the route is open now: not revoked, its sandbox RUNNING, and its key the present run's. */
export function previewIsLive(route: Pick<ManagedSandboxRoute, 'revokedAt' | 'peerPublicKey' | 'peerRunStartedAt'>, sandbox: RunOf): boolean {
  return route.revokedAt === null && sandbox.state === 'RUNNING' && route.peerPublicKey !== null
    && sandbox.runStartedAt !== null && route.peerRunStartedAt?.getTime() === sandbox.runStartedAt.getTime();
}

/** Whether the route's supervised command failed to start on the sandbox's present run. */
export function previewIsFailed(
  route: Pick<ManagedSandboxRoute, 'revokedAt' | 'peerPublicKey' | 'peerRunStartedAt' | 'startFailure'>,
  sandbox: RunOf,
): boolean {
  return route.revokedAt === null && sandbox.state === 'RUNNING' && route.peerPublicKey === null
    && (route.startFailure ?? null) !== null && sandbox.runStartedAt !== null
    && route.peerRunStartedAt?.getTime() === sandbox.runStartedAt.getTime();
}

function runClaimPrefix(runStartedAt: Date): string {
  return `preview-${runStartedAt.getTime()}-`;
}

export function claimGenerationOf(claimId: string | null | undefined, runStartedAt: Date): number {
  const prefix = runClaimPrefix(runStartedAt);
  if (!claimId?.startsWith(prefix)) return 0;
  const rest = claimId.slice(prefix.length);
  const dash = rest.indexOf('-');
  if (dash <= 0) return 0;
  const parsed = Number(rest.slice(0, dash));
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

function makeStartClaimId(
  runStartedAt: Date,
  now: Date,
  previousClaims: ReadonlyArray<string | null | undefined> = [],
  minPreviousGeneration = 0,
): string {
  let prev = minPreviousGeneration;
  for (const claim of previousClaims) prev = Math.max(prev, claimGenerationOf(claim, runStartedAt));
  const generation = Math.max(now.getTime(), prev + 1);
  return `${runClaimPrefix(runStartedAt)}${generation}-${randomUUID()}`;
}

/** Whether an unexpired supervised-command start attempt is currently in progress for `route` on `sandbox`'s present run. */
export function previewStartInProgress(
  route: Pick<ManagedSandboxRoute, 'revokedAt' | 'startCommand' | 'startClaimId' | 'startClaimUntil'>,
  sandbox: RunOf,
  now: Date,
): boolean {
  return route.revokedAt === null
    && route.startCommand !== null
    && sandbox.state === 'RUNNING'
    && sandbox.runStartedAt !== null
    && (route.startClaimId?.startsWith(runClaimPrefix(sandbox.runStartedAt)) ?? false)
    && route.startClaimUntil !== null
    && route.startClaimUntil.getTime() > now.getTime();
}

export interface PreviewSandboxContext extends RunOf {
  accountId?: string;
  kind?: ManagedSandbox['kind'];
  hasRun?: boolean;
  runsForSessionId?: string | null;
  keptMountSessionId?: string | null;
  keptMountId?: string | null;
  keptMountState?: ManagedSandbox['keptMountState'];
  keptMountSince?: Date | null;
  keptMountReason?: string | null;
  account?: { preferences: Prisma.JsonValue; user: { preferences: Prisma.JsonValue } | null } | null;
  execs?: ReadonlyArray<{ commandId: string | null; sessionId: string | null }>;
  runsForSession?: (SessionEndedRow & {
    ownerId: string;
    assignedRunnerId: string | null;
    assignedRunner: {
      capabilities: readonly string[];
      managedRunner?: { desiredState: string; managementState: string } | null;
    } | null;
  }) | null;
}

function previewQualifiesForWish(
  sandbox: PreviewSandboxContext,
  route: Pick<ManagedSandboxRoute, 'revokedAt' | 'visibility' | 'publicUntil' | 'publicUntilTurnedOff' | 'startCommand' | 'startCwd'>,
  now: Date,
  sandboxesOn = true,
): boolean {
  const switchesOn = sandboxesOn
    && (sandbox.account === undefined || (accountSandboxesEnabled(sandbox.account) && accountPreviewsEnabled(sandbox.account)));
  return switchesOn
    && route.revokedAt === null
    && !publicPreviewActive(route, now)
    && routeNamesWorktree(route)
    && (sandbox.kind ?? 'LINUX') === 'LINUX'
    && sandbox.keptMountSessionId != null
    && sandbox.runsForSession != null
    && sandbox.keptMountSessionId === sandbox.runsForSessionId
    && (sandbox.accountId === undefined || sandbox.runsForSession.ownerId === sandbox.accountId)
    && !sessionStopsSandbox({ runsForSession: sandbox.runsForSession, routes: [route] })
    && sandbox.runsForSession.assignedRunner?.capabilities.includes(PREVIEW_MOUNT_V1) === true;
}

function otherLiveMountInSandbox(
  sandbox: PreviewSandboxContext,
  route: Pick<ManagedSandboxRoute, 'revokedAt' | 'visibility' | 'publicUntil' | 'publicUntilTurnedOff' | 'startCommand' | 'startCwd'>,
  now: Date,
): boolean {
  const liveMount = sandbox.execs?.[0] ?? null;
  return route.revokedAt === null
    && !publicPreviewActive(route, now)
    && routeNamesWorktree(route)
    && sandbox.keptMountSessionId != null
    && liveMount !== null
    && !(sandbox.keptMountState === 'CONNECTED' && liveMount.commandId === sandbox.keptMountId);
}

function previewFilesView(
  route: ManagedSandboxRoute,
  sandbox: PreviewSandboxContext,
  stopped: boolean,
  now: Date,
  sandboxesOn: boolean,
): {
  runnerSleeping?: true;
  filesStep?: SandboxPreviewFilesStep;
  filesReason?: SandboxPreviewFilesReason;
  otherMountHeldStart?: boolean;
} {
  if (route.revokedAt !== null || !routeNamesWorktree(route)) return {};
  const switchesOn = sandboxesOn
    && (sandbox.account === undefined || (accountSandboxesEnabled(sandbox.account) && accountPreviewsEnabled(sandbox.account)));
  if (!switchesOn) return {};
  const qualifies = previewQualifiesForWish(sandbox, route, now, sandboxesOn);
  const mr = sandbox.runsForSession?.assignedRunner?.managedRunner ?? null;
  if (stopped) {
    const wakeable = sandbox.state === 'STOPPED' || (sandbox.state === 'FAILED' && (sandbox.hasRun ?? sandbox.runStartedAt !== null));
    const sleeping = mr !== null && mr.desiredState !== 'DELETED' && (mr.managementState === 'SLEEPING' || mr.desiredState === 'SLEEPING');
    return wakeable && qualifies && sleeping ? { runnerSleeping: true } : {};
  }
  if (sandbox.state !== 'RUNNING') return {};
  const hasOtherMount = otherLiveMountInSandbox(sandbox, route, now);
  const live = previewIsLive(route, sandbox);
  const startingNow = previewStartInProgress(route, sandbox, now);
  if (qualifies) {
    if (sandbox.keptMountState === 'CONNECTED') return {};
    const overdue = keptMountWaitOverdue(
      {
        state: sandbox.state,
        runStartedAt: sandbox.runStartedAt,
        keptMountState: sandbox.keptMountState ?? null,
        keptMountSince: sandbox.keptMountSince ?? null,
      },
      now,
    );
    if (sandbox.keptMountState === 'WAITING' && !overdue) {
      if (live) return { filesStep: 'RECONNECTING_FILES' };
      if (mr?.managementState === 'WAITING_CAPACITY') return { filesStep: 'RUNNER_WAITING_CAPACITY' };
      if (mr && ['SLEEPING', 'REQUESTED', 'PROVISIONING', 'STARTING', 'DRAINING'].includes(mr.managementState)) {
        return { filesStep: 'WAKING_RUNNER' };
      }
      return { filesStep: 'CONNECTING_FILES' };
    }
    if (sandbox.keptMountState === 'WAITING') {
      if (hasOtherMount) return { filesReason: 'OTHER_MOUNT', otherMountHeldStart: !live && !startingNow };
      return { filesReason: mr?.managementState === 'WAITING_CAPACITY' ? 'RUNNER_NO_CAPACITY' : 'RUNNER_NO_ANSWER' };
    }
    if (sandbox.keptMountState === 'REFUSED') {
      if (sandbox.keptMountReason === 'OTHER_MOUNT' || hasOtherMount) {
        return { filesReason: 'OTHER_MOUNT', otherMountHeldStart: !live && !startingNow };
      }
      if (sandbox.keptMountReason === 'CHECKOUT_GONE') return { filesReason: 'CHECKOUT_GONE' };
      if (sandbox.keptMountReason === 'LOST_TOO_OFTEN') return { filesReason: 'LOST_TOO_OFTEN' };
      return { filesReason: 'ASK_AGENT' };
    }
  }
  if (hasOtherMount) return { filesReason: 'OTHER_MOUNT', otherMountHeldStart: !live && !startingNow };
  if (sandbox.execs !== undefined && sandbox.execs.length === 0 && (live || previewIsFailed(route, sandbox))) {
    return { filesReason: 'ASK_AGENT' };
  }
  return {};
}

export function previewView(
  route: ManagedSandboxRoute,
  sandbox: PreviewSandboxContext,
  now = new Date(),
  signupSite: string | null = null,
  options: { sandboxesOn?: boolean } = {},
): SandboxPreviewView {
  // A session deliberately ended stops its sandbox at the next sweep, up to a minute on, and its files are gone sooner.
  const ending = sessionStopsSandbox({ runsForSession: sandbox.runsForSession ?? null, routes: [route] });
  const stopped = ending || sandbox.state === 'STOPPING' || SANDBOX_NO_COMPUTE_STATES.includes(sandbox.state);
  const isPublic = publicPreviewActive(route, now);
  const appFailed = !ending && previewIsFailed(route, sandbox);
  const files = previewFilesView(route, sandbox, stopped, now, options.sandboxesOn ?? true);
  const failed = appFailed || files.otherMountHeldStart === true;
  return {
    id: route.id,
    sandboxId: route.sandboxId ?? '',
    url: `https://${accountPreviewHost(route.host, signupSite)}`,
    port: route.port,
    visibility: isPublic ? 'public' : 'owner',
    state: route.revokedAt ? 'REVOKED' : ending ? 'STOPPED' : previewIsLive(route, sandbox) ? 'LIVE' : failed ? 'FAILED' : stopped ? 'STOPPED' : 'STARTING',
    publicUntil: isPublic ? route.publicUntil!.toISOString() : null,
    pendingPublicApproval: route.pendingPublicApproval,
    command: route.startCommand ?? null,
    cwd: route.startCwd ?? null,
    // Without its files the app's own error is only their absence: the row says that, and nothing else.
    failure: appFailed && !files.filesReason && !files.filesStep ? (route.startFailure ?? null) : null,
    ...(files.runnerSleeping ? { runnerSleeping: true } : {}),
    ...(files.filesStep ? { filesStep: files.filesStep } : {}),
    ...(files.filesReason ? { filesReason: files.filesReason } : {}),
  };
}

/**
 * Public access ends at `publicUntil`, except for a service whose owner made it public until they turn it off. A null
 * `publicUntil` alone is not public.
 */
export function publicPreviewActive(
  route: Pick<ManagedSandboxRoute, 'visibility' | 'publicUntil' | 'publicUntilTurnedOff' | 'revokedAt'>, now: Date,
): boolean {
  return route.visibility === 'PUBLIC' && route.revokedAt === null
    && (route.publicUntilTurnedOff || (route.publicUntil !== null && route.publicUntil.getTime() > now.getTime()));
}

/** The same as a query's condition. */
export const publicRouteWhere = (now: Date) => ({
  visibility: 'PUBLIC', revokedAt: null, OR: [{ publicUntilTurnedOff: true }, { publicUntil: { gt: now } }],
}) satisfies Prisma.ManagedSandboxRouteWhereInput;

/** What turning public access off writes. */
export const NOT_PUBLIC = { visibility: 'OWNER', publicUntil: null, publicUntilTurnedOff: false, pendingPublicApproval: false } as const;

export async function publicPreviewsEnabled(db: Pick<PrismaClient, 'sandboxDeploymentSetting'>): Promise<boolean> {
  const row = await db.sandboxDeploymentSetting.findUnique({ where: { id: 1 }, select: { publicPreviews: true } });
  return row?.publicPreviews ?? false;
}

export function checkedPublicPreviewMinutes(value: unknown): number {
  const minutes = value ?? PUBLIC_PREVIEW_DEFAULT_MINUTES;
  if (!Number.isInteger(minutes) || (minutes as number) < 1 || (minutes as number) > PUBLIC_PREVIEW_MAX_MINUTES) {
    throw new BadRequestException({
      code: PREVIEW_PUBLIC_MINUTES_INVALID,
      message: `publicMinutes is an integer from 1 to ${PUBLIC_PREVIEW_MAX_MINUTES} (seven days).`,
    });
  }
  return minutes as number;
}

/** What expose is asked, once the door has settled who asks and in what mode (sandbox-control.ts). */
export interface ExposeRequest {
  actorId?: string | null;
  accountId: string;
  sandboxId: string;
  sessionId: string | null;
  /** True when called through `/runner/sandboxes/:id/expose` rather than the owner's web door. */
  fromRunner?: boolean;
  port: number;
  /** Absent: a new route is the owner's, and one that exists keeps what it has. */
  visibility?: 'owner' | 'public';
  /** True only when the account owner's interactive LOGIN session asks directly (never via a runner or PAT). */
  ownerDirectPublic?: boolean;
  publicMinutes?: number;
  /**
   * Optional supervised start command. One supervised command per sandbox:
   * - re-exposing the same port with `command` replaces that port's command and restarts its process;
   * - re-exposing the same port without `command` keeps its saved command (e.g. when changing `visibility`);
   * - exposing another port with `command` while an unrevoked route already has a saved command is refused
   *   409 `PREVIEW_COMMAND_CONFLICT` until that route is unexposed.
   * Stored as plain text for the owner; never logged.
   */
  command?: string;
  /** Optional absolute working directory in the sandbox for `command` (`/work` when omitted). */
  cwd?: string;
}

type Db = Pick<PrismaClient, '$transaction' | 'managedSandbox' | 'managedSandboxRoute' | 'sandboxDeploymentSetting' | 'session' | 'user'>;

export const PREVIEW_SANDBOX_RELATIONS = {
  execs: { where: { state: 'RUNNING' as const, mountMode: { not: null } }, select: { commandId: true, sessionId: true }, take: 1 },
  runsForSession: {
    select: {
      ...SESSION_END_SELECT,
      ownerId: true,
      assignedRunnerId: true,
      assignedRunner: {
        select: {
          capabilities: true,
          managedRunner: { select: { desiredState: true, managementState: true } },
        },
      },
    },
  },
} as const;

const WITH_ROUTES = {
  routes: true,
  account: { select: { ...SANDBOX_SWITCH, user: { select: { ...SANDBOX_SWITCH.user.select, signupSite: true } } } },
  ...PREVIEW_SANDBOX_RELATIONS,
} as const;
type SandboxWithRoutes = Prisma.ManagedSandboxGetPayload<{ include: typeof WITH_ROUTES }>;

export class SandboxPreviews {
  /** The administrators' "Public previews" switch (§3.2), read on every request and off when no setting row exists. */
  publicPreviews: () => Promise<boolean> = async () => publicPreviewsEnabled(this.prisma as PrismaClient);
  /** Whether sandboxes are enabled on this server (`SandboxLifecycle.enabled`). */
  sandboxesEnabled = true;
  /** Told once a port's route is written: its sandbox may now be one whose files its session's runner keeps (preview-mounts.ts). */
  onExposed: (sandboxId: string) => void = () => undefined;
  /** Startup health budget after `ctl configure-service` returns `starting`; specs shorten it. */
  startTimeoutMs = DEFAULT_START_TIMEOUT_MS;
  startPollMs = DEFAULT_START_POLL_MS;
  /** How long a caller waits for a start before it is answered STARTING, and how often a start renews its claim; specs shorten them. */
  exposeAnswerMs = EXPOSE_ANSWER_MS;
  startRenewMs = START_RENEW_MS;
  private readonly backgroundStarts = new Set<Promise<void>>();
  private lastClaimGeneration = 0;

  constructor(
    private readonly prisma: Db,
    private readonly kube: Pick<SandboxKubeClient, 'namespace' | 'pods' | 'networkPolicies' | 'exec'>,
    private readonly deploymentId: string,
    private readonly sandbox: ManagedRunnerSandboxProfile,
    /** The deployment's preview switch (managed-runner-preview-gate.ts). */
    private readonly enabled: boolean,
    private readonly log: Pick<Logger, 'log' | 'warn' | 'error'>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private claimLeaseUntil(now: Date): Date {
    return new Date(now.getTime() + START_LEASE_MS);
  }

  private nextClaimId(
    runStartedAt: Date,
    now: Date,
    previousClaims: ReadonlyArray<string | null | undefined> = [],
  ): string {
    const claimId = makeStartClaimId(runStartedAt, now, previousClaims, this.lastClaimGeneration);
    this.lastClaimGeneration = Math.max(this.lastClaimGeneration, claimGenerationOf(claimId, runStartedAt));
    return claimId;
  }

  /** Waits for any detached command starts kicked off by `reconcile` (for tests and orderly teardown). */
  async waitForBackgroundStarts(): Promise<void> {
    while (this.backgroundStarts.size > 0) {
      await Promise.allSettled([...this.backgroundStarts]);
    }
  }

  /** On in this deployment: the switch, and a profile that names the domain and the edge. */
  get on(): boolean {
    return this.enabled && this.sandbox.preview !== undefined;
  }

  // ---- the calls -------------------------------------------------------------------------------------------------

  /**
   * Exposes a port: the route's row, and, while the sandbox runs, the path to it. An app still starting after
   * `exposeAnswerMs` is answered STARTING, and its start goes on: the preview's row then says LIVE, or FAILED and why.
   */
  async expose(request: ExposeRequest): Promise<SandboxPreviewView> {
    const answerBy = Date.now() + this.exposeAnswerMs;
    const preview = this.sandbox.preview;
    if (!this.on || !preview) throw new NotFoundException({ code: SANDBOX_PREVIEWS_OFF, message: 'This Orbit server has no sandbox previews.' });
    const found = await this.owned(request);
    if (!accountPreviewsEnabled(found.account)) {
      const row = PERSONAL_SETTINGS.previewsEnabled;
      throw new ForbiddenException({
        code: SANDBOX_PREVIEWS_OFF,
        message: `Previews are turned off for this account in Settings (${row.title}). No port is exposed until the account's owner turns them on there; an agent cannot turn them on.`,
        settings: [{ key: 'previewsEnabled', title: row.title, path: row.path, link: settingLink('previewsEnabled') }],
      });
    }
    checkedPort(request.port);
    const command = checkedStartCommand(request.command);
    const cwd = checkedStartCwd(request.cwd);
    if (request.visibility === 'public' && !(await this.publicPreviews())) {
      throw new ForbiddenException({ code: PREVIEW_PUBLIC_OFF, message: 'Public previews are off on this Orbit server. Expose the port without public access: only the owner can open it.' });
    }
    if (request.visibility === 'public' && !request.sessionId && !request.ownerDirectPublic) {
      throw new ForbiddenException({
        code: 'PREVIEW_PUBLIC_SESSION_REQUIRED',
        message: 'Public access must be requested by an Orbit session so the owner can answer its confirmation card.',
      });
    }
    const directPublicUntil = request.visibility === 'public' && request.ownerDirectPublic
      ? new Date(this.now().getTime() + checkedPublicPreviewMinutes(request.publicMinutes) * 60_000)
      : null;
    const ownerWeb = !request.fromRunner && request.sessionId === null && command === undefined && cwd === undefined;
    const { row, route, created, restartCommand, claimId, joinClaimId, heldBack } = await inSandboxAccount(this.prisma as PrismaClient, request.accountId, async (tx) => {
      // Under the account's lock a purge takes too, so no route is made for a sandbox whose routes were just deleted.
      // Only the owner's bare Start again judges the session and its mounts here, so only it reads them under the lock;
      // for any other call `found`'s serve the view, and the app's start does not wait for them.
      const row: SandboxWithRoutes = ownerWeb
        ? await tx.managedSandbox.findFirstOrThrow({ where: { id: found.id }, include: WITH_ROUTES })
        : { ...found, ...(await tx.managedSandbox.findFirstOrThrow({ where: { id: found.id }, include: { routes: true } })) };
      if (isSandboxUnkept(row)) throw gone(row);
      const routes = row.routes;
      const existing = routes.find((r) => r.port === request.port) ?? null;
      if (existing?.revokedAt) throw new ForbiddenException({ code: PREVIEW_REVOKED, message: `The preview of port ${request.port} was revoked by an administrator of this Orbit server.` });
      const nextCommand = command !== undefined ? command : (existing?.startCommand ?? null);
      const nextCwd = command !== undefined ? (cwd ?? null) : cwd !== undefined ? cwd : (existing?.startCwd ?? null);
      if (nextCommand === null && nextCwd !== null) {
        throw new BadRequestException({ code: PREVIEW_CWD_INVALID, message: 'A preview working directory (`cwd`) requires a start `command`.' });
      }
      if (nextCommand !== null) {
        const conflict = routes.find((r) => r.port !== request.port && r.revokedAt === null && r.startCommand !== null);
        if (conflict) {
          throw new ConflictException({
            code: PREVIEW_COMMAND_CONFLICT,
            message: `This sandbox already supervises a preview command on port ${conflict.port}. A sandbox supervises one preview command at a time: unexpose port ${conflict.port} first, or start everything from one script and expose its port.`,
          });
        }
      }
      const now = this.now();
      const host = previewHost(row.id, request.port, preview.domain);
      const where = { sandboxId_port: { sandboxId: row.id, port: request.port } };
      const previousClaims = routes.map((r) => r.startClaimId);
      if (!existing) {
        const claimId = row.state === 'RUNNING' && row.runStartedAt !== null && nextCommand !== null
          ? this.nextClaimId(row.runStartedAt, now, previousClaims)
          : null;
        const startFields = {
          startCommand: nextCommand,
          startCwd: nextCwd,
          startFailure: null,
          startClaimId: claimId,
          startClaimUntil: claimId ? this.claimLeaseUntil(now) : null,
        };
        const data = directPublicUntil
          ? { sandboxId: row.id, port: request.port, host, createdBySessionId: request.sessionId, visibility: 'PUBLIC' as const, publicUntil: directPublicUntil, pendingPublicApproval: false, ...startFields }
          : { sandboxId: row.id, port: request.port, host, createdBySessionId: request.sessionId, pendingPublicApproval: request.visibility === 'public', ...startFields };
        return { row, route: await tx.managedSandboxRoute.create({ data }), created: true, restartCommand: nextCommand !== null, claimId, joinClaimId: null, heldBack: false };
      }
      const change = request.visibility === 'owner'
        ? { visibility: 'OWNER' as const, publicUntil: null, pendingPublicApproval: false }
        : directPublicUntil
          ? { visibility: 'PUBLIC' as const, publicUntil: directPublicUntil, pendingPublicApproval: false }
          : request.visibility === 'public' && !publicPreviewActive(existing, now)
            ? { visibility: 'OWNER' as const, publicUntil: null, pendingPublicApproval: true }
            : {};
      const afterRoute = { ...existing, ...change, startCommand: nextCommand, startCwd: nextCwd };
      const tryAgainWait = ownerWeb
        && request.visibility === undefined
        && this.qualifiesForWish(row, afterRoute, now)
        && row.keptMountState !== 'CONNECTED';
      const heldBack = tryAgainWait || (ownerWeb && this.holdsStart(row, afterRoute, now));
      const sameInProgress = !heldBack
        && nextCommand !== null
        && nextCommand === existing.startCommand
        && nextCwd === existing.startCwd
        && previewStartInProgress(existing, row, now);
      if (sameInProgress) {
        return {
          row,
          route: await tx.managedSandboxRoute.update({ where, data: { host, ...change } }),
          created: false,
          restartCommand: false,
          claimId: null,
          joinClaimId: existing.startClaimId!,
          heldBack: false,
        };
      }
      const nextRow = tryAgainWait ? await keptMountTryAgain(tx, row, now) : row;
      const restartCommand = !heldBack && nextCommand !== null && (command !== undefined || cwd !== undefined || !previewIsLive(existing, nextRow));
      const claimId = restartCommand && nextRow.state === 'RUNNING' && nextRow.runStartedAt !== null
        ? this.nextClaimId(nextRow.runStartedAt, now, previousClaims)
        : null;
      const resetStart = heldBack
        ? {
          startCommand: nextCommand,
          startCwd: nextCwd,
          ...(previewIsLive(existing, nextRow)
            ? {}
            : { startFailure: null, peerPublicKey: null, peerRunStartedAt: null, startClaimUntil: null }),
        }
        : restartCommand
          ? {
            startCommand: nextCommand,
            startCwd: nextCwd,
            startFailure: null,
            peerPublicKey: null,
            peerRunStartedAt: null,
            startClaimId: claimId,
            startClaimUntil: claimId ? this.claimLeaseUntil(now) : null,
          }
          : { startCommand: nextCommand, startCwd: nextCwd };
      return {
        row: nextRow,
        route: await tx.managedSandboxRoute.update({ where, data: { host, ...change, ...resetStart } }),
        created: false,
        restartCommand,
        claimId,
        joinClaimId: null,
        heldBack,
      };
    });
    this.onExposed(row.id);
    const signupSite = await previewSignupSite(this.prisma, found.account, request.actorId, request.sessionId);
    const viewOpts = { sandboxesOn: this.sandboxesEnabled };
    if (row.state !== 'RUNNING' || heldBack) return previewView(route, row, this.now(), signupSite, viewOpts);
    if (joinClaimId) return this.awaitJoinedStart(row, route, joinClaimId, signupSite, answerBy);
    if (!created && !restartCommand && route.startCommand !== null && previewIsLive(route, row)) {
      return previewView(route, row, this.now(), signupSite, viewOpts);
    }
    const opening = this.open(row, route, claimId ?? undefined);
    try {
      const opened = await endedBy(opening, answerBy);
      if (!opened) this.trackBackgroundStart(this.logged(row.id, route.port, opening));
      return previewView(opened ?? route, row, this.now(), signupSite, viewOpts);
    } catch (error) {
      // A failed start keeps the route in FAILED state so the caller and owner both see why it is not live;
      // a superseded start belongs to the newer caller; infrastructure refusals on a brand-new route leave nothing behind.
      // A route revoked meanwhile stays, as in unexpose.
      if (created && !isStartFailedException(error) && !isSupersededException(error)) {
        await this.close({ ...row, routes: [route] }, route.port, { id: route.id, revokedAt: null, ...(claimId ? { startClaimId: claimId } : {}) });
      }
      throw error;
    }
  }

  /** Takes a port's preview away: the row, the supervisor's port with every connection on it, and the last one's policy. */
  async unexpose(request: { accountId: string; sandboxId: string; port: number }): Promise<{ sandboxId: string; port: number; unexposed: true }> {
    const found = await this.owned(request);
    checkedPort(request.port);
    const route = found.routes.find((r) => r.port === request.port);
    if (!route) throw new NotFoundException({ code: PREVIEW_NOT_FOUND, message: `Port ${request.port} of this sandbox has no preview.` });
    // A revoked route stays, closed: were its row deleted, the next expose would undo the administrator's revoke.
    await this.close(found, request.port, { id: route.id, revokedAt: null });
    return { sandboxId: found.id, port: request.port, unexposed: true };
  }

  /** The previews of the sandboxes given, by sandbox, oldest first: what the lists show. */
  async viewsOf(rows: ManagedSandbox[], actorId?: string | null, sessionId?: string | null): Promise<Map<string, SandboxPreviewView[]>> {
    const byId = new Map(rows.map((row) => [row.id, row]));
    const routes = byId.size === 0 ? [] : await this.prisma.managedSandboxRoute.findMany({
      where: { sandboxId: { in: [...byId.keys()] } },
      include: {
        sandbox: {
          select: {
            account: { select: { ...SANDBOX_SWITCH, user: { select: { ...SANDBOX_SWITCH.user.select, ...PREVIEW_ACCOUNT_SITE.user.select } } } },
            ...PREVIEW_SANDBOX_RELATIONS,
          },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const teamRoute = routes.find((route) => route.sandbox && !route.sandbox.account?.user);
    const teamSite = teamRoute ? await previewSignupSite(this.prisma, null, actorId, sessionId) : null;
    const views = new Map<string, SandboxPreviewView[]>();
    const now = this.now();
    for (const route of routes) {
      if (!route.sandboxId) continue;
      const person = route.sandbox?.account?.user;
      const base = byId.get(route.sandboxId)!;
      const sandbox = route.sandbox ? { ...base, ...route.sandbox } : base;
      const view = previewView(route, sandbox, now, person ? person.signupSite : teamSite, { sandboxesOn: this.sandboxesEnabled });
      views.set(route.sandboxId, [...(views.get(route.sandboxId) ?? []), view]);
    }
    return views;
  }

  // ---- keeping the path to what the rows say ---------------------------------------------------------------------

  /** The sandbox is RUNNING on a new Pod: its routes are opened there. Never throws; the sweep retries what failed. */
  async restore(sandboxId: string): Promise<void> {
    if (!this.on) return;
    await this.reconcile(sandboxId, [], { awaitStarts: true });
  }

  /** Starts any supervised preview command on `sandboxId` whose wait for files has just ended (connected or refused). */
  async startReady(sandboxId: string, options: { awaitStarts?: boolean } = {}): Promise<void> {
    if (!this.on) return;
    await this.reconcile(sandboxId, [], { commandsOnly: true, ...options });
  }

  private qualifiesForWish(
    row: SandboxWithRoutes,
    route: Pick<ManagedSandboxRoute, 'revokedAt' | 'visibility' | 'publicUntil' | 'publicUntilTurnedOff' | 'startCommand' | 'startCwd'>,
    now: Date,
  ): boolean {
    return this.on && previewQualifiesForWish(row, route, now, this.sandboxesEnabled);
  }

  /**
   * Whether `route`'s supervised command start must wait: either a listed preview's wish is `WAITING` within its
   * three-minute limit, or the sandbox has a wish and another mount than the wished one is live in it.
   */
  private holdsStart(
    row: SandboxWithRoutes,
    route: Pick<ManagedSandboxRoute, 'revokedAt' | 'visibility' | 'publicUntil' | 'publicUntilTurnedOff' | 'startCommand' | 'startCwd'>,
    now: Date,
  ): boolean {
    if (otherLiveMountInSandbox(row, route, now)) return true;
    return this.qualifiesForWish(row, route, now) && row.keptMountState === 'WAITING' && !keptMountWaitOverdue(row, now);
  }

  /**
   * One RUNNING sandbox against its supervisor's word (`ctl status`): `open` are the ports its forwarder lets through.
   * A live route not open on this run is opened; a port no live route names is closed, with its connections. The rows
   * are read here, after `open` was: a port an expose has just opened already has its row.
   *
   * When called by `SandboxSweep` (`awaitStarts` false), a supervised command start claims its lease synchronously in
   * PostgreSQL and polls health in the background so one slow app never holds up the sweep of other sandboxes. A wake
   * (`awaitStarts`) waits for it up to `exposeAnswerMs`, and leaves a slower one to the background too.
   */
  async reconcile(sandboxId: string, open: readonly number[], options: { awaitStarts?: boolean; commandsOnly?: boolean } = {}): Promise<void> {
    if (!this.sandbox.preview) return;
    try {
      const row = await this.withRoutes(sandboxId);
      if (row?.state !== 'RUNNING' || !row.podName) return;
      const live = this.liveRoutes(row);
      const backed = this.backedRoutes(row);
      if (!options.commandsOnly) {
        for (const port of open) {
          if (backed.some((route) => route.port === port)) continue;
          if (await this.ctlUnexpose(row.podName, port)) this.log.log(`sandbox ${row.id}: port ${port} closed, no live preview names it`);
        }
      }
      const now = this.now();
      for (const route of live) {
        if (route.startCommand !== null) {
          if (previewIsLive(route, row) || previewIsFailed(route, row) || previewStartInProgress(route, row, now)) continue;
          if (this.holdsStart(row, route, now)) continue;
          const claimId = await this.claimStart(row, route);
          if (!claimId) continue;
          const task = this.logged(row.id, route.port, this.open(row, { ...route, startClaimId: claimId }, claimId));
          this.trackBackgroundStart(task);
          if (options.awaitStarts) await endedBy(task, Date.now() + this.exposeAnswerMs);
          continue;
        }
        if (options.commandsOnly) continue;
        if ((previewIsLive(route, row) && open.includes(route.port)) || previewIsFailed(route, row)) continue;
        try {
          await this.open(row, route);
        } catch (error) {
          this.logOpenWarning(row.id, route.port, error);
        }
      }
    } catch (error) {
      this.log.warn(`sandbox ${sandboxId}: its previews were not brought in line, tried again next minute: ${(error as Error).message}`);
    }
  }

  /** A start nobody waits for the end of: what it fails with goes to the log, and its row says the rest. */
  private async logged(sandboxId: string, port: number, opening: Promise<unknown>): Promise<void> {
    try {
      await opening;
    } catch (error) {
      if (isSupersededException(error)) return;
      this.logOpenWarning(sandboxId, port, error);
    }
  }

  private trackBackgroundStart(task: Promise<void>): void {
    const tracked = task.finally(() => this.backgroundStarts.delete(tracked));
    this.backgroundStarts.add(tracked);
  }

  private logOpenWarning(sandboxId: string, port: number, error: unknown): void {
    if (isStartFailedException(error)) {
      this.log.warn(`sandbox ${sandboxId}: the preview app on port ${port} failed to start`);
    } else {
      this.log.warn(`sandbox ${sandboxId}: the preview of port ${port} is not open, tried again next minute: ${(error as Error).message}`);
    }
  }

  /**
   * The settle pass: every expose policy of this deployment against the live routes. One that no live route of a
   * RUNNING sandbox backs is deleted, and one that is missing is written; and a route left on a sandbox that keeps
   * nothing goes. The policies are listed before the rows are read: a policy is written only once its row is committed.
   */
  async settle(): Promise<void> {
    if (!this.sandbox.preview) return;
    await this.prisma.managedSandboxRoute.deleteMany({ where: { sandbox: { deploymentId: this.deploymentId, ...SANDBOX_UNKEPT_WHERE } } });
    const policies = (await this.kube.networkPolicies.list({ labelSelector: `${SANDBOX_DEPLOYMENT_LABEL}=${this.deploymentId}` }))
      .filter((policy) => sandboxOfExposePolicy(policy.metadata.name) !== null);
    const rows = await this.prisma.managedSandbox.findMany({ where: { deploymentId: this.deploymentId, state: 'RUNNING', routes: { some: {} } }, include: WITH_ROUTES });
    const backed = new Set(rows.filter((row) => this.backedRoutes(row).length > 0).map((row) => row.id));
    const there = new Set(policies.map((policy) => sandboxOfExposePolicy(policy.metadata.name)!));
    for (const id of new Set([...there, ...backed])) {
      if (there.has(id) !== backed.has(id)) await this.syncPolicy(id);
    }
  }

  /** The routes that may be open on the sandbox: both switches on, and not revoked. */
  private liveRoutes(row: SandboxWithRoutes): ManagedSandboxRoute[] {
    return this.on && accountPreviewsEnabled(row.account) ? row.routes.filter((route) => route.revokedAt === null) : [];
  }

  /** Live routes excluding ones whose supervised command failed on the present run (those open no policy). */
  private backedRoutes(row: SandboxWithRoutes): ManagedSandboxRoute[] {
    return this.liveRoutes(row).filter((route) => !previewIsFailed(route, row));
  }

  private async withRoutes(id: string): Promise<SandboxWithRoutes | null> {
    return this.prisma.managedSandbox.findUnique({ where: { id, deploymentId: this.deploymentId }, include: WITH_ROUTES });
  }

  /** The account's own Linux sandbox. Another account's, or one deleted, is 404, as one that does not exist is. */
  private async owned(request: { accountId: string; sandboxId: string }): Promise<SandboxWithRoutes> {
    const row = await this.withRoutes(request.sandboxId);
    if (!row || row.accountId !== request.accountId || row.state === 'PURGED') throw new NotFoundException('sandbox not found');
    if (row.kind !== 'LINUX') throw new BadRequestException({ code: `SANDBOX_${row.kind}_ACTION_UNSUPPORTED`, operation: 'expose', message: 'Previews require a Linux sandbox.' });
    return row;
  }

  /**
   * Atomically claims the single in-progress supervised start for `route` on `row`'s present run across apiserver
   * processes. Returns the minted claim token (used as `ctl configure-service` `release`), or null if another caller
   * already claimed or settled this run.
   */
  private async claimStart(row: ManagedSandbox, route: ManagedSandboxRoute): Promise<string | null> {
    if (!row.runStartedAt) return null;
    const now = this.now();
    const claimId = this.nextClaimId(row.runStartedAt, now, [route.startClaimId]);
    const { count } = await this.prisma.managedSandboxRoute.updateMany({
      where: {
        id: route.id,
        revokedAt: null,
        startCommand: route.startCommand,
        startCwd: route.startCwd,
        startClaimId: route.startClaimId,
        sandbox: { state: 'RUNNING', runStartedAt: row.runStartedAt },
        AND: [
          { OR: [{ peerRunStartedAt: null }, { peerRunStartedAt: { not: row.runStartedAt } }] },
          {
            OR: [
              { startClaimId: null },
              { NOT: { startClaimId: { startsWith: runClaimPrefix(row.runStartedAt) } } },
              { startClaimUntil: null },
              { startClaimUntil: { lte: now } },
            ],
          },
        ],
      },
      data: {
        startClaimId: claimId,
        startClaimUntil: this.claimLeaseUntil(now),
      },
    });
    return count === 1 ? claimId : null;
  }

  private async stillOwnsStart(row: ManagedSandbox, routeId: string, claimId: string): Promise<boolean> {
    const current = await this.prisma.managedSandboxRoute.findFirst({
      where: {
        id: routeId,
        revokedAt: null,
        startClaimId: claimId,
        startClaimUntil: { not: null },
        sandbox: { state: 'RUNNING', runStartedAt: row.runStartedAt },
      },
      select: { id: true },
    });
    return current !== null;
  }

  /** Moves the claim's end on while its start goes on. False when the start is no longer this caller's (`stillOwnsStart`). */
  private async renewStart(row: ManagedSandbox, routeId: string, claimId: string): Promise<boolean> {
    const { count } = await this.prisma.managedSandboxRoute.updateMany({
      where: {
        id: routeId,
        revokedAt: null,
        startClaimId: claimId,
        startClaimUntil: { not: null },
        sandbox: { state: 'RUNNING', runStartedAt: row.runStartedAt },
      },
      data: { startClaimUntil: this.claimLeaseUntil(this.now()) },
    });
    return count === 1;
  }

  /** Whether `route`'s app needs the files at `/mnt/worktree` while no worktree mount is up in the sandbox. */
  private async filesMissing(sandboxId: string, route: ManagedSandboxRoute): Promise<boolean> {
    return routeNamesWorktree(route) && (await this.withRoutes(sandboxId))?.execs.length === 0;
  }

  /** Used only when falling back to bare `ctl unexpose` on a pre-`preview-app-v1` base image without `--release`. */
  private async stillNoNewerStart(routeId: string, claimId: string): Promise<boolean> {
    const current = await this.prisma.managedSandboxRoute.findUnique({
      where: { id: routeId },
      select: { startClaimId: true, startClaimUntil: true, peerPublicKey: true },
    });
    return !current || (current.startClaimId === claimId && current.startClaimUntil === null && current.peerPublicKey === null);
  }

  private async routeStillActiveOnRun(row: ManagedSandbox, routeId: string): Promise<boolean> {
    const current = await this.prisma.managedSandboxRoute.findFirst({
      where: {
        id: routeId,
        revokedAt: null,
        sandbox: { state: 'RUNNING', runStartedAt: row.runStartedAt },
      },
      select: { id: true },
    });
    return current !== null;
  }

  private async awaitJoinedStart(row: ManagedSandbox, route: ManagedSandboxRoute, joinClaimId: string, signupSite: string | null, answerBy: number): Promise<SandboxPreviewView> {
    for (;;) {
      const current = await this.withRoutes(row.id);
      if (!current) throw new NotFoundException('sandbox not found');
      const found = current.routes.find((r) => r.id === route.id);
      if (!found) {
        throw new ConflictException({
          code: PREVIEW_EXPOSE_FAILED,
          message: `Port ${route.port} was not exposed: the sandbox stopped, or the preview was removed, meanwhile.`,
        });
      }
      if (current.state !== 'RUNNING' || current.runStartedAt?.getTime() !== row.runStartedAt?.getTime() || found.revokedAt !== null) {
        return previewView(found, current, this.now(), signupSite, { sandboxesOn: this.sandboxesEnabled });
      }
      if (previewIsLive(found, current)) return previewView(found, current, this.now(), signupSite, { sandboxesOn: this.sandboxesEnabled });
      if (previewIsFailed(found, current)) {
        throw new ConflictException({ code: PREVIEW_START_FAILED, message: found.startFailure! });
      }
      if (found.startCommand !== route.startCommand || found.startCwd !== route.startCwd) {
        throw supersededConflict(route.port);
      }
      if (!previewStartInProgress(found, current, this.now())) {
        throw new ServiceUnavailableException({
          code: PREVIEW_EXPOSE_FAILED,
          message: `Port ${route.port} could not be exposed now: its start was interrupted. Try again.`,
        });
      }
      if (Date.now() >= answerBy) return previewView(found, current, this.now(), signupSite, { sandboxesOn: this.sandboxesEnabled });
      await new Promise((resolve) => setTimeout(resolve, this.startPollMs));
    }
  }

  /** The three steps on the run Pod (above), and the route as it is once open. */
  private async open(row: ManagedSandbox, route: ManagedSandboxRoute, claimId?: string): Promise<ManagedSandboxRoute> {
    const pod = row.podName ?? sandboxRunPodName(row.id);
    const activeClaim = route.startCommand !== null ? (claimId ?? route.startClaimId ?? undefined) : undefined;
    let key: string;
    try {
      key = route.startCommand !== null
        ? await this.ctlStartPreview(pod, row, route, activeClaim!)
        : await this.ctlExpose(pod, route.port);
      if (activeClaim && !(await this.stillOwnsStart(row, route.id, activeClaim))) {
        throw new PreviewStartSupersededError(route.port);
      }
      await this.syncPolicy(row.id);
    } catch (error) {
      if (error instanceof PreviewStartSupersededError) {
        throw supersededConflict(route.port);
      }
      if (error instanceof PreviewStartFailedError) {
        const failure = (await this.filesMissing(row.id, route))
          ? `The preview app on port ${route.port} did not start: its files at /mnt/worktree are not connected to this sandbox.`
          : error.message;
        const won = activeClaim ? await this.recordStartFailure(row, route.id, activeClaim, failure) : false;
        if (!won) {
          if (await this.routeStillActiveOnRun(row, route.id)) throw supersededConflict(route.port);
          throw new ConflictException({
            code: PREVIEW_EXPOSE_FAILED,
            message: `Port ${route.port} was not exposed: the sandbox stopped, or the preview was removed, meanwhile.`,
          });
        }
        await this.ctlUnexpose(pod, route.port, activeClaim, () => this.stillNoNewerStart(route.id, activeClaim!));
        await this.syncPolicy(row.id).catch(() => undefined);
        throw new ConflictException({ code: PREVIEW_START_FAILED, message: failure });
      }
      if (activeClaim) {
        const released = await this.releaseStartClaim(route.id, activeClaim);
        if (!released) {
          if (await this.routeStillActiveOnRun(row, route.id)) throw supersededConflict(route.port);
        } else {
          await this.ctlUnexpose(pod, route.port, activeClaim, () => this.stillNoNewerStart(route.id, activeClaim));
          await this.syncPolicy(row.id).catch(() => undefined);
        }
      }
      if (error instanceof ConflictException) throw error;
      throw new ServiceUnavailableException({ code: PREVIEW_EXPOSE_FAILED, message: `Port ${route.port} could not be exposed now: ${(error as Error).message}. Try again.` });
    }
    // Only on the run the key is of, while the route is still there, and (for a command) while this caller still holds the unexpired start claim.
    const { count } = await this.prisma.managedSandboxRoute.updateMany({
      where: {
        id: route.id,
        revokedAt: null,
        ...(activeClaim ? { startClaimId: activeClaim, startClaimUntil: { not: null } } : {}),
        sandbox: { state: 'RUNNING', runStartedAt: row.runStartedAt },
      },
      data: {
        peerPublicKey: key,
        peerRunStartedAt: row.runStartedAt,
        startFailure: null,
        ...(activeClaim ? { startClaimUntil: null } : {}),
      },
    });
    if (count === 0) {
      if (activeClaim && (await this.routeStillActiveOnRun(row, route.id))) {
        throw supersededConflict(route.port);
      }
      await this.ctlUnexpose(pod, route.port, activeClaim, activeClaim ? () => this.stillNoNewerStart(route.id, activeClaim) : undefined);
      await this.syncPolicy(row.id);
      throw new ConflictException({ code: PREVIEW_EXPOSE_FAILED, message: `Port ${route.port} was not exposed: the sandbox stopped, or the preview was removed, meanwhile.` });
    }
    return { ...route, peerPublicKey: key, peerRunStartedAt: row.runStartedAt, startFailure: null, startClaimUntil: null };
  }

  /** Marks the route as FAILED on the sandbox's present run only if `claimId` still owns the active start. */
  private async recordStartFailure(row: ManagedSandbox, routeId: string, claimId: string, failure: string): Promise<boolean> {
    const { count } = await this.prisma.managedSandboxRoute.updateMany({
      where: {
        id: routeId,
        revokedAt: null,
        startClaimId: claimId,
        startClaimUntil: { not: null },
        sandbox: { state: 'RUNNING', runStartedAt: row.runStartedAt },
      },
      data: {
        peerPublicKey: null,
        peerRunStartedAt: row.runStartedAt,
        startFailure: failure,
        startClaimUntil: null,
      },
    });
    return count === 1;
  }

  /** Releases `claimId`'s in-progress lease after an infrastructure error without touching any newer caller's claim. */
  private async releaseStartClaim(routeId: string, claimId: string): Promise<boolean> {
    const { count } = await this.prisma.managedSandboxRoute.updateMany({
      where: {
        id: routeId,
        startClaimId: claimId,
        startClaimUntil: { not: null },
      },
      data: {
        startClaimUntil: null,
      },
    });
    return count === 1;
  }

  /** Deletes the route `where` names and closes its port. What the cluster does not take now the sweep repeats. */
  private async close(row: ManagedSandbox & { routes: ManagedSandboxRoute[] }, port: number, where: { id: string; revokedAt: null; startClaimId?: string }): Promise<void> {
    const { count } = await this.prisma.managedSandboxRoute.deleteMany({ where });
    if (where.startClaimId !== undefined && count === 0) return;
    if (row.state !== 'RUNNING' || !row.podName) return;
    const guard = where.startClaimId ? () => this.stillNoNewerStart(where.id, where.startClaimId!) : undefined;
    if (!(await this.ctlUnexpose(row.podName, port, where.startClaimId, guard))) {
      this.log.warn(`sandbox ${row.id}: port ${port} was not closed by its supervisor, tried again next minute`);
    }
    try {
      await this.syncPolicy(row.id);
    } catch (error) {
      this.log.warn(`sandbox ${row.id}: its ${exposePolicyName(row.id)} was not brought in line, tried again next minute: ${(error as Error).message}`);
    }
  }

  /**
   * The sandbox's policy as its rows say now: written for its present run Pod while it is RUNNING with a live route,
   * deleted otherwise. After a delete the rows are read once more, for an expose that committed its route meanwhile and
   * found the policy still there.
   */
  private async syncPolicy(sandboxId: string): Promise<void> {
    if (await this.writePolicy(sandboxId)) return;
    const name = exposePolicyName(sandboxId);
    const found = await this.kube.networkPolicies.get(name);
    if (!found) return;
    await this.kube.networkPolicies.delete(name, found.metadata.uid ? { uid: found.metadata.uid } : undefined);
    this.log.log(`deleted ${name}: its sandbox has no live preview`);
    await this.writePolicy(sandboxId);
  }

  /** Writes the policy when a live route backs it. False when none does. */
  private async writePolicy(sandboxId: string): Promise<boolean> {
    const row = await this.withRoutes(sandboxId);
    if (row?.state !== 'RUNNING' || this.backedRoutes(row).length === 0) return false;
    const pod = await this.kube.pods.get(sandboxRunPodName(sandboxId));
    if (!pod?.metadata.uid) throw new Error('its run Pod is gone');
    await writeMountPeerPolicy(this.kube, buildExposePolicy({
      namespace: this.kube.namespace,
      deploymentId: this.deploymentId,
      sandboxId,
      runPodUid: pod.metadata.uid,
      edgeNamespace: this.sandbox.preview!.edgeNamespace,
    }));
    return true;
  }

  // ---- the supervisor --------------------------------------------------------------------------------------------

  /** `ctl expose`: the port let through the forwarder, and this run's public key. */
  private async ctlExpose(pod: string, port: number): Promise<string> {
    const { exitCode, out, err } = await this.ctl(pod, ['expose', String(port), '--edge-key', this.sandbox.preview!.edgePublicKey]);
    // Status 2 and not a word on stdout is a `ctl` without the subcommand (src/sandbox-init/ctl.go).
    if (exitCode === 2 && out === '') {
      throw new ConflictException({ code: PREVIEW_BASE_IMAGE_TOO_OLD, message: 'This sandbox runs an older base image without previews. Stop and wake it to expose a port.' });
    }
    if (exitCode !== 0) {
      const said = err.trim().replace(/^orbit-sandbox-init: /, '').slice(0, 300) || `ctl expose exited ${exitCode}`;
      throw new ConflictException({ code: PREVIEW_EXPOSE_FAILED, message: `The sandbox did not expose port ${port}: ${said}.` });
    }
    const key = (JSON.parse(out) as { pubKey?: unknown }).pubKey;
    if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) throw new Error('its supervisor answered with no public key');
    return key;
  }

  /**
   * `ctl configure-service`: starts the route's supervised command over stdin (never in argv or logs), opens the
   * forwarder on `route.port`, and waits until the supervisor reports `claimId` healthy — all completely outside any
   * database transaction or advisory lock.
   *
   * Ordering across apiserver processes:
   * - On `preview-app-v1`, each claim carries a monotonic `generation` that the supervisor enforces under `opMu`
   *   (refusing stale out-of-order `configure-service` calls), `ctl status` echoes `service.release`, and if `ctl status`
   *   ever reports another release or an unconfigured service while `claimId` still owns the DB claim, the holder sends
   *   its configuration again.
   * - On a pre-`preview-app-v1` (`service-v3`) base image whose `ctl status` lacks `service.release` (and ignores
   *   `generation`), single-start DB leasing, transaction-free `pods/exec`, infrastructure-error claim release, and CAS
   *   completion/failure writes all still hold; `ctlStartPreview` trusts `st.health` once `stillOwnsStart` confirms no
   *   newer DB claim exists, while out-of-order wire rejection, `commandsRunning` exclusion, and `--release`-scoped
   *   `unexpose` activate once the sandbox wakes on `preview-app-v1`.
   */
  private async ctlStartPreview(pod: string, row: ManagedSandbox, route: ManagedSandboxRoute, claimId: string): Promise<string> {
    const command = route.startCommand!;
    const env = Array.isArray(row.imageEnv) ? (row.imageEnv as unknown[]).filter((e): e is string => typeof e === 'string') : [];
    const generation = row.runStartedAt ? claimGenerationOf(claimId, row.runStartedAt) : 0;
    const sendConfigure = async (): Promise<{ state?: unknown; key: string }> => {
      if (!(await this.stillOwnsStart(row, route.id, claimId))) {
        throw new PreviewStartSupersededError(route.port);
      }
      const payload = Buffer.from(JSON.stringify({
        release: claimId,
        ...(generation > 0 ? { generation } : {}),
        edgeKey: this.sandbox.preview!.edgePublicKey,
        public: 'web',
        components: [{
          name: 'web',
          command: previewStartArgv(claimId, command, route.startCwd),
          cwd: '/',
          port: route.port,
          env,
        }],
      }));
      let exitCode: number;
      let out: string;
      let err: string;
      try {
        ({ exitCode, out, err } = await this.ctl(pod, ['configure-service'], payload));
      } finally {
        payload.fill(0);
      }
      if (exitCode === 2 && out === '') {
        throw new ConflictException({
          code: PREVIEW_BASE_IMAGE_TOO_OLD,
          message: 'This sandbox runs an older base image without supervised preview apps. Stop and wake it to start a preview command.',
        });
      }
      if (exitCode !== 0) {
        if (err.includes('superseded by a newer service configuration') || !(await this.stillOwnsStart(row, route.id, claimId))) {
          throw new PreviewStartSupersededError(route.port);
        }
        const said = scrubCommand(err.trim().replace(/^orbit-sandbox-init: /, ''), command).slice(0, 300)
          || `ctl configure-service exited ${exitCode}`;
        throw new ConflictException({ code: PREVIEW_EXPOSE_FAILED, message: `The sandbox did not expose port ${route.port}: ${said}.` });
      }
      const parsed = JSON.parse(out) as { state?: unknown; ingress?: { pubKey?: unknown } };
      const parsedKey = parsed.ingress?.pubKey;
      if (typeof parsedKey !== 'string' || !/^[0-9a-f]{64}$/.test(parsedKey)) throw new Error('its supervisor answered with no public key');
      return { state: parsed.state, key: parsedKey };
    };

    let { state, key } = await sendConfigure();
    if (state === 'healthy') return key;

    const deadline = Date.now() + this.startTimeoutMs;
    let renewAt = Date.now() + this.startRenewMs;
    let reconfigures = 0;
    for (;;) {
      const renew = Date.now() >= renewAt;
      if (renew) renewAt = Date.now() + this.startRenewMs;
      if (!(await (renew ? this.renewStart(row, route.id, claimId) : this.stillOwnsStart(row, route.id, claimId)))) {
        throw new PreviewStartSupersededError(route.port);
      }
      const st = await this.ctlServiceStatus(pod);
      if (!(await this.stillOwnsStart(row, route.id, claimId))) {
        throw new PreviewStartSupersededError(route.port);
      }
      if (st.kind === 'unconfigured' || (st.kind === 'configured' && st.release !== undefined && st.release !== claimId)) {
        if (reconfigures < 3 && Date.now() < deadline) {
          reconfigures += 1;
          ({ state, key } = await sendConfigure());
          if (state === 'healthy') return key;
          continue;
        }
      }
      if (st.kind === 'configured' && (st.release === undefined || st.release === claimId)) {
        if (st.health === 'healthy') return key;
        if (st.consecutiveFailures > 0 || st.lastExit !== undefined || st.state === 'backoff' || st.state === 'stopped') {
          const detail = await this.ctlServiceFailureDetail(pod, command, claimId);
          throw new PreviewStartFailedError(formatPreviewExitFailure(route.port, st.lastExit, detail));
        }
      }
      if (Date.now() >= deadline) {
        const detail = await this.ctlServiceFailureDetail(pod, command, claimId);
        throw new PreviewStartFailedError(
          `The preview app did not listen on port ${route.port} within ${Math.max(1, Math.round(this.startTimeoutMs / 1000))}s`
          + (detail ? `: ${detail}` : '.'),
        );
      }
      await new Promise((resolve) => setTimeout(resolve, this.startPollMs));
    }
  }

  private async ctlServiceStatus(pod: string): Promise<
    | { kind: 'unreachable' }
    | { kind: 'unconfigured' }
    | {
      kind: 'configured';
      release?: string;
      state?: string;
      health?: string;
      consecutiveFailures: number;
      lastExit?: { code?: number; signal?: number };
    }
  > {
    try {
      const { exitCode, out } = await this.ctl(pod, ['status']);
      if (exitCode !== 0) return { kind: 'unreachable' };
      const service = (JSON.parse(out) as { service?: Record<string, unknown> }).service;
      if (!service || typeof service !== 'object') return { kind: 'unconfigured' };
      const lastExit = service.lastExit && typeof service.lastExit === 'object'
        ? (service.lastExit as { code?: number; signal?: number })
        : undefined;
      return {
        kind: 'configured',
        release: typeof service.release === 'string' && service.release !== '' ? service.release : undefined,
        state: typeof service.state === 'string' ? service.state : undefined,
        health: typeof service.health === 'string' ? service.health : undefined,
        consecutiveFailures: typeof service.consecutiveFailures === 'number' ? service.consecutiveFailures : 0,
        lastExit,
      };
    } catch {
      return { kind: 'unreachable' };
    }
  }

  /** The last two lines this start wrote. The supervisor's log goes on across starts and stops: what is before this start's mark is not quoted. */
  private async ctlServiceFailureDetail(pod: string, command: string, claimId: string): Promise<string> {
    try {
      const { exitCode, out } = await this.ctl(pod, ['service-logs', '--tail-bytes', String(START_LOG_BYTES)]);
      if (exitCode !== 0) return '';
      const data = (JSON.parse(out) as { data?: unknown }).data;
      const mark = startMark(claimId);
      if (typeof data !== 'string' || !data.includes(mark)) return '';
      const lines = scrubCommand(data.slice(data.indexOf(mark)).split(mark).join(''), command)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== '');
      return lines.slice(-2).join(' — ').slice(0, 240);
    } catch {
      return '';
    }
  }

  /**
   * `ctl unexpose`: the port closed, with every connection on it. When `release` is provided, `preview-app-v1` closes
   * and stops only if that exact release is still active; on an older base image that exits 2 without `--release`,
   * `canLegacyFallback` verifies in PostgreSQL that no newer start took over before running bare `ctl unexpose`.
   */
  private async ctlUnexpose(
    pod: string,
    port: number,
    release?: string,
    canLegacyFallback?: () => Promise<boolean>,
  ): Promise<boolean> {
    try {
      const args = release ? ['unexpose', String(port), '--release', release] : ['unexpose', String(port)];
      const { exitCode, out } = await this.ctl(pod, args);
      if (exitCode === 0) return true;
      if (release && exitCode === 2 && out === '') {
        if (canLegacyFallback && !(await canLegacyFallback())) return true;
        return (await this.ctl(pod, ['unexpose', String(port)])).exitCode === 0;
      }
      return false;
    } catch {
      return false;
    }
  }

  private async ctl(pod: string, args: string[], stdinPayload?: Buffer): Promise<{ exitCode: number; out: string; err: string }> {
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const exec: KubeExec = await this.kube.exec(pod, {
      command: [SANDBOX_INIT, 'ctl', ...args],
      ...(stdinPayload ? { stdin: true } : {}),
      onStdout: (chunk) => out.push(chunk),
      onStderr: (chunk) => err.push(chunk),
    });
    const timer = setTimeout(() => exec.close(), CTL_TIMEOUT_MS);
    timer.unref?.();
    try {
      if (stdinPayload) {
        for (let i = 0; i < stdinPayload.length; i += 64 * 1024) {
          await exec.write?.(stdinPayload.subarray(i, i + 64 * 1024));
        }
        exec.closeStdin?.();
      }
      const { exitCode } = await exec.done;
      return { exitCode, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(err).toString('utf8') };
    } finally {
      clearTimeout(timer);
    }
  }
}

function checkedStartCommand(command: string | undefined): string | undefined {
  if (command === undefined) return undefined;
  if (typeof command !== 'string' || command.trim() === '' || command.includes('\0')
      || command.length > PREVIEW_COMMAND_MAX || Buffer.byteLength(command, 'utf8') > PREVIEW_COMMAND_MAX) {
    throw new BadRequestException({
      code: PREVIEW_COMMAND_INVALID,
      message: `A preview start command must be a non-empty string of at most ${PREVIEW_COMMAND_MAX} bytes without NUL bytes.`,
    });
  }
  return command;
}

function checkedStartCwd(cwd: string | undefined): string | undefined {
  if (cwd === undefined) return undefined;
  const trimmed = typeof cwd === 'string' ? cwd.trim() : '';
  if (!trimmed.startsWith('/') || trimmed.includes('\0')
      || trimmed.length > PREVIEW_CWD_MAX || Buffer.byteLength(trimmed, 'utf8') > PREVIEW_CWD_MAX) {
    throw new BadRequestException({
      code: PREVIEW_CWD_INVALID,
      message: `A preview working directory must be an absolute path in the sandbox (at most ${PREVIEW_CWD_MAX} bytes), such as /work/app.`,
    });
  }
  return trimmed;
}

function scrubCommand(text: string, command: string): string {
  if (!text || !command) return text;
  let out = text.split(command).join('[command]');
  const trimmed = command.trim();
  if (trimmed && trimmed !== command) out = out.split(trimmed).join('[command]');
  return out;
}

function formatPreviewExitFailure(port: number, lastExit: { code?: number; signal?: number } | undefined, detail: string): string {
  const how = typeof lastExit?.code === 'number'
    ? `exited with code ${lastExit.code}`
    : typeof lastExit?.signal === 'number' && lastExit.signal > 0
      ? `exited with signal ${lastExit.signal}`
      : 'exited';
  return `The preview app on port ${port} ${how} before listening${detail ? `: ${detail}` : '.'}`;
}

function isStartFailedException(error: unknown): boolean {
  if (!(error instanceof ConflictException)) return false;
  const response = error.getResponse() as { code?: unknown } | undefined;
  return response?.code === PREVIEW_START_FAILED;
}

function supersededConflict(port: number): ConflictException {
  return new ConflictException({
    code: PREVIEW_EXPOSE_FAILED,
    superseded: true,
    message: `Port ${port} was reconfigured by a newer expose request while its app was starting.`,
  });
}

function isSupersededException(error: unknown): boolean {
  if (!(error instanceof ConflictException)) return false;
  const response = error.getResponse() as { superseded?: unknown } | undefined;
  return response?.superseded === true;
}

/** A port a preview may name. The supervisor's own two listeners are not among them: neither is the sandbox's app. */
function checkedPort(port: number): void {
  if (!Number.isInteger(port) || port < PREVIEW_PORT_MIN || port > PREVIEW_PORT_MAX) {
    throw new BadRequestException({ code: PREVIEW_PORT_INVALID, message: `A preview exposes a port from ${PREVIEW_PORT_MIN} to ${PREVIEW_PORT_MAX}; ${String(port)} was asked for.` });
  }
  if (port === PREVIEW_INGRESS_PORT || port === MOUNT_DIRECT_PORT) {
    throw new BadRequestException({ code: PREVIEW_PORT_INVALID, message: `Port ${port} is the sandbox supervisor's own. Run the app on another port.` });
  }
}

/** A sandbox that was cancelled, or failed, before it first ran: it never runs, so nothing of it can be opened. */
function gone(row: Pick<ManagedSandbox, 'state'>): Error {
  if (row.state === 'PURGED') return new NotFoundException('sandbox not found');
  return new ConflictException({ code: SANDBOX_NOT_WAKEABLE, message: `The sandbox is ${row.state} and never ran: create a new one.`, state: row.state });
}
