import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  DINGTALK_APP_PERMISSIONS,
  DINGTALK_CONSOLE_URL,
  DINGTALK_GROUP_TEMPLATE_ID_MAX_LENGTH,
  formatUiDate,
  formatUiTime,
  type DingTalkAppChange,
  type DingTalkAppConnect,
  type DingTalkAppSettings,
  type DingTalkChatChange,
  type DingTalkChatRoute,
  type DingTalkConnectCode,
  type DingTalkIntegration,
  type DingTalkTestMessageResult,
  type UiLanguage,
} from '@orbit/shared';
import { api } from '../api';
import { SettingsHeader } from '../components/settings';
import { Alert } from '../components/ui/Alert';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Popconfirm } from '../components/ui/Popconfirm';
import { Select } from '../components/ui/Select';
import { Spinner } from '../components/ui/Spinner';
import { Switch } from '../components/ui/Switch';
import '../components/ui/Card.css';
import { copyText } from '../lib/clipboard';
import { roleAtLeast, useTeam } from '../lib/accounts';
import { englishTranslator, renderSegments, useLocale, type Translator } from '../lib/locale';
import { workspacesQuery } from '../lib/queries';
import { useToast } from '../lib/toast';
import { DingTalkAgentCard, DingTalkSetupApprovalCard, DingTalkSetupProgress } from './DingTalkAgentSetup';
import { dingtalkChatsQuery } from './DingTalkConnectGroupPage';
import { SessionModelField } from './DingTalkSessionModel';
import { feishuSetupCodeOf } from './FeishuAgentSetup';
import { modeLabel } from './FeishuConnectGroupPage';

const enT = englishTranslator.t;
type TranslateFn = Translator['t'];

/** `GET /integrations/dingtalk`: never the Client Secret, only whether one is saved and readable. */
export const dingtalkIntegrationQuery = () =>
  queryOptions({
    queryKey: ['integrations', 'dingtalk'] as const,
    queryFn: () => api<DingTalkIntegration>('/integrations/dingtalk'),
  });

export const NOT_ALLOWED_NOTICE = enT('settings.dingtalkNotAllowedNotice');
export const SECRET_UNREADABLE_NOTICE = enT('settings.dingtalkSecretUnreadableNotice');
export const QUOTA_NOTICE = enT('settings.dingtalkQuotaNotice');
export const PAUSED_NOTICE = enT('settings.dingtalkPausedNotice');
/** One Stream service per Client ID: a second one takes messages from the first. */
export const ONE_CONSUMER_NOTE = enT('settings.dingtalkOneConsumerNote');
export const SEND_TEST = enT('settings.feishuSendTest');
export const NO_OWNER_HINT = enT('settings.dingtalkNoOwnerHint');
export const CONNECT_ACCOUNT = enT('settings.dingtalkConnectAccount');
export const OWNER_HINT = enT('settings.dingtalkOwnerHint');
export const DEFAULT_WORKSPACE_HINT = enT('settings.dingtalkDefaultWorkspaceHint');

const at = (time: string, locale: UiLanguage) =>
  formatUiDate(new Date(time), locale, { dateStyle: 'medium', timeStyle: 'short' });

/** The connection in a badge's words; the settings page says the rest. */
export function connectionBadge(
  app: DingTalkAppSettings,
  allowed: boolean,
  t: TranslateFn = enT,
): { text: string; tone?: 'success' | 'warning' } {
  if (!allowed || !app.enabled) return { text: t('common.off') };
  if (app.secretUnreadable) return { text: t('settings.dingtalkBadgeNeedsSecret'), tone: 'warning' };
  switch (app.connection) {
    case 'CONNECTED':
      return { text: t('settings.githubBadgeConnected'), tone: 'success' };
    case 'CONNECTING':
      return { text: t('settings.dingtalkBadgeConnecting') };
    case 'RETRYING':
      return { text: t('settings.feishuNotConnected'), tone: 'warning' };
    case 'DISCONNECTED':
      return { text: t('settings.feishuNotConnected') };
  }
}

