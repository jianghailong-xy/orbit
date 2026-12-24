import { useMemo, useState, type ReactNode } from 'react';
import { CaretDownOutlined, CaretUpOutlined, MoreOutlined, SearchOutlined } from '@ant-design/icons';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SandboxAccountsUsageView, WikiPlanSupportBuildResult, WikiSupportSpace, WikiSupportSpaces } from '@orbit/shared';
import { api, fetchUserAvatarDataUrl, listUserAccessTokens, revokeUserAccessToken, startImpersonation, type AccessToken } from '../api';
import { AccessTokenTable } from '../components/AccessTokenTable';
import { SettingsHeader } from '../components/settings';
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
import { attemptTime, emailSettingsQuery } from './AdminEmailPage';
import { authMethodsQuery } from '../lib/googleLink';
import { serverCapabilitiesQuery } from '../lib/managedRunner';
import { meQuery, type SignInMethods } from '../lib/queries';
import { useToast } from '../lib/toast';
import { PHONE_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import { ago } from '../lib/watches';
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

export const GOOGLE_SIGN_IN_ONLY = 'Google sign-in only';
export const UNLINK_GOOGLE = 'Unlink Google';
export const DISABLE_USER = 'Disable';
export const ENABLE_USER = 'Enable';
export const DELETE_USER = 'Delete';
export const RESET_PASSWORD = 'Reset password';
export const VIEW_AS = 'View as';
/** The welcome email (docs/welcome-email-design.md §3.5): the grey line under a failed one's status, and the menu entry. */
export const WELCOME_EMAIL_FAILED = 'Welcome email failed';
export const SEND_WELCOME_EMAIL = 'Send welcome email';
export const EMAIL_NOT_CONFIGURED = 'Email is not configured on this deployment';
/** An account's own Feishu app removed by an administrator (docs/feishu-bot-design.md §4.1): the entry, and what each answer says. */
export const REMOVE_FEISHU_APP = 'Remove Feishu app';
export const FEISHU_APP_REMOVED = 'Feishu app removed.';
export const NO_FEISHU_APP = 'This account has no Feishu app.';
/** The same for its DingTalk app. */
export const REMOVE_DINGTALK_APP = 'Remove DingTalk app';
export const DINGTALK_APP_REMOVED = 'DingTalk app removed.';
export const NO_DINGTALK_APP = 'This account has no DingTalk app.';
export const START_VIEWING = 'Start viewing';
/** An account's Drive quota set by an administrator (docs/mocks/drive-account-quota): the menu's entry, and what saving says. */
export const DRIVE_QUOTA = 'Drive quota…';
export const DRIVE_QUOTA_UPDATED = 'Drive quota updated';
/** An account's Cloud Runner size set by an administrator (/admin/users/:id/cloud-runner-size): the menu's entry, and what saving says. */
export const CLOUD_RUNNER_SIZE = 'Cloud Runner size…';
export const CLOUD_RUNNER_SIZE_SAVED = 'Cloud Runner size saved';
export const CLOUD_RUNNER_SIZE_RESET = 'Cloud Runner back to the default size';
export const RESET_TO_DEFAULT = 'Reset to default';
/** The heading of the server's notice while the account's Cloud Runner waits for room at its size. */
export const CLOUD_RUNNER_WAITING_CAPACITY = 'Waiting for capacity.';
/** What any change of size does to the runner, said before it is saved. */
export const CLOUD_RUNNER_RESTART_NOTE =
  'A new size restarts this account’s Cloud Runner once its running sessions finish. No running turn is stopped.';
/** A row's menu of every other action, named for the account it acts on. */
export const MORE_ACTIONS = 'More actions';
/**
 * An account's wiki documents asked for again, for support (contracts/wiki.contract.json `plan.jobs.rebuild.support`):
 * the menu's entry, and the dialog's button.
 */
export const UPDATE_WIKI_DOCS = 'Update wiki documents…';
export const UPDATE_DOCUMENTS = 'Update documents';
/**
 * What the Add-user dialog says under **Google sign-in only** (design §5.2): only a Gmail or Google
 * Workspace address is one Google vouches for, so only that address can be linked by it. Any other
 * address leaves the account without a password and without a way in.
 */
export const GOOGLE_SIGN_IN_ONLY_HINT =
  'No password is set: they sign in with the Google account of this email address. That address must be a '
  + 'Gmail or Google Workspace address — Google has to vouch for it. Any other address leaves this account '
  + 'with no way to sign in: give them a password instead.';

const ACTIVE_VIA: Record<ActiveVia, string> = {
  web: 'Web',
  ios: 'iOS app',
  macos: 'Mac app',
  android: 'Android app',
  token: 'Access token',
};
const MONTH = 30 * 24 * 60 * 60 * 1000;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The account as the list names it: its name, or the part of its email before the @ while it has none. */
/** "Dec" for the usage answer's "2026-12" (a calendar month of UTC). */
const shortMonth = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });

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
          {you && <Badge tone="blue">You</Badge>}
          {user.role === 'ADMIN' && <Badge tone="gold">Admin</Badge>}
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
  const quota = user.driveQuota;
  const used = user.driveUsedBytes;
  if (!quota || used === undefined) return <span className="admin-users-quiet">—</span>;
  const limit = quota.limitBytes;
  const full = limit !== null && used >= limit;
  return (
    <div className={`admin-users-drive${full ? ' admin-users-drive-full' : ''}`}>
      <span className="admin-users-drive-nums">
        <span className="admin-users-drive-used">{formatBinarySize(used)}</span>
        <span className="admin-users-drive-of">{limit === null ? ' · No limit' : ` of ${formatBinarySize(limit)}`}</span>
        {quota.mode !== 'DEFAULT' && <Badge>Custom</Badge>}
        {full && <Badge tone="error">Full</Badge>}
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
  const { password, google } = methods ?? { password: true, google: null };
  if (!password && !google) {
    return (
      <Tooltip content="No password: the Google account of this email address is linked at its first Google sign-in" delay={TEXT_TOOLTIP_DELAY_MS}>
        <span className="admin-users-pending">
          Google · pending
        </span>
      </Tooltip>
    );
  }
  return (
    <span className="admin-users-signin">
      {password && 'Password'}
      {password && google && ' · '}
      {google && <Tooltip content={google.email} delay={TEXT_TOOLTIP_DELAY_MS}><span>Google</span></Tooltip>}
    </span>
  );
}

