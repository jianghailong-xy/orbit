/**
 * `GET /projects/sidebar` keeps a project recorded done while a landing of its own is still in flight,
 * on real PostgreSQL: the session list's row then says the landing instead of a bare DONE.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/project-sidebar-closed-landing.pg.spec.ts
 *
 * One account: an OPEN project; DONE projects with a candidate verifying, a terminal candidate, a
 * landing job queued, and only an observation in flight; and another account's DONE project with a
 * candidate verifying. Only the open one, the verifying one and the queued one are listed.
 *
 * Not destructive: every case owns freshly generated ids.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { readClosedProjectsLanding } from './project-list-rollup';
import { ProjectsService } from './projects.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

test('the sidebar lists a closed project while its landing is in flight, and no other closed one',
  { skip, concurrency: 1, timeout: 300_000 }, async (t) => {
    const url = URL!;
    assertCoordinatorPgUrlIsIsolated(url);
    const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
    await sql.connect();
    await verifyCoordinatorPgIdentity(sql);
    const db: PrismaClient = prismaClientFor(url);
    t.after(async () => {
      await db.$disconnect().catch(() => undefined);
      await sql.end().catch(() => undefined);
    });
    const projects = new ProjectsService(db as unknown as PrismaService, {} as never);

    async function user(): Promise<string> {
      const id = randomUUID();
      await db.user.create({
        data: { id, email: `closed-${id}@sidebar-closed-landing.invalid`, name: 'closed', passwordHash: 'x' },
      });
      return id;
    }

    async function project(ownerId: string, title: string, status: 'OPEN' | 'DONE') {
      const id = randomUUID();
      await db.project.create({ data: { id, ownerId, title, status, startedAt: new Date() } });
      const codebaseId = randomUUID();
      await db.projectCodebase.create({
        data: {
          id: codebaseId, projectId: id, ownerId, slot: 'primary',
          canonicalRepoUrl: `https://git.invalid/closed/${id}`, rootCommitSha: 'a'.repeat(40),
          refAuthority: 'REMOTE', upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/main',
          integrationRefSource: 'EXPLICIT',
        },
      });
      return { id, ownerId, codebaseId };
    }

    async function candidate(p: { id: string; ownerId: string; codebaseId: string }, state: string) {
      const id = randomUUID();
      await db.projectLandingCandidate.create({
        data: {
          id, projectId: p.id, ownerId: p.ownerId, codebaseId: p.codebaseId, landingId: randomUUID(),
          serialKey: `${p.codebaseId}#refs/heads/main`, policyRevision: 1, upstreamRef: 'refs/heads/main',
          sourceTaskIds: [], baseSha: 'a'.repeat(40), candidateCommitSha: 'b'.repeat(40),
          candidateTreeSha: 'c'.repeat(40), candidateRef: `refs/heads/orbit/candidate/${id}`, state,
        },
      });
    }

    async function job(p: { id: string; ownerId: string; codebaseId: string }, kind: string, state: string) {
      const id = randomUUID();
      const taskId = randomUUID();
      await db.projectIntegrationJob.create({
        data: {
          id, projectId: p.id, ownerId: p.ownerId, codebaseId: p.codebaseId, taskId, kind, generation: 1,
          serialKey: `${p.codebaseId}#refs/heads/main`, targetRef: 'refs/heads/main',
          upstreamRef: 'refs/heads/main', sourceRef: `refs/heads/orbit/task/${taskId}`, state,
          idempotencyKey: `ij:closed:${id}`,
        },
      });
    }

    const ownerId = await user();
    const open = await project(ownerId, 'open', 'OPEN');
    const verifying = await project(ownerId, 'done, verifying', 'DONE');
    await candidate(verifying, 'VERIFYING');
    const landed = await project(ownerId, 'done, landed', 'DONE');
    await candidate(landed, 'LANDED');
    const queued = await project(ownerId, 'done, job queued', 'DONE');
    await job(queued, 'LAND_TASK', 'QUEUED');
    const observing = await project(ownerId, 'done, observing', 'DONE');
    await job(observing, 'OBSERVE_LANDING', 'QUEUED');
    const otherOwner = await user();
    const other = await project(otherOwner, 'another account, verifying', 'DONE');
    await candidate(other, 'VERIFYING');

    assert.deepEqual(new Set(await readClosedProjectsLanding(db as unknown as PrismaService, ownerId)),
      new Set([verifying.id, queued.id]));

    const rows: any[] = await projects.listSidebar(ownerId);
    const byId = new Map(rows.map((row) => [row.id, row]));
    assert.deepEqual(new Set(byId.keys()), new Set([open.id, verifying.id, queued.id]),
      'the open project, and the closed ones whose landing is in flight');
    assert.equal(byId.get(verifying.id).status, 'DONE', 'a closed project is listed under its own status');
    assert.equal(byId.get(verifying.id).integration?.activeCandidate?.state, 'VERIFYING',
      'its row carries the landing the session list says');
    assert.deepEqual(byId.get(verifying.id).taskCounts, { done: 0, failed: 0, total: 0 });
    assert.equal(byId.get(queued.id).integration?.activeJobCount, 1);
  });