/** The app as it stands: its connection and last error, its switch, the test message, and its removal. */
function AppSummary({
  app, allowed, canManage = true, canWork = true, onReplace,
}: { app: DingTalkAppSettings; allowed: boolean; canManage?: boolean; canWork?: boolean; onReplace: () => void }) {
  const { t, resolved } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const switchId = useId();
  const testId = useId();
  const workspaceId = useId();
  const alertsId = useId();
  const approvalsId = useId();
  const showOrbitId = useId();
  const liveRepliesId = useId();
  const workspaces = useQuery(workspacesQuery());
  const change = useMutation({
    mutationFn: (body: DingTalkAppChange) => api<DingTalkIntegration>('/integrations/dingtalk', { method: 'PATCH', body }),
    onSuccess: (integration) => qc.setQueryData(dingtalkIntegrationQuery().queryKey, integration),
    onError: (e: Error) => message.error(t('settings.feishuChangeAppFailed'), e.message),
  });
  const remove = useMutation({
    mutationFn: () => api<DingTalkIntegration>('/integrations/dingtalk', { method: 'DELETE' }),
    onSuccess: (integration) => {
      qc.setQueryData(dingtalkIntegrationQuery().queryKey, integration);
      message.success(t('settings.dingtalkAppRemoved'));
    },
    onError: (e: Error) => message.error(t('settings.feishuRemoveAppFailed'), e.message),
  });
  const test = useMutation({
    mutationFn: () => api<DingTalkTestMessageResult>('/integrations/dingtalk/test', { method: 'POST' }),
    onSuccess: () => message.success(t('settings.feishuTestSent'), t('settings.dingtalkTestSentDetail')),
    onError: (e: Error) => message.error(t('settings.feishuTestFailed'), e.message),
  });
  const badge = connectionBadge(app, allowed, t);
  const retrying = allowed && app.enabled && app.connection === 'RETRYING' && app.nextAttemptAt !== null;
  return (
    <section className="orbit-card feishu-card" aria-label={t('settings.feishuYourApp')}>
      <div className="orbit-card-head">
        <h2 className="orbit-card-title">{t('settings.feishuYourApp')}</h2>
        <Badge tone={badge.tone}>{badge.text}</Badge>
      </div>
      <div className="orbit-card-body feishu-fields">
        {app.secretUnreadable && <div className="admin-signin-warning" role="alert">{t('settings.dingtalkSecretUnreadableNotice')}</div>}
        {app.quotaExceededAt && (
          <Alert
            type="warning"
            title={t('settings.dingtalkQuotaTitle')}
            description={t('settings.dingtalkQuotaDesc', {
              notice: t('settings.dingtalkQuotaNotice'),
              time: at(app.quotaExceededAt, resolved),
            })}
          />
        )}
        {app.lastError && (
          <Alert
            type="error"
            title={t('settings.dingtalkAppProblemTitle')}
            description={retrying ? t('settings.dingtalkRetryingAt', { error: app.lastError, time: at(app.nextAttemptAt!, resolved) }) : app.lastError}
          />
        )}
        <dl className="feishu-facts">
          <dt>{t('settings.dingtalkClientIdLabel')}</dt>
          <dd>
            <code>{app.clientId}</code>
          </dd>
          <dt>{t('settings.dingtalkClientSecretLabel')}</dt>
          <dd className="feishu-hint">{app.secretUnreadable ? t('settings.feishuSecretUnreadableState') : t('settings.feishuSecretSavedState')}</dd>
          <dt>{t('settings.dingtalkLastConnectedLabel')}</dt>
          <dd className="feishu-hint">{app.lastConnectedAt ? at(app.lastConnectedAt, resolved) : t('admin.usersNever')}</dd>
          <dt>{t('settings.dingtalkLastMessageLabel')}</dt>
          <dd className="feishu-hint">{app.lastMessageAt ? at(app.lastMessageAt, resolved) : t('settings.feishuNoEventsYet')}</dd>
        </dl>
        <div className="admin-signin-row">
          <div>
            <div className="admin-signin-label" id={switchId}>
              {t('settings.feishuUseThisApp')}
            </div>
            <div className="admin-signin-hint">{t('settings.feishuUseThisAppHint')}</div>
          </div>
          <Switch
            aria-labelledby={switchId}
            checked={app.enabled}
            disabled={!canManage}
            loading={change.isPending && change.variables?.enabled !== undefined}
            onCheckedChange={(enabled) => change.mutate({ enabled })}
          />
        </div>
        <div className="admin-signin-row">
          <div>
            <div className="admin-signin-label" id={workspaceId}>
              {t('settings.feishuDefaultWorkspace')}
            </div>
            <div className="admin-signin-hint">{t('settings.dingtalkDefaultWorkspaceHint')}</div>
          </div>
          <Select
            aria-labelledby={workspaceId}
            style={{ minWidth: 200 }}
            placeholder={t('common.none')}
            clearable
            clearLabel={t('settings.feishuNoDefaultWorkspace')}
            disabled={!canManage}
            loading={workspaces.isPending || (change.isPending && change.variables?.defaultWorkspaceId !== undefined)}
            value={app.defaultWorkspaceId}
            onValueChange={(defaultWorkspaceId) => change.mutate({ defaultWorkspaceId })}
            options={(workspaces.data ?? []).map((w: { id: string; name: string }) => ({ value: w.id, label: w.name }))}
          />
        </div>
        <SessionModelField
          chosen={app.newSessionModel}
          workspaceId={app.defaultWorkspaceId}
          disabled={!canManage}
          loading={change.isPending && change.variables?.newSessionModel !== undefined}
          onChange={(newSessionModel) => change.mutate({ newSessionModel })}
        />
        <GroupTemplateField key={app.groupTemplateId ?? ''} saved={app.groupTemplateId ?? ''} canManage={canManage} />
        <div className="admin-signin-row">
          <div>
            <div className="admin-signin-label" id={alertsId}>
              {t('settings.dingtalkSendAlerts')}
            </div>
            <div className="admin-signin-hint">{t('settings.dingtalkAlertsHint')}</div>
          </div>
          <Switch
            aria-labelledby={alertsId}
            checked={app.alertsInDingTalk}
            disabled={!canManage}
            loading={change.isPending && change.variables?.alertsInDingTalk !== undefined}
            onCheckedChange={(alertsInDingTalk) => change.mutate({ alertsInDingTalk })}
          />
        </div>
        {/* It only shapes approval cards, so it is shown only while alerts are sent; its value is kept. */}
        {app.alertsInDingTalk && (
          <div className="admin-signin-row">
            <div>
              <div className="admin-signin-label" id={approvalsId}>
                {t('settings.dingtalkAnswerApprovals')}
              </div>
              <div className="admin-signin-hint">{t('settings.dingtalkApprovalsHint')}</div>
            </div>
            <Switch
              aria-labelledby={approvalsId}
              checked={app.approvalsInDingTalk}
              disabled={!canManage}
              loading={change.isPending && change.variables?.approvalsInDingTalk !== undefined}
              onCheckedChange={(approvalsInDingTalk) => change.mutate({ approvalsInDingTalk })}
            />
          </div>
        )}
        <div className="admin-signin-row">
          <div>
            <div className="admin-signin-label" id={showOrbitId}>
              {t('settings.dingtalkShowOrbit')}
            </div>
            <div className="admin-signin-hint">{t('settings.dingtalkShowOrbitHint')}</div>
          </div>
          <Switch
            aria-labelledby={showOrbitId}
            checked={app.showOrbit}
            disabled={!canManage}
            loading={change.isPending && change.variables?.showOrbit !== undefined}
            onCheckedChange={(showOrbit) => change.mutate({ showOrbit })}
          />
        </div>
        <div className="admin-signin-row">
          <div>
            <div className="admin-signin-label" id={liveRepliesId}>
              {t('settings.dingtalkLiveReplies')}
            </div>
            <div className="admin-signin-hint">{t('settings.dingtalkLiveRepliesHint')}</div>
          </div>
          <Switch
            aria-labelledby={liveRepliesId}
            checked={app.liveReplies}
            disabled={!canManage}
            loading={change.isPending && change.variables?.liveReplies !== undefined}
            onCheckedChange={(liveReplies) => change.mutate({ liveReplies })}
          />
        </div>
        <div className="admin-signin-row">
          <div>
            <div className="admin-signin-label">{t('settings.dingtalkTestMessageLabel')}</div>
            <div className="admin-signin-hint" id={testId}>
              {app.ownerStaffId
                ? t('settings.dingtalkTestGoesTo', { owner: app.ownerName ?? t('settings.dingtalkDefaultOwnerName') })
                : t('settings.dingtalkNoOwnerHint')}
            </div>
          </div>
          <Button
            aria-describedby={testId}
            disabled={!allowed || !canWork || !app.enabled || app.secretUnreadable || !app.ownerStaffId}
            loading={test.isPending}
            onClick={() => test.mutate()}
          >
            {t('settings.feishuSendTest')}
          </Button>
        </div>
        {canManage && (
          <div className="feishu-actions">
            <Button onClick={onReplace} disabled={!allowed}>
              {t('settings.feishuReplaceCredentials')}
            </Button>
            <Popconfirm
              title={t('settings.dingtalkRemoveAppTitle')}
              description={t('settings.dingtalkRemoveAppDesc')}
              confirmText={t('settings.feishuRemoveApp')}
              danger
              onConfirm={() => remove.mutateAsync()}
              trigger={
                <Button danger loading={remove.isPending}>
                  {t('settings.feishuRemoveApp')}
                </Button>
              }
            />
          </div>
        )}
      </div>
    </section>
  );
}

