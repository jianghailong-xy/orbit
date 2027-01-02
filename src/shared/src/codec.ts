// Compact, URL-safe rendering of a 128-bit UUID as base62 (≤ 22 chars), used
// for short session/agent links. Bijective: `uuidToBase62` strips leading
// zeros, `base62ToUuid` re-pads to a full 32-hex UUID, so round-trips are exact
// regardless of how many high-order zero bits the id happens to have.
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = 62n;
const MAX = 1n << 128n; // exclusive upper bound for a 128-bit value

const UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Encode a canonical UUID string to base62 (case-sensitive, ≤ 22 chars). */
export function uuidToBase62(uuid: string): string {
  if (!UUID_RE.test(uuid)) throw new Error(`invalid uuid: ${uuid}`);
  let n = BigInt('0x' + uuid.replace(/-/g, ''));
  if (n === 0n) return '0';
  let out = '';
  while (n > 0n) {
    out = ALPHABET[Number(n % BASE)] + out;
    n /= BASE;
  }
  return out;
}

/** Decode a base62 string back to a canonical lowercase UUID. Throws on input
 *  that isn't valid base62 or that overflows 128 bits. */
export function base62ToUuid(s: string): string {
  if (!s) throw new Error('empty base62 id');
  let n = 0n;
  for (const ch of s) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) throw new Error(`invalid base62 char: ${ch}`);
    n = n * BASE + BigInt(v);
  }
  if (n >= MAX) throw new Error('base62 id out of 128-bit range');
  const hex = n.toString(16).padStart(32, '0');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

/** Accept either a canonical UUID or a base62 public id and return the UUID.
 *  Lets routes/links carry the short form while older raw-UUID links and
 *  internal callers keep working. Throws on input that is neither. */
export function toUuid(idOrPublicId: string): string {
  return UUID_RE.test(idOrPublicId) ? idOrPublicId.toLowerCase() : base62ToUuid(idOrPublicId);
}

// ── Which fields the codec is allowed to touch ────────────────────────────────────────────────
//
// ONE classification, read by both directions. The reason it has to be one list rather than a
// rule applied twice: a field encoded on the way out but not decoded on the way back in is not a
// type error anywhere — the base62 string reaches a `where` clause or a `::uuid` cast and either
// 500s or, worse, compares unequal forever. The lease fences below are exactly that shape, and a
// fence that never matches is how a merge wedges the whole runner.
//
// Every `@db.Uuid` column in the schema belongs to exactly one of these sets;
// `public-id-coverage.spec.ts` fails the build when a new column belongs to neither.

/** Fields naming a row a caller may legitimately be handed and hand back — an entity's own `id`
 *  and every foreign key to one. Accepted in either spelling on the way in (`PublicIdPipe` /
 *  `IsPublicId`); to be rendered base62 on the way out. */
