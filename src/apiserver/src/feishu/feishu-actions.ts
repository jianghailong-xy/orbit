/**
 * The exhaustive allowlist of service methods a Feishu event may call (docs/feishu-bot-design.md §7.2, decision 1).
 * Feishu actions bypass JwtAuthGuard: feishu/feishu-router.ts calls services directly, as the app's account, with
 * `credential.kind = 'FEISHU'`. Anything not listed here is answered with an "Open in Orbit" link instead.
 *
 * feishu-actions.spec.ts pins it both ways: every entry names a method that exists, and every call the feishu module
 * makes on a service outside its own module is listed. A write enters the list together with the condition §7.2 puts
 * on it, in the task that adds the action (F2: createTurn, create, decideApproval — the last added by F2-1).
 */
export interface FeishuAllowedAction {
  /** The injected service's class name. */
  service: string;
  method: string;
  /** READ: it writes nothing. WRITE: it writes, and the action is recorded with credentialKind=FEISHU (§7.2). */
  access: 'READ' | 'WRITE';
  /** When §7.2 allows it. */
  condition: string;
}

export const FEISHU_ALLOWED_ACTIONS: readonly FeishuAllowedAction[] = [
  // "What needs me": the sessions waiting on the owner (§7.2, the read-only row).
  { service: 'PushService', method: 'needsYouSessions', access: 'READ', condition: 'Always: it reads the account’s own sessions, in a team those waiting on the member who asks.' },
  { service: 'PushService', method: 'unseenCards', access: 'READ', condition: 'In a team: the cards the member who asks answers in sessions hidden from them, by what is asked and who asks.' },
  // Reply to a session (§7.2, §7.3 1, §8.2): feishu/feishu-direct.service.ts, feishu/feishu-group.service.ts.
  {
    service: 'SessionsService',
    method: 'createTurn',
    access: 'WRITE',
    condition: 'The owner’s reply, in their direct messages, to a message that belongs to the session (an alert card or a chain of it);'
      + ' or a mention of the bot by an allowed sender inside a connected group’s topic that belongs to the session (§8.2), or anywhere in a group that follows it (§8.5).',
  },
  // The same message when the session has ended (§7.3 1, §8.2): feishu/feishu-direct.service.ts, feishu/feishu-group.service.ts.
  {
    service: 'SessionsService',
    method: 'resume',
    access: 'WRITE',
    condition: 'A message createTurn takes above, or a reply of someone else’s in a direct chain they opened (§14.2), when the session has'
      + ' ended: it revives the session with that turn, as the App does, and changes none of its settings. Never one in Trash.',
  },
  // Open a session (§7.2, §7.3 2, §8.2): feishu/feishu-direct.service.ts, feishu/feishu-group.service.ts.
  {
    service: 'SessionsService',
    method: 'create',
    access: 'WRITE',
    condition: 'The owner’s new direct message, in the app’s default workspace, with no permissionMode: the account’s default applies;'
      + ' or a top-level mention of the bot by an allowed sender in a connected group, in the route’s workspace and permissionMode (§8.2).',
  },
  // Stopping a group's work (§8.7): feishu/feishu-group.service.ts.
  {
    service: 'SessionsService',
    method: 'stopWork',
    access: 'WRITE',
    condition: 'The owner’s `/off` in a group, in a team an ADMIN’s, or a session that was being started when it came: the sessions the'
      + ' group started and the one it follows. None is deleted, and each goes on with its next message.',
  },
  // Answering a tool approval on a card (§7.2, §7.4; F2-1, feishu-card-actions.ts).
  {
    service: 'SessionsService',
    method: 'listApprovals',
    access: 'READ',
    condition: 'The owner’s click on an approval card: which approvals of the account’s session an answer could still reach.',
  },
  {
    service: 'SessionsService',
    method: 'decideApproval',
    access: 'WRITE',
    condition:
      'The owner’s click on Allow once or Deny of a tool-permission approval while approvalsInFeishu is on: only allow / deny, never'
      + ' rememberRules or startAfterCreate; recorded with credentialKind=FEISHU, the clicker’s open_id and the card’s message_id.'
      + ' Also the owner’s submitted answer form of an AskUserQuestion approval (F2-2), only in FULL detail: an allow with answers.',
  },
];

