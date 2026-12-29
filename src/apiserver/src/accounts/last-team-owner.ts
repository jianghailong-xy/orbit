import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/** The refusal of what would leave a team without an owner (docs/team-design.md §4). */
export const TEAM_LAST_OWNER = 'TEAM_LAST_OWNER';

/** 409 for a person whose own account cannot go yet: they are the only owner of a team. */
export async function refuseLastTeamOwner(db: Pick<Prisma.TransactionClient, 'account'>, userId: string): Promise<void> {
  const teams = await db.account.findMany({
    where: {
      kind: 'TEAM',
      members: {
        some: { userId, role: 'OWNER', removedAt: null },
        none: { userId: { not: userId }, role: 'OWNER', removedAt: null },
      },
    },
    select: { name: true },
    orderBy: { name: 'asc' },
  });
  if (teams.length === 0) return;
  const names = teams.map((team) => team.name).join(', ');
  throw new ConflictException({
    code: TEAM_LAST_OWNER,
    message: `This account is the only owner of ${names}. Make another member an owner first, or delete the team: a team keeps at least one owner`,
  });
}
