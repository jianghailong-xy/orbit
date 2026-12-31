/**
 * The Feishu bot integration (docs/feishu-bot-design.md): each account connects its own Feishu (Lark)
 * self-built app. What the account's settings and the administrators' switch answer, shared by the
 * apiserver and the clients.
 */

/** Which open platform an app lives on: Feishu (open.feishu.cn) or Lark (open.larksuite.com). */
export const FEISHU_PLATFORMS = ['FEISHU', 'LARK'] as const;
export type FeishuPlatform = (typeof FEISHU_PLATFORMS)[number];

/** The open platform each platform's apps are made and called on (§4.1). */
export const FEISHU_OPEN_PLATFORM_ORIGINS: Readonly<Record<FeishuPlatform, string>> = {
  FEISHU: 'https://open.feishu.cn',
  LARK: 'https://open.larksuite.com',
};

/** What an alert card carries (§6.4): the titles only, or the details as well, the default. */
export const FEISHU_MESSAGE_DETAILS = ['TITLES_ONLY', 'FULL'] as const;
export type FeishuMessageDetail = (typeof FEISHU_MESSAGE_DETAILS)[number];

/** The longest App ID and App Secret a save takes. Feishu's own are far shorter. */
export const FEISHU_APP_ID_MAX_LENGTH = 128;
export const FEISHU_APP_SECRET_MAX_LENGTH = 256;

/** The App ID format Feishu's SDK and Orbit's link service require: `cli_` followed by 16 hex digits. */
export const FEISHU_SDK_APP_ID_RE = /^cli_[0-9a-fA-F]{16}$/;

/**
 * The account's app, as `GET /api/integrations/feishu` and every write answer it. Never the App Secret in
 * any form: only whether one is saved, and whether the server can still decrypt it.
 */
export interface FeishuAppSettings {
  platform: FeishuPlatform;
  appId: string;
  hasSecret: boolean;
  /**
   * A secret is saved and the current `PROVIDER_SECRET_KEY` cannot decrypt it, so Orbit cannot reach Feishu
   * as this app until the App Secret is entered again (§4.1).
   */
  secretUnreadable: boolean;
  /** The app's own switch: off, Orbit neither connects it nor sends through it. */
  enabled: boolean;
  messageDetail: FeishuMessageDetail;
  approvalsInFeishu: boolean;
  /** "Show Orbit in Feishu" (§15.2): off, the owner's cards and replies carry no Open in Orbit button and no Orbit link. */
  showOrbit: boolean;
  /** "Send alerts to Feishu": off (the default), Orbit sends the owner no alert cards in Feishu. */
  alertsInFeishu: boolean;
  defaultWorkspaceId: string | null;
  /** The owner's open_id in this app and their name, once bound (§5). */
  ownerOpenId: string | null;
  ownerName: string | null;
  botName: string | null;
  lastConnectedAt: string | null;
  lastEventAt: string | null;
  /** The last failure as Feishu worded it, with its code; never a credential. */
  lastError: string | null;
  /** How many apiserver replicas hold a live long connection of this app now (§4.4): one per replica when all is well. */
  connectedReplicas: number;
  /** Who can use the bot, and the settings of the sessions other people start (§14.1). */
  access: FeishuAccessSettings;
  createdAt: string;
  updatedAt: string;
}

/**
 * Who can use the bot (§14.1): only the owner (`OWNER_ONLY`, the default, what every app did before), or everyone the
 * app is available to in Feishu (`AVAILABILITY_SCOPE`), as Feishu's developer console sets that availability.
 */
export const FEISHU_ACCESS_MODES = ['OWNER_ONLY', 'AVAILABILITY_SCOPE'] as const;
export type FeishuAccessMode = (typeof FEISHU_ACCESS_MODES)[number];

/** What a new app reads back (§14.1): only the owner; others' sessions in Auto, 1 / 10 each, 3 / 50 together. */
export const FEISHU_OPEN_DEFAULTS = {
  permissionMode: 'auto',
  maxRunningPerPerson: 1,
  sessionsPerDayPerPerson: 10,
  maxRunningTotal: 3,
  sessionsPerDayTotal: 50,
} as const;

