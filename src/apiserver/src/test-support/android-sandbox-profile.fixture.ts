import type { AndroidConfig } from '../managed-runners/android-sandbox-profile';

export function testAndroidProfile(): AndroidConfig {
  const image = { cpuMillis: 2000, cpuLimitMillis: 4000, memoryMiB: 8192, ephemeralMiB: 2048,
    image: 'registry.example/phone@sha256:' + 'a'.repeat(64), adbKeySecret: 'phone-v1' } as const;
  return {
    enabled: true, kvmGid: 108, kvmResourceName: 'devices.kubevirt.io/kvm', nodeSelector: { 'kubernetes.io/hostname': 'worker' },
    profiles: { 'api36-phone': image, 'api36-tablet': { ...image, adbKeySecret: 'tablet-v1' } },
    canary: { intervalSeconds: 600, deadlineSeconds: 180, bootTimeoutSeconds: 120 },
  };
}
