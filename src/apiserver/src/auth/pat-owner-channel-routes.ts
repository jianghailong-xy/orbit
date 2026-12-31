import { underEveryDrivePrefix } from '../drive/drive-routes';

/**
 * The owner channel's doors (docs/personal-access-token-design.md §5): every route behind JwtAuthGuard
 * that refuses a personal access token as the account owner's own decision,
 * @PatForbidden('OWNER_INTERACTIVE'). The decorators are what the guard reads; this list is what they
 * are held to — exactly, both ways, by `pat-route-coverage.spec.ts` — and what
 * `pat-owner-channel.pg.spec.ts` sends a token and a login to, one door at a time.
 */
export const OWNER_INTERACTIVE_ROUTES: readonly string[] = [
  // The design's list.
  // Owner request secrets (docs/design/owner-request-secrets.md §8.1): entering, cancelling or revoking a key, and the
  // saved secrets. Each also refuses a request carrying an acting session, SECRET_OWNER_CHANNEL_ONLY.
  'POST /owner-requests/:id/secret',
  'POST /owner-requests/:id/secret/cancel',
  'POST /owner-requests/:id/secret/revoke',
  // The owner's Create wiki on a WIKI_CREATE card (docs/wiki-explicit-creation-design.md §3.6): making a wiki is the
  // owner's own act, as POST /wiki/spaces is; it also refuses an acting session, WIKI_OWNER_CHANNEL_ONLY.
  'POST /owner-requests/:id/create-wiki',
  // The owner's Save changes on a SETTINGS_CHANGE card (docs/settings-from-conversation-design.md §5.2): it writes the
  // account's preferences; it also refuses an acting session, SETTINGS_OWNER_CHANNEL_ONLY.
  'POST /owner-requests/:id/apply-settings',
  // The owner's Reopen on a PROJECT_REOPEN card (docs/project-reopen-request-design.md §4.2): the project page's Reopen
  // press made from a card; it also refuses an acting session, REOPEN_OWNER_CHANNEL_ONLY.
  'POST /owner-requests/:id/reopen-project',
  // The owner's Confirm on a LANDING_POLICY_CHANGE card (docs/design/agent-first-landing.md §9.3, §10.3):
  // writes project_landing_policy; also refuses any acting session, LANDING_POLICY_OWNER_CHANNEL_ONLY.
  'POST /owner-requests/:id/apply-landing-policy',
  // The owner's Confirm on a PUBLIC_PREVIEW card: the only door that writes PUBLIC and publicUntil.
  'POST /owner-requests/:id/confirm-public-preview',
  // Hosted services (docs/cloud-services-design.md §3.2, §3.4, §5.2): public visibility and write-only secrets are the
  // account owner's interactive LOGIN actions, never a PAT or an acting session.
  'POST /services/:id/visibility',
  'PUT /services/:id/secrets/:name',
  'DELETE /services/:id/secrets/:name',
  // The guide's machine checks (docs/guide-in-ask-design.md §4.4, §6): asking a machine to collect, sending what it
  // collected to the guide's model, and discarding it are the person's own presses. Each also refuses an acting
  // session, GUIDE_OWNER_CHANNEL_ONLY.
  'POST /help/ask/:id/checks',
  'POST /help/ask/:id/checks/:checkId/send',
  'POST /help/ask/:id/checks/:checkId/discard',
  // The guide's action cards (design §4.3, §8 Q2): Approve is the only thing that writes a card's setting or re-sends
  // its message, and Dismiss declines it. Both also refuse an acting session, GUIDE_OWNER_CHANNEL_ONLY.
  'POST /help/ask/:id/actions/:actionId/approve',
  'POST /help/ask/:id/actions/:actionId/dismiss',
  // The Send feedback card (design §4.9): Send is the person's own press, and also refuses an acting session.
  'POST /help/ask/:id/feedback/:feedbackId',
  'POST /help/ask/:id/feedback/:feedbackId/updates/:updateId/read',
  // The free credit for Orbit models (docs/orbit-models-design.md §6.1): accepting it is the person's own act, and also
  // refuses an acting session, ORBIT_MODELS_OWNER_CHANNEL_ONLY.
  'POST /orbit-models/credit',
  'POST /help/ask/:id/feedback/:feedbackId/replies',
  'POST /help/ask/:id/replies/:replyId',
  'GET /account-secrets',
  'POST /account-secrets',
  'GET /account-secrets/grants',
  'POST /account-secrets/grants/:id/revoke',
  'PUT /account-secrets/:id',
  'DELETE /account-secrets/:id',
  'POST /tasks/:taskId/owner-confirmation',
  'POST /tasks/:taskId/evidence/decision',
  'POST /tasks/:taskId/evidence/:revision/restart',
  // A preview's one-time owner code crosses to another origin: only the owner's LOGIN, never a token or acting session.
  'POST /previews/grant',
  'POST /sessions/:id/approvals/:approvalId/decision',
  // The same decision on a card named by itself, for whoever answers one asked in a conversation they do not see
  // (docs/team-design.md §7.3), and the list of those that wait on them.
  'GET /account/approvals',
  'POST /account/approvals/:approvalId/decision',
  // Run now (docs/mocks/queued-run-now decision E): starting a queued message over the runner's limit is a person's
  // act, so agents cannot skip the queue for themselves. It also refuses an acting session, RUN_NOW_OWNER_CHANNEL_ONLY.
  'POST /sessions/:id/run-now',
  // Start anyway (sessions/start-anyway.ts): starting a session below its runner's Keep Free floor is the owner's call,
  // so an agent cannot fill a disk the owner set a floor on. It also refuses an acting session.
  'POST /sessions/:id/start-anyway',
  // Session guests (docs/session-guests-design.md §3): who may drive the agent on the owner's machine, with the
  // owner's accounts, is the owner's to decide and to see.
  'GET /sessions/:id/guests',
  'GET /sessions/:id/guests/suggestions',
  'POST /sessions/:id/guests',
  'DELETE /sessions/:id/guests/:userId',
  'POST /projects/:id/acceptance/confirmation',
  'POST /projects/:id/acceptance/criteria-decisions/:intentId',
  'POST /projects/:projectId/promotions/:promotionId/confirm',
  'POST /projects/:projectId/promotions/:promotionId/decline',
  'POST /projects/:projectId/promotions/:promotionId/cancel',
  'POST /projects/:id/handoffs/:handoffId/decision',
  'POST /sessions/:id/task-moves/decision',
  // The same rule where the design names no door: the owner's own decisions the code already keeps
  // from agents. These refuse a request that carries an agent session — starting a project seals its
  // criteria, the standard-set confirmation by another door.
  'POST /projects/:id/start',
  'GET /projects/:id/done-check',
  'POST /projects/:id/done',
  'POST /projects/:id/pause',
  'POST /projects/:id/resume',
  // Move to a follow-up… on the done card: it refuses an acting session, as pause and resume do.
  'POST /projects/:id/criteria/:criterionKey/move',
  // Complete on a finished project's row (session-list-projects-design §3.6): it refuses an acting
  // session, as pause and resume do.
  'POST /projects/:id/sessions/complete',
  'POST /projects/:id/done-requests/:itemId/decline',
  'POST /projects/:id/done/decline',
  // These answer what was put to the owner, on a door no agent has: the commitToken that decides a
  // held criteria change, the fuse that stopped a coordinator, the items escalated to the owner.
  'GET /projects/:id/acceptance/criteria-decisions/pending',
  'POST /projects/:id/fuse/:episodeId/resume',
  'POST /projects/:id/open-items/:itemId/answer',
  'POST /projects/:id/open-items/:itemId/resolve',
  // §10.8's Accept: work that reached the branch without the owner's confirmation, accepted by them.
  'POST /projects/:id/open-items/:itemId/accept',
  // The integration line: every field of this route is the one `PATCH /projects/:id` refuses a token
  // as `integration`, and an agent session as INTEGRATION_SETTINGS_OWNER_ONLY. That last one is
  // this route's rule and no longer the update route's: a session may propose a project's MERGE
  // CHECK on `PATCH /projects/:id` when the owner has answered a card for exactly that change
  // (`project-integration-approval.ts`), while a token is refused the whole object there. A token
  // is not a session, so there is nothing for a card to be bound to — and one change would then be
  // two rules, which is the door this list exists to close rather than a gap in it.
  'PATCH /projects/:id/integration',
  // Agent-First Landing §9.3, §10.3: owner-interactive landing policy edits bump policyRevision and strictly
  // refuse any request carrying X-Orbit-Session-Id (LANDING_POLICY_OWNER_CHANNEL_ONLY).
  'PATCH /projects/:id/landing-policy',
  // Agent-First Landing §7.1, §9.3, §10.3: owner-interactive landing candidate approve (with CAS), decline,
  // and cancel doors. Each refuses any request carrying X-Orbit-Session-Id (LANDING_CANDIDATE_OWNER_CHANNEL_ONLY).
  'POST /projects/:id/landings/:candidateId/approve',
  'POST /projects/:id/landings/:candidateId/decline',
  'POST /projects/:id/landings/:candidateId/clear-injection',
  'POST /projects/:id/landings/:candidateId/cancel',
  // Hold main (docs/landing-hold-design.md §5): nobody but the owner, or in a team an ADMIN or OWNER, starts, approves,
  // declines or extends a hold, or lets an item go in first during one. Releasing one is also the responsible person's, and no token's.
  'POST /projects/:id/landings/:candidateId/hold',
  'POST /landing-holds/:id/approve',
  'POST /landing-holds/:id/decline',
  'POST /landing-holds/:id/extend',
  'POST /landing-holds/:id/merge-first',
  'POST /landing-holds/:id/release',
  // The two doors that take work off the integration line without retrying it (§2.2 J-T8, J-T10;
  // §4.7). Each refuses an acting session: a coordinator abandons through `integration_abandon`,
  // and a coordinator that wants work stopped reopens the task instead.
  'POST /projects/:id/integration/jobs/:jobId/abandon',
  'POST /projects/:id/tasks/:taskId/integration/stop',
  // §10.8's "look again", the owner's door annotated and registered as the abandon door is: it refuses
  // an acting session, and a coordinator asks through `integration_observe`.
  'POST /projects/:id/integration/observe',
  // The wiki's owner channel: each refuses an agent session WIKI_OWNER_CHANNEL_ONLY.
  'POST /wiki/entries/:id/reject',
  'POST /wiki/entries/:id/confirm',
  'POST /wiki/changesets/:id/decide',
  'POST /wiki/changesets/:id/revert',
  'POST /wiki/spaces/:id/verifications/reopen',
  'POST /wiki/spaces/:id/workspaces',
  'DELETE /wiki/spaces/:id/workspaces/:workspaceId',
  // The maintenance settings' probe and Check again and run now (docs/wiki-repo-tiers-design.md §7.3).
  'POST /wiki/spaces/:id/maintenance/probe',
  'POST /wiki/spaces/:id/maintenance/run',
  'DELETE /wiki/spaces/:id',
  'POST /wiki/spaces/:id/restore',
  'DELETE /wiki/spaces/:id/purge',
  'GET /wiki/trash',
  'GET /wiki/changesets/:id',
  'GET /wiki/spaces/:id/plan',
  'GET /wiki/spaces/:id/plan/versions',
  'GET /wiki/spaces/:id/plan/versions/:version',
  'POST /wiki/spaces/:id/plan/edits',
  'POST /wiki/spaces/:id/plan/versions/:version/confirm',
  'POST /wiki/spaces/:id/plan/redraft',
  'POST /wiki/spaces/:id/plan/versions/:version/build',
  'POST /wiki/plan-proposals/:id/decide',
  // The owner's restore of a version a section kept (contract `docs.versions.restore`): the user door's one write to a
  // document, which refuses an acting session WIKI_OWNER_CHANNEL_ONLY as the plan's routes do.
  'POST /wiki/doc-versions/:id/restore',
  // Making a wiki chat (contract `chat.door`): the owner's interactive credential's, as the binding writes are.
  'POST /wiki/spaces/:id/chats',
  // Making a Drive chat (drive/drive-chat.ts), under /drive and its /documents alias: the owner's interactive
  // credential's, as making a wiki chat is; it also refuses an acting session, DRIVE_CHAT_OWNER_CHANNEL_ONLY.
  ...underEveryDrivePrefix('POST /drive/chats'),
  // Handing a failed sync to an agent (drive/drive-sync-fix.ts): it sends a turn or starts a chat, so it is the owner's
  // act as making a chat is.
  ...underEveryDrivePrefix('POST /drive/syncs/:id/fix'),
  // A Drive chat's Undo, Apply and an answer to its overwrite question (drive/drive-chat-changes.ts): presses of the
  // owner's, as a wiki chat card's are; they also refuse an acting session, DRIVE_CHAT_OWNER_CHANNEL_ONLY.
  ...underEveryDrivePrefix('POST /drive/chats/:sessionId/groups/:groupId/undo'),
  ...underEveryDrivePrefix('POST /drive/chats/:sessionId/groups/:groupId/apply'),
  ...underEveryDrivePrefix('POST /drive/chats/:sessionId/questions/:questionId'),
  // The six presses of a chat's card (contract `chat.presses`), and a plan card's check before an Apply that drops
  // some of its changes: the owner's alone, as decide is.
  'POST /wiki/chat-drafts/:id/apply',
  'POST /wiki/chat-drafts/:id/check',
  'POST /wiki/chat-drafts/:id/edit',
  'POST /wiki/chat-drafts/:id/discard',
  'POST /wiki/chat-drafts/:id/undo',
  'POST /wiki/chat-drafts/:id/retry',
  'POST /wiki/chat-drafts/:id/seen',
  // Connecting a Feishu or DingTalk group, and changing or removing one (docs/feishu-bot-design.md §8.1, §8.3): each lets people in
  // the group start agents on the owner's machines, in the mode the owner chose.
  'POST /integrations/feishu/chats/confirm',
  'PATCH /integrations/feishu/chats/:id',
  'DELETE /integrations/feishu/chats/:id',
  'POST /integrations/dingtalk/chats/confirm',
  'PATCH /integrations/dingtalk/chats/:id',
  'DELETE /integrations/dingtalk/chats/:id',
  // Who can use the Feishu bot (docs/feishu-bot-design.md §14.1): opening it lets everyone the app is available to in
  // Feishu start agents on the owner's machines, in the workspace and mode chosen here.
  'PUT /integrations/feishu/access',
  // Agent-First Feishu setup handoff & one-click Orbit agent setup (docs/design/feishu-agent-setup.md §4.1):
  // reviewing, approving (with App Secret), or declining a staged setup code, and launching the Cloud Browser setup
  // session are the signed-in owner's own decisions, never a personal access token's or an acting session's.
  'POST /integrations/feishu/agent-setup',
  'GET /integrations/feishu/setup-sessions/:userCode',
  'POST /integrations/feishu/setup-sessions/:userCode/approve',
  'POST /integrations/feishu/setup-sessions/:userCode/deny',
  // And the DingTalk ones (docs/design/dingtalk-bot.md §10).
  'POST /integrations/dingtalk/agent-setup',
  'GET /integrations/dingtalk/setup-sessions/:userCode',
  'POST /integrations/dingtalk/setup-sessions/:userCode/approve',
  'POST /integrations/dingtalk/setup-sessions/:userCode/deny',
  // A scheduled task's two cards (docs/scheduled-tasks-design.md §4, §9.1): Create on a create card writes the schedule
  // and its envelope, Allow on an envelope card grows what it may do; Not now and Decline answer them. Each also refuses
  // a request carrying an acting session, SCHEDULE_DECISION_OWNER_CHANNEL_ONLY.
  'POST /schedule-requests/:id/allow',
  'POST /schedule-requests/:id/decline',
];
