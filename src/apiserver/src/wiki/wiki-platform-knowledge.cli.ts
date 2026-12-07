/**
 * Platform knowledge in a space that is not Orbit's, from a shell (contracts/wiki.contract.json
 * `space.settings.maintenance.keys.platformKnowledge`), against DATABASE_URL. In Compose that is the apiserver's container:
 *
 *   docker compose exec apiserver node src/apiserver/dist/wiki/wiki-platform-knowledge.cli.js list [--space <id>]
 *       read-only: the active entries of each space that read as rules of the Orbit platform (its tools, hooks, landing,
 *       evidence), with why each matched, as JSON and then a Markdown table. It retires and changes nothing.
 *   docker compose exec apiserver node src/apiserver/dist/wiki/wiki-platform-knowledge.cli.js mark --space <id> [--apply --reason <why>]
 *   docker compose exec apiserver node src/apiserver/dist/wiki/wiki-platform-knowledge.cli.js mark --all-except <id> [--apply --reason <why>]
 *       a dry run unless --apply: prints the setting before and after. --apply writes the one setting
 *       `settings.maintenance.platformKnowledge = 'off_topic'` and no entry. `--all-except` marks every space but one, for the rollout.
 *
 * WHY A SETTING. Which space is not Orbit's is the owner's to say: no repository URL is named in the code. Unset keeps platform
 * rules, so deploying this changes no space; a space made since is marked at creation. A mark only makes the next runs'
 * extraction drop such items; entries already in a space stay as they are, and `list` is how the owner sees them.
 *
 * It exits 0 when it did what it was asked, 1 when it was refused or failed, and 2 when it was asked wrongly.
 */
import { parseArgs } from 'node:util';
import { toUuid, wikiMaintenanceSettings, wikiPlatformRuleReads } from '@orbit/shared';
import { databaseUrl, prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { setWikiPlatformKnowledge } from './wiki-maintenance-settings';

const USAGE = `usage: wiki-platform-knowledge.cli.js list [--space <id>]
       wiki-platform-knowledge.cli.js mark (--space <id> | --all-except <id>) [--apply --reason <why>]
`;

export interface PlatformEntryRow {
  spaceId: string;
  entryId: string;
  title: string;
  kind: string;
  why: { anchor: string; words: string[] };
}

/** The active entries of one space (or each space) that read as Orbit-platform rules. Reads only. */
export async function listPlatformEntries(prisma: PrismaService, spaceId?: string): Promise<PlatformEntryRow[]> {
  const entries = await prisma.wikiEntry.findMany({
    where: { status: 'active', ...(spaceId ? { spaceId } : {}), space: { deletedAt: null } },
    orderBy: [{ spaceId: 'asc' }, { title: 'asc' }],
    select: { id: true, spaceId: true, title: true, summary: true, kind: true, fields: true },
  });
  const rows: PlatformEntryRow[] = [];
  for (const entry of entries) {
    const why = wikiPlatformRuleReads(`${entry.title}\n${entry.summary}\n${JSON.stringify(entry.fields)}`);
    if (why) rows.push({ spaceId: entry.spaceId, entryId: entry.id, title: entry.title, kind: entry.kind, why });
  }
  return rows;
}

/** The list as a Markdown table for the owner. */
export function platformEntriesTable(rows: readonly PlatformEntryRow[]): string {
  const cell = (text: string) => text.replace(/\|/gu, '\\|').replace(/\s+/gu, ' ');
  return ['| space | entry | title | kind | why matched |', '| --- | --- | --- | --- | --- |']
    .concat(rows.map((row) => `| ${row.spaceId} | ${row.entryId} | ${cell(row.title)} | ${row.kind} | ${cell(`${row.why.anchor}; ${row.why.words.join(', ')}`)} |`))
    .join('\n');
}

export interface PlatformMarkChange {
  spaceId: string;
  before: string;
  after: string;
  applied: boolean;
}

/** Mark spaces off_topic: a dry run reads the setting and writes nothing; `apply` writes that one setting. */
export async function markPlatformKnowledge(
  prisma: PrismaService,
  target: { space: string } | { allExcept: string },
  apply: boolean,
): Promise<PlatformMarkChange[]> {
  const ids = 'space' in target
    ? [target.space]
    : (await prisma.wikiSpace.findMany({ where: { deletedAt: null, id: { not: target.allExcept } }, select: { id: true }, orderBy: { id: 'asc' } })).map((row) => row.id);
  const changes: PlatformMarkChange[] = [];
  for (const spaceId of ids) {
    if (apply) {
      const { before, after } = await setWikiPlatformKnowledge(prisma, spaceId, 'off_topic');
      changes.push({ spaceId, before, after, applied: before !== after });
      continue;
    }
    const space = await prisma.wikiSpace.findFirst({ where: { id: spaceId, deletedAt: null }, select: { settings: true } });
    if (!space) throw new Error('no such wiki space');
    const settings = space.settings as { maintenance?: unknown } | null;
    changes.push({ spaceId, before: wikiMaintenanceSettings(settings?.maintenance).platformKnowledge ?? 'keep', after: 'off_topic', applied: false });
  }
  return changes;
}

const say = (value: unknown) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);

async function main(): Promise<void> {
  let command: string | undefined;
  let values: { space?: string; 'all-except'?: string; reason?: string; apply?: boolean };
  try {
    const parsed = parseArgs({
      allowPositionals: true,
      options: { space: { type: 'string' }, 'all-except': { type: 'string' }, reason: { type: 'string' }, apply: { type: 'boolean' } },
    });
    command = parsed.positionals[0];
    values = parsed.values;
    if ((command !== 'list' && command !== 'mark') || parsed.positionals.length !== 1) throw new Error('asked wrongly');
    if (command === 'list' && (values['all-except'] || values.apply)) throw new Error('asked wrongly');
    if (command === 'mark' && (values.space ? 1 : 0) + (values['all-except'] ? 1 : 0) !== 1) throw new Error('asked wrongly');
    if (command === 'mark' && values.apply && (values.reason ?? '').trim() === '') throw new Error('--apply needs --reason');
    if (values.space) toUuid(values.space);
    if (values['all-except']) toUuid(values['all-except']);
  } catch {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }
  const prisma = prismaClientFor(databaseUrl()) as unknown as PrismaService;
  try {
    if (command === 'list') {
      const rows = await listPlatformEntries(prisma, values.space ? toUuid(values.space) : undefined);
      say({ entries: rows });
      process.stdout.write(`\n${platformEntriesTable(rows)}\n`);
      return;
    }
    const target = values.space ? { space: toUuid(values.space) } : { allExcept: toUuid(values['all-except']!) };
    const changes = await markPlatformKnowledge(prisma, target, values.apply === true);
    say({ apply: values.apply === true, reason: values.reason ?? null, changes });
  } finally {
    await (prisma as unknown as { $disconnect(): Promise<void> }).$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    process.stderr.write(`wiki-platform-knowledge: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