export const PUBLIC_ID_FIELDS: ReadonlySet<string> = new Set([
  // `landing_hold.id` (2522) on a session's `queuedMerge` and `mergeHold` and in the `session_merge` answer: what a watch
  // for "main is free" names (docs/design/parallel-landing-queue.md §3.12.6). An address, never a fence.
  'holdId',
  // `task_route_decision.trial_row_id` (2196): the model tier table row a tier trial or an exploration run tried
  // (docs/model-tier-adaptive-design.md §6.6). An address of that row, never a fence.
  'trialRowId',
  // `model_tier.adjustment_event_id`, `model_tier_event.row_id` (`tierRowId`) and `undone_by_id` (2198): the newest
  // applied change of a model tier table row, the row a history entry is about, and the administrator who undid it
  // (docs/model-tier-adaptive-design.md §7.2). Addresses, never fences.
  'adjustmentEventId',
  'tierRowId',
  'undoneById',
  // `account_health.last_session_id`, `account_health.trial_session_id` (1494): the session whose failure last wrote an
  // account's health, and the one run testing it now (docs/routing-account-health-design.md §6.2). Addresses the
  // owner surface links to, never fences.
  'lastSessionId',
  'trialSessionId',
  'consumedByPromotionId',
  'promotionRequestId',
  // `condition_sample.condition_id`, `condition_event.condition_id` (1030): the condition a sample or an event belongs
  // to, which the owner opens with GET /conditions/:id. An address, not a fence: the runner's sample names it only to
  // say which condition it read.
  'conditionId',
  // `task.start_when_condition_id` (1060): the condition that starts a task, a peer of runAt. An address, not a fence.
  'startWhenConditionId',
  // `project_integration_job.codebase_id` — the project code binding a job ran against (0281).
  'codebaseId',
  // `project_criterion_confirmation.check_task_id` — the task an Agent check of a criterion ran as (0545).
  'checkTaskId',
  // `owner_request_secret.saved_secret_id` (1400): the saved secret "Use saved" made a grant from, the id the owner's
  // card already sends in a submit body. An address, not a fence.
  'savedSecretId',
  // Orbit Cloud sandboxes (2020): the sandbox a command row belongs to, the session that made a sandbox and the one it
  // runs for, and the runner whose call made it. Addresses a caller follows and hands back, none a fence.
  'sandboxId',
  'createdBySessionId',
  'runsForSessionId',
  'createdByRunnerId',
  'runActorId',
  // `managed_sandbox.kept_mount_session_id` (2492): the session whose files a preview needs. An address, as `runsForSessionId`.
  'keptMountSessionId',
  // `managed_sandbox_route_auth_code.route_id` (2379): the preview route a sign-in code is for. An address, as `sandboxId`.
  'routeId',
  'id',
  'ownerId',
  'userId',
  // `attachment.uploaded_by_guest_id` — the session guest who uploaded an image (0880): a user's id, as `userId`.
  'uploadedByGuestId',
  'sessionId',
  'parentSessionId',
  'rootSessionId',
  'creatorSessionId',
  // Scheduled tasks (migration 0790): the schedule a run, finding, revision or request belongs to; the run a session
  // serves; the runs a finding was first and last seen in; the workspace an envelope allows; the session a schedule
  // was created from. All addresses a reader follows and may hand back, none a fence.
  'scheduleId',
  'scheduleRunId',
  'firstRunId',
  'lastSeenRunId',
  'envelopeWorkspaceId',
  'createdFromSessionId',
  // The schedule a change conversation changes (migration 1447).
  'changeScheduleId',
  // A scheduled task's Waiting on you item (migration 0840): the change request its Allow or Decline answers.
  'scheduleChangeRequestId',
  'authorSessionId',
  // A main checkout request's initiating session (migration 0534): where its result line is written.
  'initiatedFromSessionId',
  // An exception item, the work it is about and the rows other tasks of the integration-line contract
  // attach to it (migration 0273). Every one of them addresses a row a caller may be handed and hand
  // back: the item in `GET /projects/:id/open-items`, and the job, promotion or pause behind it.
  'itemId',
  'askedBySessionId',
  // The Ask a card of the guide's was filed from (migration 2330): the id `GET /help/ask/:id` is read by.
  'askedByHelpAskId',
  'resolvedBySessionId',
  'supersededByItemId',
  'integrationJobId',
  'currentJobId',
  'promotionId',
  'fuseEpisodeId',
  // A landing run again on purpose (`integration_retry`, migration 0344): the failed generation the
  // new one reruns, the conversation that asked, and the open items the rerun is now handling — each
  // an address a reader follows to the job, the session or the item.
  'retryOfJobId',
  'retryRequestedBySessionId',
  'retryRequestedByUserId',
  'handlingItemIds',
  // A landing that ran without its merge check (migration 0393): the account owner whose yes it is,
  // and the confirmation card it was approved on — an address the owner's own sessions page follows
  // back to the card, absent when they queued the skip themselves.
  'skipApprovedByUserId',
  'skipApprovalId',
  // How the coordinator handled an item (migration 0368): the job its rerun queued, the conversation
  // that asked, and the job whose terminal state ended the item. Addresses a reader follows to the
  // job or the session — history with no foreign key, never a fence.
  'handlingJobId',
  'handlingSessionId',
  'handlingUserId',
  // The task's own work session a landing failure was handed to first (migration 1501, §12.4 W5): an
  // address a reader follows to that session. History with no foreign key, never a fence.
  'workSessionId',
  'resolvedByJobId',
  // Who caused a landing-timeline fact (migration 0438): the coordinator conversation or the owner
  // a line is signed with — the same two addresses a rerun and a handling row carry. A reader
  // follows them to the conversation or the person; nothing fences on them.
  'actorSessionId',
  'actorUserId',
  // The landing-timeline facts' own addresses (migration 0438's structured `data`): the attempt a
  // moved main queued next, and the person whose yes a skipped check carries. Both are rows a
  // reader follows, never fences.
  'nextJobId',
  'approvedByUserId',
  // What a promotion is made of (migration 0285). Every one of them is an address a reader of the
  // card follows: the tasks the merge would carry, the two jobs that checked and landed it, the
  // account owner who confirmed it, the card itself, and the receipts it wrote. None is a fence —
  // the promotion's own compare-and-set is on `state`, which is text, and its landing job is fenced
  // by `claimGeneration` and `claimLeaseOwner` like every other job's.
  'includedTaskIds',
  'checkJobId',
  'landJobId',
  // The landing subject an attempt belongs to (migration 0436): an address a reader follows from
  // the attempt to the session and its record. Not a fence — a job's own claim is fenced by
  // `claimGeneration` and `claimLeaseOwner`.
  'landingId',
  // Agent-First Landing Phase 1 (migration 2230): addresses across project_landing_candidate,
  // project_landing_plan, and project_landing_plan_step, all encoded as public ids on the wire.
  'candidateId',
  'landingCandidateId',
  'sourceTaskIds',
  'catchUpFromId',
  // The first candidate of a chain of catch-ups, which its hold on the branch belongs to (`landing_hold`, 2522).
  'rootCandidateId',
  // The candidate that resubmitted a DECLINED candidate's work (read-derived, never a column).
  'replacedByCandidateId',
  'policySessionId',
  'verifierSessionId',
  'reusedStepId',
  // The step that replaced an AMENDED one, and the person who cleared a flagged injection (2307):
  // addresses a reader follows, like reusedStepId and confirmedByUserId.
  'amendedByStepId',
  'injectionClearedByUserId',
  'evidenceFileIds',
  // The pull request a landing or a session's Merge waits on or landed through (migration 1527).
  'pullRequestId',
  'mergePullRequestId',
  // The session a task's delivery identity was read from (migration 0453, contract §10.4): an
  // address a reader follows from the task to the work session. A history reference with no foreign
  // key, so it may 404 — never a fence: nothing echoes it back to be compared.
  'deliveredSessionId',
  'confirmedByUserId',
  'openItemId',
  'escalatedItemId',
  'receiptIds',
  // The same pause, named by the rows that hang off it rather than by the card that points at it:
  // a held action's `episodeId`, and the `:episodeId` the resume door is addressed by (0280).
  'episodeId',
  'ownerSessionId',
  // The person whose EVIDENCE_JUDGMENT event supplied a task's completion judgment. It is returned
  // beside the event and names the user row exactly as ownerId/userId do.
  'signedById',
  'coordinatorSessionId',
  // The coordinator conversation that wrote a recorded landing-check change (migration 1390): an address.
  'writtenBySessionId',
  // The change an owner's revert put back (migration 1390): the id the history lists it under.
  'revertsChangeId',
  'workspaceId',
  // The attached WorkspaceMachine a session runs on (`session.workspace_machine_id`, migration 2276,
  // docs/workspace-machines-design.md §3.1). An address clients and routes pass and read back, never a fence.
  'workspaceMachineId',
  'recommendedMachineId',
  // The workspaces a personal access token is confined to (migration 0383): addresses its owner
  // picks when issuing it and reads back in the token list — never a fence.
  'workspaceIds',
  // The personal access token an activity row was written through (migration 0384): the same id
  // the token list hands out and its revoke takes back — an address, never a fence.
  'credentialId',
  'foremanWorkspaceId',
  'coordinatorWorkspaceId',
  // A managed runner's default workspace (migration 0399): the workspace a reader opens — an
  // address, never a fence.
  'defaultWorkspaceId',
  // Where the sessions other people start through a Feishu app open (migration 1140,
  // docs/feishu-bot-design.md §14.1): an address the owner picks, never a fence.
  'openWorkspaceId',
  'runnerId',
  'runnerIds',
  'machineId',
  'machineIds',
  'assignedRunnerId',
  'targetRunnerId',
  'targetWorkspaceMachineId',
  // A BROWSER_SIGN_IN owner request's Orbit Cloud runner (migration 1393): the card's Open browser
  // opens /runners/:id/browser with it, so it is an address the client hands back.
  'browserRunnerId',
  'taskId',
  // A concrete repair task's exception item (migration 0379), an address the task/open-item
  // readers hand back to the task or project routes.
  'fixesOpenItemId',
  'dependsOnTaskId',
  // The dependency graph's computed fields. They name tasks exactly as `taskId` does, but they are
  // not columns, so `public-id-coverage.spec.ts` — which walks the schema — never asked about
  // them. Left unencoded they came back as raw uuids beside nodes whose `id` had been encoded, so
  // the focus matched no node and every edge pointed at nothing: the view fell back to "the
  // dependency graph could not be rendered" for every task that has a dependency.
  'focusTaskId',
  'sourceTaskId',
  'targetTaskId',
  // The project graph's ends, which name a MARK rather than a task: one task, or the run of them
  // a fold stands for. Same rule for the same reason — a mark id that is a task's id is encoded
  // in `marks[].id`, so an edge naming it in the other spelling matches no mark and the whole
  // picture loses its arrows. A synthetic mark id (`run:3`) is not a uuid, so it passes through
  // both here and in `id` untouched, and the two spellings still agree.
  'sourceMarkId',
  'targetMarkId',
  'verifiesTaskId',
  // Completion-evidence responses name their current judgment consumer under a wire-only name
  // that cannot be confused with the opaque runner requestId fence.
  'judgmentRequestId',
  // §13.5's supersession link: the later attempt that took a cancelled one's place. An address a
  // reader hands straight to task_get, exactly like `parentTaskId` beside it.
  'supersededByTaskId',
  // N11 judgment-request history points at the request for the newer evidence revision. It is an
  // address returned beside the old request and can be handed straight back to the request read.
  'supersededById',
  // N24's supersession audit names who caused the transition and which task Session they acted
  // from. These are provenance addresses, not the successor request named by `supersededById`.
  'supersededActorId',
  'supersededSourceSessionId',
  // §13.8: the task a session is ABOUT rather than one it executes — an @-mention's reply thread.
  // Named in a session payload beside `taskId`, and handed to task_get by whoever reads it.
  'contextTaskId',
  // §13.8's mention-delivery ledger: the comment that made the mention, and the session the
  // message landed in. Both are addresses a client follows — "show me that comment", "open that
  // conversation" — so both are rendered the way every other address is.
  'commentId',
  'targetSessionId',
  // The session id a delivery INTENDS to use before it exists. Public for the same reason as the
  // one above: a stuck delivery's detail names it, and a reader who looks it up should find the
  // conversation once it has been created.
  'desiredSessionId',
  // §13.2's verification-failure record names four rows a caller reads and looks up: the check
  // that concluded, the task it concluded about, the defect subtask filed to fix it, and the
  // later check that cleared it. Every one of them is an address somebody hands to task_get.
  'verifierTaskId',
  'subjectTaskId',
  'defectTaskId',
  'resolvedByTaskId',
  // The acceptance record: the authored criterion, and the rows it cites as its evidence. Every
  // one of them is an address somebody hands straight back — `project_get`, `task_get`, a session
  // link. `runId` and `acceptedRunId` stood here until migration 0229 removed the project
  // acceptance judgment; `runId` is kept because a session RUN is addressed by it too.
  // `evidenceTaskId` stood here until migration 0233 removed the criterion's pointer at the work
  // that serves it — that edge is now `criterionDefinitionId`, pointing the other way.
  'runId',
  // The SubAgent run a card asked from (`approval.subagent_run_id`, 0528): the run the subagents door hands out.
  'subagentRunId',
  'workflowRunId',
  // The SubAgent run a remote claim continues (RemoteSubagentClaim.resumeOf): spelled as `runId` is, so the target
  // runner finds the directory it keeps under that run's id.
  'resumeOf',
  'definitionId',
  'criterionId',
  // Migration 0232's declaration on `task`: WHICH stated criterion a piece of work says it serves.
  // The same row `definitionId` names above, reached from the other side, so it is an address for
  // the same reason — a reader follows it back to the criterion in `project_get`. Its companion
  // `criterionRevision` is an integer, not an id, and is left exactly as it is stored.
  'criterionDefinitionId',
  'evidenceSessionId',
  'evidenceRunId',
  'decidedById',
  // Who recorded a project done, took a criterion's confirmation back, pressed Merge and entered a request's key
  // (migration 2390): people, as decidedById is.
  'doneById',
  'withdrawnById',
  'mergeRequestedById',
  // Who asked for a merge that waits for a held branch, for which hold and on which runner (migration 2532). A session
  // is answered with them as `queuedMerge`.
  'mergeRequestedBySessionId',
  'mergeHeldHoldId',
  'mergeHeldById',
  'mergeHeldBySessionId',
  'mergeHeldRunnerId',
  'mergeWaitedHoldId',
  'enteredById',
  // The user or authenticated runner principal recorded on a project criterion-set confirmation.
  // It is returned as audit provenance and is therefore an address just like `decidedById`.
  'confirmedById',
  // The conversation that authored one version of a project's acceptance criteria (migration
  // 0251). A session row's address, exactly like `actingSessionId` beside it — it is what a reader
  // asking "who wrote this criterion" opens, and it is nullable because the owner channel names
  // no session at all.
  'authoredBySessionId',
  'actingSessionId',
  // Who sent a turn, when it was another Orbit session (migration 0349), and the card the clients
  // draw it from (`SessionMessageCard`): the session that sent it and the task that session runs.
  // Addresses a reader follows — "open the session this came from" is what the card is for. Being
  // a public id says nothing about who may write one: the column is the server's, from the caller's
  // own identity, and no request body carries it.
  'senderSessionId',
  'fromSessionId',
  'fromTaskId',
  // The session that sent the message a session row previews (`session.last_user_from_session_id`,
  // migration 0485): the column behind a row's `lastUserFrom.sessionId`, the same address as
  // `fromSessionId` above, written by the server from a turn's sender and never from a request.
  'lastUserFromSessionId',
  // The session a request was asked of (`session_request.to_session_id`, migration 0350) — where the
  // request sits and who answers it, the far end of `fromSessionId` on the same row. An address.
  'toSessionId',
  // The turn a request arrived as in the recipient's transcript, carried on the asker's reply card so
  // the card can open the original request there (`SessionReplyCard.requestTurnId`). A turn's address.
  'requestTurnId',
  // The conversation a coordinator rotation left behind, served beside the one it opened. Not a
  // column: it is a computed response field, and it is an address all the same — the `ensure` door
  // answers with it so a client can go and read what the replaced conversation decided. Left
  // unencoded it would be the one raw uuid in a payload whose other two ends are base62.
  'replacedSessionId',
  // Unit L2's provenance columns on `task` (migration 0150): where a piece of work was NOTICED, as
  // distinct from `projectId`, which says whose goal it counts towards. Addresses a reader follows
  // — "show me the project that filed this", "open the session it came out of" — so they are
  // rendered the way every other address is. `sourceTaskId` is already above; it is the same name
  // the dependency graph uses for the same kind of thing, which is why L1 chose it.
  //
  // Being a public id says nothing about authority. They are evidence and no gate reads them
  // (contract §3 SC7); what puts them here is that a person handed one has somewhere to hand it.
  'discoveredFromProjectId',
  'sourceSessionId',
  // N10 completion evidence keeps both immutable source identities. The attempt is nullable for
  // legacy/manual Sessions, but when present it is as followable as the source Session beside it.
  'sourceAttemptId',
  'evidenceId',
  // Migration 0238's decision row: WHICH run answered one version of the evidence. An address like
  // `sourceSessionId` above and for the same reason — a reader given one opens that session to see
  // what the decision was made from. It carries no authority: independence is checked at the door
  // against the task's whole session history, never read back off this column.
  'decidingSessionId',
  // Migration 0295's declaration: the row `task_request_confirmation` wrote, which the question in
  // front of the owner was asked from. An address like every other id here — "which run declared
  // this done, and in which turn" is a question a reader answers by looking the row up — and never a
  // fence: nothing echoes it back for comparison.
  'claimId',
  // N8's explicit legacy-import and bounded-backfill receipts. Each is an address returned by
  // the audit response (and pushTaskIds is the exact allowlist the operator supplied).
  'sourceCommentId',
  'sourceAuthorId',
  'importedById',
  'backfillBatchId',
  'pushTaskIds',
  // N12's device receipt names the reliable in-app item it projects. A delivery audit reader can
  // follow this address back to the independent request/version item; it is not a lease token.
  'inboxItemId',
  // N12's in-app item resolves the N11 text recipient into the concrete account UUID that owns the
  // inbox. It is an address returned to inbox/audit readers, not an opaque transport token.
  'recipientId',
  // Unit L4's recorded answer about one crossing (migration 0155): the two ends, the session that
  // asked, the person who answered and the one task the yes was spent on. Every one of them is an
  // address a reader follows — open that project, open that session, run that task — which is the
  // only question this set asks. It says nothing about authority: the gate reads `crossing_key` and
  // `state`, and neither is an id.
  'fromProjectId',
  'toProjectId',
  'requestedBySessionId',
  'decidedByUserId',
  'appliedTaskId',
  // A move request's target criterion (0386): the definition row `criterionDefinitionId` names on
  // a task, here as what the moved task WILL declare. An address for the same reason.
  'requestedCriterionDefinitionId',
  // Who moved a criterion to a follow-up project, and who allowed the change a schedule's card asked for: people, as
  // `decidedByUserId` is.
  'movedByUserId',
  'allowedByUserId',
  // The account owner who resolved a project blocker (0269), named exactly as `decidedByUserId` is.
  'resolvedByUserId',
  // And the one who resumed a paused coordinator (0280), which is the same kind of name.
  'resumedByUserId',
  // The coordinator that recorded an owner ruling (0970): a session a reader opens.
  'recordedBySessionId',
  // The recorded answer itself, named in the refusal a declared crossing gets: the caller polls it
  // and a person opens it, so it is an address like every other id in an error body.
  'handoffId',
  // The waiting crossings of one task-move group on a session row (`SessionTaskMoveGroup`).
  'handoffIds',
  'parentTaskId',
  'batchId',
  'listId',
  'projectId',
  'eventId',
  'sourceId',
  'tagId',
  // The session folder a session is filed in (0348): the row `GET /session-folders` hands out, and
  // the one `POST /sessions` and `POST /sessions/:id/move` take back.
  'folderId',
  'turnId',
  // A CURRENT_WORK receipt names the exact executable it was aimed at. That is a row address
  // (not a delivery fence), so it must use the same public spelling as turnId.
  'targetTurnId',
  // Run now's pass (Session.overCapacityTurnId): the queued turn it covers, handed to the runner beside overCapacity.
  'overCapacityTurnId',
  // The turn the newest runner link inbox fetch handed out (`session.inbox_request_turn_id`, 0448),
  // which the same fetch sent again is answered with. The server looks the turn up by it; no runner
  // echoes it, and the request id beside it is what a resend is matched by. A turn's address.
  'inboxRequestTurnId',
  'approvalId',
  // Spin-off project provenance (migration 2299): the human-decided approval card that authorized
  // the spin-off and the calling session that spun it off. Both are row addresses, never fences.
  'createdByApprovalId',
  'originSessionId',
  'decisionId',
  // The public links a caller turns off in one request (`POST /share-links/turn-off`, 0306): each
  // is a `share_link` row's own id, the one its list hands out and `DELETE /share-links/:id` takes.
  'shareLinkIds',
  // The wiki space a public link is rooted at (`share_link.wiki_space_id`, 0403): the space's own id,
  // the one `/wiki/spaces/:id/share` takes. An address, never a fence.
  'wikiSpaceId',
  // The drive file a public link is rooted at (`share_link.drive_entry_id`, 1340): the entry's own id,
  // the one `POST /share-links` takes with kind DRIVE_FILE. An address, never a fence.
  'driveEntryId',
  // The version of that file the link is pinned to (`share_link.drive_version_id`): an address read back out of the
  // link's own row, never a fence.
  'driveVersionId',
  // The assistant conversation a public link is rooted at (`share_link.help_ask_id`, 2543): an address, never a fence.
  'helpAskId',
  // Owner Ratification's durable decision, reusable authority and two-phase action ledgers. These
  // all name rows a caller can inspect or hand back; whether the named authority is still valid is
  // decided by the database from its immutable scope, not by preserving UUID spelling.
  'templateId',
  'delegationId',
  'authorityId',
  'decisionRequestId',
  // The outcome, autonomous-coordination and durable delivery ledgers expose these immutable row
  // addresses in receipts/manifests. They are inspectable identities, not authorization
  // capabilities; the corresponding equality capabilities are classified below.
  'ingestedByRunnerId',
  'wakeupId',
  // `session_scheduled_wakeup.loop_id` (migration 0458): the wakeup loop a tick belongs to. An address —
  // `schedule_wakeup({recurring: true})` answers with it — and never a fence: nothing compares it but a key.
  'loopId',
  'evaluationId',
  'firstEvaluationId',
  'actionIntentId',
  'receiptId',
  'diagnosticId',
  'coordinationId',
  'leaseId',
  'externalWaitId',
  'deliveryId',
  'resultId',
  'completionDeliveryReceiptId',
  'waitId',
  'planId',
  'affectedSessionId',
  'originLeaseId',
  'deliveryReceiptId',
  'recordedLeaseId',
  'wakeIdSnapshot',
  'sessionIdSnapshot',
  'adoptionId',
  'actionId',
  // A Send feedback card of an Ask (`help_ask_feedback`, migration 2483), as an answer's card names it.
  'feedbackId',
  // A reply to a report that the assistant drafted (`help_ask_feedback_update`, migration 2545), as an answer's card names it.
  'replyId',
  'sourceSessionIdSnapshot',
  'taskIdSnapshot',
  'taskProjectIdSnapshot',
  'lastDeliveryReceiptId',
  'bindingId',
  'runnerIdSnapshot',
  'deliveryBindingId',
  'attestationId',
  'verificationId',
  'transitionId',
  'predecessorEvaluationId',
  'successorEvaluationId',
  // Wire aliases returned by the append/CTA functions for those same durable rows.
  'ratificationId',
  'newDecisionRequestId',
  'intentId',
  // The SAME address under the name a row uses for the proposal it displaced. It has to be spelled
  // the way `intentId` is, because the only reader of it compares the two: a criteria decision card
  // finds its replacement by looking for the row whose `supersededIntentId` equals the id it is
  // rendering (`CriteriaDecisionCard.criteriaDecisionStanding`). Left out of this set, that
  // comparison is base62 against a raw UUID, it never matches, and a superseded proposal renders as
  // one that was answered.
  'supersededIntentId',
  // Outcome fact ingress is tenant-scoped, but each key is still an address in the canonical fact
  // and evaluation-cut APIs rather than an equality capability. Causal predecessor ids have the
  // same wire semantics as the fact id they reference.
  'tenantId',
  'grantId',
  'factId',
  'causalPredecessorFactId',
  'cutId',
  // The same row as `decisionId`, under the name `[K2]`'s task ledger uses for it: a convergence
  // decision names the project-level pass that produced it, and a caller may hand that back to
  // `/projects/:id/coordinator/status`. Two names because the two ledgers are joined by a reader,
  // not by a foreign key — a task's judgment must stay readable after the pass that made it is gone.
  'projectDecisionId',
  // `[K5]`: a finding names WHO reported it (which check, in which conversation) and WHAT it filed.
  // All three are addresses a caller hands back — to read the check, to open the session, to run
  // the defect — so all three are public ids like every other task and session reference here.
  'reporterTaskId',
  'reporterSessionId',
  'effectTaskId',
  'resultSessionId',
  // What a blocker or a coordinator wake is about — a task or project row — under its generic wire
  // name, classified so it can be handed back in either public-id spelling.
  'subjectId',
  'assigneeId',
  // The project's coordinator, and any agent on its team. An Agent is a `workspace` row today, so
  // these name the same kind of thing `workspaceId` does — but under the name the coordinator API
  // uses, and a name that is only ever encoded on the way out and never decoded on the way in is
  // how a base62 string reaches a `::uuid` cast.
  'agentId',
  'coordinatorAgentId',
  // The `workspace` row an Agent was mirrored out of (`agent.legacyWorkspaceId`, migration 0129).
  // An address, not a fence token: it is the one handle a caller holding an old agent id — an
  // `orbit agent` script, a recorded MCP payload, a bookmarked URL — hands back to ask "which
  // Agent is this now", so it has to survive the round trip in the spelling clients use.
  'legacyWorkspaceId',
  'creatorId',
  // The people of a piece of work, and the member who sent a turn (docs/team-design.md §5, migration 2360): users, named
  // the way `creatorId` names one.
  'requestedById',
  'responsibleId',
  // The member whose own runner was added to a team (`added_runner`, migration 2410), and the one who asked for a main
  // checkout request (migration 2412): users, as the two above.
  'personId',
  'askedById',
  // The member whose sign-in is in flight on a team's runner (migration 2431), and the one a team's Cloud Machine is
  // assigned to (`managed_runner`, migration 2432): users, as the two above.
  'loginById',
  'assignedToId',
  // The work named by a cross-account move request.
  'workId',
  'sentById',
  'authorId',
  'createdById',
  'approvedById',
  'decidedById',
  // The administrator who last saved a sign-in provider (`sign_in_provider`, migration 0390), or who last
  // switched the runner dispatch pause (`dispatch_pause`, migration 0442) or the runner link's cut-over
  // switch (`runner_link_switch`, migration 0446): a user, named the way `createdById` names one.
  'updatedById',
  // Who added a model tier row (`model_tier`, migration 2143): the administrator, or the daily new-model schedule.
  'addedById',
  // The administrator who last answered a user's feedback (`help_ask_feedback`, migration 2487).
  'answeredById',
  // An invitation to a team (`account_invite`, migration 2356), and who sent and who accepted it.
  'inviteId',
  'invitedById',
  'acceptedById',
  // A team's join link and a person's request to join by it (`account_join_link`, `account_join_request`): row addresses
  // like `inviteId`, never a fence. No request or response carries either name today.
  'linkId',
  'joinRequestId',
  // An account-level billing forecast or stop notice (`billing_notice`, migration 2550): a row address like `joinRequestId`,
  // never a fence.
  'billingNoticeId',
  // Who set a Cloud Runner's own size (`managed_runner.size_set_by`, migration 2282): an administrator today, a user like
  // `addedById` names one.
  'sizeSetBy',
  // The signed-in user a Google LINK flow would link to (`oauth_login_flow`, migration 0391).
  'linkUserId',
  'actorId',
  // The admin an Ask was sent to (`help_ask_admin_request`, migration 0890; `help_ask_conversation`, 1668).
  'adminId',
  // The admin's task an Ask was sent as (`help_ask_conversation`, migration 1668).
  'adminTaskId',
  // The Ask a collection of machine checks is for (`help_ask_probe`, migration 2329): the address /help/ask/:id takes.
  'askId',
  'mentions',
  // Wire-only aggregates: no column of their own, but they carry the same ids in request and
  // response bodies, so they follow the same rule (see the `@IsPublicId({ each: true })` DTOs).
  'tagIds',
  'taskIds',
  // `task.changed`'s `creatorSessionIds` and `rowProjectIds`, and `schedule_cards.changed`'s `cardSessionIds`
  // (control-plane stream): the sessions that created the changed tasks and the projects they are in, and the sessions
  // whose schedule cards moved.
  'creatorSessionIds',
  'rowProjectIds',
  'cardSessionIds',
  // `owner_request.blocks_task_ids` (0503): the tasks an owner request blocks — task addresses like `taskIds`.
  'blocksTaskIds',
  'dependsOnTaskIds',
  // `POST /projects/:id/criteria/:criterionKey/move`: the tasks that went with the criterion, the
  // ones that stayed, and the open items that went with them — and, on a refusal, the items in the way.
  'movedTaskIds',
  'keptTaskIds',
  'movedOpenItemIds',
  'itemIds',
  'anchorTaskId',
  'attachmentIds',
  // The sessions administrators started from a user's feedback (`help_ask_feedback`, migration 2487).
  'startedSessionIds',
  // An account pool's membership (migration 0265): the pool and the provider a member row names, and
  // the providers a pool is created with. Addresses the pool list hands out and a caller hands straight
  // back to add or remove a member.
  'poolId',
  'providerId',
  'providerIds',
  // The pool member a session last ran on (migration 0268): the same provider address as above.
  'poolMemberProviderId',
  // Shared pools (migration 0321): the person who put a key in, a ledger row's key, and the key a
  // session's last claim chose. Addresses of a key and a person the pool page hands out and takes back.
  'contributorId',
  'keyId',
  'poolKeyId',
  // `[K6]` §7: the known-good point a merge landed, and the attempt that produced it. Addresses,
  // not fences — a checkpoint is audit material a person reads and quotes back ("merge cp X"), and
  // the merge gate's refusals name one, so it has to survive the round trip in the spelling
  // clients see. The same classification `findingId` carries for the same reason.
  'checkpointId',
  'attemptId',
  // EXECUTABLE v2's pre-spawn decision is an inspectable row and the runner hands this address
  // back at the idempotent start boundary.
  'admissionId',
  // The checkpoint a QUEUED merge was authorised for (`session`, migration 0152). It names the
  // same kind of thing `checkpointId` does and is read the same way — the server looks the row up
  // by id when the merge reports back. Deliberately NOT a fence: no runner echoes it, nothing
  // compares it byte-for-byte, and a reader handed one has somewhere to hand it.
  'mergeCheckpointId',
  // Wire-only, like the aggregates above: `[K6]`'s read states §7 CP6's baseline rather than
  // leaving a client to re-derive "the LATEST accepted one" by filtering. It is the same id under
  // a name that says which one it is, so it follows the same rule.
  'baselineCheckpointId',
  // Unit T4 (0173): the committed fact a coordinator judgment was made on
  // (`project_convergence_decision.wake_id` → `project_coordinator_wake`), and the blocker that
  // judgment raised (`.blocker_id` → `project_blocker`). Both are addresses: the ledger is audit
  // material somebody reads to ask "which fact stopped this project, and where is the row about
  // it", and the answer has to be an id they can hand back. Neither is a fence — nothing echoes
  // one back to be compared byte-for-byte, and neither is interpolated into a comparison whose
  // meaning a translation would change.
  //
  // `raisedBlockerId` rather than `blockerId`: this codec keys on the field NAME across every
  // payload, and `blockerId` is already the spelling `GET /tasks/:id/attribution` sends as a raw
  // uuid. Whether THAT should be base62 is its own question; classifying it here would answer it
  // by accident.
  'wakeId',
  'raisedBlockerId',
  // Failure-successor takeover exposes an inspectable chain from the failed attempt to the
  // current Task and every dependency edge it replaced. These are row addresses (and the route
  // decision is accepted back by task_create), never lease capabilities. The continuation's
  // obligation/wakeup identities remain in NEVER_PUBLIC_ID_FIELDS below because those are the
  // at-least-once delivery comparison values.
  'routeDecisionId',
  'sourceReceiptId',
  'sourceContinuationId',
  'lineageRootTaskId',
  'successorTaskId',
  'committedBySessionId',
  'currentSuccessorTaskId',
  'rebindId',
  'edgeId',
  'dependentTaskId',
  'replacementEdgeId',
  // The SOURCE snapshot's two uuid references and the codebase's authority machine (migration
  // 0231). All three are addresses, and the reason is the whole point of the snapshot: a person
  // asking "why did this run start from that commit" follows them — open the binding it resolved
  // against, open the machine that resolved it. Deliberately NOT fences: nothing echoes them back,
  // and the one comparison the pin path makes is a compare-and-set on `source_base_sha`, which is
  // a git SHA and not a uuid at all.
  //
  // `sourceCodebaseId` has no foreign key (deleting a binding must not rewrite a frozen snapshot),
  // so it can name a row that is gone. That does not make it a fence: an address that 404s is
  // still an address, and rendering it in the spelling clients use is what lets a reader find out
  // that it is gone rather than see an opaque uuid.
  'sourceCodebaseId',
  'sourceResolvedByRunnerId',
  'authorityRunnerId',
  // The Watch domain's five references (migration 0259). All five are addresses somebody follows:
  // `watchId` and `matchId` name the observation and the fact it recorded, `observerSessionId`
  // names the session parked on it, `targetResourceId` names the session or task being watched,
  // and `snapshotSourceId` names the list or project a frozen target set was expanded from.
  //
  // None of them is a fence. The Watch delivery lease compares `leaseOwner`/`leaseGeneration`,
  // which are already classified below and keep their exact bytes; these five are never compared
  // to anything, they are looked up. `targetResourceId` and `snapshotSourceId` carry no foreign
  // key on purpose — a target that was deleted still has to be nameable, which is what lets a
  // reader find out it is GONE instead of seeing an opaque uuid.
  'watchId',
  'matchId',
  'observerSessionId',
  'targetResourceId',
  'snapshotSourceId',
  // The owner request a Watch delivery hands back to the session that asked (migration 0504): an address, looked up,
  // never compared as a fence.
  'ownerRequestId',
  // Orbit Wiki (migration 0307). Every one is an address a reader follows: the space an entry,
  // topic, binding or changeset lives in, the lineage (`orbit-wiki:<id>`) a revision, op or exposure
  // is about, the revision a source supports, the changeset an op belongs to and the op a revision
  // came from, the lineage a supersession points at, and the user and tool call that authored a
  // revision or submitted a changeset. None is a fence: a wiki write's compare-and-set is on
  // `baseRevision`, an integer, and nothing echoes one of these back to be compared byte for byte.
  // `toolCallId`, `authorToolCallId`, `authorUserId` and `changesetOpId` carry no foreign key by
  // design — history snapshots — which makes them addresses that may 404, not tokens.
  'spaceId',
  'entryId',
  'revisionId',
  'changesetId',
  'changesetOpId',
  'resultEntryId',
  'supersedesId',
  'toolCallId',
  'authorUserId',
  'authorToolCallId',
  // The challenge an amend answers (migration 0488): the opId the session was shown on its challenge
  // and hands back, so it is an address like `changesetOpId` — no foreign key (a history reference that
  // outlives the op it names), decoded on the way in, never a fence.
  'answersChallenge',
  // The entry a duplicate verdict named (migration 0312): the column, and the op's `verification`
  // read's `duplicateOf`, which is how a verifier names it back. An address like `resultEntryId`,
  // with no foreign key on purpose (the trail outlives the entry), so it may 404 — never a fence.
  'verificationDuplicateOf',
  'duplicateOf',
  // The articles (migration 0317): the topic an article belongs to, the overview a subtopic article
  // hangs on, and the entries it was written from. Addresses a reader follows; the entry ids carry
  // no foreign key (a snapshot the next generation replaces), so they may name a lineage that has
  // since left the topic — never a fence.
  'topicId',
  'parentId',
  'entryIds',
  // The plan (migration 0325): a document's version, a section's document, and the proposal whose
  // acceptance made a version. Addresses a reader follows; `proposalId` carries no foreign key
  // (provenance that outlives its proposal), so it may 404 — never a fence. A version's compare-and-set
  // is on its number, an integer.
  'docId',
  'proposalId',
  // The documents (migration 0326): the plan document and section a document and its section were
  // written from, a sentence's section, a footnote's sentence, the entry a footnote came through or a
  // withdrawal names, and a footnote's record on the page. Addresses a reader follows; none carries a
  // foreign key (provenance), so each may 404 — never a fence.
  'planDocId',
  'planSectionId',
  'sectionId',
  'sentenceId',
  'viaEntryId',
  'withdrawnEntryId',
  'recordId',
  // The plan's jobs (migration 0338): the job a check or a redraft names, and the owner who asked for
  // one (a history reference with no foreign key). Addresses a reader follows — never a fence.
  'jobId',
  'requestedByUserId',
  // A plan version the wiki-worker's plan job drafted (migration 0404): the wiki_job that wrote it, where a
  // session's draft names its session. A history reference with no foreign key — an address, never a fence.
  'authorJobId',
  // A confirmation request's review (migration 0370, docs/owner-confirmation-review-contract.md
  // §3.4): the review row, the REVIEW record a decision was made against, the run the request came
  // from and the session that reviews it. Addresses a reader follows; the request itself keeps its
  // raw `requestId` (below). `recordId` is registered above.
  'reviewId',
  'reviewRecordId',
  'runSessionId',
  'reviewerSessionId',
  // The repository operations (migration 0402): the fragments of an operation's snapshot, staged
  // while it runs. `opId` is the operation's own id twice over — the runner is handed it in the
  // heartbeat command and hands it back as the route's `:id` (`PublicIdPipe`, either spelling) —
  // and this column is that same address on the fragment rows. Never a fence: the stop-the-old-
  // claim comparison is on (`lease_owner`, `claim_generation`), not on this.
  'opId',
  // A maintenance run's read (contract `reviewModes.revert.one`): the ops of the run that can be undone alone, named as the
  // run's ops are, so that a client finds each among them. Addresses handed back as a revert's `opId`, never a fence.
  'undoableOpIds',
  // ...and the ones already undone alone, so its record says so (same contract line).
  'undoneOpIds',
  // The folder bundle an attachment belongs to (migration 0462, docs/drive-design.md §2.2): the
  // bundle a reader opens to browse the upload it came with. An address, never a fence. Named for
  // Drive because `bundleId` on the wire is a push device's app bundle (`io.orbitd.app`).
  'fileBundleId',
  // The versions a section keeps (migration 0475, contract `docs.versions`): a version's id as the document read,
  // Activity's Docs rows and a write's answer name it (`versionId`), the version a restore put back
  // (`restoredVersionId`, a history reference with no foreign key) and the one it kept of what it replaced
  // (`keptVersionId`). `POST /wiki/doc-versions/:id/restore` takes each back. Addresses, never a fence.
  'versionId',
  'restoredVersionId',
  'keptVersionId',
  // The wiki space a session is a chat of (migration 0476, wiki contract `chat.binding.read`): what the
  // session page's From Wiki label opens. A history reference with no foreign key, so it may 404 —
  // never a fence.
  'wikiChatSpaceId',
  // A forked task's session and that session's machine (migration 0615, SR55): addresses a reader follows to the
  // session the task started from and the runner its snapshot is on. History references with no foreign key — never a
  // fence: the fork's placement is decided on the task's own row.
  'forkSessionId',
  'forkRunnerId',
  // A wiki chat's cards (migration 0483, contract `chat.drafts`): the card a drafting tool answers (`draftId`), which the
  // panel draws and `GET /wiki/chat-drafts/:id` reads, and the card a newer one replaced (`replacesId`, a history
  // reference with no foreign key). Addresses a reader follows — never a fence: a press is decided on the card's row.
  'draftId',
  'replacesId',
  // The open card of the same chat a rewrite card waits on (migration 1574, contract `chat.drafts.auto`): a history
  // reference with no foreign key, an address like `replacesId` — never a fence: a release is decided on the card's row.
  'heldById',
  // An drive write not committed yet (migration 1283, docs/drive-technical-design.md §1.1): the
  // upload or handle a chunk row belongs to, which the upload and door routes address. Never a fence.
  'stagingId',
  // The drive's name layer (migration 1327, docs/drive-technical-design.md §1.1): an entry's current version,
  // the Trash group holding an entry or a version, and who last wrote an entry, made a version or deleted into a group
  // (the session and the runner, §3.6). Addresses the owner's routes answer and accept. Never a fence.
  'currentVersionId',
  'trashGroupId',
  'lastWriterSessionId',
  'lastWriterRunnerId',
  'writerSessionId',
  'writerRunnerId',
  'actorRunnerId',
  // An agent's directory sync (migration 1560): the Drive folder it copies into, an address the tray opens; a
  // history column with no foreign key, so it may 404.
  'destEntryId',
  // The session a failed sync's failures were handed to (migration 1790): an address the activity view opens; a history
  // column with no foreign key, like the sync's own sessionId.
  'fixSessionId',
  // A file a rename onto an existing file removed (migration 1438, §3.2): the entry its handle's first later commit made
  // in Trash (`drive_removed_entry.successor_id`), read by id and checked. An entry's address like `entryId`, with no
  // foreign key on purpose, so it may name a file since purged. Never a fence.
  'successorId',
  // A Drive chat's changes (migration 1700, apiserver drive/drive-chat-changes.ts): a change's or a held write's group,
  // the folders an entry was in before and after a change, the version an edit replaced, and an overwrite question's
  // own id and its two files and destination folder. Addresses the owner's Drive-chat routes answer and accept, read by
  // id and checked. Never a fence.
  'groupId',
  'beforeParentId',
  'afterParentId',
  'replacedVersionId',
  'questionId',
  'sourceEntryId',
  'targetEntryId',
  'destParentId',
  // Orbit Cloud hosted services (migration 2445, docs/cloud-services-design.md §1, §4.2): a hosted service,
  // the sandbox a release was promoted from, and the service's current release. Addresses routes and tools
  // accept and return; never a fence.
  'serviceId',
  'sourceSandboxId',
  'currentReleaseId',
  // Its safe deploys (migration 2452, §9.7): the release being deployed, the one before it, the failed one it came back
  // from, and the release whose code a return runs again. Addresses of releases like the current one's; never a fence.
  'targetReleaseId',
  'previousReleaseId',
  'returnedFromReleaseId',
  'codeFromId',
  // Its off-cluster copies (migration 2470, §9.8): the copy a restore brings back, the one that undoes it, the restore
  // itself, and the release a copy has. Addresses the backup routes return and accept; never a fence.
  'backupId',
  'undoBackupId',
  'restoreId',
  'releaseId',
]);

