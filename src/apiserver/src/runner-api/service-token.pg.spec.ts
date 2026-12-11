import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { NotFoundException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { ServiceTokenAuthorizer } from './service-token.authorizer';

const url = process.env.COORDINATOR_PG_URL;

test('a pinned service token works on a second machine only while attached', { skip: !url }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url });
  await sql.connect();
  t.after(() => sql.end());
  await verifyCoordinatorPgIdentity(sql);

  const db = prismaClientFor(url);
  t.after(() => db.$disconnect());
  const owner = await db.user.create({ data: { email: `${randomUUID()}@service-token.invalid`, name: 'Owner', passwordHash: 'x' } });
  const makeRunner = (name: string) =>
    db.runner.create({ data: { ownerId: owner.id, name, tokenHash: randomUUID() } });
  const primary = await makeRunner('primary');
  const secondary = await makeRunner('secondary');
  const workspace = await db.workspace.create({
    data: { ownerId: owner.id, runnerId: primary.id, name: 'repo', source: 'GITHUB', githubRepoId: 1234n },
  });
  const attach = (runnerId: string, position: number) => db.workspaceMachine.create({
    data: { workspaceId: workspace.id, ownerId: owner.id, runnerId, position, workDir: '/repo' },
  });
  await attach(primary.id, 0);

  const authorizer = new ServiceTokenAuthorizer(db as unknown as PrismaService, new JwtService({ secret: randomUUID() }));
  const mint = () => authorizer.mint(secondary, { workspaceId: workspace.id, scopes: ['session:get'], ttlSeconds: 3600 });
  await assert.rejects(mint, NotFoundException);
  const machine = await attach(secondary.id, 1);
  const { token } = await mint();
  const grant = await authorizer.verify(token);
  assert.equal(grant?.runner.id, secondary.id);
  assert.equal(grant?.workspaceId, workspace.id);

  await db.workspaceMachine.update({ where: { id: machine.id }, data: { deletedAt: new Date() } });
  await assert.rejects(mint, NotFoundException);
  await assert.rejects(() => authorizer.verify(token), NotFoundException);
});
