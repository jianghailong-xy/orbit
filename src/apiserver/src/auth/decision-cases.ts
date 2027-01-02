import { underEveryDrivePrefix } from '../drive/drive-routes';

/**
 * Who decides at each door in a team (docs/team-design.md §5): the roster of the rule in work-decisions.ts. Every route
 * that answers what was put to a person is named here exactly once: each that an agent is refused as its person's own
 * (OWNER_INTERACTIVE_ROUTES), and the others that take the same kind of answer. tenant-isolation-census.spec.ts holds
 * the lists to the routes the app mounts, both ways; a door added without a line here is red.
 *
 * decisions.pg.spec.ts sends each request of the first two lists to the production apiserver: as an ADMIN and as another
 * MEMBER, who are refused 403 NOT_IN_CHARGE with nothing written, and then as the one the work answers to, who is
 * answered and, in the first list, named in the column given here.
 *
 * Some of these doors take cards of more than one kind, and the kind says who answers: a card about the team's own
 * resources or settings, or a scheduled task that may land work, is its admins' (sessions/card-deciders.ts,
 * owner-requests/request-deciders.ts, schedules/schedule-card-deciders.ts), and a permission prompt is of the member whose
 * turn is running.
 */

/** Only the person the work answers to, and the column that then says who decided. */
export const IN_CHARGE: Readonly<Record<string, string>> = {
  'POST /tasks/:taskId/owner-confirmation': 'task_owner_decision.decided_by_id',
  'POST /tasks/:taskId/evidence/decision': 'task_evidence_decision.decided_by_id',
  'POST /sessions/:id/approvals/:approvalId/decision': 'approval.decided_by_id',
  'POST /account/approvals/:approvalId/decision': 'approval.decided_by_id',
  'POST /sessions/:id/merge': 'session.merge_requested_by_id',
  'POST /projects/:id/acceptance/confirmation': 'project_standard_set_confirmation.confirmed_by_id',
  'POST /projects/:id/start': 'project_standard_set_confirmation.confirmed_by_id',
  'POST /projects/:id/acceptance/criteria-decisions/:intentId': 'project_criteria_decision.decided_by_id',
  'POST /projects/:id/criteria/:criterionId/confirmations': 'project_criterion_confirmation.decided_by_id',
  'POST /projects/:id/criteria/:criterionId/confirmations/withdraw': 'project_criterion_confirmation.withdrawn_by_id',
  'POST /projects/:id/criteria/:criterionKey/move': 'activity.actor_id',
  'POST /projects/:id/done': 'project.done_by_id',
  'POST /projects/:id/done/decline': 'project_open_item.resolved_by_user_id',
  'POST /projects/:id/done-requests/:itemId/decline': 'project_open_item.resolved_by_user_id',
  'POST /projects/:id/open-items/:itemId/answer': 'project_open_item.resolved_by_user_id',
  'POST /projects/:id/open-items/:itemId/resolve': 'project_open_item.resolved_by_user_id',
  'POST /projects/:id/open-items/:itemId/accept': 'project_open_item.resolved_by_user_id',
  'POST /projects/:id/blockers/:blockerId/resolve': 'project_blocker.resolved_by_user_id',
  'POST /projects/:id/fuse/:episodeId/resume': 'project_fuse_episode.resumed_by_user_id',
  'POST /projects/:id/handoffs/:handoffId/decision': 'project_handoff_approval.decided_by_user_id',
  'POST /sessions/:id/task-moves/decision': 'project_handoff_approval.decided_by_user_id',
  'PATCH /projects/:id/landing-policy': 'project_landing_policy.confirmed_by_user_id',
  'POST /projects/:id/landings/:candidateId/approve': 'project_landing_candidate.decided_by_id',
  'POST /projects/:id/landings/:candidateId/decline': 'project_landing_candidate.decided_by_id',
  'POST /projects/:id/landings/:candidateId/cancel': 'project_landing_candidate.decided_by_id',
  'POST /projects/:id/landings/:candidateId/clear-injection': 'project_landing_candidate.injection_cleared_by_user_id',
  'POST /projects/:projectId/promotions/:promotionId/confirm': 'project_promotion.confirmed_by_user_id',
  'POST /projects/:projectId/promotions/:promotionId/decline': 'project_promotion.decided_by_id',
  'POST /projects/:projectId/promotions/:promotionId/cancel': 'project_promotion.decided_by_id',
  'POST /projects/:id/tasks/:taskId/integration/skip-merge-check': 'project_integration_job.skip_approved_by_user_id',
  'POST /projects/:id/tasks/:taskId/integration/stop': 'project_integration_job_event.actor_user_id',
  'POST /projects/:id/integration/jobs/:jobId/abandon': 'project_integration_job_event.actor_user_id',
  'POST /owner-requests/:id/done': 'owner_request.resolved_by_user_id',
  'POST /owner-requests/:id/decline': 'owner_request.resolved_by_user_id',
  'POST /owner-requests/:id/confirm-public-preview': 'owner_request.resolved_by_user_id',
  'POST /owner-requests/:id/create-wiki': 'owner_request.resolved_by_user_id',
  'POST /owner-requests/:id/reopen-project': 'owner_request.resolved_by_user_id',
  'POST /owner-requests/:id/apply-landing-policy': 'owner_request.resolved_by_user_id',
  'POST /owner-requests/:id/apply-settings': 'owner_request.resolved_by_user_id',
  'POST /schedule-requests/:id/allow': 'schedule_change_request.decided_by_user_id',
  'POST /schedule-requests/:id/decline': 'schedule_change_request.decided_by_user_id',
  ...Object.fromEntries([
    ...underEveryDrivePrefix('POST /drive/chats/:sessionId/groups/:groupId/apply').map((route) => [route, 'drive_chat_change_group.decided_by_id']),
    ...underEveryDrivePrefix('POST /drive/chats/:sessionId/questions/:questionId').map((route) => [route, 'drive_chat_question.decided_by_id']),
  ]),
  'POST /wiki/chat-drafts/:id/apply': 'wiki_chat_draft.decided_by_id',
  'POST /wiki/chat-drafts/:id/edit': 'wiki_chat_draft.decided_by_id',
  'POST /wiki/chat-drafts/:id/discard': 'wiki_chat_draft.decided_by_id',
};