/** `@db.Uuid` columns that are NOT public ids. They are opaque lease/fence tokens: the runner
 *  echoes them back byte-for-byte (`runner-api.controller.ts` `parseLeaseGeneration`) and the
 *  server interpolates them into raw SQL as `::uuid`. Translating one breaks the fence silently,
 *  so neither direction may touch them — they are not addresses, they are equality tokens. */
export const NEVER_PUBLIC_ID_FIELDS: ReadonlySet<string> = new Set([
  // `managed_sandbox.account_id` (2020): the account a sandbox belongs to, always the caller's own and never named by
  // a request. Elsewhere `accountId` carries the provider pools' account ids, which payloads send as they are, so the
  // name is never translated, as it was not before.
  'accountId',
  // `account.orbit_models_user_id` (2520): the random id DeepSeek knows the account by on Orbit models. It names no
  // row, is sent to DeepSeek alone, and must stay the same value at every request.
  'orbitModelsUserId',
  // `billing_period.billing_account_id` (2500): the billing record a period belongs to. No request and no answer carries it.
  'billingAccountId',
  // `billing_entry.period_id` (2501): the billing period a charge is for. The same.
  'periodId',
  // An open-item handover records the coordinator session that made the decision.  It is
  // provenance for the audit trail, not a caller-addressable session reference.
  'handedOverBySessionId',
  // The coordination workspace a project's DERIVED coordinator identity was derived FROM
  // (`project_runtime`, migration 0114). It names a workspace row, but it is not an address: it is
  // the value `project_coordinator_reconcile` compares the seated agent against, byte-for-byte, to
  // tell an identity the database worked out from one somebody chose. It appears in no request and
  // no response, and decoding it on the way in is the one way to make that comparison lie.
  'coordinatorIdentityLandingId',
  // The sessions a runner's background jobs hold slots for (runner_presence, migration 0780): the machine protocol's raw
  // UUIDs, kept only where they equal the id of a session assigned to that runner and counted by that equality. It
  // appears in no response, and a decode on the way in could only refuse a heartbeat over one id it cannot read.
  'backgroundJobSessionIds',
  // SubAgent run IDs queued in FIFO on the beating runner (runner_presence, migration 2267): accepted in either raw
  // UUID or base62 form by sanitizeQueuedSubagentRunIds, never decoded by the generic codec so one malformed id
  // cannot reject a heartbeat.
  'queuedSubagentRunIds',
  // The sessions a refused account removal says are using the account (runner.codex_account_remove_sessions, migration
  // 0910): the machine protocol's raw UUIDs, kept on the reporting runner's row and read back only where they equal the
  // id of a session assigned to that runner. The column appears in no response (runners.service.ts drops it; the page
  // lists the matched sessions' own ids), and a decode on the way in could only refuse the report over one id.
  'codexAccountRemoveSessions',
  // The sessions a pending Set as default swap waits on (runner.claude_account_swap_waiting, migration 1000): the same
  // kind of raw UUIDs, kept only where they equal a session assigned to the reporting runner, and in no response.
  'claudeAccountSwapWaiting',
  'generation',
  'leaseGeneration',
  'leaseOwner',
  'inboxLeaseGeneration',
  'inboxLeaseOwner',
  // Project coordinator lease ownership is an internal compare-and-swap fence, not a row address.
  'leaseHolder',
  'mergeOperationId',
  'mergeOperationOwner',
  'commitOperationId',
  'commitOperationOwner',
  // `runner.worktree_reclaim_id` (migration 2322): opaque compare-and-swap correlation token echoed as `operationId`
  // between runner and apiserver, never exposed as a public row address.
  'worktreeReclaimId',
  // A hosted service's backup job lease (`managed_service.backup_lease_id`, migration 2470): a compare-and-swap fence.
  'backupLeaseId',
  // The set a hosted service's copy is in (`managed_service_backup.set_id`, migration 2470). It is part of the names of the
  // set's objects in the bucket and of what binds its sealed key, byte for byte, and it is in no request and no response.
  'setId',
  // The log that goes on from a hosted service's copy (`managed_service_backup.database_log_id`, migration 2472). As above.
  'databaseLogId',
  // Deployment and coordinator epochs are equality identities, not rows with a public lookup
  // surface. Translating one would make a heartbeat bind to another expectation or let a logical
  // clock/RunEvent appear to belong to a different lease generation.
  'expectationGeneration',
  'clockId',
  'ingestedUnderLeaseGeneration',
  // The capability half of outcome action/coordinator leasing. Unlike leaseId, this value is
  // echoed only to prove possession and must survive byte-for-byte.
  'leaseToken',
  // The manual Project trigger's effect marker (`task_run_manual_trigger`, migration 0137). It
  // names no row a caller can ask for: it is `taskRunManualTriggerId(pressToken, projectId)`, a
  // value derived from the press so the marker and the outbox signal agree byte-for-byte about
  // which request already happened. Decoding it on the way in would make that comparison lie, and
  // it appears in no request and no response.
  'requestId',
  // Failure-continuation receipt, obligation, and wakeup-outbox identities (migration 0210) are
  // private ledger links and delivery fences. They have no public lookup surface; in particular,
  // plannedSessionId and coordinatorWakeId must keep their exact UUID spelling across an
  // at-least-once delivery replay so the preplanned effect is adopted instead of duplicated.
  'goalId',
  'obligationId',
  'continuationId',
  'outboxId',
  'plannedSessionId',
  'coordinatorWakeId',
  // One-shot Owner Ratification capabilities. They authorize/commit an exact pending operation
  // and are compared byte-for-byte; exposing them as public row addresses would silently break
  // stale/duplicate CTA and action-commit fencing.
  'ctaToken',
  'commitToken',
  // Codex rate-limit reset (docs/codex-rate-limit-reset-contract.md §5, §9.2). The POST's own
  // idempotency key and the provider consume key are compared byte for byte and name no row anybody
  // looks up. The claim and heartbeat lease owners are process fences, like `leaseOwner`.
  // `operationId` rides the runner command and the create refusal exactly as it is stored.
  'clientRequestId',
  'providerIdempotencyKey',
  'claimLeaseOwner',
  'heartbeatLeaseOwner',
  'operationId',
  // The process that beat, on a runner's presence row (`runner_presence.process_id`, migration 0444):
  // the heartbeat's lease owner, stored as sent. A process fence like the two above, in no response.
  'processId',
  // The login session a refresh token and a push registration belong to (migration 0425,
  // docs/push-login-session-design.md). No row of its own and in no request or response: the access
  // JWT carries it, and the push path compares the two columns byte-for-byte.
  'loginSessionId',
  // The managed runner a pooled volume went to (`managed_volume_pool.mapping_id`, migration 2303). The same name carries
  // a mapping's id in a managed runner instance, compared to `managed_runner.id` byte-for-byte and cast `::uuid` in raw
  // SQL (managed-runner-instance.ts, drive-mount-credential.ts), and in activity payloads. No route takes it, and it was
  // never translated; this keeps it so.
  'mappingId',
  // `dingtalk_link.app_id` and `dingtalk_inbound_event.app_id` (migration 2412): the dingtalk_app row a link or a message
  // belongs to. No row is handed to a caller with it and no request carries it, so the generic codec never meets it; the
  // name is shared with Feishu's and GitHub's app ids, which this keeps untranslated as they were.
  'appId',
]);