/** The access part of the app, as `GET /api/integrations/feishu` answers it. */
export interface FeishuAccessSettings {
  mode: FeishuAccessMode;
  /** Where sessions other people start open; null until chosen, and when that workspace was removed. */
  workspaceId: string | null;
  /** A PermissionMode value. */
  permissionMode: string;
  /** Sessions one person may have PENDING or RUNNING at a time, and start since midnight UTC (§14.4). */
  maxRunningPerPerson: number;
  sessionsPerDayPerPerson: number;
  /** The same, for everyone together. */
  maxRunningTotal: number;
  sessionsPerDayTotal: number;
}

/**
 * `PUT /api/integrations/feishu/access` (owner channel: a personal access token is refused). `mode` is required; a field
 * left out keeps what is saved. `AVAILABILITY_SCOPE` needs a workspace of the account's, given or already saved.
 */
export interface FeishuAccessChange {
  mode: FeishuAccessMode;
  workspaceId?: string | null;
  permissionMode?: string;
  maxRunningPerPerson?: number;
  sessionsPerDayPerPerson?: number;
  maxRunningTotal?: number;
  sessionsPerDayTotal?: number;
}

/** The 400 an access save answers when it would open the bot with no workspace for others' sessions. Nothing is written. */
export const FEISHU_OPEN_WORKSPACE_REQUIRED = 'FEISHU_OPEN_WORKSPACE_REQUIRED';
export const FEISHU_OPEN_WORKSPACE_REQUIRED_MESSAGE =
  'Choose the workspace that sessions other people start open in before opening the bot to them.';

/** The 400 an access save answers in a team, whose bot serves its members and nobody else (docs/team-design.md §8.2). */
export const FEISHU_TEAM_MEMBERS_ONLY = 'FEISHU_TEAM_MEMBERS_ONLY';
export const FEISHU_TEAM_MEMBERS_ONLY_MESSAGE =
  "A team's bot serves only the team's members. Invite people to the team to let them use it.";

/** `GET /api/integrations/feishu`, and what `PUT`, `PATCH` and `DELETE` answer. */
export interface FeishuIntegration {
  /** Whether this server lets accounts connect Feishu bots: the administrators' switch (§4.1). */
  allowed: boolean;
  /** The account's app; null while it has none. */
  app: FeishuAppSettings | null;
  /**
   * Whether the account has a ready Orbit Cloud managed runner with Cloud Browser enabled and a runnable workspace,
   * so one-click "Set up with Orbit agent" can drive the Feishu developer console directly (docs/design/feishu-agent-setup.md D1).
   */
  agentSetupReady?: boolean;
}

/** `PUT /api/integrations/feishu`: connect an app, or replace the one connected. Every field is required. */
export interface FeishuAppConnect {
  platform: FeishuPlatform;
  appId: string;
  appSecret: string;
}

/** `PATCH /api/integrations/feishu`: what an account changes on the app it has. */
export interface FeishuAppChange {
  enabled?: boolean;
  /** How much an alert card carries (§6.4). Details are stored on Feishu's servers once sent. */
  messageDetail?: FeishuMessageDetail;
  /** Whether a tool approval's card has Allow once and Deny (§7.2). Off, it has only Open in Orbit. */
  approvalsInFeishu?: boolean;
  /** "Show Orbit in Feishu" (§15.2). Off, no card or reply to the owner has Open in Orbit or an Orbit link. */
  showOrbit?: boolean;
  /** "Send alerts to Feishu". Off, no alert card (approvals, finished or failed sessions, owner items, other alerts) is sent. */
  alertsInFeishu?: boolean;
  /** Where a session started from the owner's direct messages opens (§7.3); null clears it. */
  defaultWorkspaceId?: string | null;
}