/** The DingTalk template `/group` makes groups from. Blank is no template. */
function GroupTemplateField({ saved, canManage = true }: { saved: string; canManage?: boolean }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const [value, setValue] = useState(saved);
  const ids = { field: useId(), hint: useId() };
  const groupTemplateId = value.trim();
  const save = useMutation({
    mutationFn: (body: DingTalkAppChange) => api<DingTalkIntegration>('/integrations/dingtalk', { method: 'PATCH', body }),
    onSuccess: (integration) => {
      qc.setQueryData(dingtalkIntegrationQuery().queryKey, integration);
      message.success(t(groupTemplateId ? 'settings.dingtalkGroupTemplateSaved' : 'settings.dingtalkGroupTemplateCleared'));
    },
    onError: (e: Error) => message.error(t('settings.dingtalkSaveAppFailed'), e.message),
  });
  return (
    <form
      className="admin-signin-field"
      onSubmit={(event) => {
        event.preventDefault();
        if (groupTemplateId !== saved && !save.isPending) save.mutate({ groupTemplateId: groupTemplateId || null });
      }}
    >
      <label className="admin-signin-label" htmlFor={ids.field}>
        {t('settings.dingtalkGroupTemplate')}
      </label>
      <div className="feishu-code-row">
        <Input
          id={ids.field}
          aria-describedby={ids.hint}
          value={value}
          disabled={!canManage}
          maxLength={DINGTALK_GROUP_TEMPLATE_ID_MAX_LENGTH}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setValue(e.target.value)}
        />
        <Button type="submit" disabled={!canManage || groupTemplateId === saved} loading={save.isPending}>
          {t('common.save')}
        </Button>
      </div>
      <div className="admin-signin-hint" id={ids.hint}>{t('settings.dingtalkGroupTemplateHint')}</div>
    </form>
  );
}

