export const OWNER_DECISION_SQL_SESSION_ID_LIMIT = 256;

export interface OwnerDecisionSessionScope {
  sqlIds: readonly string[] | undefined;
  wanted: ReadonlySet<string> | undefined;
}

/** Long lists are cheaper to filter here than to bind once per id in every decision query. */
export function ownerDecisionSessionScope(sessionIds: readonly string[] | undefined): OwnerDecisionSessionScope {
  return {
    sqlIds: sessionIds && sessionIds.length <= OWNER_DECISION_SQL_SESSION_ID_LIMIT ? sessionIds : undefined,
    wanted: sessionIds ? new Set(sessionIds) : undefined,
  };
}

export function ownerDecisionSessionIncluded(scope: OwnerDecisionSessionScope, sessionId: string): boolean {
  return !scope.wanted || scope.wanted.has(sessionId);
}
