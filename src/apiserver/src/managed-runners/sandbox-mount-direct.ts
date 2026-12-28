import type { PrismaClient } from '@prisma/client';

import { KubeApiError, type NetworkPolicy, type SandboxKubeClient } from './kube-client';
import type { PodAdmissionDecision, PodAdmissionRequest } from './managed-runner-admission';
import { RUNNER_ANNOTATION } from './managed-runner-resources';
import { SANDBOX_APP_LABEL_VALUE, SANDBOX_DEPLOYMENT_LABEL, SANDBOX_ID_LABEL, SANDBOX_POD_LABEL, sandboxRunPodName } from './managed-sandbox-pods';
import { ExecAttachRefused } from './sandbox-exec-records';
import { SANDBOX_MOUNT_ENDED, SANDBOX_MOUNT_NOT_YOURS, SANDBOX_MOUNT_UNKNOWN } from './sandbox-mount-records';

/**
 * A mount's direct path (docs/sandbox-worktree-mount-plan.md §6.13): a Cloud runner carries its mount's stream over
 * TLS straight to the daemon in the sandbox's run Pod, and the relay stays its fallback. The apiserver only sets the
 * path up and says who may use it:
 *
 *   - `op=mount-direct` (sandbox-exec.ts) is granted to the mounting session alone, on a Cloud runner, while the mount
 *     is RUNNING and the profile's `sandbox.mountDirect` is on (grantMountDirect).
 *   - The grant writes the mount's peer policy, `mount-peer-<sandbox id>`, before the daemon is asked to listen: TCP
 *     7420 of that sandbox's run Pod, from the Pods of the runners' namespace labelled with the mounting runner's id,
 *     and from nothing else. The run Pod owns it, so a stop takes it with the Pod; the settle pass deletes one whose
 *     sandbox has no RUNNING mount (staleMountPeerPolicies).
 *   - The manager may write that policy and no other NetworkPolicy: the admission webhook admits only exactly the
 *     policy buildMountPeerPolicy makes from the mount's row, and deletes of such policies alone
 *     (decideMountPeerPolicyAdmission; deploy/managed-runner/admission).
 */

/** The daemon's direct listener in the run Pod (contracts/sandbox-mount/v1 §11). */
export const MOUNT_DIRECT_PORT = 7420;
const MOUNT_PEER_PREFIX = 'mount-peer-';

export const SANDBOX_MOUNT_DIRECT_OFF = 'SANDBOX_MOUNT_DIRECT_OFF';
export const SANDBOX_MOUNT_DIRECT_UNAVAILABLE = 'SANDBOX_MOUNT_DIRECT_UNAVAILABLE';
export const SANDBOX_MOUNT_DIRECT_UNSUPPORTED = 'SANDBOX_MOUNT_DIRECT_UNSUPPORTED';

/** What a sandbox whose base image has no `ctl mount-direct` is told: its mount stays on the relay. */
export const SANDBOX_MOUNT_DIRECT_UNSUPPORTED_MESSAGE = "This sandbox runs an older base image without the mount's direct path: the mount stays on the relay.";

export function mountPeerPolicyName(sandboxId: string): string {
  return `${MOUNT_PEER_PREFIX}${sandboxId}`;
}

/** The sandbox a peer policy's name is for, or null for a name no peer policy has. */
export function sandboxOfMountPeerPolicy(name: string | undefined): string | null {
  const match = /^mount-peer-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(name ?? '');
  return match ? match[1] : null;
}

/** What a mount's peer policy is made from: the sandbox, its run Pod, and the runner that mounted. */
export interface MountPeer {
  namespace: string;
  deploymentId: string;
  sandboxId: string;
  runPodUid: string;
  runnerId: string;
  runnerNamespace: string;
}

/** The mount's peer policy (§6.13.6): the run Pod's direct port, open to the mounting runner's Pod alone. */
export function buildMountPeerPolicy(peer: MountPeer): NetworkPolicy {
  return {
    apiVersion: 'networking.k8s.io/v1',
    kind: 'NetworkPolicy',
    metadata: {
      name: mountPeerPolicyName(peer.sandboxId),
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
              namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': peer.runnerNamespace } },
              podSelector: { matchLabels: { [RUNNER_ANNOTATION]: peer.runnerId } },
            },
          ],
          ports: [{ protocol: 'TCP', port: MOUNT_DIRECT_PORT }],
        },
      ],
    },
  };
}

/** JSON with every object's keys in order: the API server sends fields in its own order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v);
}

/** Why `policy` is not exactly `expected` in what a peer policy states, or null when it is. */
export function policyDifference(policy: NetworkPolicy, expected: NetworkPolicy): string | null {
  if (policy.metadata?.name !== expected.metadata.name) return 'its name';
  if (canonical(policy.metadata.labels ?? {}) !== canonical(expected.metadata.labels)) return 'its labels';
  const owners = (policy.metadata.ownerReferences ?? []).map(({ apiVersion, kind, name, uid }) => ({ apiVersion, kind, name, uid }));
  if (canonical(owners) !== canonical(expected.metadata.ownerReferences)) return 'its owner';
  if (canonical(policy.spec) !== canonical(expected.spec)) return 'its rules';
  return null;
}

