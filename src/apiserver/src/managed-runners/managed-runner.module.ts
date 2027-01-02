import { Global, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';

import { PrismaService } from '../prisma/prisma.service';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { APISERVER_RUNNER_IMAGE, apiserverRunnerImage } from './apiserver-runner-image';
import { kubeClientFromProfile } from './kube-http-client';
import { MANAGED_RUNNER_GATE, ManagedRunnerEnabledGuard, type ManagedRunnerGate } from './managed-runner-gate';
import { MANAGED_RUNNERS_PROFILE_ENV } from './managed-runner-profile';
import {
  MANAGED_RUNNER_DOCKER_CHANNEL_FACTORY,
  MANAGED_RUNNER_KUBE_CLIENT_FACTORY,
  MANAGED_RUNNER_RUNTIME,
  createManagedRunnerRuntime,
  type DockerChannelFactory,
  type KubeClientFactory,
  type ManagedRunnerRuntime,
} from './managed-runner-runtime';
import { MANAGED_RUNNER_DEMAND, ManagedRunnerDemandService } from './managed-runner-demand';
import { MANAGED_RUNNER_PREVIEW_GATE, type ManagedRunnerPreviewGate } from './managed-runner-preview-gate';
import { MANAGED_RUNNER_SANDBOX_GATE, MANAGED_RUNNER_SANDBOX_OFF, type ManagedRunnerSandboxGate } from './managed-runner-sandbox-gate';
import { MANAGED_RUNNER_SIGN_IN } from './managed-runner-sign-in';
import { ManagedRunnerAdminController } from './managed-runner-admin.controller';
import { ManagedRunnerSizeAdminController } from './managed-runner-size-admin.controller';
import { ManagedRunnerAdmissionController, ManagedRunnerAdmissionGuard } from './managed-runner-admission.controller';
import { ManagedRunnerController, RunnerManagedController } from './managed-runner.controller';
import { ManagedRunnerService } from './managed-runner.service';
import { TEAM_FIRST_MACHINE } from './team-machines';
import type { SandboxKubeClient } from './kube-client';
import type { ManagedRunnerProfile } from './managed-runner-profile';
import { SandboxAdminController } from './sandbox-admin.controller';
import { SandboxAdminSettingsService } from './sandbox-admin-setting';
import { SandboxControl } from './sandbox-control';
import { OwnerSandboxController, RunnerSandboxController, SandboxesAvailableGuard } from './sandbox.controller';
import { RealtimeService } from '../realtime/realtime.service';
import { createSandboxRuntime, SANDBOX_KUBE_CLIENT_FACTORY, SANDBOX_RUNTIME, SandboxWorkerHost, sandboxSessionNotifier } from './sandbox-worker';

import { MANAGED_RUNNER_SERVICES_GATE, type ManagedRunnerServicesGate } from './managed-runner-services-gate';
import { ServiceAdminController } from './service-admin.controller';
import { ServiceAdminSettingsService } from './service-admin-setting';
import { ServiceControl, ServicesAvailableGuard } from './service-control';
import { OwnerServiceController, RunnerServiceController } from './service.controller';
import { serviceBackupConfig } from './service-backup-bucket';
import { SERVICE_BACKUPS } from './service-backups';
import { serviceDomainConfig } from './service-domain-config';
import { ServiceDomainEntryController, ServiceDomainEntryGuard } from './service-domain-entry.controller';
import { SERVICE_DOMAINS } from './service-domains';
import type { ServiceLifecycle } from './service-lifecycle';
import { createServiceBackups, createServiceDomains, createServiceLifecycle, SERVICE_LIFECYCLE, ServiceSweepHost } from './service-sweep';
import type { SandboxRuntime } from './sandbox-worker';

/**
 * Managed runners (docs/managed-runner-design.md). The runtime — profile, run backend (the Kubernetes
 * client under KubernetesBackend, or the restricted Docker channel's client under DockerBackend),
 * manager and reconcile loop — is built only when the gate is on; off, the factory returns null
 * without reading a profile, a kubeconfig or a channel token, and the status facade and the refusing
 * guard are all there is.
 * The gate itself comes from the global ManagedRunnerGateModule.
 *
 * Global for four exports, so their callers' modules need no import of this one: the sign-in step
 * AuthService.completeLogin calls (MANAGED_RUNNER_SIGN_IN), the demand hook the session paths
 * call where work for a runner is recorded (MANAGED_RUNNER_DEMAND, managed-runner-demand.ts), the
 * runtime, whose profile a managed runner's concurrency ceiling is read from where its row is written
 * and where its heartbeat is answered (MANAGED_RUNNER_RUNTIME, managed-runner-concurrency.ts), and the
 * sandbox lifecycle and its sweep, built while managed runners are on with a sandbox section, the sandbox
 * switch on or off (SANDBOX_RUNTIME, sandbox-worker.ts; `enabled` is the switch).
 * A fifth, the runner image this process pins (APISERVER_RUNNER_IMAGE, apiserver-runner-image.ts), is what
 * RunnerPresenceService writes in this process's apiserver_process row. A sixth, the sandbox routes' rule set
 * (SandboxControl), is what the exec WebSocket (sandbox-exec.ts) checks a calling session with. A seventh gives a team
 * its first Cloud Machine when AccountsService makes the team (TEAM_FIRST_MACHINE, team-machines.ts).
 */
@Global()
@Module({
  controllers: [ManagedRunnerController, RunnerManagedController, ManagedRunnerAdmissionController, ManagedRunnerAdminController, ManagedRunnerSizeAdminController, RunnerSandboxController, OwnerSandboxController, SandboxAdminController, RunnerServiceController, OwnerServiceController, ServiceAdminController, ServiceDomainEntryController],
  providers: [
    ManagedRunnerEnabledGuard,
    ManagedRunnerAdmissionGuard,
    // The administrator's volume switch. AdminRoleGuard depends only on the global PrismaService, so it is
    // provided here too, as the wiki and provider modules do (UsersModule does not export it).
    AdminRoleGuard,
    {
      provide: MANAGED_RUNNER_RUNTIME,
      inject: [
        MANAGED_RUNNER_GATE,
        ConfigService,
        PrismaService,
        { token: MANAGED_RUNNER_KUBE_CLIENT_FACTORY, optional: true },
        { token: MANAGED_RUNNER_DOCKER_CHANNEL_FACTORY, optional: true },
      ],
      useFactory: (gate: ManagedRunnerGate, config: ConfigService, prisma: PrismaService, kubeClient?: KubeClientFactory, dockerChannel?: DockerChannelFactory) =>
        gate.enabled
          ? createManagedRunnerRuntime({
            profilePath: config.get<string>(MANAGED_RUNNERS_PROFILE_ENV),
            prisma,
            kubeClient: kubeClient ?? ((profile) => kubeClientFromProfile(profile)),
            dockerChannel,
          })
          : null,
    },
    {
      provide: APISERVER_RUNNER_IMAGE,
      inject: [MANAGED_RUNNER_GATE, MANAGED_RUNNER_RUNTIME],
      useFactory: (gate: ManagedRunnerGate, runtime: ManagedRunnerRuntime | null) => apiserverRunnerImage(gate.enabled, runtime),
    },
    ManagedRunnerService,
    { provide: MANAGED_RUNNER_SIGN_IN, useExisting: ManagedRunnerService },
    { provide: TEAM_FIRST_MACHINE, useExisting: ManagedRunnerService },
    ManagedRunnerDemandService,
    { provide: MANAGED_RUNNER_DEMAND, useExisting: ManagedRunnerDemandService },
    {
      provide: SANDBOX_RUNTIME,
      inject: [
        PrismaService,
        ModuleRef,
        { token: MANAGED_RUNNER_SANDBOX_GATE, optional: true },
        { token: MANAGED_RUNNER_RUNTIME, optional: true },
        { token: SANDBOX_KUBE_CLIENT_FACTORY, optional: true },
        { token: MANAGED_RUNNER_PREVIEW_GATE, optional: true },
      ],
      useFactory: (prisma: PrismaService, moduleRef: ModuleRef, gate?: ManagedRunnerSandboxGate, runtime?: ManagedRunnerRuntime | null, kubeClient?: (profile: ManagedRunnerProfile) => SandboxKubeClient, previewGate?: ManagedRunnerPreviewGate) => {
        const sandboxes = createSandboxRuntime({ gate: gate ?? MANAGED_RUNNER_SANDBOX_OFF, previewGate, runtime, prisma, kubeClient, notifier: sandboxSessionNotifier(moduleRef) });
        if (sandboxes) {
          sandboxes.lifecycle.onPreviewMounts = (runnerId) => moduleRef.get(RealtimeService, { strict: false }).notifyRunnerWake(runnerId);
          sandboxes.lifecycle.onPreviewMountDemand = (runnerId) => {
            void moduleRef.get(ManagedRunnerDemandService, { strict: false }).requested(runnerId, 'preview');
          };
        }
        return sandboxes;
      },
    },
    SandboxWorkerHost,
    {
      provide: SERVICE_LIFECYCLE,
      inject: [
        PrismaService, MANAGED_RUNNER_RUNTIME, SANDBOX_RUNTIME, ConfigService, ModuleRef,
        { token: MANAGED_RUNNER_SERVICES_GATE, optional: true },
      ],
      useFactory: (prisma: PrismaService, runtime: ManagedRunnerRuntime | null, sandboxes: SandboxRuntime | null,
        config: ConfigService, moduleRef: ModuleRef, gate?: ManagedRunnerServicesGate) =>
        createServiceLifecycle(prisma, runtime, sandboxes, gate?.enabled ?? false, moduleRef,
          serviceBackupConfig((name) => config.get<string>(name), () => undefined) !== null),
    },
    {
      provide: SERVICE_BACKUPS,
      inject: [SERVICE_LIFECYCLE, ConfigService],
      useFactory: (lifecycle: ServiceLifecycle | null, config: ConfigService) =>
        createServiceBackups(lifecycle, serviceBackupConfig((name) => config.get<string>(name), (line) => new Logger('ServiceBackups').warn(line))),
    },
    {
      provide: SERVICE_DOMAINS,
      inject: [SERVICE_LIFECYCLE, ConfigService, ModuleRef],
      useFactory: (lifecycle: ServiceLifecycle | null, config: ConfigService, moduleRef: ModuleRef) =>
        createServiceDomains(
          lifecycle,
          serviceDomainConfig((name) => config.get<string>(name), (line) => new Logger('ServiceDomains').warn(line)),
          moduleRef,
          config.get<string>('PUBLIC_ORIGIN'),
        ),
    },
    ServiceDomainEntryGuard,
    ServiceSweepHost,
    ServiceControl,
    ServiceAdminSettingsService,
    ServicesAvailableGuard,
    SandboxControl,
    SandboxAdminSettingsService,
    SandboxesAvailableGuard,
  ],
  exports: [MANAGED_RUNNER_SIGN_IN, TEAM_FIRST_MACHINE, MANAGED_RUNNER_DEMAND, MANAGED_RUNNER_RUNTIME, SANDBOX_RUNTIME, SERVICE_LIFECYCLE, SERVICE_DOMAINS, APISERVER_RUNNER_IMAGE, SandboxControl, ServiceControl],
})
export class ManagedRunnerModule {}
