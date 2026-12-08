import type { WindowsConfig } from '../managed-runners/windows-sandbox-profile';

export function testWindowsProfile(): WindowsConfig {
  const size = { cpuMillis: 2000, cpuLimitMillis: 4000, memoryMiB: 8192, ephemeralMiB: 16384, guestCpus: 4, guestMemoryMiB: 6144 } as const;
  return {
    enabled: true, kvmGid: 105, kvmResourceName: 'devices.kubevirt.io/kvm',
    nodeSelector: { 'kubernetes.io/hostname': 'worker', 'kubernetes.io/os': 'linux', 'kubernetes.io/arch': 'amd64' },
    profiles: {
      'win2025-dev': { ...size, image: 'registry.example/win2025@sha256:' + 'b'.repeat(64), tpm: false, secureBoot: false },
      'win11-dev': { ...size, image: 'registry.example/win11@sha256:' + 'c'.repeat(64), tpm: true, secureBoot: true },
    },
    canary: { intervalSeconds: 600, deadlineSeconds: 180, bootTimeoutSeconds: 60 },
  };
}