/**
 * Writes the mount's peer policy: kept when it is already exactly this one (a grant again, after a lost control
 * socket), replaced when it names another mount's runner or an earlier run Pod.
 */
export async function writeMountPeerPolicy(kube: Pick<SandboxKubeClient, 'networkPolicies'>, policy: NetworkPolicy): Promise<void> {
  try {
    await kube.networkPolicies.create(policy);
    return;
  } catch (error) {
    if (!(error instanceof KubeApiError) || error.status !== 409) throw error;
  }
  const found = await kube.networkPolicies.get(policy.metadata.name);
  if (found && policyDifference(found, policy) === null) return;
  await kube.networkPolicies.delete(policy.metadata.name, found?.metadata.uid ? { uid: found.metadata.uid } : undefined);
  await kube.networkPolicies.create(policy);
}

/**
 * The calling runner's id when the direct path can reach it, or null: a Cloud runner whose authorized instance
 * (`mappingId`) is mapped on the Kubernetes backend in this deployment's cluster and runners' namespace. A runner on a
 * user's machine, and a Cloud runner of another cluster or of the Docker backend, stay on the relay.
 */
export async function directPeer(
  prisma: Pick<PrismaClient, 'managedRunner'>,
  mappingId: string | null,
  runners: { clusterKey: string; namespace: string },
): Promise<string | null> {
  if (mappingId === null) return null;
  const mapping = await prisma.managedRunner.findUnique({
    where: { id: mappingId },
    select: { runnerId: true, backend: true, clusterKey: true, namespace: true },
  });
  if (!mapping || mapping.backend !== 'kubernetes' || mapping.clusterKey !== runners.clusterKey || mapping.namespace !== runners.namespace) return null;
  return mapping.runnerId;
}

/** What op=mount-direct is granted: the mount's row, the attach that holds it now, and the run Pod's address. */
export interface MountDirectGrant {
  execId: string;
  holder: number;
  address: string;
}

/**
 * op=mount-direct before its socket opens (§6.13.3): who may ask, then the mount's peer policy. Refused 404 for a mount
 * this sandbox has no row of, 403 to anyone but the mounting session, 409 SANDBOX_MOUNT_ENDED for one that ended, 409
 * SANDBOX_MOUNT_DIRECT_OFF while the profile's switch is off, and 409 SANDBOX_MOUNT_DIRECT_UNAVAILABLE for a caller
 * that is not a Cloud runner, or a run Pod with no address.
 */
export async function grantMountDirect(
  prisma: Pick<PrismaClient, 'managedSandboxExec'>,
  kube: Pick<SandboxKubeClient, 'namespace' | 'pods' | 'networkPolicies'>,
  input: {
    on: boolean;
    sandbox: { id: string; deploymentId: string; podName: string };
    mountId: string;
    sessionId: string | null;
    /** The calling runner when the direct path reaches it (directPeer); null for any other caller. */
    cloudRunnerId: string | null;
    runnerNamespace: string;
  },
): Promise<MountDirectGrant> {
  const row = await prisma.managedSandboxExec.findFirst({
    where: { sandboxId: input.sandbox.id, commandId: input.mountId, mountMode: { not: null } },
    select: { id: true, sessionId: true, state: true, mountHolder: true },
  });
  if (!row) throw new ExecAttachRefused(404, SANDBOX_MOUNT_UNKNOWN, `This sandbox has no mount ${input.mountId}.`);
  if (input.sessionId === null || row.sessionId !== input.sessionId) {
    throw new ExecAttachRefused(403, SANDBOX_MOUNT_NOT_YOURS, 'Only the session that made a mount asks for its direct path.');
  }
  if (row.state !== 'RUNNING') throw new ExecAttachRefused(409, SANDBOX_MOUNT_ENDED, `Mount ${input.mountId} has ended.`);
  if (!input.on) throw new ExecAttachRefused(409, SANDBOX_MOUNT_DIRECT_OFF, "This deployment keeps every mount on the relay: the mount's direct path is off.");
  if (input.cloudRunnerId === null) {
    throw new ExecAttachRefused(409, SANDBOX_MOUNT_DIRECT_UNAVAILABLE, "Only a Cloud runner reaches a sandbox directly: this mount stays on the relay.");
  }
  const pod = await kube.pods.get(input.sandbox.podName);
  const uid = pod?.metadata.uid;
  const address = pod?.status?.podIP;
  if (!uid || !address) throw new ExecAttachRefused(409, SANDBOX_MOUNT_DIRECT_UNAVAILABLE, "The sandbox's Pod has no address on the pod network: this mount stays on the relay.");
  await writeMountPeerPolicy(kube, buildMountPeerPolicy({
    namespace: kube.namespace,
    deploymentId: input.sandbox.deploymentId,
    sandboxId: input.sandbox.id,
    runPodUid: uid,
    runnerId: input.cloudRunnerId,
    runnerNamespace: input.runnerNamespace,
  }));
  return { execId: row.id, holder: row.mountHolder, address };
}

