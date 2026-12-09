import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { Global, Module, ValidationPipe, type INestApplication } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { json, urlencoded } from 'express';

import type { Apiserver } from '../auth/pat-test-apiserver';
import { PublicIdExceptionFilter } from '../common/public-id.filter';
import { publicIdHeaders } from '../common/public-id-headers';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { TransientDbConflictFilter } from '../common/transient-db-conflict.filter';
import { WorkspaceAliasInterceptor } from '../common/workspace-alias.interceptor';
import {
  MANAGED_RUNNER_DOCKER_CHANNEL_FACTORY,
  MANAGED_RUNNER_KUBE_CLIENT_FACTORY,
  MANAGED_RUNNER_RUNTIME,
  type ManagedRunnerRuntime,
} from '../managed-runners/managed-runner-runtime';
import type { SandboxKubeClient } from '../managed-runners/kube-client';
import type { ManagedRunnerProfile } from '../managed-runners/managed-runner-profile';
import { SANDBOX_KUBE_CLIENT_FACTORY, SANDBOX_RUNTIME, type SandboxRuntime } from '../managed-runners/sandbox-worker';
import type { PrismaService } from '../prisma/prisma.service';
import { outsideThePoolGateway } from '../providers/pool-gateway.controller';
import { FakeKubeCluster } from './fake-kube-client';
import { installManagedRunnerAdmission } from './managed-runner-admission.fixture';
import { testManagedRunnerProfile } from './managed-runner-profile.fixture';

/**
 * The whole application in this process, as main.ts builds it, for the Drive-chat specs (docs/drive-chat-runs-on-cloud.md
 * S9), with Orbit Cloud as a case needs it:
 *
 *   - `on`: managed runners switched on and usable, on a test profile whose Kubernetes client is the in-memory
 *     FakeKubeCluster, so no cluster is reached. The reconcile worker is stopped once the app is up: a managed runner's
 *     mapping holds what the spec writes, never what a manager pass made of it. Demand is still recorded.
 *   - `off`: managed runners switched off (ORBIT_MANAGED_RUNNERS_ENABLED unset), as on most self-hosted servers.
 *   - `unusable`: switched on with no profile to run them on, so the managed environment is unavailable.
 *
 * The process env is replaced with a scrubbed one for the app's life (inprocess-appmodule harness): restore it with
 * `close`. Accounts sign in with `bearer`, a token signed with the app's own secret, so no sign-in hook makes a mapping
 * the spec did not write.
 */
export interface DriveChatApp {
  server: Apiserver;
  app: INestApplication;
  bearer(userId: string): Promise<string>;
  close(): Promise<void>;
}

declare global {
  interface BigInt { toJSON(): string; }
}