const OFF_REASONS = {
  BOT_REMOVED: 'settings.dingtalkOffReasonBotRemoved',
  BOT_PENDING: 'settings.dingtalkOffReasonBotPending',
  OWNER: 'settings.feishuOffReasonOwner',
} as const satisfies Record<NonNullable<DingTalkChatRoute['disabledReason']>, string>;

/** The app's owner, and the one-time code that makes whoever sends it to the bot the owner. */
function OwnerSection({ app, allowed, canWork = true }: { app: DingTalkAppSettings; allowed: boolean; canWork?: boolean }) {
  const { t, segments, resolved } = useLocale();
  const message = useToast();
  const [made, setMade] = useState<{ code: DingTalkConnectCode; owner: string | null } | null>(null);
  const owner = app.ownerStaffId;
  // Made while someone else, or nobody, was the owner: a new owner means it was used.
  const shown = made !== null && made.owner === owner ? made.code : null;
  const generate = useMutation({
    mutationFn: () => api<DingTalkConnectCode>('/integrations/dingtalk/connect-codes', { method: 'POST' }),
    onSuccess: (code) => setMade({ code, owner }),
    onError: (e: Error) => message.error(t('settings.feishuGenerateCodeFailed'), e.message),
  });
  const copy = async (code: string) => {
    if (await copyText(code)) message.success(t('settings.feishuCodeCopied'));
    else message.error(t('settings.feishuCopyCodeFailed'), t('settings.feishuCopyByHand'));
  };
  return (
    <section className="orbit-card feishu-card" aria-label={t('settings.dingtalkYourAccount')}>
      <div className="orbit-card-head">
        <h2 className="orbit-card-title">{t('settings.dingtalkYourAccount')}</h2>
        {owner ? <Badge tone="success">{t('settings.githubBadgeConnected')}</Badge> : <Badge>{t('settings.feishuNotConnected')}</Badge>}
      </div>
      <div className="orbit-card-body feishu-fields">
        <p className="feishu-owner-state">
          {owner ? (
            renderSegments(
              segments('settings.feishuConnectedAs', { name: app.ownerName ?? owner }),
              [(children) => <strong className="feishu-owner-name">{children}</strong>],
            )
          ) : (
            t('settings.dingtalkNoOwnerYet')
          )}
        </p>
        <p className="feishu-hint">{t('settings.dingtalkOwnerHint')}</p>
        {shown && (
          <div className="feishu-code" aria-label={t('settings.feishuYourCodeAria')}>
            <div className="feishu-code-row">
              <code className="feishu-code-value">{shown.code}</code>
              <Button size="small" onClick={() => void copy(shown.code)}>
                {t('settings.accessTokensCopy')}
              </Button>
            </div>
            <p className="feishu-hint">
              {t('settings.dingtalkSendCodeHint', {
                time: formatUiTime(new Date(shown.expiresAt), resolved, { hour: '2-digit', minute: '2-digit' }),
              })}
            </p>
          </div>
        )}
        <div className="feishu-actions">
          <Button variant={owner ? 'default' : 'primary'} disabled={!allowed || !canWork} loading={generate.isPending} onClick={() => generate.mutate()}>
            {shown
              ? t('settings.feishuGenerateAnotherCode')
              : owner ? t('settings.feishuConnectDifferentAccount') : t('settings.dingtalkConnectAccount')}
          </Button>
        </div>
      </div>
    </section>
  );
}