/**
 * Why a `PUT` saved nothing (400): Feishu would not trade the credentials for a tenant_access_token
 * (`FEISHU_CREDENTIALS_REJECTED`, with Feishu's own code and message), or it could not be reached at all
 * (`FEISHU_UNREACHABLE`, with neither).
 */
export const FEISHU_CREDENTIAL_REFUSALS = ['FEISHU_CREDENTIALS_REJECTED', 'FEISHU_UNREACHABLE'] as const;
export type FeishuCredentialRefusalCode = (typeof FEISHU_CREDENTIAL_REFUSALS)[number];

export interface FeishuCredentialRefusal {
  code: FeishuCredentialRefusalCode;
  message: string;
  feishuCode: number | null;
  feishuMsg: string | null;
}

/** The 409 a `PUT` answers when another account of this server already connected the App ID (§4.1). */
export const FEISHU_APP_TAKEN = 'FEISHU_APP_TAKEN';
export const FEISHU_APP_TAKEN_MESSAGE = 'This Feishu app is already connected to another Orbit account.';

/** The 403 a `PUT` answers while the administrators' switch is off. */
export const FEISHU_NOT_ALLOWED = 'FEISHU_NOT_ALLOWED';
export const FEISHU_NOT_ALLOWED_MESSAGE = 'An administrator has turned off Feishu bots on this Orbit server.';

/** `GET` and `PUT /api/admin/integrations/feishu`. */
export interface FeishuAdminSettings {
  /** "Allow accounts to connect Feishu bots": on unless an administrator turned it off. */
  allowed: boolean;
  /** The apps accounts have connected, and how many of them are switched on: each is a connection per replica (§4.4). */
  connectedApps: number;
  enabledApps: number;
}

/** `PUT /api/admin/integrations/feishu`'s body. */
export interface FeishuAdminChange {
  allowed: boolean;
}

/**
 * What the app needs in the developer console (§4.2): the permissions it is granted, and what it subscribes
 * to over the long connection. Named as Feishu names them, so they can be copied into the console as they are.
 * It never asks to read every message of a group: only messages that @mention the bot reach Orbit.
 */
export const FEISHU_APP_SCOPES = [
  'im:message:send_as_bot',
  'im:message.p2p_msg:readonly',
  'im:message.group_at_msg:readonly',
  'im:message:readonly',
  'im:chat:readonly',
  'im:chat:create',
  'contact:user.base:readonly',
  'application:application:self_manage',
] as const;
export const FEISHU_APP_EVENTS = ['im.message.receive_v1', 'im.chat.member.bot.deleted_v1'] as const;
export const FEISHU_APP_CALLBACKS = ['card.action.trigger'] as const;

/**
 * The owner's identity (§5): who in the app's tenant the account is. A one-time code generated in Settings →
 * Feishu, sent to the bot in a direct message, makes its sender the owner.
 */
export const FEISHU_CONNECT_CODE_LENGTH = 8;
export const FEISHU_CONNECT_CODE_TTL_MINUTES = 10;

/** `POST /api/integrations/feishu/connect-codes`: the code, once, when it stops working, and the link to the bot's chat. */
export interface FeishuConnectCode {
  code: string;
  expiresAt: string;
  /** A Feishu (or Lark) applink that opens a direct message with the bot. */
  applink: string;
}

/** Where each platform's applinks open (§5.1). */
export const FEISHU_APPLINK_ORIGINS: Readonly<Record<FeishuPlatform, string>> = {
  FEISHU: 'https://applink.feishu.cn',
  LARK: 'https://applink.larksuite.com',
};

/** The applink that opens a direct message with an app's bot. */
export function feishuBotApplink(platform: FeishuPlatform, appId: string): string {
  return `${FEISHU_APPLINK_ORIGINS[platform]}/client/bot/open?appId=${encodeURIComponent(appId)}`;
}

/** The 404 an owner route answers while the account has no app. */
export const FEISHU_NO_APP_MESSAGE = 'No Feishu app is connected to this account.';