function StatusCell({ disabledAt, welcomeEmail }: { disabledAt?: string | null; welcomeEmail?: WelcomeEmail | null }) {
  const status = disabledAt ? (
    <Tooltip content={`Disabled on ${fullDate(disabledAt)}`} delay={TEXT_TOOLTIP_DELAY_MS}>
      <span className="admin-users-status admin-users-status-off">
        Disabled
      </span>
    </Tooltip>
  ) : (
    <span className="admin-users-status">Active</span>
  );
  if (welcomeEmail?.status !== 'FAILED') return status;
  // Only a failure is said: a sent, waiting or skipped welcome email adds nothing to the row.
  const at = welcomeEmail.lastAttemptAt ?? welcomeEmail.updatedAt;
  return (
    <div className="admin-users-status-stack">
      {status}
      <Tooltip content={`${welcomeEmail.lastError ?? 'Unknown error'}\nLast attempt ${attemptTime(at)}`} delay={TEXT_TOOLTIP_DELAY_MS}>
        <span className="admin-users-welcome-failed">
          {WELCOME_EMAIL_FAILED}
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
  if (last === undefined) return <span className="admin-users-quiet">—</span>;
  if (last === null) return <span className="admin-users-quiet">Never</span>;
  const exact = new Date(last.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <Tooltip content={`${exact} · ${ACTIVE_VIA[last.via] ?? last.via}`} delay={TEXT_TOOLTIP_DELAY_MS}>
      <span className="admin-users-active">
        {now - Date.parse(last.at) > MONTH ? fullDate(last.at) : ago(last.at, now)}
      </span>
    </Tooltip>
  );
}

// Admin-only account management (gated by role on both the account-menu entry and every
// endpoint). Create/reset return a one-time password shown once in a dialog.
export function AdminUsersPage() {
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
            Share this one-time password:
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
      announce(`Created ${r.email}`, r.generatedPassword);
    },
    onError: (e: Error) => message.error("Couldn't create the user", e.message),
  });
  /**
   * Reset a password, once confirmed: the new one-time password is shown after the question closes (one
   * dialog at a time), and a refusal is said in the question.
   */
  const askReset = async (u: AdminUser) => {
    let reset: CreateResult | undefined;
    const confirmed = await confirm({
      title: `Reset ${u.email}'s password?`,
      description: 'A new one-time password is generated and shown once. Their current password stops working.',
      confirmText: RESET_PASSWORD,
      onConfirm: async () => {
        reset = await api<CreateResult>('/admin/users', { method: 'POST', body: { email: u.email, force: true } });
      },
    });
    if (!confirmed || !reset) return;
    invalidate();
    announce(`Password reset for ${reset.email}`, reset.generatedPassword);
  };

  const roleMut = useMutation({
    mutationFn: ({ id, role }: { id: string; role: 'MEMBER' | 'ADMIN' }) =>
      api(`/admin/users/${id}/role`, { method: 'PATCH', body: { role } }),
    onSuccess: () => {
      invalidate();
      message.success('Role updated');
    },
    onError: (e: Error) => message.error("Couldn't change the role", e.message),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => api(`/admin/users/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidate();
      message.success('User deleted');
    },
  });
  /** Delete, once confirmed; a refusal (an account that still owns things) is said in the question. */
  const askDelete = (u: AdminUser) =>
    void confirm({
      title: `Delete ${u.email}?`,
      description:
        'This cannot be undone. It fails while the account owns runners, workspaces or tasks; disable it instead to keep them out.',
      confirmText: DELETE_USER,
      danger: true,
      onConfirm: () => deleteMut.mutateAsync(u.id),
    });

  const unlinkMut = useMutation({
    mutationFn: (u: AdminUser) => api(`/admin/users/${u.id}/identities/google`, { method: 'DELETE' }),
    onSuccess: (_, u) => {
      invalidate();
      message.success('Google unlinked', u.email);
    },
  });
  /** Unlink, once confirmed: an account without a password is told it is left with no way in. */
  const askUnlink = (u: AdminUser) =>
    void confirm({
      title: `Unlink Google from ${u.email}?`,
      description: u.signInMethods?.password
        ? `Signing in with ${u.signInMethods.google?.email} stops working for this account. They can still sign in with their password, and connect Google again from their profile.`
        : `This account has no password: once ${u.signInMethods?.google?.email} is unlinked, nobody can sign in to it until you reset its password.`,
      confirmText: 'Unlink',
      danger: true,
      onConfirm: () => unlinkMut.mutateAsync(u),
    });

  const disabledMut = useMutation({
    mutationFn: ({ user, disabled }: { user: AdminUser; disabled: boolean }) =>
      api<AdminUser>(`/admin/users/${user.id}/disabled`, { method: 'PATCH', body: { disabled } }),
    onSuccess: (_, { user, disabled }) => {
      invalidate();
      message.success(disabled ? 'Account disabled' : 'Account enabled', user.email);
    },
  });
  /**
   * Disable, once confirmed (docs/google-sign-in-design.md §5.5): the administrator is told what stops
   * working, and that nothing is deleted. A refusal — the last administrator — is shown in the dialog.
   */
  const askDisable = (u: AdminUser) =>
    void confirm({
      title: `Disable ${u.email}?`,
      description:
        'They are signed out everywhere and cannot sign in. Their access tokens, runners and service tokens stop working until you enable the account again. Nothing they own is deleted.',
      confirmText: DISABLE_USER,
      danger: true,
      onConfirm: () => disabledMut.mutateAsync({ user: u, disabled: true }),
    });
  const enable = (u: AdminUser) =>
    disabledMut.mutate(
      { user: u, disabled: false },
      { onError: (e: Error) => message.error("Couldn't enable the account", e.message) },
    );

  /**
   * Remove the account's Feishu app, once confirmed (docs/feishu-bot-design.md §4.1, DELETE /admin/users/:id/feishu):
   * its connection on every server ends, and its owner identity goes with it. The route answers whether there was one.
   */
  const askRemoveFeishu = (u: AdminUser) =>
    void confirm({
      title: `Remove the Feishu app of ${u.email}?`,
      description:
        'Orbit disconnects the Feishu app this account connected and forgets its App ID, App Secret and owner. The app itself stays in their Feishu developer console, and they can connect it again.',
      confirmText: REMOVE_FEISHU_APP,
      danger: true,
      onConfirm: async () => {
        const { removed } = await api<{ removed: boolean }>(`/admin/users/${u.id}/feishu`, { method: 'DELETE' });
        if (removed) message.success(FEISHU_APP_REMOVED, u.email);
        else message.info(NO_FEISHU_APP, u.email);
      },
    });

  /** Remove the account's DingTalk app, once confirmed (DELETE /admin/users/:id/dingtalk), as its Feishu app is. */
  const askRemoveDingTalk = (u: AdminUser) =>
    void confirm({
      title: `Remove the DingTalk app of ${u.email}?`,
      description:
        "Orbit disconnects the DingTalk app this account connected and forgets its Client ID, Client Secret and owner. The app itself stays in DingTalk's developer console, and they can connect it again.",
      confirmText: REMOVE_DINGTALK_APP,
      danger: true,
      onConfirm: async () => {
        const { removed } = await api<{ removed: boolean }>(`/admin/users/${u.id}/dingtalk`, { method: 'DELETE' });
        if (removed) message.success(DINGTALK_APP_REMOVED, u.email);
        else message.info(NO_DINGTALK_APP, u.email);
      },
    });

  /** Send a FAILED or SKIPPED welcome email again (docs/welcome-email-design.md §3.5): the row goes back to waiting. */
  const welcomeMut = useMutation({
    mutationFn: (u: AdminUser) => api(`/admin/users/${u.id}/welcome-email`, { method: 'POST' }),
    onSuccess: (_, u) => {
      invalidate();
      message.success('Welcome email queued', u.email);
    },
    onError: (e: Error, u) => message.error(`Couldn't send the welcome email to ${u.email}`, e.message),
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
    onError: (e: Error, { user }) => message.error(`Couldn't view Orbit as ${user.email}`, e.message),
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
        ? { label: ENABLE_USER, run: () => enable(u), busy: disabledMut.isPending && disabledMut.variables?.user.id === u.id }
        : { label: VIEW_AS, run: () => openViewAs(u), busy: false };
    const items: MenuItem[] = [
      ...(phone && own ? [{ key: 'own', label: own.label, onSelect: own.run }, { type: 'separator', key: 'own-end' }] as MenuItem[] : []),
      { key: 'reset', label: RESET_PASSWORD, onSelect: () => void askReset(u) },
      { key: 'tokens', label: 'Access tokens', onSelect: () => setTokensOf(u) },
      ...(u.driveQuota ? [{ key: 'drive-quota', label: DRIVE_QUOTA, onSelect: () => setQuotaOf(u) }] : []),
      ...(sandboxesOn ? [{ key: 'sandbox-usage', label: SANDBOX_USAGE, onSelect: () => setSandboxOf(u) }] : []),
      ...(cloudRunnersOn ? [{ key: 'cloud-runner-size', label: CLOUD_RUNNER_SIZE, onSelect: () => setRunnerSizeOf(u) }] : []),
      { key: 'wiki', label: UPDATE_WIKI_DOCS, onSelect: () => setWikiOf(u) },
      { key: 'feishu', label: REMOVE_FEISHU_APP, onSelect: () => askRemoveFeishu(u) },
      { key: 'dingtalk', label: REMOVE_DINGTALK_APP, onSelect: () => askRemoveDingTalk(u) },
      ...(u.signInMethods?.google ? [{ key: 'unlink', label: UNLINK_GOOGLE, onSelect: () => askUnlink(u) }] : []),
      ...(u.welcomeEmail?.status === 'FAILED' || u.welcomeEmail?.status === 'SKIPPED'
        ? [
            {
              key: 'welcome',
              textValue: SEND_WELCOME_EMAIL,
              label: emailOn ? (
                SEND_WELCOME_EMAIL
              ) : (
                <span className="admin-users-menu-two-line">
                  {SEND_WELCOME_EMAIL}
                  <span className="admin-users-menu-hint">{EMAIL_NOT_CONFIGURED}</span>
                </span>
              ),
              disabled: !emailOn,
              title: emailOn ? undefined : EMAIL_NOT_CONFIGURED,
              onSelect: () => welcomeMut.mutate(u),
            },
          ]
        : []),
      {
        key: 'role',
        label: u.role === 'ADMIN' ? 'Make member' : 'Make admin',
        onSelect: () => roleMut.mutate({ id: u.id, role: u.role === 'ADMIN' ? 'MEMBER' : 'ADMIN' }),
      },
      ...(you
        ? []
        : ([
            { type: 'separator', key: 'lock-out' },
            ...(u.disabledAt ? [] : [{ key: 'disable', label: DISABLE_USER, danger: true, onSelect: () => askDisable(u) }]),
            { key: 'delete', label: DELETE_USER, danger: true, onSelect: () => askDelete(u) },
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
          tooltip={MORE_ACTIONS}
          trigger={
            <Button size="small" variant="text" icon={<MoreOutlined />} aria-label={`${MORE_ACTIONS} for ${u.email}`} />
          }
        />
      </div>
    );
  };

  const now = Date.now();
  const columns: { key: string; title: string; className?: string; sort?: ColumnSort; cell: (u: AdminUser) => ReactNode }[] = [
    { key: 'user', title: 'User', sort: { value: (u) => nameOf(u).toLowerCase(), first: 'asc' }, cell: (u) => <UserCell user={u} you={u.id === meId} /> },
    { key: 'signIn', title: 'Sign-in', className: 'admin-users-col-signin', cell: (u) => <SignInCell methods={u.signInMethods} /> },
    { key: 'status', title: 'Status', className: 'admin-users-col-status', sort: { value: (u) => (u.disabledAt ? 1 : 0), first: 'asc' }, cell: (u) => <StatusCell disabledAt={u.disabledAt} welcomeEmail={u.welcomeEmail} /> },
    { key: 'drive', title: 'Drive', className: 'admin-users-col-drive', sort: { value: (u) => u.driveUsedBytes ?? null, first: 'desc' }, cell: (u) => <DriveCell user={u} /> },
    ...(sandboxesOn
      ? [
          {
            key: 'sandbox',
            // The month by name, so the column says which month it counts: "Sandbox (Dec)".
            title: sandboxUsage.data ? `Sandbox (${shortMonth(sandboxUsage.data.month)})` : 'Sandbox',
            className: 'admin-users-col-sandbox',
            sort: { value: (u: AdminUser) => (sandboxUsage.data ? (sandboxHours.get(u.id) ?? 0) : null), first: 'desc' as SortDir },
            // This month's core-hours, short ("12.5 core-h") to fit beside Drive; 0 for an account with none. Each
            // opens the account's months.
            cell: (u: AdminUser) =>
              sandboxUsage.data ? (
                <Tooltip content={`${coreHoursLine(sandboxHours.get(u.id) ?? 0)} in ${monthLabel(sandboxUsage.data.month)}`}>
                  <button type="button" className="admin-users-sandbox" aria-label={`${SANDBOX_USAGE} for ${u.email}`} onClick={() => setSandboxOf(u)}>
                    {coreHoursNumber(sandboxHours.get(u.id) ?? 0)} core-h
                  </button>
                </Tooltip>
              ) : (
                <span className="admin-users-quiet">—</span>
              ),
          },
        ]
      : []),
    { key: 'lastActive', title: 'Last active', className: 'admin-users-col-active', sort: { value: (u) => (u.lastActive ? Date.parse(u.lastActive.at) : null), first: 'desc' }, cell: (u) => <LastActiveCell last={u.lastActive} now={now} /> },
    { key: 'createdAt', title: 'Created', className: 'admin-users-col-created', sort: { value: (u) => Date.parse(u.createdAt), first: 'desc' }, cell: (u) => fullDate(u.createdAt) },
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
        title="Users"
        description={
          users.data
            ? [
                plural(all.length, 'account', 'accounts'),
                plural(admins, 'administrator', 'administrators'),
                ...(disabled ? [`${disabled} disabled`] : []),
              ].join(' · ')
            : undefined
        }
        action={
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            Add user
          </Button>
        }
      />
      <Input
        className="admin-users-search"
        prefix={<SearchOutlined />}
        placeholder="Search name or email"
        aria-label="Search users"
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
                    No users match “{query.trim()}”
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
        title="Add user"
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={createMut.isPending} onClick={create}>
              Create
            </Button>
          </>
        }
      >
        <div className="admin-user-form">
          <Input placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input placeholder="Name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
          {googleOn && (
            <Checkbox checked={googleOnly} onCheckedChange={setGoogleOnly}>
              {GOOGLE_SIGN_IN_ONLY}
            </Checkbox>
          )}
          <div style={{ color: 'var(--text-3)', fontSize: 12 }}>
            {googleOn && googleOnly
              ? GOOGLE_SIGN_IN_ONLY_HINT
              : 'A one-time password is generated and shown once after creating.'}
          </div>
        </div>
      </Dialog>
      {confirmation}

      <Dialog
        className="admin-user-dialog"
        title={viewAs ? `View Orbit as ${viewAs.email}?` : VIEW_AS}
        open={viewAs !== null}
        onClose={() => setViewAs(null)}
        footer={
          <>
            <Button onClick={() => setViewAs(null)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!reason.trim()}
              loading={viewAsMut.isPending}
              onClick={() => viewAs && viewAsMut.mutate({ user: viewAs, why: reason.trim() })}
            >
              {START_VIEWING}
            </Button>
          </>
        }
      >
        <div className="admin-user-form">
          <div>
            You see Orbit as they see it, read-only, for 30 minutes: nothing can be changed. Starting is recorded
            with your reason.
          </div>
          <Textarea
            aria-label="Reason"
            placeholder="Reason, e.g. the support request you are looking into"
            value={reason}
            maxLength={500}
            autoSize={{ minRows: 2, maxRows: 6 }}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
      </Dialog>

      <Dialog
        className="admin-user-dialog"
        title={tokensOf ? `Access tokens — ${tokensOf.email}` : 'Access tokens'}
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
      {runnerSizeOf && <CloudRunnerSizeDialog key={runnerSizeOf.id} user={runnerSizeOf} onClose={() => setRunnerSizeOf(null)} />}
    </div>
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
      message.success(DRIVE_QUOTA_UPDATED, user.email);
      onClose();
    },
    onError: (e: Error) => message.error("Couldn't change the Drive quota", e.message),
  });
  return (
    <Dialog
      className="admin-user-dialog"
      title="Drive quota"
      open
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={mode === 'CUSTOM' && customBytes === null} loading={save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="admin-user-form admin-drive-quota">
        <div className="admin-drive-quota-who">
          {nameOf(user)} · {user.email}
        </div>
        <div className="admin-drive-quota-use">
          Uses <strong>{formatBinarySize(used)}</strong> of Drive: files, their older versions and Trash.
        </div>
        <RadioGroup<DriveQuota['mode']> aria-label="Drive quota" className="admin-signin-policy" value={mode} onValueChange={setMode}>
          <Radio value="DEFAULT">
            <span className="admin-signin-choice">
              Instance default · {quota.defaultBytes === null ? 'No limit' : formatBinarySize(quota.defaultBytes)}
            </span>
            <span className="admin-signin-hint">Follows ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES, and any later change to it.</span>
          </Radio>
          <Radio value="CUSTOM">
            <span className="admin-signin-choice">Custom</span>
          </Radio>
          {mode === 'CUSTOM' && (
            <div className="admin-drive-quota-size">
              <NumberInput aria-label="Quota size" value={amount} min={0.01} step={1} onValueChange={setAmount} style={{ width: 120 }} />
              <Select<QuotaUnit>
                aria-label="Unit"
                value={unit}
                onValueChange={(next) => next && setUnit(next)}
                options={[{ value: 'GiB', label: 'GiB' }, { value: 'TiB', label: 'TiB' }]}
                style={{ width: 90 }}
              />
            </div>
          )}
          <Radio value="UNLIMITED">
            <span className="admin-signin-choice">No limit</span>
          </Radio>
        </RadioGroup>
        {limit !== null && used > limit && (
          <div className="admin-drive-quota-warning">
            {nameOf(user)} already keeps {formatBinarySize(used)}. Nothing is deleted; new Drive writes are refused until
            they are under {formatBinarySize(limit)}.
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
export function runnerSizeText({ cpuMillis, memoryMiB }: RunnerSizeAmounts): string {
  const cores = cpuMillis / 1000;
  return `${cores} ${cores === 1 ? 'core' : 'cores'} / ${memoryMiB % 1024 === 0 ? `${memoryMiB / 1024} GiB` : `${memoryMiB} MiB`}`;
}

/**
 * An account's Cloud Runner size set by an administrator (/admin/users/:id/cloud-runner-size): its own CPU in cores and
 * memory in GiB, or the server profile's default. The server checks a size against its bounds and its refusal is shown
 * here as it says it. Any change restarts the runner once its running sessions finish, which the dialog says first.
 */
function CloudRunnerSizeDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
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
      message.success(saved.size ? CLOUD_RUNNER_SIZE_SAVED : CLOUD_RUNNER_SIZE_RESET, user.email);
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
      title="Cloud Runner size"
      open
      onClose={onClose}
      footer={
        <>
          {own && (
            <Button disabled={write.isPending} onClick={() => write.mutate(null)}>
              {RESET_TO_DEFAULT}
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!canSave} loading={write.isPending && write.variables !== null} onClick={save}>
            Save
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
            Couldn’t load the Cloud Runner size: {read.error.message}
          </p>
        ) : (
          <>
            <div className="admin-drive-quota-use">
              {read.data.size ? (
                <>Current size: <strong>{runnerSizeText(read.data.size)}</strong>, set by an administrator.</>
              ) : (
                <>Current size: <strong>Default ({runnerSizeText(read.data.default)})</strong>, the server’s profile.</>
              )}
            </div>
            {read.data.resize && (
              <div className="admin-signin-hint" role="status">
                {read.data.resize.message}
              </div>
            )}
            {read.data.waitingForCapacity && (
              <div className="admin-drive-quota-warning" role="status">
                <strong>{CLOUD_RUNNER_WAITING_CAPACITY}</strong> {read.data.waitingForCapacity.message}
              </div>
            )}
            {read.data.hasCloudRunner ? (
              <>
                <div className="admin-runner-size-fields">
                  <NumberInput aria-label="CPU (cores)" value={cpu} min={0} placeholder={String(read.data.default.cpuMillis / 1000)} onValueChange={setCpu} style={{ width: 120 }} />
                  <span className="admin-signin-hint">cores</span>
                  <NumberInput aria-label="Memory (GiB)" value={memory} min={0} placeholder={String(read.data.default.memoryMiB / 1024)} onValueChange={setMemory} style={{ width: 120 }} />
                  <span className="admin-signin-hint">GiB</span>
                </div>
                <span className="admin-signin-hint">
                  From {runnerSizeText(read.data.minimum)} to {runnerSizeText(read.data.maximum)}.
                </span>
                {write.isError && (
                  <p className="admin-signin-error" role="alert">
                    {write.error.message}
                  </p>
                )}
                <div className="admin-drive-quota-warning">{CLOUD_RUNNER_RESTART_NOTE}</div>
              </>
            ) : (
              <div className="admin-drive-quota-warning">
                This account has no Cloud Runner yet. It gets one when it first uses Orbit Cloud, and its size can be set then.
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

/** What a space's choice says under its title: its version in force and how far its documents are written. */
function wikiSpaceState(space: WikiSupportSpace): string {
  if (space.confirmedVersion === null || !space.docs) return 'No plan in force: nothing to write yet';
  const written = `v${space.confirmedVersion} in force · ${space.docs.written} of ${plural(space.docs.total, 'document', 'documents')} written`;
  return space.building ? `${written} · being written now` : written;
}

/**
 * An account's wiki documents asked for again, for support (contracts/wiki.contract.json `plan.jobs.rebuild.support`):
 * its spaces, each with its version in force and how far its documents are written, one of them picked, and why —
 * recorded with the request as this administrator's. The server writes the version in force just as the owner's
 * Update documents on the plan page does; a space with no plan in force, or a build already on its way, cannot be
 * picked, and nothing can while the read does not say the server executes the account's wiki.
 */
function UserWikiDocs({ user, onClose }: { user: AdminUser; onClose: () => void }) {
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
      message.success(answer.created ? `Updating the documents of ${space.title}` : `The documents of ${space.title} are already being written`);
      onClose();
    },
    onError: (e: Error) => message.error("Couldn't update the documents", e.message),
  });
  const read = spacesQ.data;
  const ready = (space: WikiSupportSpace) => space.confirmedVersion !== null && !space.building;
  const picked = read?.serverExecutes ? read.spaces.find((space) => space.id === spaceId && ready(space)) : undefined;
  return (
    <Dialog
      className="admin-user-dialog"
      title={`Update wiki documents — ${user.email}`}
      open
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!picked || !why.trim()}
            loading={build.isPending}
            onClick={() => picked && build.mutate({ space: picked, reason: why.trim() })}
          >
            {UPDATE_DOCUMENTS}
          </Button>
        </>
      }
    >
      <div className="admin-user-form">
        <div>
          Writes what the space’s plan in force has not written yet, and what went out of date, as its owner’s Update
          documents does. Asking is recorded with your reason.
        </div>
        {spacesQ.isPending ? (
          <Spinner />
        ) : spacesQ.isError ? (
          <div>Couldn’t load the spaces: {spacesQ.error.message}</div>
        ) : !read || read.spaces.length === 0 ? (
          <div>This account has no wiki spaces.</div>
        ) : (
          <>
            {/* The sign-in policy's choices, one under another with their hint (Administration's own look). */}
            <RadioGroup<string> aria-label="Space" className="admin-signin-policy" value={spaceId} onValueChange={setSpaceId}>
              {read.spaces.map((space) => (
                <Radio key={space.id} value={space.id} disabled={!read.serverExecutes || !ready(space)}>
                  <span className="admin-signin-choice">{space.title}</span>
                  <span className="admin-signin-hint">{wikiSpaceState(space)}</span>
                </Radio>
              ))}
            </RadioGroup>
          </>
        )}
        <Textarea
          aria-label="Reason"
          placeholder="Reason, e.g. the support request you are answering"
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
  const message = useToast();
  const qc = useQueryClient();
  const key = ['admin', 'users', user.id, 'access-tokens'] as const;
  const tokensQ = useQuery({ queryKey: key, queryFn: () => listUserAccessTokens(user.id) });
  const revoke = useMutation({
    mutationFn: (token: AccessToken) => revokeUserAccessToken(user.id, token.id),
    onSuccess: (_, token) => {
      void qc.invalidateQueries({ queryKey: key });
      message.success('Token revoked', `${user.email}’s “${token.name}” stopped working.`);
    },
    onError: (e: Error) => message.error("Couldn't revoke the token", e.message),
  });
  if (tokensQ.isPending) return <Spinner />;
  if (tokensQ.isError) return <div>Couldn’t load the tokens: {tokensQ.error.message}</div>;
  return (
    <>
      <p style={{ color: 'var(--text-3)', marginTop: 0 }}>
        Revoking a token stops it at once and is recorded as revoked by an administrator. The tokens themselves are
        never shown — Orbit keeps only a hash of each.
      </p>
      <AccessTokenTable
        tokens={tokensQ.data.tokens}
        now={Date.now()}
        onRevoke={(token) => revoke.mutate(token)}
        revokingId={revoke.isPending ? revoke.variables?.id : null}
        emptyText="This user has no access tokens."
      />
    </>
  );
}