/** Theirs as well, and why no column says who pressed. */
export const IN_CHARGE_UNNAMED: ReadonlyArray<{ why: string; routes: readonly string[] }> = [
  {
    why: 'how their work runs and who may reply in it, changed whenever they like: a setting, which answers nobody',
    routes: [
      'POST /projects/:id/pause',
      'POST /projects/:id/resume',
      'POST /projects/:id/sessions/complete',
      'PATCH /projects/:id/integration',
      'POST /sessions/:id/guests',
      'DELETE /sessions/:id/guests/:userId',
    ],
  },
  {
    why: 'has the work looked at or done again, and settles nothing',
    routes: [
      'POST /tasks/:taskId/evidence/:revision/restart',
      'POST /projects/:id/integration/observe',
      'POST /wiki/chat-drafts/:id/retry',
      'POST /wiki/chat-drafts/:id/seen',
    ],
  },
  {
    why: 'takes back an answer, whose row keeps who gave it',
    routes: [
      'POST /wiki/chat-drafts/:id/undo',
      ...underEveryDrivePrefix('POST /drive/chats/:sessionId/groups/:groupId/undo'),
    ],
  },
];

/**
 * The team's admins', whoever's work asks: what widens access to its runners, agents, secrets, settings and Feishu app, and
 * what takes work out of it.
 */