export async function bootDriveChatApp(options: {
  url: string;
  scratch: string;
  label: string;
  cloud: 'on' | 'off' | 'unusable';
  prisma: PrismaService;
  env?: Record<string, string>;
  /**
   * With `cloud: 'on'`, Orbit Cloud sandboxes switched on over a world a spec already made (test-support/sandbox-world.ts):
   * its profile and its sandbox client. The sandbox worker is stopped once the app is up, as the reconcile worker is.
   */
  sandbox?: { profile: ManagedRunnerProfile; kube: SandboxKubeClient };
}): Promise<DriveChatApp> {
  // main.ts installs this before it creates the app; session rows carry BIGINT columns.
  BigInt.prototype.toJSON = function toJSON(this: bigint): string {
    return this.toString();
  };
  const dir = path.join(options.scratch, options.label);
  const home = path.join(dir, 'home');
  mkdirSync(home, { recursive: true });
  const profile = options.sandbox?.profile ?? testManagedRunnerProfile({ clusterKey: `drive-chat-${options.label}` });
  const profilePath = path.join(dir, 'profile.json');
  writeFileSync(profilePath, JSON.stringify(profile));
  const JWT_SECRET = randomBytes(32).toString('hex');
  const saved = process.env;
  process.env = {
    PATH: saved.PATH,
    NO_COLOR: '1',
    TMPDIR: dir,
    HOME: home,
    ORBIT_HOME: path.join(home, '.orbit'),
    CODEX_HOME: path.join(home, '.codex'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    ORBIT_DRIVE_DIR: path.join(dir, 'drive'),
    // Drive is off unless switched on (drive/drive-switch.ts); on here, as startApiserver's servers have it.
    ORBIT_DRIVE_ENABLED: 'true',
    DATABASE_URL: options.url,
    JWT_SECRET,
    PROVIDER_SECRET_KEY: randomBytes(32).toString('hex'),
    DEEPSEEK_API_KEY: '',
    ...(options.cloud === 'on' ? { ORBIT_MANAGED_RUNNERS_ENABLED: 'true', ORBIT_MANAGED_RUNNERS_PROFILE: profilePath } : {}),
    ...(options.cloud === 'unusable' ? { ORBIT_MANAGED_RUNNERS_ENABLED: 'true' } : {}),
    ...(options.sandbox ? { ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED: 'true' } : {}),
    ...options.env,
  };
  let app: INestApplication | undefined;
  try {
    const { AppModule } = await import('../app.module.js');
    const cluster = installManagedRunnerAdmission(new FakeKubeCluster(profile.kubernetes.namespace), options.prisma, profile);
    @Global()
    @Module({
      providers: [
        { provide: MANAGED_RUNNER_KUBE_CLIENT_FACTORY, useValue: () => cluster.client() },
        {
          provide: MANAGED_RUNNER_DOCKER_CHANNEL_FACTORY,
          useValue: () => {
            throw new Error('tripwire: the Docker channel was asked for');
          },
        },
        ...(options.sandbox ? [{ provide: SANDBOX_KUBE_CLIENT_FACTORY, useValue: () => options.sandbox!.kube }] : []),
      ],
      exports: [MANAGED_RUNNER_KUBE_CLIENT_FACTORY, MANAGED_RUNNER_DOCKER_CHANNEL_FACTORY, ...(options.sandbox ? [SANDBOX_KUBE_CLIENT_FACTORY] : [])],
    })
    class FakeEnvironment {}
    @Module({ imports: [FakeEnvironment, AppModule] })
    class Harness {}
    // main.ts, step for step.
    app = await NestFactory.create(Harness, { bodyParser: false, logger: ['error'], abortOnError: false });
    app.use(outsideThePoolGateway(json({ limit: '10mb' })));
    app.use(outsideThePoolGateway(urlencoded({ extended: true, limit: '10mb' })));
    app.use(publicIdHeaders);
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
    app.useGlobalInterceptors(new WorkspaceAliasInterceptor(), new PublicIdInterceptor());
    const adapter = app.get(HttpAdapterHost).httpAdapter;
    app.useGlobalFilters(new TransientDbConflictFilter(new PublicIdExceptionFilter(adapter), adapter));
    await app.listen(0, '127.0.0.1');
    const runtime = app.get<ManagedRunnerRuntime | null>(MANAGED_RUNNER_RUNTIME, { strict: false });
    if (options.cloud === 'on') {
      assert.equal(runtime?.available, true, `${options.label}: the managed runtime is up`);
      await runtime!.worker.stop();
      if (options.sandbox) {
        const sandboxes = app.get<SandboxRuntime | null>(SANDBOX_RUNTIME, { strict: false });
        assert.equal(sandboxes?.enabled, true, `${options.label}: sandboxes are on`);
        await sandboxes!.worker.stop();
      }
    } else if (options.cloud === 'unusable') {
      assert.notEqual(runtime?.available, true, `${options.label}: the managed runtime is not usable`);
    }
    const port = Number(new globalThis.URL((await app.getUrl()).replace('[::1]', '127.0.0.1')).port);
    const jwt = new JwtService({ secret: JWT_SECRET });
    const started = app;
    return {
      server: { port } as Apiserver,
      app: started,
      bearer: (userId) => jwt.signAsync({ sub: userId, email: `${userId}@example.invalid` }),
      async close() {
        await started.close().catch(() => undefined);
        process.env = saved;
      },
    };
  } catch (error) {
    await app?.close().catch(() => undefined);
    process.env = saved;
    throw error;
  }
}
