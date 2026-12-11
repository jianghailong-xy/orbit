/**
 * Orbit Skills Library control-plane Postgres integration spec (migration 2275):
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/skills/skills.pg.spec.ts
 *
 * Exercises the production NestJS apiserver (`build/main.js`) over real PostgreSQL, real
 * `FilesService` (`FileBlob` + local `FileStore`), and real `FileRetentionSweep`:
 *   (1) Skill CRUD, partial unique slug constraint on active rows, archive/reuse/unarchive conflict;
 *   (2) Immutable version publish, monotonic versionNum, version history, file streaming, rollback
 *       creating a new immutable version reusing existing FileBlob hashes;
 *   (3) Frontmatter parsing, compat lint warnings (missing frontmatter, Claude-only keys), and
 *       rejection of missing SKILL.md, path traversal, absolute paths, and oversized/excess files;
 *   (4) Attachment CRUD (ACCOUNT, AGENT, WORKSPACE, PROJECT), deterministic resolution precedence
 *       (WORKSPACE > PROJECT > AGENT > ACCOUNT), explicit disable overrides, and pinned versions;
 *   (5) Cross-tenant isolation at both the HTTP API layer and Postgres composite (id, owner_id) FKs;
 *   (6) FileBlob retention sweep protection: SkillVersionFile holds blobs indefinitely (even across
 *       expired Attachments and superseded versions) until permanent skill deletion releases them.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { toUuid, uuidToBase62 } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { FileRetentionSweep } from '../files/file-retention-sweep';
import { filesConfigFrom } from '../files/file-store';
import { FilesService } from '../files/files.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { SkillsService } from './skills.service';
import { SKILL_MAX_FILES } from './skill-validation';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const PROVIDER_SECRET_KEY = `skills-pg-${RUN}`;
const DAY = 24 * 60 * 60 * 1000;
const GRACE = 7 * DAY;

const b62 = (id: string) => uuidToBase62(id);
const sha256Of = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');
const blobDiskPath = (dir: string, sha: string) => path.join(dir, sha.slice(0, 2), sha);

test('Orbit Skills Library control-plane integration', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);

  process.env.PROVIDER_SECRET_KEY = PROVIDER_SECRET_KEY;
  const dir = mkdtempSync(path.join(tmpdir(), 'orbit-skills-pg-'));
  const db: PrismaClient = prismaClientFor(url);
  const servers: Apiserver[] = [];
  t.after(async () => {
    await Promise.all(servers.map((server) => server.stop()));
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  });

  const jwtSecret = `skills-jwt-${randomUUID()}`;
  const api = await startApiserver(url, jwtSecret, {
    PROVIDER_SECRET_KEY,
    MODEL_CATALOG_URL: 'http://127.0.0.1:9/',
    ORBIT_DRIVE_BACKEND: 'local',
    ORBIT_DRIVE_DIR: dir,
  });
  servers.push(api);

  const jwt = new JwtService({ secret: jwtSecret });
  const files = new FilesService(db as never, filesConfigFrom({ ORBIT_DRIVE_DIR: dir }));
  const sweep = new FileRetentionSweep(db as never, files);
  const skillsService = new SkillsService(db as never, files);

  const createAccount = async (label: string) => {
    const userId = randomUUID();
    const email = `${label}-${RUN}-${randomUUID().slice(0, 6)}@skills.test`;
    await db.user.create({ data: { id: userId, email, name: `User ${label}` } });
    const workspace = await db.workspace.create({
      data: { id: randomUUID(), ownerId: userId, name: `ws-${label}-${RUN}` },
    });
    const agent = await db.agent.create({
      data: { id: randomUUID(), ownerId: userId, name: `agent-${label}-${RUN}` },
    });
    const project = await db.project.create({
      data: { id: randomUUID(), ownerId: userId, title: `Project ${label} ${RUN}` },
    });
    const token = jwt.sign({ sub: userId, email });
    return {
      userId,
      email,
      token,
      workspaceId: workspace.id,
      agentId: agent.id,
      projectId: project.id,
      req: (method: string, routePath: string, body?: unknown) =>
        call(api, method, `/api${routePath}`, token, body),
    };
  };

  const alice = await createAccount('alice');
  const bob = await createAccount('bob');

  await t.test('CRUD, active-slug partial unique index, archive/reuse, and metadata updates', async () => {
    const skillMd = [
      '---',
      'name: Deploy Helper',
      'description: Automates zero-downtime deploys.',
      '---',
      '# Deploy Helper',
      'Run the deploy checklist.',
    ].join('\n');

    const created = await alice.req('POST', '/skills', {
      slug: 'deploy-helper',
      files: [{ relPath: 'SKILL.md', content: skillMd }],
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const skill = created.json as Record<string, any>;
    assert.equal(skill.slug, 'deploy-helper');
    assert.equal(skill.name, 'Deploy Helper');
    assert.equal(skill.description, 'Automates zero-downtime deploys.');
    assert.equal(skill.archivedAt, null);
    assert.ok(skill.currentVersionId);
    assert.equal(skill.currentVersion.versionNum, 1);
    assert.equal(skill.currentVersion.fileCount, 1);
    assert.equal(skill.currentVersion.totalBytes, Buffer.byteLength(skillMd, 'utf8'));
    assert.deepEqual(skill.currentVersion.compatWarnings, []);
    assert.equal(toUuid(skill.currentVersion.createdByUserId), alice.userId);

    // Duplicate active slug for same owner is rejected (409).
    const dup = await alice.req('POST', '/skills', { slug: 'deploy-helper', name: 'Duplicate' });
    assert.equal(dup.status, 409);

    // Another owner can use the exact same slug.
    const bobSameSlug = await bob.req('POST', '/skills', { slug: 'deploy-helper', name: 'Bob Deploy' });
    assert.equal(bobSameSlug.status, 201);

    // Update name and description.
    const patched = await alice.req('PATCH', `/skills/${skill.id}`, {
      name: 'Deploy Helper Pro',
      description: 'Updated description',
    });
    assert.equal(patched.status, 200);
    assert.equal((patched.json as any).name, 'Deploy Helper Pro');
    assert.equal((patched.json as any).description, 'Updated description');

    // Archive via DELETE (soft-delete) frees the slug for reuse.
    const archived = await alice.req('DELETE', `/skills/${skill.id}`);
    assert.equal(archived.status, 200);
    assert.equal((archived.json as any).archived, true);
    assert.equal((archived.json as any).deleted, false);

    // Default list omits archived skills; includeArchived=true includes them.
    const activeList = await alice.req('GET', '/skills');
    assert.equal(activeList.status, 200);
    assert.equal((activeList.json as any[]).some((s) => s.id === skill.id), false);

    const allList = await alice.req('GET', '/skills?includeArchived=true');
    assert.equal(allList.status, 200);
    assert.equal((allList.json as any[]).some((s) => s.id === skill.id), true);

    // Reusing the freed slug succeeds.
    const reused = await alice.req('POST', '/skills', { slug: 'deploy-helper', name: 'Deploy v2' });
    assert.equal(reused.status, 201);

    // Unarchiving the old skill while the slug is occupied conflicts (409).
    const conflictUnarchive = await alice.req('PATCH', `/skills/${skill.id}`, { archived: false });
    assert.equal(conflictUnarchive.status, 409);

    // Clean up permanent delete of the two skills created here.
    assert.equal((await alice.req('DELETE', `/skills/${(reused.json as any).id}?permanent=true`)).status, 200);
    assert.equal((await alice.req('DELETE', `/skills/${skill.id}?permanent=true`)).status, 200);
    assert.equal((await bob.req('DELETE', `/skills/${(bobSameSlug.json as any).id}?permanent=true`)).status, 200);
  });

  await t.test('immutable versions, file streaming, rollback, and validation/compat lint', async () => {
    const v1Md = [
      '---',
      'name: Linter Skill',
      'description: Checks formatting.',
      'allowed-tools: ["Bash", "Read"]',
      'context: fork',
      '---',
      '# Linter v1',
    ].join('\n');
    const v1Script = '#!/bin/sh\necho "lint v1"\n';
    const v1Bin = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);

    const created = await alice.req('POST', '/skills', {
      slug: 'linter-skill',
      files: [
        { relPath: 'SKILL.md', content: v1Md },
        { relPath: 'scripts/lint.sh', content: v1Script, executable: true },
        { relPath: 'resources/icon.bin', contentBase64: v1Bin.toString('base64') },
      ],
      summary: 'Initial release',
    });
    assert.equal(created.status, 201);
    const skillId = (created.json as any).id as string;
    const v1 = (created.json as any).currentVersion;
    assert.equal(v1.versionNum, 1);
    assert.equal(v1.fileCount, 3);
    assert.deepEqual(
      v1.compatWarnings.map((w: any) => `${w.code}:${w.key}`),
      ['CLAUDE_ONLY_KEY:allowed-tools', 'CLAUDE_ONLY_KEY:context'],
    );

    // Publish v2 without frontmatter (triggers MISSING_FRONTMATTER warning) and different script.
    const v2Md = '# Linter v2 (no frontmatter)\nUpdated instructions.';
    const v2Res = await alice.req('POST', `/skills/${skillId}/versions`, {
      files: [{ relPath: 'SKILL.md', content: v2Md }],
      summary: 'Simplified v2',
    });
    assert.equal(v2Res.status, 201);
    const v2 = v2Res.json as any;
    assert.equal(v2.versionNum, 2);
    assert.equal(v2.fileCount, 1);
    assert.notEqual(v2.manifestSha256, v1.manifestSha256);
    assert.deepEqual(v2.compatWarnings.map((w: any) => w.code), ['MISSING_FRONTMATTER']);

    // v1 remains immutable and its files are still downloadable byte-for-byte.
    const v1Read = await alice.req('GET', `/skills/${skillId}/versions/${v1.id}`);
    assert.equal(v1Read.status, 200);
    assert.equal((v1Read.json as any).manifestSha256, v1.manifestSha256);
    assert.equal((v1Read.json as any).files.length, 3);

    const scriptRes = await fetch(`http://127.0.0.1:${api.port}/api/skills/${skillId}/versions/${v1.id}/file?path=scripts/lint.sh`, {
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    assert.equal(scriptRes.status, 200);
    assert.equal(await scriptRes.text(), v1Script);
    assert.equal(scriptRes.headers.get('etag'), `"${sha256Of(v1Script)}"`);

    const binRes = await fetch(`http://127.0.0.1:${api.port}/api/skills/${skillId}/versions/${v1.id}/file?path=resources/icon.bin`, {
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    assert.equal(binRes.status, 200);
    assert.deepEqual(Buffer.from(await binRes.arrayBuffer()), v1Bin);

    // Rollback to v1 creates a new immutable v3 with identical manifestSha256 and file SHAs.
    const rbRes = await alice.req('POST', `/skills/${skillId}/rollback`, { versionId: v1.id });
    assert.equal(rbRes.status, 201, JSON.stringify(rbRes.json));
    const v3 = rbRes.json as any;
    assert.equal(v3.versionNum, 3);
    assert.equal(v3.manifestSha256, v1.manifestSha256);
    assert.equal(v3.summary, 'Rolled back to v1');
    assert.deepEqual(v3.files, v1.files);
    assert.equal(toUuid(v3.createdByUserId), alice.userId);

    // Version history contains v3, v2, v1 newest first.
    const histRes = await alice.req('GET', `/skills/${skillId}/versions`);
    assert.equal(histRes.status, 200);
    assert.deepEqual((histRes.json as any[]).map((v) => v.versionNum), [3, 2, 1]);

    // Rollback by versionNum=2 creates v4 matching v2.
    const rb2Res = await alice.req('POST', `/skills/${skillId}/rollback`, { versionNum: 2 });
    assert.equal(rb2Res.status, 201);
    assert.equal((rb2Res.json as any).versionNum, 4);
    assert.equal((rb2Res.json as any).manifestSha256, v2.manifestSha256);

    // Validation rejections: missing SKILL.md, traversal, absolute path, file count cap.
    assert.equal(
      (await alice.req('POST', `/skills/${skillId}/versions`, {
        files: [{ relPath: 'notes.md', content: 'no entrypoint' }],
      })).status,
      400,
    );
    assert.equal(
      (await alice.req('POST', `/skills/${skillId}/versions`, {
        files: [
          { relPath: 'SKILL.md', content: '# ok' },
          { relPath: '../escape.txt', content: 'nope' },
        ],
      })).status,
      400,
    );
    assert.equal(
      (await alice.req('POST', `/skills/${skillId}/versions`, {
        files: [
          { relPath: 'SKILL.md', content: '# ok' },
          { relPath: '/etc/passwd', content: 'nope' },
        ],
      })).status,
      400,
    );
    assert.equal(
      (await alice.req('POST', `/skills/${skillId}/versions`, {
        files: [
          { relPath: 'SKILL.md', content: '# ok' },
          ...Array.from({ length: SKILL_MAX_FILES }, (_, i) => ({ relPath: `extra/f${i}.txt`, content: 'x' })),
        ],
      })).status,
      400,
    );

    assert.equal((await alice.req('DELETE', `/skills/${skillId}?permanent=true`)).status, 200);
  });

  await t.test('attachment CRUD, resolution precedence (Workspace > Project > Agent > Account), disable overrides, and version pinning', async () => {
    const mkSkill = async (slug: string, md: string) => {
      const res = await alice.req('POST', '/skills', {
        slug,
        files: [{ relPath: 'SKILL.md', content: md }],
      });
      assert.equal(res.status, 201);
      return res.json as any;
    };

    const sAcct = await mkSkill('acct-skill', '---\nname: Account Skill\ndescription: Account default\n---\nAccount v1');
    const sAgent = await mkSkill('agent-skill', '---\nname: Agent Skill\ndescription: Agent level\n---\nAgent v1');
    const sProj = await mkSkill('proj-skill', '---\nname: Project Skill\ndescription: Project level\n---\nProject v1');
    const sWs = await mkSkill('ws-skill', '---\nname: Workspace Skill\ndescription: Workspace level\n---\nWorkspace v1');
    const sDisabled = await mkSkill('disabled-override', '---\nname: Disabled Override\ndescription: Suppressed at higher scope\n---\nBase v1');

    // Publish v2 for sAcct so we can test pinnedVersionId vs latest currentVersionId.
    const sAcctV1Id = sAcct.currentVersion.id as string;
    const sAcctV2Res = await alice.req('POST', `/skills/${sAcct.id}/versions`, {
      files: [{ relPath: 'SKILL.md', content: '---\nname: Account Skill\ndescription: Account default\n---\nAccount v2' }],
    });
    assert.equal(sAcctV2Res.status, 201);
    const sAcctV2 = sAcctV2Res.json as any;

    // Attach sAcct at ACCOUNT (latest), sDisabled at ACCOUNT (enabled), sAgent at AGENT,
    // sProj at PROJECT, sWs at WORKSPACE.
    assert.equal((await alice.req('POST', `/skills/${sAcct.id}/attachments`, { targetKind: 'ACCOUNT' })).status, 201);
    assert.equal((await alice.req('POST', `/skills/${sDisabled.id}/attachments`, { targetKind: 'ACCOUNT', enabled: true })).status, 201);
    assert.equal((await alice.req('POST', `/skills/${sAgent.id}/attachments`, { targetKind: 'AGENT', targetId: b62(alice.agentId) })).status, 201);
    assert.equal((await alice.req('POST', `/skills/${sProj.id}/attachments`, { targetKind: 'PROJECT', targetId: b62(alice.projectId) })).status, 201);
    assert.equal((await alice.req('POST', `/skills/${sWs.id}/attachments`, { targetKind: 'WORKSPACE', targetId: b62(alice.workspaceId) })).status, 201);

    // Disable sDisabled at AGENT scope.
    const disableAtAgent = await alice.req('POST', `/skills/${sDisabled.id}/attachments`, {
      targetKind: 'AGENT',
      targetId: b62(alice.agentId),
      enabled: false,
    });
    assert.equal(disableAtAgent.status, 201);

    // Resolve with all scopes: WORKSPACE > PROJECT > AGENT > ACCOUNT, and sDisabled suppressed.
    const eff1 = await alice.req(
      'GET',
      `/skills/effective?workspaceId=${b62(alice.workspaceId)}&projectId=${b62(alice.projectId)}&agentId=${b62(alice.agentId)}`,
    );
    assert.equal(eff1.status, 200);
    const list1 = (eff1.json as any).skills as any[];
    assert.deepEqual(
      list1.map((s) => `${s.source}:${s.slug}:v${s.versionNum}`),
      [
        'WORKSPACE:ws-skill:v1',
        'PROJECT:proj-skill:v1',
        'AGENT:agent-skill:v1',
        'ACCOUNT:acct-skill:v2',
      ],
    );

    // Without agentId, sDisabled is NOT suppressed and appears from ACCOUNT.
    const effAcctOnly = await alice.req('GET', '/skills/effective');
    assert.equal(effAcctOnly.status, 200);
    assert.deepEqual(
      ((effAcctOnly.json as any).skills as any[]).map((s) => s.slug),
      ['acct-skill', 'disabled-override'],
    );

    // Re-enable sDisabled at PROJECT scope -> overrides AGENT disable!
    const reenableProj = await alice.req('POST', `/skills/${sDisabled.id}/attachments`, {
      targetKind: 'PROJECT',
      targetId: b62(alice.projectId),
      enabled: true,
    });
    assert.equal(reenableProj.status, 201);

    // Pin sAcct to v1 at WORKSPACE scope -> overrides ACCOUNT v2 and promotes sAcct to WORKSPACE rank!
    const pinWs = await alice.req('POST', `/skills/${sAcct.id}/attachments`, {
      targetKind: 'WORKSPACE',
      targetId: b62(alice.workspaceId),
      enabled: true,
      pinnedVersionId: sAcctV1Id,
    });
    assert.equal(pinWs.status, 201);
    const pinAttachmentId = (pinWs.json as any).id as string;

    const eff2 = await alice.req(
      'GET',
      `/skills/effective?workspaceId=${b62(alice.workspaceId)}&projectId=${b62(alice.projectId)}&agentId=${b62(alice.agentId)}`,
    );
    assert.equal(eff2.status, 200);
    assert.deepEqual(
      ((eff2.json as any).skills as any[]).map((s) => `${s.source}:${s.slug}:v${s.versionNum}`),
      [
        'WORKSPACE:acct-skill:v1',
        'WORKSPACE:ws-skill:v1',
        'PROJECT:disabled-override:v1',
        'PROJECT:proj-skill:v1',
        'AGENT:agent-skill:v1',
      ],
    );

    // Unpin via PATCH -> immediately resolves latest v2 again.
    const unpin = await alice.req('PATCH', `/skills/attachments/${pinAttachmentId}`, { pinnedVersionId: null });
    assert.equal(unpin.status, 200);
    assert.equal((unpin.json as any).pinnedVersionId, null);

    const eff3 = await skillsService.resolveEffectiveSkills({
      ownerId: alice.userId,
      workspaceId: alice.workspaceId,
      projectId: alice.projectId,
      agentId: alice.agentId,
    });
    const resolvedAcct = eff3.find((s) => s.slug === 'acct-skill');
    assert.ok(resolvedAcct);
    assert.equal(resolvedAcct.versionNum, 2);
    assert.equal(resolvedAcct.versionId, toUuid(sAcctV2.id));

    // Delete workspace attachment -> acct-skill falls back to ACCOUNT rank.
    assert.equal((await alice.req('DELETE', `/skills/attachments/${pinAttachmentId}`)).status, 200);

    for (const s of [sAcct, sAgent, sProj, sWs, sDisabled]) {
      assert.equal((await alice.req('DELETE', `/skills/${s.id}?permanent=true`)).status, 200);
    }
  });

  await t.test('cross-tenant isolation at HTTP API and Postgres composite FK level', async () => {
    const aSkillRes = await alice.req('POST', '/skills', {
      slug: 'private-skill',
      files: [{ relPath: 'SKILL.md', content: '---\nname: Private\ndescription: Secret\n---\nAlice only' }],
    });
    assert.equal(aSkillRes.status, 201);
    const aSkill = aSkillRes.json as any;
    const aAttachRes = await alice.req('POST', `/skills/${aSkill.id}/attachments`, { targetKind: 'ACCOUNT' });
    assert.equal(aAttachRes.status, 201);
    const aAttach = aAttachRes.json as any;

    // Bob cannot read, modify, delete, publish, rollback, download, or manage attachments on Alice's skill.
    assert.equal((await bob.req('GET', `/skills/${aSkill.id}`)).status, 404);
    assert.equal((await bob.req('PATCH', `/skills/${aSkill.id}`, { name: 'Hijacked' })).status, 404);
    assert.equal((await bob.req('DELETE', `/skills/${aSkill.id}`)).status, 404);
    assert.equal((await bob.req('GET', `/skills/${aSkill.id}/versions`)).status, 404);
    assert.equal((await bob.req('POST', `/skills/${aSkill.id}/versions`, { files: [{ relPath: 'SKILL.md', content: '# x' }] })).status, 404);
    assert.equal((await bob.req('GET', `/skills/${aSkill.id}/versions/${aSkill.currentVersion.id}`)).status, 404);
    assert.equal((await bob.req('GET', `/skills/${aSkill.id}/versions/${aSkill.currentVersion.id}/file?path=SKILL.md`)).status, 404);
    assert.equal((await bob.req('POST', `/skills/${aSkill.id}/rollback`, { versionNum: 1 })).status, 404);
    assert.equal((await bob.req('GET', `/skills/${aSkill.id}/attachments`)).status, 404);
    assert.equal((await bob.req('POST', `/skills/${aSkill.id}/attachments`, { targetKind: 'ACCOUNT' })).status, 404);
    assert.equal((await bob.req('PATCH', `/skills/attachments/${aAttach.id}`, { enabled: false })).status, 404);
    assert.equal((await bob.req('DELETE', `/skills/attachments/${aAttach.id}`)).status, 404);

    // Bob cannot attach his own skill to Alice's workspace, project, agent, or account.
    const bSkillRes = await bob.req('POST', '/skills', {
      slug: 'bob-skill',
      files: [{ relPath: 'SKILL.md', content: '---\nname: Bob\ndescription: Bob skill\n---\nHi' }],
    });
    assert.equal(bSkillRes.status, 201);
    const bSkill = bSkillRes.json as any;

    assert.equal((await bob.req('POST', `/skills/${bSkill.id}/attachments`, { targetKind: 'WORKSPACE', targetId: b62(alice.workspaceId) })).status, 404);
    assert.equal((await bob.req('POST', `/skills/${bSkill.id}/attachments`, { targetKind: 'PROJECT', targetId: b62(alice.projectId) })).status, 404);
    assert.equal((await bob.req('POST', `/skills/${bSkill.id}/attachments`, { targetKind: 'AGENT', targetId: b62(alice.agentId) })).status, 404);
    assert.equal((await bob.req('POST', `/skills/${bSkill.id}/attachments`, { targetKind: 'ACCOUNT', targetId: b62(alice.userId) })).status, 404);
    assert.equal((await bob.req('POST', `/skills/${bSkill.id}/attachments`, { targetKind: 'ACCOUNT', pinnedVersionId: aSkill.currentVersion.id })).status, 404);

    // Bob's effective skills query with Alice's IDs returns zero of Alice's skills.
    const bobEff = await bob.req(
      'GET',
      `/skills/effective?workspaceId=${b62(alice.workspaceId)}&projectId=${b62(alice.projectId)}&agentId=${b62(alice.agentId)}`,
    );
    assert.equal(bobEff.status, 200);
    assert.deepEqual((bobEff.json as any).skills, []);

    // Composite (id, owner_id) foreign key rejects cross-tenant rows even in raw SQL.
    await assert.rejects(
      () =>
        sql.query(
          `INSERT INTO skill_attachment (id, owner_id, skill_id, target_kind, target_id, enabled)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'ACCOUNT', $2::uuid, true)`,
          [randomUUID(), bob.userId, toUuid(aSkill.id)],
        ),
      (err: any) => err?.code === '23503',
      'expected composite FK violation on cross-tenant skill_attachment insert',
    );

    assert.equal((await alice.req('DELETE', `/skills/${aSkill.id}?permanent=true`)).status, 200);
    assert.equal((await bob.req('DELETE', `/skills/${bSkill.id}?permanent=true`)).status, 200);
  });

  await t.test('FileBlob retention sweep protects SkillVersionFile blobs until permanent deletion', async () => {
    const uniqueV1Body = `---\nname: Retention Guard\ndescription: Unique blob ${randomBytes(12).toString('hex')}\n---\nKeep me safe!\n`;
    const uniqueV2Body = `---\nname: Retention Guard\ndescription: Unique v2 ${randomBytes(12).toString('hex')}\n---\nVersion 2!\n`;
    const shaV1 = sha256Of(uniqueV1Body);
    const shaV2 = sha256Of(uniqueV2Body);

    const created = await alice.req('POST', '/skills', {
      slug: 'retention-guard',
      files: [{ relPath: 'SKILL.md', content: uniqueV1Body }],
    });
    assert.equal(created.status, 201);
    const skillId = (created.json as any).id as string;

    // Publish v2 with different bytes; v1 remains in immutable history holding shaV1.
    const v2Res = await alice.req('POST', `/skills/${skillId}/versions`, {
      files: [{ relPath: 'SKILL.md', content: uniqueV2Body }],
    });
    assert.equal(v2Res.status, 201);

    // Direct deletion of a referenced FileBlob row is refused by ON DELETE RESTRICT.
    await assert.rejects(
      () => sql.query('DELETE FROM file_blob WHERE sha256 = $1', [shaV1]),
      (err: any) => err?.code === '23503',
      'expected ON DELETE RESTRICT FK violation deleting a skill-referenced file_blob',
    );

    // Even if an Attachment referencing the same shaV1 expires, SkillVersionFile still holds it.
    const past = new Date(Date.now() - 40 * DAY);
    await db.attachment.create({
      data: {
        id: randomUUID(),
        ownerId: alice.userId,
        mimeType: 'text/markdown',
        sizeBytes: Buffer.byteLength(uniqueV1Body, 'utf8'),
        fileName: 'duplicate.md',
        sha256: shaV1,
        retention: 'file_upload',
        createdAt: past,
        expiresAt: new Date(past.getTime() + 14 * DAY),
      },
    });

    const farFuture = new Date(Date.now() + 60 * DAY);
    await sweep.sweep(farFuture);
    await sweep.sweep(new Date(farFuture.getTime() + GRACE + DAY));

    const blobV1Held = await db.fileBlob.findUniqueOrThrow({ where: { sha256: shaV1 } });
    const blobV2Held = await db.fileBlob.findUniqueOrThrow({ where: { sha256: shaV2 } });
    assert.equal(blobV1Held.releasedAt, null, 'v1 blob must stay unreleased while skill_version_file exists');
    assert.equal(blobV1Held.bytesDeletedAt, null, 'v1 blob bytes must not be deleted');
    assert.equal(existsSync(blobDiskPath(dir, shaV1)), true, 'v1 blob file must still exist on disk');
    assert.equal(blobV2Held.releasedAt, null, 'v2 blob must stay unreleased while skill_version_file exists');
    assert.equal(blobV2Held.bytesDeletedAt, null, 'v2 blob bytes must not be deleted');
    assert.equal(existsSync(blobDiskPath(dir, shaV2)), true, 'v2 blob file must still exist on disk');

    // Permanently delete the skill -> cascades skill_version & skill_version_file -> sweep releases and collects bytes after grace.
    assert.equal((await alice.req('DELETE', `/skills/${skillId}?permanent=true`)).status, 200);

    const releaseAt = new Date(farFuture.getTime() + 2 * GRACE);
    await sweep.sweep(releaseAt);
    const blobV1Released = await db.fileBlob.findUniqueOrThrow({ where: { sha256: shaV1 } });
    const blobV2Released = await db.fileBlob.findUniqueOrThrow({ where: { sha256: shaV2 } });
    assert.ok(blobV1Released.releasedAt, 'v1 blob should be marked released once skill is permanently deleted');
    assert.ok(blobV2Released.releasedAt, 'v2 blob should be marked released once skill is permanently deleted');
    assert.equal(blobV1Released.bytesDeletedAt, null, 'bytes must survive until grace period elapses');

    // Advance past grace period -> bytes are deleted cleanly.
    await sweep.sweep(new Date(releaseAt.getTime() + GRACE + 1000));
    const blobV1Deleted = await db.fileBlob.findUniqueOrThrow({ where: { sha256: shaV1 } });
    const blobV2Deleted = await db.fileBlob.findUniqueOrThrow({ where: { sha256: shaV2 } });
    assert.ok(blobV1Deleted.bytesDeletedAt, 'v1 blob bytes should be deleted after grace period');
    assert.ok(blobV2Deleted.bytesDeletedAt, 'v2 blob bytes should be deleted after grace period');
    assert.equal(existsSync(blobDiskPath(dir, shaV1)), false, 'v1 blob file should be unlinked from disk');
    assert.equal(existsSync(blobDiskPath(dir, shaV2)), false, 'v2 blob file should be unlinked from disk');
  });
});