/** The peer policies of this deployment whose sandbox has no RUNNING mount: what the settle pass deletes. */
export async function staleMountPeerPolicies(
  prisma: Pick<PrismaClient, 'managedSandboxExec'>,
  kube: Pick<SandboxKubeClient, 'networkPolicies'>,
  deploymentId: string,
): Promise<NetworkPolicy[]> {
  const policies = (await kube.networkPolicies.list({ labelSelector: `${SANDBOX_DEPLOYMENT_LABEL}=${deploymentId}` }))
    .filter((p) => sandboxOfMountPeerPolicy(p.metadata.name) !== null);
  if (policies.length === 0) return [];
  const live = await prisma.managedSandboxExec.findMany({
    where: { sandboxId: { in: policies.map((p) => sandboxOfMountPeerPolicy(p.metadata.name)!) }, state: 'RUNNING', mountMode: { not: null } },
    select: { sandboxId: true },
  });
  const mounted = new Set(live.map((row) => row.sandboxId));
  return policies.filter((p) => !mounted.has(sandboxOfMountPeerPolicy(p.metadata.name)!));
}

/** A NetworkPolicy request in the sandbox namespace, as the API server sends the admission webhook one. */
export type PolicyAdmissionRequest = Omit<PodAdmissionRequest, 'object' | 'oldObject'> & {
  object?: NetworkPolicy | null;
  oldObject?: NetworkPolicy | null;
};

/** What the webhook reads from the database for a peer policy's create: the sandbox's RUNNING mount, and who mounted. */
export interface MountPeerRow {
  deploymentId: string;
  /** The runner of the session that mounted: the one Cloud runner the policy may let in. */
  runnerId: string | null;
}

/**
 * The webhook's decision on a NetworkPolicy request from the sandbox manager (§6.13.6). Another user's request is not
 * the manager's to bound. From the manager: a create only of `mount-peer-<id>` for a sandbox whose mount is RUNNING
 * (`row`), exactly as buildMountPeerPolicy makes it for the runner that mounted; a delete only of a `mount-peer-`
 * policy; nothing else, `sandbox-egress` included.
 */
export function decideMountPeerPolicyAdmission(
  request: PolicyAdmissionRequest,
  row: MountPeerRow | null,
  policy: { namespace: string; managerUsername: string; deploymentId: string; runnerNamespace: string; on: boolean },
): PodAdmissionDecision {
  const deny = (code: string, message: string): PodAdmissionDecision => ({ allowed: false, code, message });
  if (request.userInfo?.username !== policy.managerUsername) return { allowed: true, reason: 'NOT_MANAGED' };
  if (request.namespace !== policy.namespace) return deny('NOT_THE_SANDBOX_NAMESPACE', `the sandbox manager writes NetworkPolicies only in ${policy.namespace}`);
  const name = request.name || request.object?.metadata?.name || request.oldObject?.metadata?.name;
  const sandboxId = sandboxOfMountPeerPolicy(name);
  if (!sandboxId) return deny('NOT_A_MOUNT_PEER_POLICY', `the sandbox manager writes only mount-peer-<sandbox id> NetworkPolicies, not ${JSON.stringify(name ?? '')}`);
  if (request.operation === 'DELETE') return { allowed: true, reason: 'AUTHORIZED' };
  if (request.operation !== 'CREATE') return deny('UNEXPECTED_OPERATION', `the sandbox manager may not ${request.operation} a mount's peer policy: it replaces one`);
  if (!policy.on) return deny('MOUNT_DIRECT_OFF', "the mount's direct path is off on this deployment");
  if (!row || row.deploymentId !== policy.deploymentId) return deny('NO_RUNNING_MOUNT', `sandbox ${sandboxId} has no running mount on this deployment`);
  if (!row.runnerId) return deny('NO_MOUNTING_RUNNER', `the session that mounted sandbox ${sandboxId} is on no runner`);
  const object = request.object;
  if (!object?.metadata || !object.spec) return deny('MALFORMED_REQUEST', 'a create needs the NetworkPolicy');
  const owner = object.metadata.ownerReferences?.[0]?.uid;
  if (!owner) return deny('NOT_OWNED_BY_THE_RUN_POD', "a mount's peer policy is owned by the sandbox's run Pod");
  const expected = buildMountPeerPolicy({
    namespace: policy.namespace,
    deploymentId: policy.deploymentId,
    sandboxId,
    runPodUid: owner,
    runnerId: row.runnerId,
    runnerNamespace: policy.runnerNamespace,
  });
  const differs = policyDifference(object, expected);
  return differs ? deny('NOT_THE_MOUNT_PEER_POLICY', `the policy is not the one the mount's row makes: ${differs} differ`) : { allowed: true, reason: 'AUTHORIZED' };
}