/** One connected group: where its sessions open and how, with its switch and its removal. */
function GroupRow({ route, workspaceName, canManage = true }: { route: DingTalkChatRoute; workspaceName: string; canManage?: boolean }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const switchId = useId();
  const refresh = () => qc.invalidateQueries({ queryKey: ['integrations', 'dingtalk', 'chats'] });
  const change = useMutation({
    mutationFn: (body: DingTalkChatChange) => api<DingTalkChatRoute>(`/integrations/dingtalk/chats/${route.id}`, { method: 'PATCH', body }),
    onSuccess: () => void refresh(),
    onError: (e: Error) => message.error(t('settings.feishuChangeGroupFailed'), e.message),
  });
  const remove = useMutation({
    mutationFn: () => api<{ removed: true }>(`/integrations/dingtalk/chats/${route.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void refresh();
      message.success(t('settings.feishuGroupRemoved'));
    },
    onError: (e: Error) => message.error(t('settings.feishuRemoveGroupFailed'), e.message),
  });
  const name = route.chatName ?? t('settings.feishuUnnamedGroup');
  const who = route.allowedSenders === null
    ? t('settings.dingtalkEveryoneInGroup')
    : route.allowedSenders.length === 0
      ? t('settings.dingtalkOnlyYou')
      : t('settings.feishuPeopleAndYou', { count: route.allowedSenders.length });
  return (
    <li className="feishu-group" aria-label={name}>
      <div className="admin-signin-row">
        <div>
          <div className="admin-signin-label" id={switchId}>{name}</div>
          <div className="admin-signin-hint">
            {route.followsSession ? t('settings.dingtalkGroupFollowsSummary', {
              session: route.followsSession.title ?? t('settings.dingtalkSessionGone'), who,
            }) : t('settings.feishuGroupSummary', {
              workspace: workspaceName,
              mode: modeLabel(route.permissionMode, t),
              who,
              concurrent: String(route.maxConcurrentSessions),
              perDay: String(route.sessionsPerDay),
            })}
          </div>
          <div className="admin-signin-hint">
            {route.enabled
              ? !route.followsSession && t('settings.dingtalkGroupToday', { count: route.sessionsToday })
              : t(OFF_REASONS[route.disabledReason ?? 'OWNER'])}
          </div>
        </div>
        <div className="feishu-group-actions">
          <Switch
            aria-labelledby={switchId}
            checked={route.enabled}
            disabled={!canManage || (!route.enabled && (route.disabledReason === 'BOT_REMOVED' || route.disabledReason === 'BOT_PENDING'))}
            loading={change.isPending}
            onCheckedChange={(enabled) => change.mutate({ enabled })}
          />
          {canManage && (
            <Popconfirm
              title={t('settings.feishuRemoveGroupTitle', { name })}
              description={t('settings.feishuRemoveGroupDesc')}
              confirmText={t('settings.feishuRemoveGroup')}
              danger
              onConfirm={() => remove.mutateAsync()}
              trigger={
                <Button size="small" danger loading={remove.isPending}>
                  {t('settings.poolRemove')}
                </Button>
              }
            />
          )}
        </div>
      </div>
    </li>
  );
}

/** The groups connected to this app. A group is opened by its first mention of the bot; the owner's `@bot connect` there changes how. */
function GroupsSection({ canManage = true }: { canManage?: boolean }) {
  const { t } = useLocale();
  const chats = useQuery(dingtalkChatsQuery());
  const workspaces = useQuery(workspacesQuery());
  const nameOf = (id: string) =>
    ((workspaces.data ?? []) as Array<{ id: string; name: string }>).find((w) => w.id === id)?.name ?? t('settings.feishuAWorkspace');
  return (
    <section className="orbit-card feishu-card" aria-label={t('settings.feishuGroupsTitle')}>
      <div className="orbit-card-head">
        <h2 className="orbit-card-title">{t('settings.feishuGroupsTitle')}</h2>
      </div>
      <div className="orbit-card-body feishu-fields">
        <p className="feishu-hint">{t('settings.dingtalkGroupsHint')}</p>
        {chats.isPending && <Spinner />}
        {chats.isError && <Alert type="error" title={t('settings.feishuLoadGroupsFailed')} description={chats.error.message} />}
        {chats.isSuccess && chats.data.routes.length === 0 && <p className="feishu-hint">{t('settings.feishuNoGroupsConnected')}</p>}
        {chats.isSuccess && chats.data.routes.length > 0 && (
          <ul className="feishu-groups">
            {chats.data.routes.map((route) => <GroupRow key={route.id} route={route} workspaceName={nameOf(route.workspaceId)} canManage={canManage} />)}
          </ul>
        )}
      </div>
    </section>
  );
}

/** Replies and alerts that did not reach the owner, or may not have: DingTalk gives no way to ask, so nothing is sent twice. */
function UndeliveredSection({ app }: { app: DingTalkAppSettings }) {
  const { t, resolved } = useLocale();
  return (
    <section className="orbit-card feishu-card" aria-label={t('settings.dingtalkUndeliveredTitle')}>
      <div className="orbit-card-head">
        <h2 className="orbit-card-title">{t('settings.dingtalkUndeliveredTitle')}</h2>
      </div>
      <div className="orbit-card-body feishu-fields">
        <p className="feishu-hint">{t('settings.dingtalkUndeliveredHint')}</p>
        <ul className="feishu-names">
          {app.undelivered.map((message) => (
            <li key={`${message.sessionId} ${message.at}`}>
              <span className="feishu-copy">
                {message.title === null ? t('settings.dingtalkDeletedSession')
                  : message.sessionId === null ? message.title : <Link to={`/sessions/${message.sessionId}`}>{message.title}</Link>}
                <Badge tone="warning">{message.state === 'UNKNOWN' ? t('settings.dingtalkDeliveryUnknown') : t('settings.dingtalkNotDelivered')}</Badge>
              </span>
              <span className="feishu-hint">
                {at(message.at, resolved)}
                {message.error && `. ${message.error}`}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** The Client ID and Client Secret, saved only once DingTalk accepted them; a refusal shows DingTalk's own reason. */
function CredentialsForm({
  app, allowed, onDone,
}: { app: DingTalkAppSettings | null; allowed: boolean; onDone?: () => void }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const [clientId, setClientId] = useState(app?.clientId ?? '');
  const [secret, setSecret] = useState('');
  const ids = { title: useId(), clientId: useId(), secret: useId() };
  const save = useMutation({
    mutationFn: (body: DingTalkAppConnect) => api<DingTalkIntegration>('/integrations/dingtalk', { method: 'PUT', body }),
    onSuccess: (integration) => {
      qc.setQueryData(dingtalkIntegrationQuery().queryKey, integration);
      setSecret('');
      message.success(t('settings.dingtalkAppSaved'), t('settings.dingtalkAppSavedDetail'));
      onDone?.();
    },
  });
  const edit = (apply: () => void) => {
    apply();
    if (save.isError) save.reset();
  };
  const ready = allowed && clientId.trim() !== '' && secret.trim() !== '';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || save.isPending) return;
    save.mutate({ clientId: clientId.trim(), clientSecret: secret.trim() });
  };
  return (
    <form className="orbit-card feishu-card" onSubmit={submit} aria-labelledby={ids.title}>
      <div className="orbit-card-head">
        <h2 className="orbit-card-title" id={ids.title}>
          {app ? t('settings.feishuReplaceCredentials') : t('settings.dingtalkConnectYourApp')}
        </h2>
      </div>
      <div className="orbit-card-body feishu-fields">
        <div className="admin-signin-field">
          <label className="admin-signin-label" htmlFor={ids.clientId}>
            {t('settings.dingtalkClientIdLabel')}
          </label>
          <Input
            id={ids.clientId}
            value={clientId}
            placeholder="dingabcdefghijklmnop"
            autoComplete="off"
            spellCheck={false}
            disabled={!allowed}
            onChange={(e) => edit(() => setClientId(e.target.value))}
          />
        </div>
        <div className="admin-signin-field">
          <label className="admin-signin-label" htmlFor={ids.secret}>
            {t('settings.dingtalkClientSecretLabel')}
          </label>
          <Input
            id={ids.secret}
            type="password"
            value={secret}
            placeholder={app ? t('settings.dingtalkSecretPlaceholderReplace') : t('settings.dingtalkSecretPlaceholderNew')}
            autoComplete="new-password"
            spellCheck={false}
            disabled={!allowed}
            onChange={(e) => edit(() => setSecret(e.target.value))}
          />
          <div className="admin-signin-hint">
            {t('settings.dingtalkSecretHint')}
          </div>
        </div>
        {save.isError && <Alert type="error" title={t('settings.dingtalkSaveAppFailed')} description={save.error.message} />}
        <div className="feishu-actions">
          {onDone && (
            <Button onClick={onDone} disabled={save.isPending}>
              {t('common.cancel')}
            </Button>
          )}
          <Button variant="primary" type="submit" disabled={!ready} loading={save.isPending}>
            {app ? t('common.save') : t('settings.dingtalkConnectButton')}
          </Button>
        </div>
      </div>
    </form>
  );
}

const PERMISSION_DESCRIPTIONS = {
  qyapi_robot_sendmsg: 'settings.dingtalkSetupStep3PermDesc',
  'AICard.Instance.Write': 'settings.dingtalkSetupStep3CardPermDesc',
  qyapi_chat_manage: 'settings.dingtalkSetupStep3GroupPermDesc',
} as const satisfies Record<(typeof DINGTALK_APP_PERMISSIONS)[number], string>;

/** What to do in DingTalk's developer console, in the order its documentation gives. */
function SetupSteps() {
  const { t, segments } = useLocale();
  const message = useToast();
  const copy = async (name: string) => {
    if (await copyText(name)) message.success(t('settings.dingtalkCopiedItem', { name }));
    else message.error(t('settings.dingtalkCopyItemFailed', { name }), t('settings.feishuCopyByHand'));
  };
  return (
    <section className="orbit-card feishu-card" aria-label={t('settings.dingtalkSetupTitle')}>
      <div className="orbit-card-head">
        <h2 className="orbit-card-title">{t('settings.dingtalkSetupTitle')}</h2>
      </div>
      <div className="orbit-card-body">
        <ol className="feishu-steps">
          <li>
            <div className="admin-signin-label">{t('settings.dingtalkSetupStep1Title')}</div>
            <p>
              {renderSegments(segments('settings.dingtalkSetupStep1Body'), [
                (children) => (
                  <a href={DINGTALK_CONSOLE_URL} target="_blank" rel="noreferrer">
                    {children}
                  </a>
                ),
              ])}
            </p>
          </li>
          <li>
            <div className="admin-signin-label">{t('settings.dingtalkSetupStep2Title')}</div>
            <p>{t('settings.dingtalkSetupStep2Body')}</p>
          </li>
          <li>
            <div className="admin-signin-label">{t('settings.dingtalkSetupStep3Title')}</div>
            <ul className="feishu-names">
              {DINGTALK_APP_PERMISSIONS.map((name) => (
                <li key={name}>
                  <span className="feishu-copy">
                    <code>{name}</code>
                    <Button size="small" aria-label={t('settings.feishuCopyNameAria', { name })} onClick={() => void copy(name)}>
                      {t('settings.accessTokensCopy')}
                    </Button>
                  </span>
                  <span className="feishu-hint">{t(PERMISSION_DESCRIPTIONS[name])}</span>
                </li>
              ))}
            </ul>
          </li>
          <li>
            <div className="admin-signin-label">{t('settings.dingtalkSetupStep4Title')}</div>
            <p>{t('settings.dingtalkSetupStep4Body')}</p>
          </li>
          <li>
            <div className="admin-signin-label">{t('settings.dingtalkSetupStep5Title')}</div>
            <p>{t('settings.dingtalkSetupStep5Body')}</p>
          </li>
          <li>
            <div className="admin-signin-label">{t('settings.dingtalkSetupStep6Title')}</div>
            <p>{t('settings.dingtalkSetupStep6Body')}</p>
          </li>
        </ol>
        <p className="feishu-hint">{t('settings.dingtalkOneConsumerNote')}</p>
      </div>
    </section>
  );
}

/**
 * Settings → Integrations → DingTalk: the account's own DingTalk internal app. The Client Secret goes in and never comes
 * back. Nothing announces a change of the connection, or an approval in another tab, so while an app is on, and while there is
 * none yet, the page reads it again every few seconds.
 */
export function DingTalkIntegrationPage() {
  const { t, resolved } = useLocale();
  const team = useTeam();
  const qc = useQueryClient();
  const [replacing, setReplacing] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const linked = searchParams.get('setup');
  const [setupCode, setSetupCode] = useState<string | null>(null);
  // Out of the address bar once read, so a reload does not open a request that was decided meanwhile.
  useEffect(() => {
    if (!linked) return;
    setSetupCode(feishuSetupCodeOf(linked));
    setSearchParams({}, { replace: true });
  }, [linked, setSearchParams]);
  const integration = useQuery({
    ...dingtalkIntegrationQuery(),
    refetchInterval: ({ state: { data } }) => (data?.allowed && (!data.app || data.app.enabled) ? 5_000 : false),
  });
  if (integration.isPending) {
    return (
      <div className="settings-page feishu-page">
        <Spinner />
      </div>
    );
  }
  if (integration.isError) {
    return (
      <div className="settings-page feishu-page">
        <SettingsHeader title={t('settings.pageDingTalk')} />
        <Alert
          type="error"
          title={t('settings.dingtalkLoadFailed')}
          description={integration.error.message}
          action={<Button size="small" onClick={() => void integration.refetch()}>{t('common.retry')}</Button>}
        />
      </div>
    );
  }
  const { allowed, pausedUntil, app, agentSetupReady } = integration.data;
  const canManage = !team || roleAtLeast(team.role, 'ADMIN');
  const canWork = !team || roleAtLeast(team.role, 'MEMBER');
  return (
    <div className="settings-page feishu-page">
      <SettingsHeader
        title={t('settings.pageDingTalk')}
        description={t('settings.dingtalkPageDescription')}
      />
      {team && !canManage && (
        <p className="team-admin-only">Only an owner or admin of {team.name} can change {team.name}&apos;s DingTalk app.</p>
      )}
      {!allowed && (
        <Alert
          type="warning"
          title={t('settings.dingtalkNotAllowedNotice')}
          description={app ? t('settings.feishuNotAllowedWithApp') : t('settings.dingtalkNotAllowedNoApp')}
          className="feishu-not-allowed"
        />
      )}
      {pausedUntil && (
        <Alert
          type="warning"
          title={t('settings.dingtalkPausedTitle')}
          description={t('settings.dingtalkPausedDesc', {
            notice: t('settings.dingtalkPausedNotice'),
            time: at(pausedUntil, resolved),
          })}
          className="feishu-not-allowed"
        />
      )}
      {canManage && allowed && setupCode && (
        <DingTalkSetupApprovalCard
          key={setupCode}
          code={setupCode}
          onDone={(updated) => {
            // A write's answer does not say whether Orbit's agent can run; it did not change.
            qc.setQueryData(dingtalkIntegrationQuery().queryKey, { ...updated, agentSetupReady });
            setSetupCode(null);
            setReplacing(false);
          }}
          onCancel={() => setSetupCode(null)}
        />
      )}
      {canManage && allowed && <DingTalkAgentCard app={app} agentSetupReady={agentSetupReady === true} onSelectCode={setSetupCode} />}
      {app && <AppSummary app={app} allowed={allowed} canManage={canManage} canWork={canWork} onReplace={() => setReplacing(true)} />}
      {app && <OwnerSection app={app} allowed={allowed} canWork={canWork} />}
      {app && <GroupsSection canManage={canManage} />}
      {app && app.undelivered.length > 0 && <UndeliveredSection app={app} />}
      {canManage && (!app || replacing) && (
        <CredentialsForm key={app?.clientId ?? 'new'} app={app} allowed={allowed} onDone={app ? () => setReplacing(false) : undefined} />
      )}
      {canManage && allowed && !app?.ownerStaffId && <DingTalkSetupProgress app={app} staged={setupCode !== null} />}
      <SetupSteps />
    </div>
  );
}
