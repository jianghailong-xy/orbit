/**
 * The DingTalk bot integration (docs/design/dingtalk-bot.md): each account connects its own DingTalk internal app.
 * What the account's settings and the administrators' switch answer, shared by the apiserver and the clients.
 */

/** Where DingTalk's internal apps are made and managed: the developer console. */
export const DINGTALK_CONSOLE_URL = 'https://open-dev.dingtalk.com/';

/** The longest Client ID and Client Secret a save takes. DingTalk's own are far shorter. */
export const DINGTALK_CLIENT_ID_MAX_LENGTH = 128;
export const DINGTALK_CLIENT_SECRET_MAX_LENGTH = 256;

/** The longest group template ID the settings take. */
export const DINGTALK_GROUP_TEMPLATE_ID_MAX_LENGTH = 200;

/** The permissions the app needs, as the developer console names them: to send messages, to send approval cards, and for `/group` to make a group. */
export const DINGTALK_APP_PERMISSIONS = ['qyapi_robot_sendmsg', 'AICard.Instance.Write', 'qyapi_chat_manage'] as const;

/**
 * Orbit's one Stream connection of an app (§3.2): CONNECTING, CONNECTED, RETRYING after a failure or while DingTalk
 * refuses this server's calls, or DISCONNECTED while no Orbit server holds it.
 */
export const DINGTALK_CONNECTION_STATES = ['CONNECTING', 'CONNECTED', 'RETRYING', 'DISCONNECTED'] as const;
export type DingTalkConnectionState = (typeof DINGTALK_CONNECTION_STATES)[number];

/** What the sessions a bot starts run on: an API key or account pool by its slug, on an engine that runs it. */
export interface DingTalkSessionModel {
  engine: string;
  provider: string;
  /** Null is the provider's own default. */
  model: string | null;
}

/**
 * The key `settings_get` and `settings_propose` know `newSessionModel` by. It is the app's, not a preference, so it is in no tier table
 * (settingsTiers.ts); a card treats it as tier 2, a default for new work. Its value is a `DingTalkSessionModel` or null.
 */
export const DINGTALK_SESSION_MODEL_SETTING = 'dingtalkSessionModel';

/**
 * The account's app, as `GET /api/integrations/dingtalk` and every write answer it. Never the Client Secret in any
 * form: only whether one is saved, and whether the server can still decrypt it.
 */