/**
 * Services the feishu module calls that are its own infrastructure rather than an action on the account's objects:
 * the database, its own services, the leader election. Calls on these are not actions and need no allowlist entry.
 */
export const FEISHU_INFRASTRUCTURE = [
  'PrismaService',
  'FeishuAppService',
  'FeishuInboxService',
  'FeishuLinkService',
  'FeishuRouter',
  'FeishuOutbound',
  'FeishuOwnerService',
  'FeishuChatRouteService',
  'FeishuDirectService',
  'FeishuGroupService',
  'FeishuCardActions',
  // A message's files, kept as attachments of the app's account (feishu-attachments.ts): the input of the create or
  // createTurn the message becomes, never an action of their own.
  'FeishuAttachments',
  'FilesService',
  // The alert cards' own machinery (push/feishu-transport.ts): a click draws the card it was made on (§7.4).
  'FeishuTransport',
  'ControlPlaneLeader',
  // Where the module hears that a session settled (FeishuFailures): it only listens.
  'RealtimeService',
  // The Agent-First setup handoff (docs/design/feishu-agent-setup.md): the module's own services, reached only from
  // the owner's JwtAuthGuard routes and the device-code poll, never from a Feishu event.
  'FeishuSetupSessionsService',
  'FeishuAgentSetupService',
] as const;

/**
 * Sources of the feishu module that act for the owner signed in to Orbit (JwtAuthGuard routes), not for a Feishu
 * event: what they call is the owner's own action, so they handle no FEISHU_ACTIONS entry. feishu-actions.spec.ts
 * holds them to it — the router never reaches them.
 */
export const FEISHU_OWNER_ROUTE_SOURCES = ['feishu-agent-setup.service.ts'] as const;

/**
 * Every action a Feishu event can take (docs/feishu-bot-design.md §1.3 2, §7.2; task F3-6): what it is, the branch the
 * router sends it down, the handler that takes it, the allowlisted service methods it calls (none: it writes only the
 * app's own Feishu rows, or nothing), and how what it names is held to the app's account. A reply alone (help, a
 * non-text message, a refusal) is not an action: it acts on nothing.
 *
 * feishu-actions.spec.ts pins it both ways: against the code — each handler exists and is reached from the router,
 * and the allowlisted calls a source makes are exactly those its actions list — and against feishu-isolation.pg.spec.ts,
 * which has a cross-account case `[isolation:<key>]` for every action, and no case for an action not listed here.
 */
export interface FeishuInboundAction {
  key: string;
  route: 'DIRECT_MESSAGE' | 'GROUP_MENTION' | 'CARD_ACTION' | 'BOT_REMOVED_FROM_CHAT' | 'SETTINGS';
  /** `<source file>#<method>`; the SETTINGS rows are the Orbit pages a Feishu action leads to, not events. */
  handler: string;
  /** `Service.method` of FEISHU_ALLOWED_ACTIONS. */
  calls: readonly string[];
  /** What the event names, and the account filter that reads it. In a team's app the sender is mapped to a member first
   *  (feishu-member.ts), and an open_id that maps to nobody reaches only `owner-code`. */
  scope: string;
}

