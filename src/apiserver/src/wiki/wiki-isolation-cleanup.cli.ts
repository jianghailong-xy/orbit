/** Owner-run cleanup against DATABASE_URL. Exit 0 for success, 1 for refusal/failure, 2 for usage. */
import { parseArgs } from 'node:util';
import { toUuid } from '@orbit/shared';
import { databaseUrl, prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { applyWikiIsolation, reportWikiIsolation } from './wiki-isolation-cleanup';

const USAGE = `usage: wiki-isolation-cleanup.cli.js [report] [--space <id>]
       wiki-isolation-cleanup.cli.js apply --space <id> --reason <why>
`;

async function main(): Promise<void> {
  let command: string;
  let spaceId: string | undefined;
  let reason: string | undefined;
  try {
    const parsed = parseArgs({
      allowPositionals: true,
      options: { space: { type: 'string' }, reason: { type: 'string' } },
    });
    command = parsed.positionals[0] ?? 'report';
    spaceId = parsed.values.space === undefined ? undefined : toUuid(parsed.values.space);
    reason = parsed.values.reason?.trim();
    if (parsed.positionals.length > 1 || (command !== 'report' && command !== 'apply')
      || (command === 'apply' && (!spaceId || !reason)) || (command === 'report' && reason !== undefined)) {
      throw new Error('Invalid arguments.');
    }
  } catch {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }

  const db = prismaClientFor(databaseUrl()) as PrismaService;
  try {
    const result = command === 'apply'
      ? await applyWikiIsolation(db, spaceId!, reason!)
      : { spaces: await reportWikiIsolation(db, spaceId) };
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if ('applied' in result && !result.applied) process.exitCode = 1;
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${JSON.stringify({ error: error instanceof Error ? error.message : String(error) })}\n`);
  process.exitCode = 1;
});
