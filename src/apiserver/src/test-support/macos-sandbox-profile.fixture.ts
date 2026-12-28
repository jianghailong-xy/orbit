import type { MacosConfig, MacosHost } from '../managed-runners/macos-sandbox-profile';

export const TEST_MACOS_DIGEST = 'sha256:' + 'e'.repeat(64);

export function testMacosProfile(ownerAccountId: string, hosts: MacosHost[]): MacosConfig {
  return {
    enabled: true, ownerAccountId, hosts,
    profiles: { 'macos26-dev': { image: 'registry.example/macos26@' + TEST_MACOS_DIGEST, guestCpus: 4, guestMemoryMiB: 6144 } },
    canary: { intervalSeconds: 600, deadlineSeconds: 180 },
  };
}
