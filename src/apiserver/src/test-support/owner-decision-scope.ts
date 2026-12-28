import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import type { Prisma } from '@prisma/client';

import {
  OWNER_DECISION_SQL_SESSION_ID_LIMIT,
} from '../projects/owner-decision-scope';
import {
  ownerDecisionsBySession,
  readOwnerDecisionSignals,
  type OwnerDecisionKind,
  type OwnerDecisionSignal,
} from '../projects/owner-decision-signal';

export async function assertOwnerDecisionLongListMatchesShort(
  tx: Prisma.TransactionClient,
  ownerId: string,
  sessionIds: readonly string[],
  expectedKinds: readonly OwnerDecisionKind[],
): Promise<void> {
  const short = await readOwnerDecisionSignals(tx, ownerId, { sessionIds });
  for (const kind of expectedKinds) assert.ok(short.some((signal) => signal.kind === kind), `${kind} is in the short read`);
  const long = await readOwnerDecisionSignals(tx, ownerId, {
    sessionIds: [
      ...Array.from({ length: OWNER_DECISION_SQL_SESSION_ID_LIMIT }, () => randomUUID()),
      ...sessionIds,
    ],
  });
  const folded = (signals: OwnerDecisionSignal[]) => new Map(
    [...ownerDecisionsBySession(signals)].sort(([left], [right]) => left.localeCompare(right)),
  );
  assert.deepEqual(folded(long), folded(short), `${expectedKinds.join(', ')} survive the long-list path`);
}