/** The 409 `POST /api/integrations/feishu/test` answers while no owner is connected. */
export const FEISHU_NO_OWNER = 'FEISHU_NO_OWNER';
export const FEISHU_NO_OWNER_MESSAGE =
  'Nobody is connected as the owner of this Feishu app yet, so there is no one to send a test message to. Connect your Feishu account first.';

/** `POST /api/integrations/feishu/test`: Feishu accepted the message for the owner. */
export interface FeishuTestMessageResult {
  sent: true;
}

/**
 * Group chats connected to Orbit (§8.1, §8.3). The owner sends `@<bot> connect` in a group; the bot sends the owner, in
 * their direct chat with it, a card (§15.1) whose button opens Orbit's confirm page with a one-time ticket, where the owner chooses the workspace, the permission
 * mode, who may start sessions and two limits. Confirming is an owner-channel action: a personal access token is refused.
 */
export const FEISHU_CONNECT_GROUP_PATH = '/settings/integrations/feishu/connect-group';
/** How long the card's ticket works. */
export const FEISHU_CHAT_TICKET_TTL_MINUTES = 30;

/** The limits a route takes, and what the confirm page starts from. */
export const FEISHU_CHAT_MAX_CONCURRENT_LIMIT = 100;
export const FEISHU_CHAT_SESSIONS_PER_DAY_LIMIT = 10_000;
export const FEISHU_CHAT_DEFAULT_MAX_CONCURRENT = 2;
export const FEISHU_CHAT_DEFAULT_SESSIONS_PER_DAY = 20;
/** The most people a route may name as allowed senders. */
export const FEISHU_CHAT_ALLOWED_MAX = 200;

/**
 * Where a group's route came from (§14.2): the owner's connect (`CONNECT`), or the first mention of the bot in an
 * unconnected internal group while the bot was open (`OPEN_ACCESS`), which uses the app's access settings.
 */
export const FEISHU_CHAT_ROUTE_SOURCES = ['CONNECT', 'OPEN_ACCESS'] as const;
export type FeishuChatRouteSource = (typeof FEISHU_CHAT_ROUTE_SOURCES)[number];

/** Why a confirmed route is off: the bot was removed from the group, or the owner switched it off. */
export const FEISHU_CHAT_DISABLED_REASONS = ['BOT_REMOVED', 'OWNER'] as const;
export type FeishuChatDisabledReason = (typeof FEISHU_CHAT_DISABLED_REASONS)[number];

/** The session a group follows (§8.5). Its title is null once it is gone, or when the reader does not see it in a team. */
export interface FeishuChatFollows {
  id: string;
  title: string | null;
}

/**
 * One group, as `GET /api/integrations/feishu/chats` and the writes answer it: a connected group, or one that uses the
 * settings above (`source` OPEN_ACCESS), whose workspace and permission mode are then empty and whose limits unused.
 */
export interface FeishuChatRoute {
  id: string;
  chatId: string;
  chatName: string | null;
  source: FeishuChatRouteSource;
  /** Who used the group first, and when: set on an OPEN_ACCESS row. */
  firstUsedByOpenId: string | null;
  firstUsedByName: string | null;
  firstUsedAt: string | null;
  /** Sessions started from the group since midnight UTC. */
  sessionsToday: number;
  workspaceId: string;
  /** A PermissionMode value. */
  permissionMode: string;
  /** The one session the group follows; null for a group whose messages start sessions. */
  followsSession: FeishuChatFollows | null;
  /** Who may start sessions; empty means everyone in the group. The owner always may. */
  allowedOpenIds: string[];
  maxConcurrentSessions: number;
  sessionsPerDay: number;
  enabled: boolean;
  disabledReason: FeishuChatDisabledReason | null;
  confirmedAt: string;
  updatedAt: string;
}