export const FEISHU_ACTIONS: readonly FeishuInboundAction[] = [
  {
    key: 'owner-code', route: 'DIRECT_MESSAGE', handler: 'feishu-owner.service.ts#handleMessage', calls: [],
    scope: 'An owner code (also dropped when seen in a group): looked up by its hash and the app’s ownerId; another account’s code is no code. In a team, a member’s code makes the sender that member.',
  },
  {
    key: 'direct-reply', route: 'DIRECT_MESSAGE', handler: 'feishu-direct.service.ts#handleMessage', calls: ['SessionsService.createTurn', 'SessionsService.resume'],
    scope: 'root_id / parent_id: a feishu_thread row (the bot’s own receipts and answers have one too) or feishu_message row of this appId and ownerId; the turn is created as the app’s account. In a team it is the member’s, in a session they see.',
  },
  {
    key: 'direct-make-group', route: 'DIRECT_MESSAGE', handler: 'feishu-direct.service.ts#handleMessage', calls: [],
    scope: 'root_id / parent_id, read as direct-reply reads them; the group’s route row is the app’s own. In a team, only an ADMIN’s, for a session they see.',
  },
  {
    key: 'direct-switch', route: 'DIRECT_MESSAGE', handler: 'feishu-direct.service.ts#handleMessage', calls: [],
    scope: 'The link’s session id: a session of the app’s ownerId, not in Trash, and in a team one the sender sees; the chain made is the app’s own.',
  },
  {
    key: 'direct-start', route: 'DIRECT_MESSAGE', handler: 'feishu-direct.service.ts#handleMessage', calls: ['SessionsService.create'],
    scope: 'The app’s defaultWorkspaceId (in a team, the member’s own), read only as a workspace of the app’s ownerId (not deleted); otherwise no default.',
  },
  {
    key: 'direct-status', route: 'DIRECT_MESSAGE', handler: 'feishu-direct.service.ts#handleMessage', calls: ['PushService.needsYouSessions', 'PushService.unseenCards'],
    scope: 'Names nothing: the sessions waiting on the app’s ownerId, in a team on the member who asks.',
  },
  {
    key: 'direct-workspace-pick', route: 'CARD_ACTION', handler: 'feishu-direct.service.ts#handleCardAction', calls: [],
    scope: 'The button’s workspaceId: a workspace of the app’s ownerId, or answered as one that is gone. Its eventId: a message event of this appId that the clicker sent, put back in the inbox and routed afresh.',
  },
  {
    key: 'card-approval', route: 'CARD_ACTION', handler: 'feishu-card-actions.ts#answer',
    calls: ['SessionsService.listApprovals', 'SessionsService.decideApproval'],
    scope: 'The button’s approvalId: an approval whose session is the app’s ownerId’s, and in a team a card sent to the member who clicks, of a session they see; the card redrawn only from this appId’s own feishu_message.',
  },
  {
    key: 'card-question', route: 'CARD_ACTION', handler: 'feishu-card-actions.ts#answer',
    calls: ['SessionsService.listApprovals', 'SessionsService.decideApproval'],
    scope: 'As card-approval, for the AskUserQuestion approval the form names.',
  },
  {
    key: 'group-connect', route: 'GROUP_MENTION', handler: 'feishu-chat-route.service.ts#handleGroupMessage', calls: [],
    scope: 'The chat: the route row keyed (appId, chatId), the app’s own; its ticket is confirmed only by the app’s ownerId, in a team by the ADMIN whose open_id asked for it.',
  },
  {
    key: 'group-switch', route: 'GROUP_MENTION', handler: 'feishu-chat-route.service.ts#handleGroupMessage', calls: [],
    scope: 'The link’s session id, read as direct-switch reads it, by the bot’s owner or in a team an ADMIN; the chat: a confirmed route of this appId.',
  },
  {
    key: 'group-start', route: 'GROUP_MENTION', handler: 'feishu-group.service.ts#handleMention', calls: ['SessionsService.create'],
    scope: 'The chat: a confirmed route of this appId; the session opens as the route’s ownerId, in its workspace.',
  },
  {
    key: 'group-turn', route: 'GROUP_MENTION', handler: 'feishu-group.service.ts#handleMention', calls: ['SessionsService.createTurn', 'SessionsService.resume'],
    scope: 'The topic’s root_id: a feishu_thread row of this appId, the route’s ownerId and this chat; or the session the route of this appId follows. In a team, a session the sender sees.',
  },
  {
    key: 'group-power', route: 'GROUP_MENTION', handler: 'feishu-group.service.ts#power', calls: ['SessionsService.stopWork'],
    scope: 'The chat: the route row keyed (appId, chatId) of the app’s ownerId, by the bot’s owner or in a team an ADMIN; the sessions of this app’s'
      + ' feishu_thread rows for it and the one it follows, stopped only as sessions of that ownerId.',
  },
  {
    key: 'bot-removed', route: 'BOT_REMOVED_FROM_CHAT', handler: 'feishu-chat-route.service.ts#botRemoved', calls: [],
    scope: 'The chat: only the route rows of this appId.',
  },
  {
    key: 'settings-default-workspace', route: 'SETTINGS', handler: 'feishu-app.service.ts#change', calls: [],
    scope: 'Where the default workspace of direct-start is set: a workspace of the signed-in account, else 404.',
  },
];
