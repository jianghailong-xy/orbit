/**
 * Who is told of an adaptive tier change (docs/model-tier-adaptive-design.md §7.5), on a real PostgreSQL: the real
 * ModelTierNotices and PushService, with only Apple's round-trip replaced. The texts are model-tier-notices.spec.ts.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/providers/model-tier-notices.pg.spec.ts
 */
import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { ConfigService } from '@nestjs/config';
import { type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { ModelTierNotices } from './model-tier-notices';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

test('a model tier notice reaches each enabled admin once, and nobody else', { skip, timeout: 120_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const person = async (name: string, role: 'ADMIN' | 'MEMBER', disabledAt: Date | null = null) => {
    const id = randomUUID();
    await db.user.create({ data: { id, email: `${id}@tier-notices.invalid`, name, passwordHash: 'x', role, disabledAt } });
    await db.deviceToken.create({
      data: { userId: id, token: name, platform: 'ios', environment: 'production', bundleId: 'io.orbitd.app' },
    });
  };
  await person('first-admin', 'ADMIN');
  await person('second-admin', 'ADMIN');
  await person('disabled-admin', 'ADMIN', new Date());
  await person('member', 'MEMBER');

  const apns: Record<string, string> = { APNS_KEY_ID: 'key-id', APNS_TEAM_ID: 'team-id', APNS_KEY: Buffer.from('test-key').toString('base64') };
  const push = new PushService(prisma, { get: (key: string) => apns[key] } as ConfigService);
  const sent: string[] = [];
  Object.assign(push as object, {
    authToken: () => 'provider-jwt',
    send: async (_host: string, token: string) => {
      sent.push(token);
      return { status: 200 };
    },
  });

  await new ModelTierNotices(prisma, push).announce({
    kind: 'BENCH', rowName: 'Claude Haiku 5.5', tier: 'S', evidence: { rowRuns: 21, rowPasses: 6, barRuns: 300, barPasses: 250 },
  });
  // Other admins the database already holds have no device here, so they add nothing.
  assert.deepEqual(sent.sort(), ['first-admin', 'second-admin']);
});