/** A group waiting to be confirmed with the ticket the confirm page was opened with. */
export interface FeishuChatPending {
  chatId: string;
  chatName: string | null;
  expiresAt: string;
  /** The group is already connected: confirming replaces its settings. */
  connected: boolean;
  /** Set when the group follows a session (§8.5): connecting it again changes only who may instruct it. */
  follows: { session: FeishuChatFollows; workspaceId: string; permissionMode: string } | null;
  /** The open_id of whoever asked for the link: alone on the list, nobody else may send work. */
  askedBy: string;
  /**
   * The people in the group other than the owner, by name, to choose the allowed senders from (§8.1); null when Feishu
   * would not say who is in it. The owner may always start sessions.
   */
  members: FeishuChatMember[] | null;
}

/** One person in a group, as the confirm page offers them. */
export interface FeishuChatMember {
  openId: string;
  /** Null when Feishu gave no name. */
  name: string | null;
}

/** `GET /api/integrations/feishu/chats[?ticket=…]`: the confirmed groups and those using the settings above, and the ticket's group when one was given and is live. */
export interface FeishuChatRoutes {
  routes: FeishuChatRoute[];
  pending: FeishuChatPending | null;
}

/**
 * `POST /api/integrations/feishu/chats/confirm`. A group that starts sessions needs every field; one that follows a session
 * takes the ticket and `allowedOpenIds`, and leaves the rest as they are.
 */
export interface FeishuChatConfirm {
  ticket: string;
  workspaceId?: string;
  permissionMode?: string;
  allowedOpenIds: string[];
  maxConcurrentSessions?: number;
  sessionsPerDay?: number;
}

/** `PATCH /api/integrations/feishu/chats/:id`: every field optional. A group using the settings above takes `enabled` only. */
export interface FeishuChatChange {
  enabled?: boolean;
  permissionMode?: string;
  allowedOpenIds?: string[];
  maxConcurrentSessions?: number;
  sessionsPerDay?: number;
}

/** The 409 a confirm answers when its ticket is unknown, used, expired, or was issued to someone no longer the owner. */
export const FEISHU_CHAT_TICKET_INVALID = 'FEISHU_CHAT_TICKET_INVALID';
export const FEISHU_CHAT_TICKET_INVALID_MESSAGE =
  'This link to connect a group has expired or was already used. Send "@bot connect" in the group again for a new one.';
/** The 409 switching a route back on answers while the bot is no longer in the group. */
export const FEISHU_CHAT_BOT_REMOVED = 'FEISHU_CHAT_BOT_REMOVED';
export const FEISHU_CHAT_BOT_REMOVED_MESSAGE =
  'The bot was removed from this group. Add it back and send "@bot connect" in the group to connect it again.';
/** The 400 changing anything but the switch of a group that uses the app's settings answers (§14.2). */
export const FEISHU_CHAT_USES_APP_SETTINGS_MESSAGE =
  'This group uses the settings of "Who can use the bot". To give it its own, send "@bot connect" in the group.';
/** The 400 a confirm without them answers for a group that starts sessions. */
export const FEISHU_CHAT_PLACE_REQUIRED_MESSAGE = 'Choose the workspace, the permission mode and the limits for this group.';
/** The 404 a route answers for a group the account has not connected. */
export const FEISHU_CHAT_NOT_FOUND_MESSAGE = 'No such connected group.';

/**
 * Catalog keys for the shared Feishu refusal constants above, so human edges (`HumanErrorLocaleFilter`
 * and Feishu `refusalWords`) localize them while thrown `HttpException`s keep canonical English `message`.
 */
export const FEISHU_REFUSAL_ERROR_KEYS = {
  [FEISHU_OPEN_WORKSPACE_REQUIRED]: 'server.errFeishuOpenWorkspaceRequired',
  [FEISHU_APP_TAKEN]: 'server.errFeishuAppTaken',
  [FEISHU_NOT_ALLOWED]: 'server.errFeishuNotAllowed',
  [FEISHU_NO_OWNER]: 'server.errFeishuNoOwner',
  [FEISHU_CHAT_TICKET_INVALID]: 'server.errFeishuChatTicketInvalid',
  [FEISHU_CHAT_BOT_REMOVED]: 'server.errFeishuChatBotRemoved',
  NO_APP: 'server.errFeishuNoApp',
  CHAT_USES_APP_SETTINGS: 'server.errFeishuChatUsesAppSettings',
  CHAT_NOT_FOUND: 'server.errFeishuChatNotFound',
  CHAT_PLACE_REQUIRED: 'server.errFeishuChatPlaceRequired',
} as const;

