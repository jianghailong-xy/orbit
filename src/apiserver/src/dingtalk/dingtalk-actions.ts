/**
 * The exhaustive list of service methods a DingTalk message or card click may call (docs/design/dingtalk-bot.md §3.3), as feishu-actions.ts
 * is Feishu's. Messages bypass JwtAuthGuard: dingtalk-router.ts hands them straight to a service, as the app's account,
 * with `credential.kind = 'DINGTALK'`.
 *
 * dingtalk-actions.spec.ts pins it both ways: every entry names a method that exists, and every call the module makes on a
 * service outside its own is listed.
 */
export interface DingTalkAllowedAction {
  /** The injected service's class name. */
  service: string;
  method: string;
  /** When it may be called. */
  condition: string;
}

export const DINGTALK_ALLOWED_ACTIONS: readonly DingTalkAllowedAction[] = [
  {
    service: 'SessionsService',
    method: 'create',
    condition: 'The owner’s direct message that starts a session (§5, rules 3 and 5), in the app’s default workspace or the'
      + ' account’s only one, with no permissionMode: the account’s default applies. On the model the owner chose in Settings, if they chose one. Or a mention in a connected group, by its owner or someone they allowed,'
      + ' in the group’s workspace and permission mode and within its limits.',
  },
  {
    service: 'SessionsService',
    method: 'createTurn',
    condition: 'The owner’s direct message that quotes a message of the session (rule 1), or that continues the chat’s'
      + ' current session, live or switched to, while no other has posted (rule 4). In a connected group, only a quote, by the same people as above.',
  },
  {
    service: 'SessionsService',
    method: 'resume',
    condition: 'A quoting message createTurn takes above, or the first after `/switch`, when the session has ended: it revives the session with that turn, as'
      + ' the App does, and changes none of its settings. Never one in Trash.',
  },
  {
    service: 'SessionsService',
    method: 'stopWork',
    condition: 'The owner’s `/off` in a group (§5.1): the sessions the group started, and the one it follows. None is deleted, and each goes on with its next message.',
  },
  {
    service: 'SessionsService',
    method: 'listApprovals',
    condition: 'Before a click decides: whether the approval on its card is still asked.',
  },
  {
    service: 'SessionsService',
    method: 'decideApproval',
    condition: 'The bound owner’s click, by the callback’s outer userId and corpId, on Allow once or Deny of a card of this app,'
      + ' for a tool call, while “Answer approvals in DingTalk” is on (§4): a plain allow or deny. Never from typed text.',
  },
];

/** Services the module calls that are its own machinery rather than an action on the account's objects. */
export const DINGTALK_INFRASTRUCTURE = [
  'PrismaService',
  'ControlPlaneLeader',
  'DingTalkAlerts',
  'DingTalkAppService',
  'DingTalkCardActions',
  'DingTalkChatRouteService',
  'DingTalkClient',
  'DingTalkDirectService',
  'DingTalkGroupService',
  'DingTalkImages',
  'DingTalkInboxService',
  'DingTalkLimiter',
  'DingTalkLinkService',
  'DingTalkOutboxService',
  'DingTalkOwnerService',
  'DingTalkProgress',
  'DingTalkRouter',
  // Agent-first setup (§10), reached from the owner's HTTP routes and never from a message.
  'DingTalkSetupSessionsService',
  'DingTalkAgentSetupService',
  // Where DingTalkImages keeps a message's pictures, as attachments of the app's ownerId.
  'FilesService',
  // Where the module hands its own alerts in, and nothing it asks on a message's behalf.
  'PushService',
  // Where the module hears that a session settled (DingTalkFailures) and what a turn writes (DingTalkProgress): it only listens.
  'RealtimeService',
  // What a Stream connection (dingtalk-stream.ts) hands its frames to: the link's own callbacks.
  'StreamHandlers',
] as const;

/**
 * Files whose calls answer the signed-in owner's HTTP request, not a DingTalk message: the list above does not cover them. Nor does it
 * see `checkedSessionModel` (dingtalk-session-model.ts), which the settings hand SessionsService to: it reads whether a start resolves.
 */