export const ADMINS: readonly string[] = [
  'POST /owner-requests/:id/secret',
  'POST /owner-requests/:id/secret/cancel',
  'POST /owner-requests/:id/secret/revoke',
  'POST /owner-requests/:id/apply',
  'POST /owner-requests/:id/apply-account-settings',
  'POST /owner-requests/:id/git-identity',
  'POST /account-secrets',
  'PUT /account-secrets/:id',
  'DELETE /account-secrets/:id',
  'POST /account-secrets/grants/:id/revoke',
  'POST /account/move-requests/:id/approve',
  'POST /account/move-requests/:id/decline',
  'POST /account/join-requests/:id/approve',
  'POST /account/join-requests/:id/decline',
  'POST /runners/device/:userCode/approve',
  'POST /runners/device/:userCode/deny',
  'POST /integrations/feishu/chats/confirm',
  'PATCH /integrations/feishu/chats/:id',
  'DELETE /integrations/feishu/chats/:id',
  'POST /integrations/dingtalk/chats/confirm',
  'PATCH /integrations/dingtalk/chats/:id',
  'DELETE /integrations/dingtalk/chats/:id',
  'POST /integrations/dingtalk/agent-setup',
  'POST /integrations/dingtalk/setup-sessions/:userCode/approve',
  'POST /integrations/dingtalk/setup-sessions/:userCode/deny',
  'PUT /integrations/feishu/access',
  'POST /integrations/feishu/agent-setup',
  'POST /integrations/feishu/setup-sessions/:userCode/approve',
  'POST /integrations/feishu/setup-sessions/:userCode/deny',
  'POST /services/:id/visibility',
  'PUT /services/:id/secrets/:name',
  'DELETE /services/:id/secrets/:name',
  'POST /previews/grant',
  'POST /projects/:id/landings/:candidateId/hold',
  'POST /landing-holds/:id/approve',
  'POST /landing-holds/:id/decline',
  'POST /landing-holds/:id/extend',
  'POST /landing-holds/:id/merge-first',
];

/** An agent is refused these too, and a team asks for no one member there: why. */
export const ANY_MEMBER: ReadonlyArray<{ why: string; routes: readonly string[] }> = [
  {
    why: 'only reads, and what it says of a piece of work is for whoever sees the work',
    routes: [
      'GET /account/approvals',
      'GET /account-secrets',
      'GET /account-secrets/grants',
      'GET /integrations/feishu/setup-sessions/:userCode',
      'GET /integrations/dingtalk/setup-sessions/:userCode',
      'GET /projects/:id/acceptance/criteria-decisions/pending',
      'GET /projects/:id/done-check',
      'GET /sessions/:id/guests',
      'GET /sessions/:id/guests/suggestions',
      'POST /wiki/chat-drafts/:id/check',
    ],
  },
  {
    why: 'starts what a member may send or start anyway, before its turn in the queue or below a free-space floor',
    routes: [
      'POST /sessions/:id/run-now',
      'POST /sessions/:id/start-anyway',
    ],
  },
  {
    why: "gives a branch back to everybody: an admin's, and also the one's in charge of the project that holds it (projects/landing-hold-access.pg.spec.ts)",
    routes: ['POST /landing-holds/:id/release'],
  },
  {
    why: "makes a chat of the presser's own, or hands a failed sync to one",
    routes: [
      'POST /wiki/spaces/:id/chats',
      ...underEveryDrivePrefix('POST /drive/chats'),
      ...underEveryDrivePrefix('POST /drive/syncs/:id/fix'),
    ],
  },
  {
    // The guide's card to send a message again asks for the one in charge of that session as well (help/help-ask-team.pg.spec.ts).
    why: "in the presser's own conversation with the guide, which nobody else opens",
    routes: [
      'POST /help/ask/:id/checks',
      'POST /help/ask/:id/checks/:checkId/send',
      'POST /help/ask/:id/checks/:checkId/discard',
      'POST /help/ask/:id/actions/:actionId/approve',
      'POST /help/ask/:id/actions/:actionId/dismiss',
      'POST /help/ask/:id/feedback/:feedbackId',
      'POST /help/ask/:id/feedback/:feedbackId/updates/:updateId/read',
      'POST /help/ask/:id/feedback/:feedbackId/replies',
      'POST /help/ask/:id/replies/:replyId',
    ],
  },
  {
    why: "gives a person's own account its free credit for Orbit models, and is refused in every team",
    routes: ['POST /orbit-models/credit'],
  },
  {
    why: "keeps the team's wiki, which is the whole team's to review, plan and build (docs/team-design.md §6.3)",
    routes: [
      'POST /wiki/entries/:id/reject',
      'POST /wiki/entries/:id/confirm',
      'POST /wiki/changesets/:id/decide',
      'POST /wiki/changesets/:id/revert',
      'POST /wiki/spaces/:id/verifications/reopen',
      'POST /wiki/spaces/:id/workspaces',
      'DELETE /wiki/spaces/:id/workspaces/:workspaceId',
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
      'POST /wiki/doc-versions/:id/restore',
    ],
  },
];