/**
 * Agent-First Feishu setup handoff (docs/design/feishu-agent-setup.md): secret-free device-code staging.
 * An agent submits `{ platform, appId }` with no Orbit credential and receives an approval link plus a scoped
 * read-only `pollToken`. The signed-in owner opens the link, verifies the code and App ID, pastes App Secret directly
 * into Orbit's masked `OWNER_INTERACTIVE` form, and clicks Approve & connect.
 */
export const FEISHU_SETUP_SESSION_STATUSES = ['PENDING', 'APPROVED', 'DENIED', 'EXPIRED'] as const;
export type FeishuSetupSessionStatus = (typeof FEISHU_SETUP_SESSION_STATUSES)[number];

export const FEISHU_SETUP_POLL_STATUSES = ['PENDING', 'APPROVED', 'DENIED', 'EXPIRED', 'REPLACED'] as const;
export type FeishuSetupPollStatus = (typeof FEISHU_SETUP_POLL_STATUSES)[number];

export const FEISHU_SETUP_OWNER_CHANNEL_ONLY = 'FEISHU_SETUP_OWNER_CHANNEL_ONLY';
export const FEISHU_SETUP_REPLACE_CONFIRM_REQUIRED = 'FEISHU_SETUP_REPLACE_CONFIRM_REQUIRED';
export const FEISHU_AGENT_SETUP_UNAVAILABLE = 'FEISHU_AGENT_SETUP_UNAVAILABLE';
export const OWNER_SESSION_REQUIRED = 'OWNER_SESSION_REQUIRED';

/** `POST /api/integrations/feishu/setup-sessions`: secret-free staging by an agent (no Orbit credential). */
export interface FeishuSetupStartRequest {
  platform: FeishuPlatform;
  appId: string;
}

export interface FeishuSetupStartResponse {
  userCode: string;
  approveUrl: string;
  pollToken: string;
  pollIntervalSeconds: number;
  approvalExpiresAt: string;
  pollExpiresAt: string;
}

/** `POST /api/integrations/feishu/setup-sessions/poll`: scoped read-only status for the staging agent. */
export interface FeishuSetupPollResponse {
  status: FeishuSetupPollStatus;
  platform?: FeishuPlatform;
  appId?: string;
  botName?: string | null;
  connectedReplicas?: number;
  lastEventAt?: string | null;
  ownerBound?: boolean;
  ownerNameReadable?: boolean;
  lastError?: string | null;
  pollExpiresAt?: string;
}

/** Existing app metadata shown on the approval card when the caller already has a Feishu app. */
export interface FeishuSetupExistingApp {
  platform: FeishuPlatform;
  appId: string;
  botName: string | null;
  isSameApp: boolean;
  connectedGroupCount: number;
}

/** `GET /api/integrations/feishu/setup-sessions/:userCode`: owner approval preview. */
export interface FeishuSetupLookupResponse {
  userCode: string;
  platform: FeishuPlatform;
  appId: string;
  requesterIp: string | null;
  sameNetworkAsBrowser: boolean;
  status: FeishuSetupSessionStatus;
  approvalExpiresAt: string;
  existingApp: FeishuSetupExistingApp | null;
}

/** `POST /api/integrations/feishu/setup-sessions/:userCode/approve`: owner enters App Secret & approves. */
export interface FeishuSetupApproveRequest {
  appSecret: string;
  confirmReplace?: boolean;
}

/** `POST /api/integrations/feishu/agent-setup`: launches an Orbit Cloud Browser setup session. */
export interface FeishuAgentSetupResponse {
  sessionId: string;
  workspaceId: string;
  workspaceName: string;
  title: string;
}
