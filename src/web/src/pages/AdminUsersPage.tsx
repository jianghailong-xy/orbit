import { useMemo, useState, type ReactNode } from 'react';
import { CaretDownOutlined, CaretUpOutlined, MoreOutlined, SearchOutlined } from '@ant-design/icons';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatUiDate,
  type SandboxAccountsUsageView,
  type UiLanguage,
  type WikiPlanSupportBuildResult,
  type WikiSupportSpace,
  type WikiSupportSpaces,
} from '@orbit/shared';
import { api, fetchUserAvatarDataUrl, listUserAccessTokens, revokeUserAccessToken, startImpersonation, type AccessToken } from '../api';
import { AccessTokenTable } from '../components/AccessTokenTable';
import { SettingsHeader } from '../components/settings';
import { Alert } from '../components/ui/Alert';
import { Avatar } from '../components/ui/Avatar';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Checkbox } from '../components/ui/Checkbox';
import { useConfirm } from '../components/ui/ConfirmDialog';
import { Dialog } from '../components/ui/Dialog';
import { Input } from '../components/ui/Input';
import { Menu, type MenuItem } from '../components/ui/Menu';
import { NumberInput } from '../components/ui/NumberInput';
import { Radio, RadioGroup } from '../components/ui/Radio';
import { Select } from '../components/ui/Select';
import { Spinner } from '../components/ui/Spinner';
import { TableEmptyRow, TableFrame } from '../components/ui/Table';
import { Textarea } from '../components/ui/Textarea';
import { fullDate } from '../lib/accessTokens';
import { formatBinarySize } from '../lib/drive';
import { coreHoursLine, coreHoursNumber, monthLabel } from '../lib/sandboxRows';
import { AdminSandboxUsageDialog, SANDBOX_USAGE } from './AdminSandboxUsageDialog';
import { AddBalanceDialog, adminBillingAccountsQuery } from './AdminBillingPage';
import { attemptTime, emailSettingsQuery } from './AdminEmailPage';
import { authMethodsQuery } from '../lib/googleLink';
import { englishTranslator, renderSegments, useLocale, type Translator } from '../lib/locale';
import { serverCapabilitiesQuery } from '../lib/managedRunner';
import { meQuery, type SignInMethods } from '../lib/queries';
import { useToast } from '../lib/toast';
import { PHONE_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import { ago } from '../lib/watches';
import { localizedAgo } from '../lib/cardAgo';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from '../components/ui/Tooltip';

/** An account's Drive quota (docs/mocks/drive-account-quota): what is set, the limit that applies, and the instance default. */
interface DriveQuota {
  mode: 'DEFAULT' | 'CUSTOM' | 'UNLIMITED';
  customBytes: number | null;
  /** Null: no limit. */
  limitBytes: number | null;
  /** ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES; null when the instance sets none. */
  defaultBytes: number | null;
}

/** What an account last used Orbit through: one of its apps, or an access token. */
type ActiveVia = 'web' | 'ios' | 'macos' | 'android' | 'token';

interface AdminUser {
  id: string;
  email: string;
  name: string;
  role: 'MEMBER' | 'ADMIN';
  createdAt: string;
  /** Absent from a server that predates Google sign-in. */
  signInMethods?: SignInMethods;
  /** When an administrator disabled the account; null while it is not, absent from a server that predates disabling. */
  disabledAt?: string | null;
  /** When the account last used Orbit, and through what; null when it never has, absent from a server that predates it. */
  lastActive?: { at: string; via: ActiveVia } | null;
  /** When the account's profile photo was set — the version it is fetched by; null without one, absent from a
   *  server that predates the list naming it. */
  avatarUpdatedAt?: string | null;
  /** The account's welcome email (docs/welcome-email-design.md §3.5); null when it has none, absent from a server
   *  that predates it. */
  welcomeEmail?: WelcomeEmail | null;
  /** What the account's Drive keeps, older versions and Trash included; absent from a server that predates Drive quotas. */
  driveUsedBytes?: number;
  /** Absent from a server that predates Drive quotas. */
  driveQuota?: DriveQuota;
}
interface WelcomeEmail {
  status: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED';
  lastError: string | null;
  lastAttemptAt: string | null;
  updatedAt: string;
}
interface CreateResult {
  email: string;
  reset: boolean;
  generatedPassword?: string;
}

export const GOOGLE_SIGN_IN_ONLY = englishTranslator.t('admin.usersGoogleSignInOnly');
export const UNLINK_GOOGLE = englishTranslator.t('admin.usersUnlinkGoogle');
export const DISABLE_USER = englishTranslator.t('admin.usersDisable');
export const ENABLE_USER = englishTranslator.t('admin.usersEnable');
export const DELETE_USER = englishTranslator.t('common.delete');
export const RESET_PASSWORD = englishTranslator.t('admin.usersResetPassword');
export const VIEW_AS = englishTranslator.t('admin.usersViewAs');
/** The welcome email (docs/welcome-email-design.md §3.5): the grey line under a failed one's status, and the menu entry. */
export const WELCOME_EMAIL_FAILED = englishTranslator.t('admin.usersWelcomeEmailFailed');
export const SEND_WELCOME_EMAIL = englishTranslator.t('admin.usersSendWelcome');
export const EMAIL_NOT_CONFIGURED = englishTranslator.t('admin.usersEmailNotConfigured');
/** An account's own Feishu app removed by an administrator (docs/feishu-bot-design.md §4.1): the entry, and what each answer says. */
export const REMOVE_FEISHU_APP = englishTranslator.t('admin.usersRemoveFeishu');
export const FEISHU_APP_REMOVED = englishTranslator.t('admin.usersFeishuRemoved');
export const NO_FEISHU_APP = englishTranslator.t('admin.usersNoFeishuApp');
/** The same for its DingTalk app. */
export const REMOVE_DINGTALK_APP = englishTranslator.t('admin.usersRemoveDingTalk');
export const DINGTALK_APP_REMOVED = englishTranslator.t('admin.usersDingTalkRemoved');
export const NO_DINGTALK_APP = englishTranslator.t('admin.usersNoDingTalkApp');
export const START_VIEWING = englishTranslator.t('admin.usersStartViewing');
/** An account's Drive quota set by an administrator (docs/mocks/drive-account-quota): the menu's entry, and what saving says. */
export const DRIVE_QUOTA = englishTranslator.t('admin.usersDriveQuotaMenu');
export const DRIVE_QUOTA_UPDATED = englishTranslator.t('admin.driveQuotaUpdated');
/** An account's Cloud Runner size set by an administrator (/admin/users/:id/cloud-runner-size): the menu's entry, and what saving says. */
export const CLOUD_RUNNER_SIZE = englishTranslator.t('admin.usersCloudRunnerSizeMenu');
export const CLOUD_RUNNER_SIZE_SAVED = englishTranslator.t('admin.cloudRunnerSizeSaved');
export const CLOUD_RUNNER_SIZE_RESET = englishTranslator.t('admin.cloudRunnerSizeReset');
export const RESET_TO_DEFAULT = englishTranslator.t('admin.cloudRunnerResetToDefault');
/** The heading of the server's notice while the account's Cloud Runner waits for room at its size. */
export const CLOUD_RUNNER_WAITING_CAPACITY = englishTranslator.t('admin.cloudRunnerWaitingCapacity');
/** What any change of size does to the runner, said before it is saved. */
export const CLOUD_RUNNER_RESTART_NOTE = englishTranslator.t('admin.cloudRunnerRestartNote');
/** A row's menu of every other action, named for the account it acts on. */
export const MORE_ACTIONS = englishTranslator.t('admin.usersMoreActions');
/**
 * An account's wiki documents asked for again, for support (contracts/wiki.contract.json `plan.jobs.rebuild.support`):
 * the menu's entry, and the dialog's button.
 */
export const UPDATE_WIKI_DOCS = englishTranslator.t('admin.usersUpdateWikiDocsMenu');
export const UPDATE_DOCUMENTS = englishTranslator.t('admin.wikiDocsUpdateButton');
/**
 * What the Add-user dialog says under **Google sign-in only** (design §5.2): only a Gmail or Google
 * Workspace address is one Google vouches for, so only that address can be linked by it. Any other
 * address leaves the account without a password and without a way in.
 */
export const GOOGLE_SIGN_IN_ONLY_HINT = englishTranslator.t('admin.usersGoogleSignInOnlyHint');

const ACTIVE_VIA_KEY: Record<
  ActiveVia,
  | 'admin.usersActiveViaWeb'
  | 'admin.usersActiveViaIos'
  | 'admin.usersActiveViaMacos'
  | 'admin.usersActiveViaAndroid'
  | 'admin.usersActiveViaToken'
> = {
  web: 'admin.usersActiveViaWeb',
  ios: 'admin.usersActiveViaIos',
  macos: 'admin.usersActiveViaMacos',
  android: 'admin.usersActiveViaAndroid',
  token: 'admin.usersActiveViaToken',
};
const MONTH = 30 * 24 * 60 * 60 * 1000;

/** The account as the list names it: its name, or the part of its email before the @ while it has none. */
/** "Dec" for the usage answer's "2026-12" (a calendar month of UTC). */
const shortMonth = (month: string, locale: UiLanguage = 'en') =>
  formatUiDate(new Date(`${month}-01T00:00:00Z`), locale, { month: 'short', timeZone: 'UTC' });

type SortDir = 'asc' | 'desc';
/** A column's order: by what, and which way a first click goes (text A–Z, figures and dates largest or newest first). */
interface ColumnSort {
  value: (u: AdminUser) => string | number | null;
  first: SortDir;
}

/** `rows` in the order `value` gives, `dir` way; an account with no value (null) last either way. */
function sortRows(rows: readonly AdminUser[], sort: ColumnSort, dir: SortDir): AdminUser[] {
  const sign = dir === 'asc' ? 1 : -1;
  return rows
    .map((u) => ({ u, v: sort.value(u) }))
    .sort((a, b) => {
      if (a.v === null || b.v === null) return a.v === b.v ? 0 : a.v === null ? 1 : -1;
      const by = typeof a.v === 'string' && typeof b.v === 'string' ? a.v.localeCompare(b.v) : Number(a.v) - Number(b.v);
      return by * sign;
    })
    .map(({ u }) => u);
}

const nameOf = (u: AdminUser) => u.name.trim() || u.email.split('@')[0];

/** The account: its photo (its initial while it has none), its name, a mark for you and for an administrator, and its email. */
function UserCell({ user, you }: { user: AdminUser; you: boolean }) {
  const { t } = useLocale();
  // By the version the row names, so a new photo is a new key; nothing is fetched while there is none. Under a
  // key of its own rather than the list's, so refreshing the list does not fetch every photo again.
  const photo = useQuery({
    queryKey: ['admin', 'avatar', user.id, user.avatarUpdatedAt ?? null],
    queryFn: () => fetchUserAvatarDataUrl(user.id),
    enabled: !!user.avatarUpdatedAt,
    staleTime: Infinity,
  });
  return (
    <div className="admin-users-who">
      <Avatar size={32} src={photo.data}>{nameOf(user).charAt(0).toUpperCase()}</Avatar>
      <div className="admin-users-who-text">
        <div className="admin-users-name">
          <span className="admin-users-name-text">{nameOf(user)}</span>
          {you && <Badge tone="blue">{t('admin.usersBadgeYou')}</Badge>}
          {user.role === 'ADMIN' && <Badge tone="gold">{t('admin.usersBadgeAdmin')}</Badge>}
        </div>
        <Tooltip content={user.email} truncatedOnly>
          <div className="admin-users-email">
            {user.email}
          </div>
        </Tooltip>
        {/* Where the Drive column does not fit, the account's Drive is a line of its own here. */}
        {user.driveQuota && (
          <div className="admin-users-drive-inline">
            <DriveCell user={user} />
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * What the account's Drive keeps against its quota: "12.4 GiB of 50 GiB" over a bar, "· No limit" without one, Custom when
 * an administrator set its own, Full in red once it is at or past it. A dash from a server that predates Drive quotas.
 */
function DriveCell({ user }: { user: AdminUser }) {
  const { t } = useLocale();
  const quota = user.driveQuota;
  const used = user.driveUsedBytes;
  if (!quota || used === undefined) return <span className="admin-users-quiet">—</span>;
  const limit = quota.limitBytes;
  const full = limit !== null && used >= limit;
  return (
    <div className={`admin-users-drive${full ? ' admin-users-drive-full' : ''}`}>
      <span className="admin-users-drive-nums">
        <span className="admin-users-drive-used">{formatBinarySize(used)}</span>
        <span className="admin-users-drive-of">
          {limit === null ? t('admin.usersDriveNoLimit') : t('admin.usersDriveOf', { limit: formatBinarySize(limit) })}
        </span>
        {quota.mode !== 'DEFAULT' && <Badge>{t('admin.usersBadgeCustom')}</Badge>}
        {full && <Badge tone="error">{t('admin.usersBadgeFull')}</Badge>}
      </span>
      {limit !== null && (
        <span className="admin-users-drive-bar" aria-hidden>
          <span style={{ width: `${Math.min(100, (used / limit) * 100)}%` }} />
        </span>
      )}
    </div>
  );
}

/**
 * How an account signs in (docs/google-sign-in-design.md §5.6: the list shows it, so an unusual
 * sign-up stands out): a password, a Google account linked — named on hover — or, for an account
 * without either yet, Google only, waiting for its first Google sign-in to link one.
 */
function SignInCell({ methods }: { methods?: SignInMethods }) {
  const { t } = useLocale();
  const { password, google } = methods ?? { password: true, google: null };
  if (!password && !google) {
    return (
      <Tooltip content={t('admin.usersSignInPendingTooltip')} delay={TEXT_TOOLTIP_DELAY_MS}>
        <span className="admin-users-pending">
          {t('admin.usersSignInPending')}
        </span>
      </Tooltip>
    );
  }
  return (
    <span className="admin-users-signin">
      {password && t('admin.usersSignInPassword')}
      {password && google && ' · '}
      {google && <Tooltip content={google.email} delay={TEXT_TOOLTIP_DELAY_MS}><span>Google</span></Tooltip>}
    </span>
  );
}

function StatusCell({ disabledAt, welcomeEmail }: { disabledAt?: string | null; welcomeEmail?: WelcomeEmail | null }) {
  const { t, resolved } = useLocale();
  const status = disabledAt ? (
    <Tooltip content={t('admin.usersStatusDisabledOn', { date: fullDate(disabledAt, resolved) })} delay={TEXT_TOOLTIP_DELAY_MS}>
      <span className="admin-users-status admin-users-status-off">
        {t('admin.usersStatusDisabled')}
      </span>
    </Tooltip>
  ) : (
    <span className="admin-users-status">{t('admin.usersStatusActive')}</span>
  );
  if (welcomeEmail?.status !== 'FAILED') return status;
  // Only a failure is said: a sent, waiting or skipped welcome email adds nothing to the row.
  const at = welcomeEmail.lastAttemptAt ?? welcomeEmail.updatedAt;
  return (
    <div className="admin-users-status-stack">
      {status}
      <Tooltip
        content={`${welcomeEmail.lastError ?? t('admin.usersUnknownError')}\n${t('admin.usersLastAttempt', { time: attemptTime(at, resolved) })}`}
        delay={TEXT_TOOLTIP_DELAY_MS}
      >
        <span className="admin-users-welcome-failed">
          {t('admin.usersWelcomeEmailFailed')}
        </span>
      </Tooltip>
    </div>
  );
}

/**
 * When the account last used Orbit (an app or an access token), as "3h ago", a date once it is over a month,
 * or Never; the exact time and what it was through on hover. An app's use is recorded at most hourly, so a
 * person using Orbit right now can read as up to an hour ago.
 */
function LastActiveCell({ last, now }: { last?: AdminUser['lastActive']; now: number }) {
  const { t, resolved } = useLocale();
  if (last === undefined) return <span className="admin-users-quiet">—</span>;
  if (last === null) return <span className="admin-users-quiet">{t('admin.usersNever')}</span>;
  const exact = formatUiDate(new Date(last.at), resolved, { dateStyle: 'medium', timeStyle: 'short' });
  const viaKey = ACTIVE_VIA_KEY[last.via];
  const via = viaKey ? t(viaKey) : last.via;
  return (
    <Tooltip content={`${exact} · ${via}`} delay={TEXT_TOOLTIP_DELAY_MS}>
      <span className="admin-users-active">
        {now - Date.parse(last.at) > MONTH ? fullDate(last.at, resolved) : localizedAgo(ago(last.at, now), t)}
      </span>
    </Tooltip>
  );
}

// Admin-only account management (gated by role on both the account-menu entry and every
// endpoint). Create/reset return a one-time password shown once in a dialog.
export function AdminUsersPage() {
  const { t, resolved } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const users = useQuery({
    queryKey: ['admin', 'users'],
    queryFn: () => api<AdminUser[]>('/admin/users'),
  });
  // A Google-only account is offered only while Google sign-in is on: otherwise it could not sign in.
  const googleOn = useQuery(authMethodsQuery()).data?.google === true;
  // An administrator cannot disable or delete their own account, so their row does not offer it.
  const me = useQuery(meQuery()).data;
  const meId = me?.id;
  // The Sandbox column and its menu entry only where the server has sandboxes (GET /users/me `sandboxesAvailable`).
  const sandboxesOn = me?.sandboxesAvailable === true;
  // "Add balance…" in a person's menu only where billing is on (GET /users/me `billingAvailable`).
  const billingOn = me?.billingAvailable === true;
  const sandboxUsage = useQuery({
    queryKey: ['admin', 'sandboxes', 'usage'],
    queryFn: () => api<SandboxAccountsUsageView>('/admin/sandboxes/usage'),
    enabled: sandboxesOn,
  });
  const sandboxHours = useMemo(
    () => new Map((sandboxUsage.data?.accounts ?? []).map((a) => [a.userId, a.coreHours])),
    [sandboxUsage.data],
  );
  // A welcome email can be sent again only while this deployment's outgoing email is on.
  const emailOn = useQuery(emailSettingsQuery()).data?.on === true;
  // A Cloud Runner size is offered only while this server runs Cloud Runners.
  const cloudRunnersOn = useQuery(serverCapabilitiesQuery()).data?.managedRunners?.enabled === true;
  // On a phone a row keeps only its menu, which then starts with the row's own action.
  const phone = useMediaQuery(PHONE_QUERY);

  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [googleOnly, setGoogleOnly] = useState(false);
  const [tokensOf, setTokensOf] = useState<AdminUser | null>(null);
  const [wikiOf, setWikiOf] = useState<AdminUser | null>(null);
  const [quotaOf, setQuotaOf] = useState<AdminUser | null>(null);
  const [runnerSizeOf, setRunnerSizeOf] = useState<AdminUser | null>(null);
  const [sandboxOf, setSandboxOf] = useState<AdminUser | null>(null);
  const [balanceOf, setBalanceOf] = useState<AdminUser | null>(null);
  // The column the list is ordered by, and which way; null: the server's order.
  const [sortBy, setSortBy] = useState<{ key: string; dir: SortDir } | null>(null);
  const [viewAs, setViewAs] = useState<AdminUser | null>(null);
  const [reason, setReason] = useState('');
  const [confirm, confirmation] = useConfirm();

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['admin', 'users'] });
  const announce = (label: string, pwd?: string) => {
    if (pwd) {
      void confirm({
        kind: 'success',
        title: label,
        description: (
          <div>
            {t('admin.usersShareOneTimePassword')}
            <br />
            <code style={{ fontSize: 14 }}>{pwd}</code>
          </div>
        ),
        onConfirm: () => undefined,
      });
    } else {
      message.success(label);
    }
  };

  const createMut = useMutation({
    mutationFn: (body: { email: string; name?: string; passwordless?: boolean }) =>
      api<CreateResult>('/admin/users', { method: 'POST', body }),
    onSuccess: (r) => {
      invalidate();
      setCreateOpen(false);
      setEmail('');
      setName('');
      setGoogleOnly(false);
      announce(t('admin.usersCreated', { email: r.email }), r.generatedPassword);
    },
    onError: (e: Error) => message.error(t('admin.usersCreateError'), e.message),
  });
  /**
   * Reset a password, once confirmed: the new one-time password is shown after the question closes (one
   * dialog at a time), and a refusal is said in the question.
   */
  const askReset = async (u: AdminUser) => {
    let reset: CreateResult | undefined;
    const confirmed = await confirm({
      title: t('admin.usersResetPasswordTitle', { email: u.email }),
      description: t('admin.usersResetPasswordDesc'),
      confirmText: t('admin.usersResetPassword'),
      onConfirm: async () => {
        reset = await api<CreateResult>('/admin/users', { method: 'POST', body: { email: u.email, force: true } });
      },
    });
    if (!confirmed || !reset) return;
    invalidate();
    announce(t('admin.usersPasswordResetFor', { email: reset.email }), reset.generatedPassword);
  };

  const roleMut = useMutation({
    mutationFn: ({ id, role }: { id: string; role: 'MEMBER' | 'ADMIN' }) =>
      api(`/admin/users/${id}/role`, { method: 'PATCH', body: { role } }),
    onSuccess: () => {
      invalidate();
      message.success(t('admin.usersRoleUpdated'));
    },
    onError: (e: Error) => message.error(t('admin.usersRoleError'), e.message),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => api(`/admin/users/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidate();
      message.success(t('admin.usersDeleted'));
    },
  });
  /** Delete, once confirmed; a refusal (an account that still owns things) is said in the question. */
  const askDelete = (u: AdminUser) =>
    void confirm({
      title: t('admin.usersDeleteTitle', { email: u.email }),
      description: t('admin.usersDeleteDesc'),
      confirmText: t('common.delete'),
      danger: true,
      onConfirm: () => deleteMut.mutateAsync(u.id),
    });

  const unlinkMut = useMutation({
    mutationFn: (u: AdminUser) => api(`/admin/users/${u.id}/identities/google`, { method: 'DELETE' }),
    onSuccess: (_, u) => {
      invalidate();
      message.success(t('admin.usersGoogleUnlinked'), u.email);
    },
  });
  /** Unlink, once confirmed: an account without a password is told it is left with no way in. */
  const askUnlink = (u: AdminUser) =>
    void confirm({
      title: t('admin.usersUnlinkTitle', { email: u.email }),
      description: u.signInMethods?.password
        ? t('admin.usersUnlinkDescWithPassword', { googleEmail: u.signInMethods.google?.email ?? '' })
        : t('admin.usersUnlinkDescNoPassword', { googleEmail: u.signInMethods?.google?.email ?? '' }),
      confirmText: t('admin.usersUnlinkConfirm'),
      danger: true,
      onConfirm: () => unlinkMut.mutateAsync(u),
    });

  const disabledMut = useMutation({
    mutationFn: ({ user, disabled }: { user: AdminUser; disabled: boolean }) =>
      api<AdminUser>(`/admin/users/${user.id}/disabled`, { method: 'PATCH', body: { disabled } }),
    onSuccess: (_, { user, disabled }) => {
      invalidate();
      message.success(disabled ? t('admin.usersAccountDisabled') : t('admin.usersAccountEnabled'), user.email);
    },
  });
  /**
   * Disable, once confirmed (docs/google-sign-in-design.md §5.5): the administrator is told what stops
   * working, and that nothing is deleted. A refusal — the last administrator — is shown in the dialog.
   */
  const askDisable = (u: AdminUser) =>
    void confirm({
      title: t('admin.usersDisableTitle', { email: u.email }),
      description: t('admin.usersDisableDesc'),
      confirmText: t('admin.usersDisable'),
      danger: true,
      onConfirm: () => disabledMut.mutateAsync({ user: u, disabled: true }),
    });
  const enable = (u: AdminUser) =>
    disabledMut.mutate(
      { user: u, disabled: false },
      { onError: (e: Error) => message.error(t('admin.usersEnableError'), e.message) },
    );

  /**
   * Remove the account's Feishu app, once confirmed (docs/feishu-bot-design.md §4.1, DELETE /admin/users/:id/feishu):
   * its connection on every server ends, and its owner identity goes with it. The route answers whether there was one.
   */
  const askRemoveFeishu = (u: AdminUser) =>
    void confirm({
      title: t('admin.usersRemoveFeishuTitle', { email: u.email }),
      description: t('admin.usersRemoveFeishuDesc'),
      confirmText: t('admin.usersRemoveFeishu'),
      danger: true,
      onConfirm: async () => {
        const { removed } = await api<{ removed: boolean }>(`/admin/users/${u.id}/feishu`, { method: 'DELETE' });
        if (removed) message.success(t('admin.usersFeishuRemoved'), u.email);
        else message.info(t('admin.usersNoFeishuApp'), u.email);
      },
    });

  /** Remove the account's DingTalk app, once confirmed (DELETE /admin/users/:id/dingtalk), as its Feishu app is. */
  const askRemoveDingTalk = (u: AdminUser) =>
    void confirm({
      title: t('admin.usersRemoveDingTalkTitle', { email: u.email }),
      description: t('admin.usersRemoveDingTalkDesc'),
      confirmText: t('admin.usersRemoveDingTalk'),
      danger: true,
      onConfirm: async () => {
        const { removed } = await api<{ removed: boolean }>(`/admin/users/${u.id}/dingtalk`, { method: 'DELETE' });
        if (removed) message.success(t('admin.usersDingTalkRemoved'), u.email);
        else message.info(t('admin.usersNoDingTalkApp'), u.email);
      },
    });

  /** Send a FAILED or SKIPPED welcome email again (docs/welcome-email-design.md §3.5): the row goes back to waiting. */
  const welcomeMut = useMutation({
    mutationFn: (u: AdminUser) => api(`/admin/users/${u.id}/welcome-email`, { method: 'POST' }),
    onSuccess: (_, u) => {
      invalidate();
      message.success(t('admin.usersWelcomeQueued'), u.email);
    },
    onError: (e: Error, u) => message.error(t('admin.usersWelcomeError', { email: u.email }), e.message),
  });

  /**
   * View Orbit as the user, read-only, to debug what they see: the server answers a token for 30
   * minutes and records the reason. The app loads again as them, so nothing read as the administrator
   * stays on screen; the banner over every page brings the administrator back.
   */
  const viewAsMut = useMutation({
    mutationFn: ({ user, why }: { user: AdminUser; why: string }) =>
      api<{ accessToken: string }>(`/admin/users/${user.id}/impersonate`, { method: 'POST', body: { reason: why } }),
    onSuccess: ({ accessToken }) => {
      startImpersonation(accessToken);
      location.href = '/';
    },
    onError: (e: Error, { user }) => message.error(t('admin.usersViewAsError', { email: user.email }), e.message),
  });
  const openViewAs = (u: AdminUser) => {
    setReason('');
    setViewAs(u);
  };

  /**
   * A row's actions: the one it is most often opened for, in sight — View as, or Enable on a disabled account;
   * none on your own account or another administrator's, which cannot be viewed — and every other in its menu,
   * the ones that lock an account out or remove it last and apart.
   */
  const actions = (u: AdminUser) => {
    const you = u.id === meId;
    const own = you || u.role === 'ADMIN'
      ? null
      : u.disabledAt
        ? { label: t('admin.usersEnable'), run: () => enable(u), busy: disabledMut.isPending && disabledMut.variables?.user.id === u.id }
        : { label: t('admin.usersViewAs'), run: () => openViewAs(u), busy: false };
    const sendWelcomeLabel = t('admin.usersSendWelcome');
    const emailNotConfiguredLabel = t('admin.usersEmailNotConfigured');
    const items: MenuItem[] = [
      ...(phone && own ? [{ key: 'own', label: own.label, onSelect: own.run }, { type: 'separator', key: 'own-end' }] as MenuItem[] : []),
      { key: 'reset', label: t('admin.usersResetPassword'), onSelect: () => void askReset(u) },
      { key: 'tokens', label: t('admin.usersAccessTokens'), onSelect: () => setTokensOf(u) },
      ...(u.driveQuota ? [{ key: 'drive-quota', label: t('admin.usersDriveQuotaMenu'), onSelect: () => setQuotaOf(u) }] : []),
      ...(sandboxesOn ? [{ key: 'sandbox-usage', label: t('admin.sandboxUsageMenu'), onSelect: () => setSandboxOf(u) }] : []),
      ...(billingOn ? [{ key: 'add-balance', label: t('admin.usersAddBalanceMenu'), onSelect: () => setBalanceOf(u) }] : []),
      ...(cloudRunnersOn ? [{ key: 'cloud-runner-size', label: t('admin.usersCloudRunnerSizeMenu'), onSelect: () => setRunnerSizeOf(u) }] : []),
      { key: 'wiki', label: t('admin.usersUpdateWikiDocsMenu'), onSelect: () => setWikiOf(u) },
      { key: 'feishu', label: t('admin.usersRemoveFeishu'), onSelect: () => askRemoveFeishu(u) },
      { key: 'dingtalk', label: t('admin.usersRemoveDingTalk'), onSelect: () => askRemoveDingTalk(u) },
      ...(u.signInMethods?.google ? [{ key: 'unlink', label: t('admin.usersUnlinkGoogle'), onSelect: () => askUnlink(u) }] : []),
      ...(u.welcomeEmail?.status === 'FAILED' || u.welcomeEmail?.status === 'SKIPPED'
        ? [
            {
              key: 'welcome',
              textValue: sendWelcomeLabel,
              label: emailOn ? (
                sendWelcomeLabel
              ) : (
                <span className="admin-users-menu-two-line">
                  {sendWelcomeLabel}
                  <span className="admin-users-menu-hint">{emailNotConfiguredLabel}</span>
                </span>
              ),
              disabled: !emailOn,
              title: emailOn ? undefined : emailNotConfiguredLabel,
              onSelect: () => welcomeMut.mutate(u),
            },
          ]
        : []),
      {
        key: 'role',
        label: u.role === 'ADMIN' ? t('admin.usersMakeMember') : t('admin.usersMakeAdmin'),
        onSelect: () => roleMut.mutate({ id: u.id, role: u.role === 'ADMIN' ? 'MEMBER' : 'ADMIN' }),
      },
      ...(you
        ? []
        : ([
            { type: 'separator', key: 'lock-out' },
            ...(u.disabledAt ? [] : [{ key: 'disable', label: t('admin.usersDisable'), danger: true, onSelect: () => askDisable(u) }]),
            { key: 'delete', label: t('common.delete'), danger: true, onSelect: () => askDelete(u) },
          ] as MenuItem[])),
    ];
    return (
      <div className="admin-user-actions">
        {own && !phone && (
          <Button size="small" loading={own.busy} onClick={own.run}>
            {own.label}
          </Button>
        )}
        <Menu
          align="end"
          items={items}
          tooltip={t('admin.usersMoreActions')}
          trigger={
            <Button size="small" variant="text" icon={<MoreOutlined />} aria-label={t('admin.usersMoreActionsFor', { email: u.email })} />
          }
        />
      </div>
    );
  };

  const now = Date.now();
  const columns: { key: string; title: string; className?: string; sort?: ColumnSort; cell: (u: AdminUser) => ReactNode }[] = [
    { key: 'user', title: t('admin.usersColUser'), sort: { value: (u) => nameOf(u).toLowerCase(), first: 'asc' }, cell: (u) => <UserCell user={u} you={u.id === meId} /> },
    { key: 'signIn', title: t('admin.usersColSignIn'), className: 'admin-users-col-signin', cell: (u) => <SignInCell methods={u.signInMethods} /> },
    { key: 'status', title: t('admin.usersColStatus'), className: 'admin-users-col-status', sort: { value: (u) => (u.disabledAt ? 1 : 0), first: 'asc' }, cell: (u) => <StatusCell disabledAt={u.disabledAt} welcomeEmail={u.welcomeEmail} /> },
    { key: 'drive', title: t('admin.usersColDrive'), className: 'admin-users-col-drive', sort: { value: (u) => u.driveUsedBytes ?? null, first: 'desc' }, cell: (u) => <DriveCell user={u} /> },
    ...(sandboxesOn
      ? [
          {
            key: 'sandbox',
            // The month by name, so the column says which month it counts: "Sandbox (Dec)".
            title: sandboxUsage.data
              ? t('admin.usersColSandboxMonth', { month: shortMonth(sandboxUsage.data.month, resolved) })
              : t('admin.usersColSandbox'),
            className: 'admin-users-col-sandbox',
            sort: { value: (u: AdminUser) => (sandboxUsage.data ? (sandboxHours.get(u.id) ?? 0) : null), first: 'desc' as SortDir },
            // This month's core-hours, short ("12.5 core-h") to fit beside Drive; 0 for an account with none. Each
            // opens the account's months.
            cell: (u: AdminUser) =>
              sandboxUsage.data ? (
                <Tooltip
                  content={t('admin.usersSandboxTooltip', {
                    hours: coreHoursLine(sandboxHours.get(u.id) ?? 0, t, resolved),
                    month: monthLabel(sandboxUsage.data.month, resolved),
                  })}
                >
                  <button
                    type="button"
                    className="admin-users-sandbox"
                    aria-label={t('admin.usersSandboxAriaFor', { email: u.email })}
                    onClick={() => setSandboxOf(u)}
                  >
                    {t('admin.usersSandboxCoreH', { hours: coreHoursNumber(sandboxHours.get(u.id) ?? 0, resolved) })}
                  </button>
                </Tooltip>
              ) : (
                <span className="admin-users-quiet">—</span>
              ),
          },
        ]
      : []),
    { key: 'lastActive', title: t('admin.usersColLastActive'), className: 'admin-users-col-active', sort: { value: (u) => (u.lastActive ? Date.parse(u.lastActive.at) : null), first: 'desc' }, cell: (u) => <LastActiveCell last={u.lastActive} now={now} /> },
    { key: 'createdAt', title: t('admin.usersColCreated'), className: 'admin-users-col-created', sort: { value: (u) => Date.parse(u.createdAt), first: 'desc' }, cell: (u) => fullDate(u.createdAt, resolved) },
    { key: 'actions', title: '', className: 'admin-users-col-actions', cell: actions },
  ];
  const all = users.data ?? [];
  const wanted = query.trim().toLowerCase();
  const found = useMemo(
    () => (wanted ? all.filter((u) => `${u.name}\n${u.email}`.toLowerCase().includes(wanted)) : all),
    [all, wanted],
  );
  const sorted = sortBy && columns.find((c) => c.key === sortBy.key)?.sort;
  const rows = sorted ? sortRows(found, sorted, sortBy.dir) : found;
  const sortOn = (key: string, sort: ColumnSort) =>
    setSortBy((now) => (now?.key === key ? { key, dir: now.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: sort.first }));
  const admins = all.filter((u) => u.role === 'ADMIN').length;
  const disabled = all.filter((u) => u.disabledAt).length;
  const create = () =>
    email.trim() &&
    createMut.mutate({
      email: email.trim(),
      name: name.trim() || undefined,
      ...(googleOn && googleOnly ? { passwordless: true } : {}),
    });

  return (
    <div className="settings-page settings-page--wide admin-users-page">
      <SettingsHeader
        title={t('admin.usersTitle')}
        description={
          users.data
            ? [
                t('admin.usersAccountCount', { count: all.length }),
                t('admin.usersAdminCount', { count: admins }),
                ...(disabled ? [t('admin.usersDisabledCount', { count: String(disabled) })] : []),
              ].join(' · ')
            : undefined
        }
        action={
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            {t('admin.usersAddUser')}
          </Button>
        }
      />
      <Input
        className="admin-users-search"
        prefix={<SearchOutlined />}
        placeholder={t('admin.usersSearchPlaceholder')}
        aria-label={t('admin.usersSearchAria')}
        value={query}
        allowClear
        onClear={() => setQuery('')}
        onChange={(e) => setQuery(e.target.value)}
      />
      <TableFrame className="admin-users-frame" loading={users.isLoading}>
        <table className="orbit-table admin-users-table">
          <thead>
            <tr>
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  className={column.className}
                  aria-sort={sortBy?.key === column.key ? (sortBy.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                >
                  {column.sort ? (
                    <button type="button" className="admin-users-sort" onClick={() => sortOn(column.key, column.sort!)}>
                      {column.title}
                      {sortBy?.key === column.key && (sortBy.dir === 'asc' ? <CaretUpOutlined aria-hidden /> : <CaretDownOutlined aria-hidden />)}
                    </button>
                  ) : (
                    column.title
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              wanted && all.length > 0 ? (
                <tr className="orbit-table-placeholder">
                  <td colSpan={columns.length} className="admin-users-none">
                    {t('admin.usersNoMatches', { query: query.trim() })}
                  </td>
                </tr>
              ) : (
                <TableEmptyRow colSpan={columns.length} />
              )
            ) : (
              rows.map((user) => (
                <tr key={user.id} className={user.disabledAt ? 'admin-users-off' : undefined}>
                  {columns.map((column) => (
                    <td key={column.key} className={column.className}>
                      {column.cell(user)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </TableFrame>

      <Dialog
        className="admin-user-dialog"
        title={t('admin.usersAddUser')}
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button onClick={() => setCreateOpen(false)}>{t('common.cancel')}</Button>
            <Button variant="primary" loading={createMut.isPending} onClick={create}>
              {t('admin.usersCreateButton')}
            </Button>
          </>
        }
      >
        <div className="admin-user-form">
          <Input placeholder={t('admin.usersFieldEmail')} value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input placeholder={t('admin.usersFieldNameOptional')} value={name} onChange={(e) => setName(e.target.value)} />
          {googleOn && (
            <Checkbox checked={googleOnly} onCheckedChange={setGoogleOnly}>
              {t('admin.usersGoogleSignInOnly')}
            </Checkbox>
          )}
          <div style={{ color: 'var(--text-3)', fontSize: 12 }}>
            {googleOn && googleOnly
              ? t('admin.usersGoogleSignInOnlyHint')
              : t('admin.usersOneTimePasswordHint')}
          </div>
        </div>
      </Dialog>
      {confirmation}

      <Dialog
        className="admin-user-dialog"
        title={viewAs ? t('admin.usersViewAsDialogTitle', { email: viewAs.email }) : t('admin.usersViewAs')}
        open={viewAs !== null}
        onClose={() => setViewAs(null)}
        footer={
          <>
            <Button onClick={() => setViewAs(null)}>{t('common.cancel')}</Button>
            <Button
              variant="primary"
              disabled={!reason.trim()}
              loading={viewAsMut.isPending}
              onClick={() => viewAs && viewAsMut.mutate({ user: viewAs, why: reason.trim() })}
            >
              {t('admin.usersStartViewing')}
            </Button>
          </>
        }
      >
        <div className="admin-user-form">
          <div>
            {t('admin.usersViewAsDialogDesc')}
          </div>
          <Textarea
            aria-label={t('admin.usersReasonLabel')}
            placeholder={t('admin.usersViewAsReasonPlaceholder')}
            value={reason}
            maxLength={500}
            autoSize={{ minRows: 2, maxRows: 6 }}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
      </Dialog>

      <Dialog
        className="admin-user-dialog"
        title={tokensOf ? t('admin.usersAccessTokensDialogTitle', { email: tokensOf.email }) : t('admin.usersAccessTokens')}
        open={tokensOf !== null}
        onClose={() => setTokensOf(null)}
        width={1120}
      >
        {tokensOf && <UserAccessTokens user={tokensOf} />}
      </Dialog>
      {wikiOf && <UserWikiDocs key={wikiOf.id} user={wikiOf} onClose={() => setWikiOf(null)} />}
      {quotaOf && <DriveQuotaDialog key={quotaOf.id} user={quotaOf} onClose={() => setQuotaOf(null)} />}
      {sandboxOf && (
        <AdminSandboxUsageDialog key={sandboxOf.id} user={{ ...sandboxOf, name: nameOf(sandboxOf) }} onClose={() => setSandboxOf(null)} />
      )}
      {balanceOf && <UserAddBalanceDialog key={balanceOf.id} user={balanceOf} onClose={() => setBalanceOf(null)} />}
      {runnerSizeOf && <CloudRunnerSizeDialog key={runnerSizeOf.id} user={runnerSizeOf} onClose={() => setRunnerSizeOf(null)} />}
    </div>
  );
}

/**
 * Opens the shared Add balance dialog from Admin → Users for a person's personal account, reading
 * `GET /api/admin/accounts/billing` on demand and matching strictly by `user.id`.
 */
function UserAddBalanceDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const { t } = useLocale();
  const accountsQ = useQuery(adminBillingAccountsQuery());
  const account = accountsQ.data?.find((a) => a.id === user.id && a.kind === 'PERSONAL') ?? null;

  if (account) {
    return (
      <AddBalanceDialog
        key={account.id}
        account={account}
        refetchAccounts={() => accountsQ.refetch()}
        onClose={onClose}
      />
    );
  }

  const label = user.email ? `${nameOf(user)} (${user.email})` : nameOf(user);
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('admin.billingDialogTitle')}
      description={label}
      width={560}
      footer={<Button onClick={onClose}>{t('admin.billingClose')}</Button>}
    >
      <div className="admin-user-form">
        {accountsQ.isPending ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Spinner />
            <span>{t('admin.usersBillingAccountLoading')}</span>
          </div>
        ) : accountsQ.isError ? (
          <Alert type="error" title={t('admin.billingLoadError', { error: accountsQ.error.message })} />
        ) : (
          <Alert type="warning" title={t('admin.usersBillingAccountMissing')} />
        )}
      </div>
    </Dialog>
  );
}

const GIB = 1024 ** 3;
const TIB = 1024 ** 4;
type QuotaUnit = 'GiB' | 'TiB';
const UNIT_BYTES: Record<QuotaUnit, number> = { GiB: GIB, TiB: TIB };

/**
 * An account's Drive quota set by an administrator (docs/mocks/drive-account-quota, PATCH /admin/users/:id/drive-quota):
 * the instance default, its own size in GiB or TiB, or no limit. Saving applies at once and is recorded. A limit under
 * what the account keeps deletes nothing: the dialog says its Drive writes are refused until it is under.
 */
function DriveQuotaDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const { t, segments } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const quota = user.driveQuota!;
  const used = user.driveUsedBytes ?? 0;
  const [mode, setMode] = useState<DriveQuota['mode']>(quota.mode);
  const [unit, setUnit] = useState<QuotaUnit>(quota.customBytes !== null && quota.customBytes >= TIB ? 'TiB' : 'GiB');
  const [amount, setAmount] = useState<number | null>(
    quota.customBytes !== null ? Math.round((quota.customBytes / UNIT_BYTES[quota.customBytes >= TIB ? 'TiB' : 'GiB']) * 100) / 100 : null,
  );
  const customBytes = amount !== null && amount > 0 ? Math.round(amount * UNIT_BYTES[unit]) : null;
  const limit = mode === 'DEFAULT' ? quota.defaultBytes : mode === 'CUSTOM' ? customBytes : null;
  const save = useMutation({
    mutationFn: () =>
      api(`/admin/users/${user.id}/drive-quota`, {
        method: 'PATCH',
        body: mode === 'CUSTOM' ? { mode, bytes: customBytes } : { mode },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'users'] });
      message.success(t('admin.driveQuotaUpdated'), user.email);
      onClose();
    },
    onError: (e: Error) => message.error(t('admin.driveQuotaError'), e.message),
  });
  return (
    <Dialog
      className="admin-user-dialog"
      title={t('admin.driveQuotaTitle')}
      open
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={mode === 'CUSTOM' && customBytes === null} loading={save.isPending} onClick={() => save.mutate()}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="admin-user-form admin-drive-quota">
        <div className="admin-drive-quota-who">
          {nameOf(user)} · {user.email}
        </div>
        <div className="admin-drive-quota-use">
          {renderSegments(segments('admin.driveQuotaUses', { used: formatBinarySize(used) }), {
            0: (children) => <strong>{children}</strong>,
          })}
        </div>
        <RadioGroup<DriveQuota['mode']> aria-label={t('admin.driveQuotaTitle')} className="admin-signin-policy" value={mode} onValueChange={setMode}>
          <Radio value="DEFAULT">
            <span className="admin-signin-choice">
              {t('admin.driveQuotaDefaultChoice', {
                limit: quota.defaultBytes === null ? t('admin.sandboxesNoLimit') : formatBinarySize(quota.defaultBytes),
              })}
            </span>
            <span className="admin-signin-hint">{t('admin.driveQuotaDefaultHint')}</span>
          </Radio>
          <Radio value="CUSTOM">
            <span className="admin-signin-choice">{t('admin.driveQuotaCustomChoice')}</span>
          </Radio>
          {mode === 'CUSTOM' && (
            <div className="admin-drive-quota-size">
              <NumberInput aria-label={t('admin.driveQuotaSizeAria')} value={amount} min={0.01} step={1} onValueChange={setAmount} style={{ width: 120 }} />
              <Select<QuotaUnit>
                aria-label={t('admin.driveQuotaUnitAria')}
                value={unit}
                onValueChange={(next) => next && setUnit(next)}
                options={[{ value: 'GiB', label: 'GiB' }, { value: 'TiB', label: 'TiB' }]}
                style={{ width: 90 }}
              />
            </div>
          )}
          <Radio value="UNLIMITED">
            <span className="admin-signin-choice">{t('admin.sandboxesNoLimit')}</span>
          </Radio>
        </RadioGroup>
        {limit !== null && used > limit && (
          <div className="admin-drive-quota-warning">
            {t('admin.driveQuotaOverWarning', {
              name: nameOf(user),
              used: formatBinarySize(used),
              limit: formatBinarySize(limit),
            })}
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** CPU in millicores and memory in MiB, as `GET|PUT|DELETE /admin/users/:id/cloud-runner-size` answers them. */
interface RunnerSizeAmounts {
  cpuMillis: number;
  memoryMiB: number;
}
/** An account's Cloud Runner size: its own (null: the server profile's default), and the bounds a new one is held to. */
interface CloudRunnerSize {
  userId: string;
  hasCloudRunner: boolean;
  size: (RunnerSizeAmounts & { sizeSetBy: string; sizeSetAt: string }) | null;
  /** While the runner waits for room — its size does not fit the cluster now — the notice its owner reads. */
  waitingForCapacity?: { code: string; message: string; retryable: boolean } | null;
  /** While the running runner is still at another size than this one, the sentence its owner reads: what it restarts at
   *  and what it waits for ("Restarting at 4 cores / 8 GiB after 2 background jobs finish."). */
  resize?: { message: string } | null;
  default: RunnerSizeAmounts;
  minimum: RunnerSizeAmounts;
  maximum: RunnerSizeAmounts;
}

const cloudRunnerSizeQuery = (userId: string) =>
  queryOptions({
    queryKey: ['admin', 'users', userId, 'cloud-runner-size'] as const,
    queryFn: () => api<CloudRunnerSize>(`/admin/users/${userId}/cloud-runner-size`),
  });

/** "4 cores / 8 GiB", "0.5 cores / 1536 MiB": a size as the server's refusals say it. */
export function runnerSizeText(
  { cpuMillis, memoryMiB }: RunnerSizeAmounts,
  t: Translator['t'] = englishTranslator.t,
): string {
  const cpu = cpuMillis / 1000;
  const cores = Number.isInteger(cpu)
    ? t('admin.sandboxesCoresCount', { count: cpu })
    : t('admin.sandboxesCoresDecimal', { cores: String(cpu) });
  const memory = memoryMiB % 1024 === 0 ? `${memoryMiB / 1024} GiB` : `${memoryMiB} MiB`;
  return t('admin.cloudRunnerSizeFormat', { cores, memory });
}

/**
 * An account's Cloud Runner size set by an administrator (/admin/users/:id/cloud-runner-size): its own CPU in cores and
 * memory in GiB, or the server profile's default. The server checks a size against its bounds and its refusal is shown
 * here as it says it. Any change restarts the runner once its running sessions finish, which the dialog says first.
 */
function CloudRunnerSizeDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const { t, segments } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const read = useQuery(cloudRunnerSizeQuery(user.id));
  const own = read.data?.size ?? null;
  // undefined: untouched, the field shows the account's own size.
  const [cpuDraft, setCpu] = useState<number | null | undefined>(undefined);
  const [memoryDraft, setMemory] = useState<number | null | undefined>(undefined);
  const cpu = cpuDraft === undefined ? (own ? own.cpuMillis / 1000 : null) : cpuDraft;
  const memory = memoryDraft === undefined ? (own ? own.memoryMiB / 1024 : null) : memoryDraft;
  const write = useMutation({
    mutationFn: (size: { cpu: string; memory: string } | null) =>
      api<CloudRunnerSize>(`/admin/users/${user.id}/cloud-runner-size`, size ? { method: 'PUT', body: size } : { method: 'DELETE' }),
    onSuccess: (saved) => {
      qc.setQueryData(cloudRunnerSizeQuery(user.id).queryKey, saved);
      message.success(saved.size ? t('admin.cloudRunnerSizeSaved') : t('admin.cloudRunnerSizeReset'), user.email);
      onClose();
    },
  });
  const changed = own ? cpu !== own.cpuMillis / 1000 || memory !== own.memoryMiB / 1024 : cpu !== null || memory !== null;
  const canSave = read.data?.hasCloudRunner === true && cpu !== null && memory !== null && changed;
  const save = () => {
    if (canSave) write.mutate({ cpu: String(cpu), memory: `${memory}Gi` });
  };
  return (
    <Dialog
      className="admin-user-dialog"
      title={t('admin.cloudRunnerSizeTitle')}
      open
      onClose={onClose}
      footer={
        <>
          {own && (
            <Button disabled={write.isPending} onClick={() => write.mutate(null)}>
              {t('admin.cloudRunnerResetToDefault')}
            </Button>
          )}
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!canSave} loading={write.isPending && write.variables !== null} onClick={save}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="admin-user-form admin-drive-quota">
        <div className="admin-drive-quota-who">
          {nameOf(user)} · {user.email}
        </div>
        {read.isPending ? (
          <Spinner />
        ) : read.isError ? (
          <p className="admin-signin-error" role="alert">
            {t('admin.cloudRunnerLoadError', { error: read.error.message })}
          </p>
        ) : (
          <>
            <div className="admin-drive-quota-use">
              {read.data.size
                ? renderSegments(segments('admin.cloudRunnerCurrentAdmin', { size: runnerSizeText(read.data.size, t) }), {
                    0: (children) => <strong>{children}</strong>,
                  })
                : renderSegments(segments('admin.cloudRunnerCurrentDefault', { size: runnerSizeText(read.data.default, t) }), {
                    0: (children) => <strong>{children}</strong>,
                  })}
            </div>
            {read.data.resize && (
              <div className="admin-signin-hint" role="status">
                {read.data.resize.message}
              </div>
            )}
            {read.data.waitingForCapacity && (
              <div className="admin-drive-quota-warning" role="status">
                <strong>{t('admin.cloudRunnerWaitingCapacity')}</strong> {read.data.waitingForCapacity.message}
              </div>
            )}
            {read.data.hasCloudRunner ? (
              <>
                <div className="admin-runner-size-fields">
                  <NumberInput aria-label={t('admin.cloudRunnerCpuAria')} value={cpu} min={0} placeholder={String(read.data.default.cpuMillis / 1000)} onValueChange={setCpu} style={{ width: 120 }} />
                  <span className="admin-signin-hint">{t('admin.cloudRunnerCoresUnit')}</span>
                  <NumberInput aria-label={t('admin.cloudRunnerMemoryAria')} value={memory} min={0} placeholder={String(read.data.default.memoryMiB / 1024)} onValueChange={setMemory} style={{ width: 120 }} />
                  <span className="admin-signin-hint">GiB</span>
                </div>
                <span className="admin-signin-hint">
                  {t('admin.cloudRunnerRangeHint', {
                    min: runnerSizeText(read.data.minimum, t),
                    max: runnerSizeText(read.data.maximum, t),
                  })}
                </span>
                {write.isError && (
                  <p className="admin-signin-error" role="alert">
                    {write.error.message}
                  </p>
                )}
                <div className="admin-drive-quota-warning">{t('admin.cloudRunnerRestartNote')}</div>
              </>
            ) : (
              <div className="admin-drive-quota-warning">
                {t('admin.cloudRunnerNoneWarning')}
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

/** What a space's choice says under its title: its version in force and how far its documents are written. */
function wikiSpaceState(space: WikiSupportSpace, t: Translator['t'] = englishTranslator.t): string {
  if (space.confirmedVersion === null || !space.docs) return t('admin.wikiDocsNoPlan');
  const progress = t('admin.wikiDocsSpaceProgress', {
    version: String(space.confirmedVersion),
    written: String(space.docs.written),
    total: space.docs.total,
  });
  return space.building ? t('admin.wikiDocsSpaceBuilding', { progress }) : progress;
}

/**
 * An account's wiki documents asked for again, for support (contracts/wiki.contract.json `plan.jobs.rebuild.support`):
 * its spaces, each with its version in force and how far its documents are written, one of them picked, and why —
 * recorded with the request as this administrator's. The server writes the version in force just as the owner's
 * Update documents on the plan page does; a space with no plan in force, or a build already on its way, cannot be
 * picked, and nothing can while the read does not say the server executes the account's wiki.
 */
function UserWikiDocs({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const { t } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const [spaceId, setSpaceId] = useState('');
  const [why, setWhy] = useState('');
  const key = ['admin', 'users', user.id, 'wiki-spaces'] as const;
  const spacesQ = useQuery({
    queryKey: key,
    meta: { entities: ['wiki'] },
    queryFn: () => api<WikiSupportSpaces>(`/admin/wiki/users/${user.id}/spaces`),
  });
  const build = useMutation({
    mutationFn: ({ space, reason }: { space: WikiSupportSpace; reason: string }) =>
      api<WikiPlanSupportBuildResult>(`/admin/wiki/spaces/${space.id}/plan/build`, { method: 'POST', body: { reason } }),
    onSuccess: (answer, { space }) => {
      void qc.invalidateQueries({ queryKey: key });
      message.success(
        answer.created
          ? t('admin.wikiDocsUpdatingToast', { title: space.title })
          : t('admin.wikiDocsAlreadyBuildingToast', { title: space.title }),
      );
      onClose();
    },
    onError: (e: Error) => message.error(t('admin.wikiDocsErrorToast'), e.message),
  });
  const read = spacesQ.data;
  const ready = (space: WikiSupportSpace) => space.confirmedVersion !== null && !space.building;
  const picked = read?.serverExecutes ? read.spaces.find((space) => space.id === spaceId && ready(space)) : undefined;
  return (
    <Dialog
      className="admin-user-dialog"
      title={t('admin.wikiDocsDialogTitle', { email: user.email })}
      open
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            disabled={!picked || !why.trim()}
            loading={build.isPending}
            onClick={() => picked && build.mutate({ space: picked, reason: why.trim() })}
          >
            {t('admin.wikiDocsUpdateButton')}
          </Button>
        </>
      }
    >
      <div className="admin-user-form">
        <div>
          {t('admin.wikiDocsDialogDesc')}
        </div>
        {spacesQ.isPending ? (
          <Spinner />
        ) : spacesQ.isError ? (
          <div>{t('admin.wikiDocsLoadSpacesError', { error: spacesQ.error.message })}</div>
        ) : !read || read.spaces.length === 0 ? (
          <div>{t('admin.wikiDocsNoSpaces')}</div>
        ) : (
          <>
            {/* The sign-in policy's choices, one under another with their hint (Administration's own look). */}
            <RadioGroup<string> aria-label={t('admin.wikiDocsSpaceAria')} className="admin-signin-policy" value={spaceId} onValueChange={setSpaceId}>
              {read.spaces.map((space) => (
                <Radio key={space.id} value={space.id} disabled={!read.serverExecutes || !ready(space)}>
                  <span className="admin-signin-choice">{space.title}</span>
                  <span className="admin-signin-hint">{wikiSpaceState(space, t)}</span>
                </Radio>
              ))}
            </RadioGroup>
          </>
        )}
        <Textarea
          aria-label={t('admin.usersReasonLabel')}
          placeholder={t('admin.wikiDocsReasonPlaceholder')}
          value={why}
          maxLength={500}
          autoSize={{ minRows: 2, maxRows: 6 }}
          onChange={(e) => setWhy(e.target.value)}
        />
      </div>
    </Dialog>
  );
}

/**
 * One user's personal access tokens, for an administrator (docs/personal-access-token-design.md
 * §11.4): the list that user sees, and a way to revoke a token — recorded as revoked by an
 * administrator. Never a token itself: Orbit keeps only its hash.
 */
function UserAccessTokens({ user }: { user: AdminUser }) {
  const { t } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const key = ['admin', 'users', user.id, 'access-tokens'] as const;
  const tokensQ = useQuery({ queryKey: key, queryFn: () => listUserAccessTokens(user.id) });
  const revoke = useMutation({
    mutationFn: (token: AccessToken) => revokeUserAccessToken(user.id, token.id),
    onSuccess: (_, token) => {
      void qc.invalidateQueries({ queryKey: key });
      message.success(t('admin.tokensRevoked'), t('admin.tokensRevokedDetail', { email: user.email, name: token.name }));
    },
    onError: (e: Error) => message.error(t('admin.tokensRevokeError'), e.message),
  });
  if (tokensQ.isPending) return <Spinner />;
  if (tokensQ.isError) return <div>{t('admin.tokensLoadError', { error: tokensQ.error.message })}</div>;
  return (
    <>
      <p style={{ color: 'var(--text-3)', marginTop: 0 }}>
        {t('admin.tokensRevokeHint')}
      </p>
      <AccessTokenTable
        tokens={tokensQ.data.tokens}
        now={Date.now()}
        onRevoke={(token) => revoke.mutate(token)}
        revokingId={revoke.isPending ? revoke.variables?.id : null}
        emptyText={t('admin.tokensEmpty')}
      />
    </>
  );
}
