import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { settingValueInForce } from '@orbit/shared';
import { mergePreferences, recordDefaultPermissionModeChange, withChangedBy } from '../users/preferences-merge';
import { SETTINGS_STALE } from './owner-request';
import { sameSettingValue, type SettingsChangeEntry } from './settings-change';

/**
 * What the owner's Save changes on a SETTINGS_CHANGE card writes (docs/settings-from-conversation-design.md §5.2, §5.3),
 * in the transaction that settles the card DONE (`OwnerRequestsService.applySettings`). The account's preferences are
 * re-read under the user row's lock; when any key's value in force is no longer the card's `from` it throws 409
 * SETTINGS_STALE, which rolls the settle back whole. Otherwise each `to` is merged as the owner's PATCH merges it and
 * each key written is marked `changedBy[key] = { sessionId, requestId, at, from }`. A card the guide filed from an Ask
 * (help/help-ask-actions.ts) names that Ask instead: `{ helpAskId, requestId, at, from }`.
 */
export async function applySettingsChanges(
  tx: Prisma.TransactionClient,
  card: {
    ownerId: string; account?: boolean; teamId?: string; actorId?: string; personId?: string; requestId: string; askedBySessionId: string | null; askedByHelpAskId?: string;
    changes: readonly SettingsChangeEntry[];
  },
  now: Date,
  client: string | null,
): Promise<void> {
  if (card.teamId) {
    if (!card.actorId) throw new ForbiddenException('A team settings decision needs a member');
    await tx.$queryRaw`SELECT id FROM account WHERE id = ${card.teamId}::uuid FOR NO KEY UPDATE`;
    const member = await tx.accountMember.findFirst({
      where: { accountId: card.teamId, userId: card.actorId, removedAt: null },
      select: { role: true },
    });
    if (!member || (card.account
      ? !['ADMIN', 'OWNER'].includes(member.role)
      : card.actorId !== card.personId || card.ownerId !== card.actorId || member.role === 'VIEWER')) {
      throw new ForbiddenException('Only the person may confirm their settings, and only an admin may confirm account settings');
    }
  }
  const visibility = card.changes.find((change) => change.key === 'newWorkVisibility');
  if (visibility) {
    if (!card.teamId || card.changes.length !== 1 || (visibility.to !== 'PRIVATE' && visibility.to !== 'TEAM')) {
      throw new ForbiddenException('Only the member can change their visibility default');
    }
    const updated = await tx.accountMember.updateMany({
      where: { accountId: card.teamId, userId: card.ownerId, removedAt: null, newWorkVisibility: visibility.from as 'PRIVATE' | 'TEAM' },
      data: { newWorkVisibility: visibility.to },
    });
    if (!updated.count) throw new ConflictException('Visibility of new work changed since it was proposed');
    await tx.activity.create({ data: { actorId: card.ownerId, type: 'team.visibility_default_changed', payload: { accountId: card.teamId, visibility: visibility.to }, credentialKind: 'LOGIN' } });
    return;
  }
  const [row] = await tx.$queryRaw<Array<{ preferences: Prisma.JsonValue }>>`
    SELECT "preferences" FROM ${Prisma.raw(card.account ? 'account' : '"user"')} WHERE "id" = ${card.ownerId}::uuid FOR NO KEY UPDATE`;
  const current = (row?.preferences ?? {}) as Record<string, unknown>;
  const stale = card.changes.filter((change) => change.key === 'newWorkVisibility' || !sameSettingValue(change.key, settingValueInForce(change.key, current), change.from));
  if (stale.length > 0) {
    throw new ConflictException({
      code: SETTINGS_STALE,
      message: 'This setting changed since it was proposed; nothing was written.',
      settings: stale.map((change) => change.key),
    });
  }
  const { merged, written } = mergePreferences(current, Object.fromEntries(card.changes.map((change) => [change.key, change.to])));
  const from = new Map<string, unknown>(card.changes.map((change) => [change.key, change.from]));
  const preferences = withChangedBy(merged, written, (key) => ({
    ...(card.askedBySessionId !== null ? { sessionId: card.askedBySessionId } : { helpAskId: card.askedByHelpAskId }),
    requestId: card.requestId,
    at: now.toISOString(),
    from: from.get(key),
  }));
  if (card.account) {
    await tx.account.update({ where: { id: card.ownerId }, data: { preferences: preferences as Prisma.InputJsonValue } });
  } else {
    await tx.user.update({ where: { id: card.ownerId }, data: { preferences: preferences as Prisma.InputJsonValue } });
    await recordDefaultPermissionModeChange(tx, card.ownerId, current, preferences, { senderClient: client ?? undefined });
  }
}
