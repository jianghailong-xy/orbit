export const OWNER_DECISION_SQL_SESSION_ID_LIMIT = 256;

export interface OwnerDecisionSessionScope {
  sqlIds: readonly string[] | undefined;
  wanted: ReadonlySet<string> | undefined;
}

/**
 * Binding every id of a long list in every decision query costs more than reading the owner's few waiting rows and
 * filtering them here. That holds only while those rows are small: the evidence cards of tasks in no project carry
 * their evidence, so that reader filters ids first and loads the rest for the tasks left (`tasksWithCardIn`).
 */
export function ownerDecisionSessionScope(sessionIds: readonly string[] | undefined): OwnerDecisionSessionScope {
  return {
    sqlIds: sessionIds && sessionIds.length <= OWNER_DECISION_SQL_SESSION_ID_LIMIT ? sessionIds : undefined,
    wanted: sessionIds ? new Set(sessionIds) : undefined,
  };
}

export function ownerDecisionSessionIncluded(scope: OwnerDecisionSessionScope, sessionId: string): boolean {
  return !scope.wanted || scope.wanted.has(sessionId);
}
