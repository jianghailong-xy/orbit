import type { AndroidConfig, AndroidProfileName } from './android-sandbox-profile';
import type { Pod } from './kube-client';
import { SANDBOX_CLUSTER_DNS_DEFAULT, type ManagedRunnerSandboxProfile } from './managed-runner-profile';

export function buildAndroidCanaryPod(id: string, deployment: string, sandbox: ManagedRunnerSandboxProfile,
  config: AndroidConfig, name: AndroidProfileName): Pod {
  const profile = config.profiles[name];
  const resources = { memory: profile.memoryMiB + 'Mi', 'ephemeral-storage': profile.ephemeralMiB + 'Mi', [config.kvmResourceName]: '1' };
  return {
    apiVersion: 'v1', kind: 'Pod',
    metadata: { name: 'sandbox-android-canary-' + id, namespace: sandbox.context.namespace, labels: {
      'app.kubernetes.io/name': 'orbit-sandbox', 'orbit.dev/deployment': deployment,
      'orbit.dev/sandbox-kind': 'android', 'orbit.dev/android-profile': name, 'orbit.dev/sandbox-pod': 'canary',
    } },
    spec: {
      nodeSelector: config.nodeSelector, restartPolicy: 'Never', terminationGracePeriodSeconds: 30,
      activeDeadlineSeconds: config.canary.deadlineSeconds, automountServiceAccountToken: false, enableServiceLinks: false,
      dnsPolicy: 'None', dnsConfig: { nameservers: sandbox.sandboxResolvers },
      securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001, fsGroup: 10001,
        supplementalGroups: [config.kvmGid], seccompProfile: { type: 'RuntimeDefault' } },
      containers: [{
        name: 'emulator', image: profile.image, imagePullPolicy: 'IfNotPresent', command: ['/.orbit/orbit-emu-init', 'canary'],
        env: [
          { name: 'ORBIT_SANDBOX_PROBE_TARGETS', value: sandbox.sandboxProbeTargets.join(',') },
          { name: 'ORBIT_SANDBOX_CLUSTER_DNS', value: sandbox.clusterDns ?? SANDBOX_CLUSTER_DNS_DEFAULT },
          { name: 'ORBIT_SANDBOX_RESOLVERS', value: sandbox.sandboxResolvers.join(',') },
          { name: 'ORBIT_ANDROID_BOOT_TIMEOUT_SECONDS', value: String(config.canary.bootTimeoutSeconds) },
        ],
        resources: { requests: { cpu: String(profile.cpuMillis / 1000), ...resources }, limits: { cpu: String(profile.cpuLimitMillis / 1000), ...resources } },
        securityContext: { privileged: false, allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
        volumeMounts: [{ name: 'scratch', mountPath: '/scratch' }, { name: 'adb-key', mountPath: '/run/orbit/adb-key', readOnly: true }],
      }],
      volumes: [{ name: 'scratch', emptyDir: { sizeLimit: '1792Mi' } }, { name: 'adb-key', secret: {
        secretName: profile.adbKeySecret, optional: false, defaultMode: 0o440, items: [{ key: 'adbkey', path: 'adbkey' }],
      } }],
    },
  };
}