export interface DingTalkAppSettings {
  clientId: string;
  hasSecret: boolean;
  /** A secret is saved and the current `PROVIDER_SECRET_KEY` cannot decrypt it: it has to be entered again. */
  secretUnreadable: boolean;
  /** The app's own switch: off, Orbit neither connects it nor sends through it. */
  enabled: boolean;
  /** The owner's userId in the app's organization and their name, once bound (§4). */
  ownerStaffId: string | null;
  ownerName: string | null;
  /** Where the owner's new direct messages start a session; null is the account's only workspace, when it has one. */
  defaultWorkspaceId: string | null;
  /** What the sessions this bot starts run on, in direct chats and groups; null follows the workspace. */
  newSessionModel: DingTalkSessionModel | null;
  /** The DingTalk template `/group` makes a group from; null makes it without one. */
  groupTemplateId: string | null;
  /** "Send alerts to DingTalk": off until the account turns it on. */
  alertsInDingTalk: boolean;
  /** "Answer approvals in DingTalk": whether an approval's card has Allow once and Deny. Off, or without alerts, it has not. */
  approvalsInDingTalk: boolean;
  /** "Show Orbit in DingTalk": off, nothing the bot sends links to Orbit but the link that connects a group. */
  showOrbit: boolean;
  /** "Show replies as they are written": in the owner's direct chat, a card shows the reply while the agent writes it. */
  liveReplies: boolean;
  connection: DingTalkConnectionState;
  /** When Orbit tries again, while `connection` is RETRYING. */
  nextAttemptAt: string | null;
  lastConnectedAt: string | null;
  lastMessageAt: string | null;
  /** The last failure as DingTalk worded it, with its code; never a credential. */
  lastError: string | null;
  /**
   * When DingTalk last said the organization is over its monthly API call quota (§6): a call refused for it, or a
   * message that arrived without its text. Null once a message arrives whole or a send goes through again.
   */
  quotaExceededAt: string | null;
  /** The latest replies, alerts and approvals that did not reach the owner, or may not have (§6), newest first. */
  undelivered: DingTalkUndelivered[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Why a message is on `undelivered`: DingTalk gave no answer to the send, so it may have arrived and is not sent again
 * (UNKNOWN), or DingTalk kept refusing it and Orbit stopped trying (GAVE_UP).
 */
export const DINGTALK_UNDELIVERED_STATES = ['UNKNOWN', 'GAVE_UP'] as const;
export type DingTalkUndeliveredState = (typeof DINGTALK_UNDELIVERED_STATES)[number];

export interface DingTalkUndelivered {
  /** Null for an alert that is about no session. */
  sessionId: string | null;
  /** The alert's, or the session's; null for a session that is gone. */
  title: string | null;
  state: DingTalkUndeliveredState;
  /** Why, in words that carry no credential and none of the message. */
  error: string | null;
  at: string;
}

/** `GET /api/integrations/dingtalk`, and what `PUT`, `PATCH` and `DELETE` answer. */
export interface DingTalkIntegration {
  /** Whether this server lets accounts connect DingTalk bots: the administrators' switch. */
  allowed: boolean;
  /** Until when DingTalk refuses every call from this server (§6, the IP ban); null while it does not. */
  pausedUntil: string | null;
  /** The account's app; null while it has none. */
  app: DingTalkAppSettings | null;
  /** On `GET`, whether "Set up with Orbit agent" has a Cloud Browser runner of the account's to run on (§10). */
  agentSetupReady?: boolean;
}

/** `PUT /api/integrations/dingtalk`: connect an app, or replace the one connected. */
export interface DingTalkAppConnect {
  clientId: string;
  clientSecret: string;
}

/** `PATCH /api/integrations/dingtalk`: what an account changes on the app it has. */
export interface DingTalkAppChange {
  enabled?: boolean;
  /** One of the account's own workspaces; null clears it. */
  defaultWorkspaceId?: string | null;
  /** Null follows the workspace again. */
  newSessionModel?: DingTalkSessionModel | null;
  /** Null, or a blank one, clears it. */
  groupTemplateId?: string | null;
  alertsInDingTalk?: boolean;
  approvalsInDingTalk?: boolean;
  showOrbit?: boolean;
  liveReplies?: boolean;
}

/** How long a connect code works (§4). It works once, and making another drops it. */
export const DINGTALK_CONNECT_CODE_TTL_MINUTES = 10;

/** `POST /api/integrations/dingtalk/connect-codes`: whoever sends `code` to the bot in a direct message becomes its owner. */
export interface DingTalkConnectCode {
  code: string;
  expiresAt: string;
}

/**
 * Why a `PUT` saved nothing (400): DingTalk would not trade the credentials for an access token
 * (`DINGTALK_CREDENTIALS_REJECTED`, with DingTalk's own code and message), or it could not be asked
 * (`DINGTALK_UNREACHABLE`, with neither).
 */
export const DINGTALK_CREDENTIAL_REFUSALS = ['DINGTALK_CREDENTIALS_REJECTED', 'DINGTALK_UNREACHABLE'] as const;
export type DingTalkCredentialRefusalCode = (typeof DINGTALK_CREDENTIAL_REFUSALS)[number];

export interface DingTalkCredentialRefusal {
  code: DingTalkCredentialRefusalCode;
  message: string;
  dingtalkCode: string | null;
  dingtalkMsg: string | null;
}

/** The 409 a `PUT` answers when another account of this server already connected the Client ID. */
export const DINGTALK_APP_TAKEN = 'DINGTALK_APP_TAKEN';
export const DINGTALK_APP_TAKEN_MESSAGE = 'This DingTalk app is already connected to another Orbit account.';

/** The 403 a `PUT` answers while the administrators' switch is off. */
export const DINGTALK_NOT_ALLOWED = 'DINGTALK_NOT_ALLOWED';
export const DINGTALK_NOT_ALLOWED_MESSAGE = 'DingTalk bots are not turned on for this Orbit server.';

/** The 404 an account's route answers while it has no app. */
export const DINGTALK_NO_APP_MESSAGE = 'No DingTalk app is connected to this account.';

/** The 409 `POST /api/integrations/dingtalk/test` answers while nobody is bound as the owner. */
export const DINGTALK_NO_OWNER = 'DINGTALK_NO_OWNER';
export const DINGTALK_NO_OWNER_MESSAGE =
  'Nobody is connected as the owner of this DingTalk app yet, so there is no one to send a test message to.';

/** `POST /api/integrations/dingtalk/test`: DingTalk accepted the message for the owner. */
export interface DingTalkTestMessageResult {
  sent: true;
}

/** `GET` and `PUT /api/admin/integrations/dingtalk`. */
export interface DingTalkAdminSettings {
  /** "Allow accounts to connect DingTalk bots": off until an administrator turns it on. */
  allowed: boolean;
  /** The apps accounts have connected, and how many of them are switched on: each is one connection of this server's. */
  connectedApps: number;
  enabledApps: number;
}

/** `PUT /api/admin/integrations/dingtalk`'s body. */
export interface DingTalkAdminChange {
  allowed: boolean;
}

/** Where the link of `@bot connect` goes: Orbit's page that connects a group (§5), with `?ticket=`. */
export const DINGTALK_CONNECT_GROUP_PATH = '/settings/integrations/dingtalk/connect-group';
/** How long that link works. It works once. */
export const DINGTALK_CHAT_TICKET_TTL_MINUTES = 30;

/** The limits a group takes, and what the page starts from. */
export const DINGTALK_CHAT_MAX_CONCURRENT_LIMIT = 100;
export const DINGTALK_CHAT_SESSIONS_PER_DAY_LIMIT = 10_000;
export const DINGTALK_CHAT_DEFAULT_MAX_CONCURRENT = 2;
export const DINGTALK_CHAT_DEFAULT_SESSIONS_PER_DAY = 20;
/** The most people a group may name as allowed senders. */
export const DINGTALK_CHAT_ALLOWED_MAX = 200;

/**
 * Why a connected group is off: DingTalk said the bot or the group is gone, the bot is still to be added to a group that
 * `/group` made, or the owner switched it off.
 */
export const DINGTALK_CHAT_DISABLED_REASONS = ['BOT_REMOVED', 'BOT_PENDING', 'OWNER'] as const;
export type DingTalkChatDisabledReason = (typeof DINGTALK_CHAT_DISABLED_REASONS)[number];

/** Someone in a group, by their userId in the app's organization. */
export interface DingTalkChatPerson {
  staffId: string;
  /** As their messages named them; null when that is not known. */
  name: string | null;
}

/** One connected group, as `GET /api/integrations/dingtalk/chats` and the writes answer it. */
export interface DingTalkChatRoute {
  id: string;
  /** Null when DingTalk gave none. */
  chatName: string | null;
  /** The one session the group follows; null for a group whose messages start sessions. Its title is null once it is gone. */
  followsSession: { id: string; title: string | null } | null;
  workspaceId: string;
  permissionMode: string;
  /** Who may send work besides the owner, who always may; null is everyone in the group. */
  allowedSenders: DingTalkChatPerson[] | null;
  /** Everyone who can be allowed: those who are, and whoever wrote to the bot in the group in the last 7 days. */
  people: DingTalkChatPerson[];
  maxConcurrentSessions: number;
  sessionsPerDay: number;
  /** Sessions started from the group since midnight UTC. */
  sessionsToday: number;
  enabled: boolean;
  disabledReason: DingTalkChatDisabledReason | null;
  confirmedAt: string;
}

/** A session a group can follow. */
export interface DingTalkChatSession {
  id: string;
  title: string;
  workspaceId: string;
  /** Null is the default mode. */
  permissionMode: string | null;
}

/** The group a live ticket would connect. */
export interface DingTalkChatPending {
  chatName: string | null;
  expiresAt: string;
  /** Whether the group is connected already, so that confirming replaces its settings. */
  connected: boolean;
  /** As `DingTalkChatRoute.people`: DingTalk does not say who is in a group. */
  people: DingTalkChatPerson[];
  /** The sessions the owner wrote to last, latest first: what the group can follow. */
  sessions: DingTalkChatSession[];
}

/** `GET /api/integrations/dingtalk/chats?ticket=`; `pending` is null without a ticket that works. */
export interface DingTalkChatRoutes {
  routes: DingTalkChatRoute[];
  pending: DingTalkChatPending | null;
}

/**
 * `POST /api/integrations/dingtalk/chats/confirm`: a group that follows `sessionId`, or, without one, a group that starts
 * sessions, for which the workspace, the mode and the limits are required.
 */
export interface DingTalkChatConfirm {
  ticket: string;
  sessionId?: string;
  workspaceId?: string;
  permissionMode?: string;
  /** Null lets everyone in the group send work; an empty list nobody but the owner. */
  allowedStaffIds: string[] | null;
  maxConcurrentSessions?: number;
  sessionsPerDay?: number;
}

/** `PATCH /api/integrations/dingtalk/chats/:id`. */
export interface DingTalkChatChange {
  enabled?: boolean;
  permissionMode?: string;
  allowedStaffIds?: string[] | null;
  maxConcurrentSessions?: number;
  sessionsPerDay?: number;
}

/** The 409 a confirm answers for a ticket that is unknown, used or expired, or that someone who is no longer the owner asked for. */
export const DINGTALK_CHAT_TICKET_INVALID = 'DINGTALK_CHAT_TICKET_INVALID';
export const DINGTALK_CHAT_TICKET_INVALID_MESSAGE =
  'This link to connect a group has expired or was already used. Send "@bot connect" in the group again for a new one.';
/** The 409 switching a group on answers after DingTalk said that the bot or the group is gone. */
export const DINGTALK_CHAT_BOT_REMOVED = 'DINGTALK_CHAT_BOT_REMOVED';
export const DINGTALK_CHAT_BOT_REMOVED_MESSAGE =
  'The bot is no longer in this group. Add it back and send "@bot connect" in the group to connect it again.';
export const DINGTALK_CHAT_NOT_FOUND_MESSAGE = 'No such connected group.';

/**
 * Agent-first setup (§10): an agent stages a Client ID without any Orbit credential, and the signed-in owner checks it and
 * enters the Client Secret in Orbit. EXPIRED is a request nobody decided in time, and one whose poll window is over.
 */
export type DingTalkSetupStatus = 'PENDING' | 'APPROVED' | 'DENIED' | 'EXPIRED';

/** The 403 the owner's routes answer to a request that acts for a session. */
export const DINGTALK_SETUP_OWNER_CHANNEL_ONLY = 'DINGTALK_SETUP_OWNER_CHANNEL_ONLY';
/** The 409 an approval answers when it would replace another app and does not say so. */
export const DINGTALK_SETUP_REPLACE_CONFIRM_REQUIRED = 'DINGTALK_SETUP_REPLACE_CONFIRM_REQUIRED';
/** The 409 `POST /api/integrations/dingtalk/agent-setup` answers while no Cloud Browser runner can take the session. */
export const DINGTALK_AGENT_SETUP_UNAVAILABLE = 'DINGTALK_AGENT_SETUP_UNAVAILABLE';

/** `POST /api/integrations/dingtalk/setup-sessions`. */
export interface DingTalkSetupStartRequest {
  clientId: string;
}

export interface DingTalkSetupStartResponse {
  userCode: string;
  approveUrl: string;
  pollToken: string;
  pollIntervalSeconds: number;
  approvalExpiresAt: string;
  pollExpiresAt: string;
}

/** `POST /api/integrations/dingtalk/setup-sessions/poll`; all but `status` only while it is APPROVED. */
export interface DingTalkSetupPollResponse {
  /** REPLACED: approved, and the account has another app or none by now. */
  status: DingTalkSetupStatus | 'REPLACED';
  clientId?: string;
  connection?: DingTalkConnectionState;
  lastMessageAt?: string | null;
  ownerBound?: boolean;
  lastError?: string | null;
  quotaExceededAt?: string | null;
  pollExpiresAt?: string;
}

/** The app the account has already, when an approval would save over it. */
export interface DingTalkSetupExistingApp {
  clientId: string;
  isSameApp: boolean;
  connectedGroupCount: number;
}

/** `GET /api/integrations/dingtalk/setup-sessions/:userCode`. */
export interface DingTalkSetupLookupResponse {
  userCode: string;
  clientId: string;
  requesterIp: string | null;
  sameNetworkAsBrowser: boolean;
  status: DingTalkSetupStatus;
  approvalExpiresAt: string;
  existingApp: DingTalkSetupExistingApp | null;
}

/** `POST /api/integrations/dingtalk/setup-sessions/:userCode/approve`. */
export interface DingTalkSetupApproveRequest {
  clientSecret: string;
  confirmReplace?: boolean;
}

/** `POST /api/integrations/dingtalk/agent-setup`. */
export interface DingTalkAgentSetupResponse {
  sessionId: string;
  workspaceId: string;
  workspaceName: string;
  title: string;
}