export const DINGTALK_OWNER_ROUTE_SOURCES: readonly string[] = ['dingtalk-agent-setup.service.ts'];

/**
 * Every action a DingTalk message or card click can take: the handler that takes it, the listed methods it calls (none: it writes only
 * the app's own DingTalk rows), and how what it names is held to the app's account. A line back in the chat is not one.
 *
 * dingtalk-actions.spec.ts holds it against the code, and against the module's pg specs, which have a cross-account case
 * `[isolation:<key>]` for each.
 */
export interface DingTalkInboundAction {
  key: string;
  /** `<source file>#<method>`. */
  handler: string;
  /** `Service.method` of DINGTALK_ALLOWED_ACTIONS. */
  calls: readonly string[];
  /** What the message names, and the account filter that reads it. */
  scope: string;
}

export const DINGTALK_ACTIONS: readonly DingTalkInboundAction[] = [
  {
    key: 'connect-code', handler: 'dingtalk-owner.service.ts#handleDirect', calls: [],
    scope: 'A connect code: looked up by its hash and this app; another account’s code is no code.',
  },
  {
    key: 'group-code', handler: 'dingtalk-owner.service.ts#handleGroup', calls: [],
    scope: 'A connect code seen in a group: dropped by its hash and this app.',
  },
  {
    key: 'start', handler: 'dingtalk-direct.service.ts#start', calls: ['SessionsService.create'],
    scope: 'Names nothing: the app’s default workspace, read only as a workspace of the app’s ownerId, or that account’s only one,'
      + ' and the app’s model for new sessions, whose key or pool `create` resolves as that account’s.'
      + ' In a group, the workspace of this app’s dingtalk_chat_route row for it.',
  },
  {
    key: 'connect-group', handler: 'dingtalk-group.service.ts#sendLink', calls: [],
    scope: 'The message’s group: a dingtalk_chat_route row of this app, and a link sent to the app’s bound owner. Only that'
      + ' account confirms it.',
  },
  {
    key: 'make-group', handler: 'dingtalk-group.service.ts#make', calls: [],
    scope: 'The quoted message’s session, or the chat’s current one, as for `continue`: read only as a session of the app’s ownerId. Also called by'
      + ' runner-api/session-chat-group.service.ts, for the session whose agent the owner’s message asked for a group. The'
      + ' group is a dingtalk_chat_route row of this app.',
  },
  {
    key: 'switch', handler: 'dingtalk-direct.service.ts#planSwitch', calls: [],
    scope: 'The session of the link: read only as a session of the app’s ownerId, and in a team only one the whole team sees or the chat has'
      + ' already. It becomes a dingtalk_thread row of this app and chat.',
  },
  {
    key: 'switch-group', handler: 'dingtalk-group.service.ts#planSwitch', calls: [],
    scope: 'The session of the link, read as for `switch`, from the bound owner alone. It becomes the session of this app’s'
      + ' dingtalk_chat_route row for the group.',
  },
  {
    key: 'power-group', handler: 'dingtalk-direct.service.ts#stopGroup', calls: ['SessionsService.stopWork'],
    scope: 'The message’s group: this app’s dingtalk_chat_route row for it, from the bound owner alone. The sessions are those of this app’s'
      + ' dingtalk_thread rows for the group and the one the group follows, read only as sessions of the app’s ownerId.',
  },
  {
    key: 'continue', handler: 'dingtalk-direct.service.ts#continue', calls: ['SessionsService.createTurn', 'SessionsService.resume'],
    scope: 'The quoted message’s id: a dingtalk_message row of this app and chat. Unquoted, the chat’s dingtalk_thread rows of'
      + ' this app; in a group that follows a session, that session, which its owner chose from their own. The turn is written as the app’s ownerId, so a session of another account is not found.',
  },
  {
    key: 'card', handler: 'dingtalk-card-actions.ts#decide', calls: ['SessionsService.decideApproval', 'SessionsService.listApprovals'],
    scope: 'The card’s outTrackId: a dingtalk_outbox row of this app. Its approval is read only as one of the app’s ownerId.',
  },
];
