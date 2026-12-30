import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  FEISHU_APP_CALLBACKS,
  FEISHU_APP_EVENTS,
  FEISHU_APP_SCOPES,
  FEISHU_CHAT_MAX_CONCURRENT_LIMIT,
  FEISHU_CHAT_SESSIONS_PER_DAY_LIMIT,
  FEISHU_OPEN_PLATFORM_ORIGINS,
  FEISHU_PLATFORMS,
  formatUiDate,
  formatUiTime,
  type FeishuAccessChange,
  type FeishuAccessMode,
  type FeishuAccessSettings,
  type FeishuAppChange,
  type FeishuAppConnect,
  type FeishuAppSettings,
  type FeishuChatChange,
  type FeishuChatRoute,
  type FeishuConnectCode,
  type FeishuIntegration,
  type FeishuPlatform,
  type FeishuTestMessageResult,
  type UiLanguage,
} from '@orbit/shared';
import { api } from '../api';
import { Alert } from '../components/ui/Alert';
import { Badge } from '../components/ui/Badge';
import { Button, LinkButton } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { NumberInput } from '../components/ui/NumberInput';
import { Popconfirm } from '../components/ui/Popconfirm';
import { Radio, RadioGroup } from '../components/ui/Radio';
import { Select } from '../components/ui/Select';
import { Spinner } from '../components/ui/Spinner';
import { Switch } from '../components/ui/Switch';
import '../components/ui/Card.css';
import { SettingsHeader } from '../components/settings';
import { copyText } from '../lib/clipboard';
import { englishTranslator, renderSegments, useLocale, type Translator } from '../lib/locale';
import { useToast } from '../lib/toast';
import { workspacesQuery } from '../lib/queries';
import { useManagedRunnerId } from '../lib/managedRunner';
import { feishuChatsQuery, getFeishuGroupModes, modeLabel, runnerName, type WorkspaceRow } from './FeishuConnectGroupPage';
import {
  FeishuAgentManageCard,
  FeishuAgentSetupHero,
  FeishuSetupApprovalCard,
  FeishuSetupStepper,
  feishuGroupRemovedFixPrompt,
  feishuOrigin,
  feishuOwnerNameFixPrompt,
  feishuSetupCodeOf,
} from './FeishuAgentSetup';
import { Tooltip } from '../components/ui/Tooltip';

const enT = englishTranslator.t;
type TranslateFn = Translator['t'];
const pickT = (t?: TranslateFn): TranslateFn => (typeof t === 'function' ? t : englishTranslator.t);
const pickLocale = (locale?: UiLanguage): UiLanguage => (locale === 'en' || locale === 'zh-Hans' ? locale : 'en');

/** `GET /integrations/feishu` (docs/feishu-bot-design.md §4.1, §10): never the App Secret, only whether one is saved and readable. */
export const feishuIntegrationQuery = () =>
  queryOptions({
    queryKey: ['integrations', 'feishu'] as const,
    queryFn: () => api<FeishuIntegration>('/integrations/feishu'),
  });

const platformLabel = (platform: FeishuPlatform, t?: TranslateFn) =>
  pickT(t)(platform === 'LARK' ? 'settings.feishuPlatformLark' : 'settings.feishuPlatformFeishu');

export const FEISHU_PLATFORM_NAMES: Readonly<Record<FeishuPlatform, string>> = {
  FEISHU: enT('settings.feishuPlatformFeishu'),
  LARK: enT('settings.feishuPlatformLark'),
};

/** The open platform's host, as each platform's choice names it. */
const hostOf = (platform: FeishuPlatform) => new URL(FEISHU_OPEN_PLATFORM_ORIGINS[platform]).host;

/** Where a platform's apps are made: its developer console. */
const consoleOf = (platform: FeishuPlatform) => `${FEISHU_OPEN_PLATFORM_ORIGINS[platform]}/app`;

const FEISHU_SCOPE_PURPOSE_KEYS = {
  'im:message:send_as_bot': 'settings.feishuScopeSendAsBot',
  'im:message.p2p_msg:readonly': 'settings.feishuScopeP2pMsg',
  'im:message.group_at_msg:readonly': 'settings.feishuScopeGroupAtMsg',
  'im:message:readonly': 'settings.feishuScopeMessageRead',
  'im:chat:readonly': 'settings.feishuScopeChatRead',
  'im:chat:create': 'settings.feishuScopeChatCreate',
  'contact:user.base:readonly': 'settings.feishuScopeUserBase',
  'application:application:self_manage': 'settings.feishuScopeAppSelfManage',
} as const;

/** What each permission the app needs lets it do (§4.2), in the order the steps list them. */
export const FEISHU_SCOPE_PURPOSES: Readonly<Record<(typeof FEISHU_APP_SCOPES)[number], string>> = {
  'im:message:send_as_bot': enT('settings.feishuScopeSendAsBot'),
  'im:message.p2p_msg:readonly': enT('settings.feishuScopeP2pMsg'),
  'im:message.group_at_msg:readonly': enT('settings.feishuScopeGroupAtMsg'),
  'im:message:readonly': enT('settings.feishuScopeMessageRead'),
  'im:chat:readonly': enT('settings.feishuScopeChatRead'),
  'im:chat:create': enT('settings.feishuScopeChatCreate'),
  'contact:user.base:readonly': enT('settings.feishuScopeUserBase'),
  'application:application:self_manage': enT('settings.feishuScopeAppSelfManage'),
};

/** What the alerts switch says. Off by default. */
export const ALERTS_IN_FEISHU_HINT = enT('settings.feishuAlertsHint');

/** §6.4: what the detail switch says, off (the default) and on. Feishu keeps whatever a card carries. */
export const MESSAGE_DETAIL_HINT = enT('settings.feishuMessageDetailHint');

/** §7.2, decision 1: what the approvals switch says. "Always allow" stays in Orbit either way. */
export const APPROVALS_IN_FEISHU_HINT = enT('settings.feishuApprovalsHint');

/** §15.2: what the Show Orbit in Feishu switch says (board 01-hide-orbit ①). On by default. */
export const SHOW_ORBIT_HINT = enT('settings.feishuShowOrbitHint');

/** §7.3: what the default workspace is for. */
export const DEFAULT_WORKSPACE_HINT = enT('settings.feishuDefaultWorkspaceHint');

export const NOT_ALLOWED_NOTICE = enT('settings.feishuNotAllowedNotice');
/** Said when the saved secret no longer decrypts (§4.1): the app stays, but Orbit cannot act as it until the secret is entered again. */
export const SECRET_UNREADABLE_NOTICE = enT('settings.feishuSecretUnreadableNotice');
/** §3.2: an app's events go to one of its long connections at random, so it serves one consumer. */
export const ONE_CONSUMER_NOTE = enT('settings.feishuOneConsumerNote');

/** A name to type into the developer console exactly as written, with a button that copies it. */
function CopyName({ name, onCopy }: { name: string; onCopy: (name: string) => void }) {
  const { t } = useLocale();
  return (
    <span className="feishu-copy">
      <code>{name}</code>
      <Button size="small" aria-label={t('settings.feishuCopyNameAria', { name })} onClick={() => onCopy(name)}>
        {t('settings.accessTokensCopy')}
      </Button>
    </span>
  );
}

/** How many Orbit servers hold the app's long connection now (§4.4): each server connects every app on its own. */
export function connectionText(app: FeishuAppSettings, t?: TranslateFn): string {
  const tr = pickT(t);
  if (!app.enabled) return tr('common.off');
  if (app.connectedReplicas === 0) return tr('settings.feishuConnNotConnected');
  return tr('settings.feishuConnReplicas', { count: app.connectedReplicas });
}

/** The app as it stands: its platform and App ID, whether its secret is saved, its switch, and its removal. */
function AppSummary({
  app, allowed, onReplace,
}: { app: FeishuAppSettings; allowed: boolean; onReplace: () => void }) {
  const { t, resolved } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const switchId = useId();
  const alertsId = useId();
  const detailId = useId();
  const approvalsId = useId();
  const showOrbitId = useId();
  const workspaceId = useId();
  const workspaces = useQuery(workspacesQuery());
  const change = useMutation({
    mutationFn: (body: FeishuAppChange) => api<FeishuIntegration>('/integrations/feishu', { method: 'PATCH', body }),
    onSuccess: (integration) => qc.setQueryData(feishuIntegrationQuery().queryKey, integration),
    onError: (e: Error) => message.error(t('settings.feishuChangeAppFailed'), e.message),
  });
  const remove = useMutation({
    mutationFn: () => api<FeishuIntegration>('/integrations/feishu', { method: 'DELETE' }),
    onSuccess: (integration) => {
      qc.setQueryData(feishuIntegrationQuery().queryKey, integration);
      message.success(t('settings.feishuAppRemoved'));
    },
    onError: (e: Error) => message.error(t('settings.feishuRemoveAppFailed'), e.message),
  });
  const badge = app.secretUnreadable
    ? <Badge tone="warning">{t('settings.feishuBadgeNeedsSecret')}</Badge>
    : !app.enabled
      ? <Badge>{t('common.off')}</Badge>
      : <Badge tone="success">{t('settings.feishuBadgeSaved')}</Badge>;
  return (
    <section className="orbit-card feishu-card" aria-label={t('settings.feishuYourApp')}>
      <div className="orbit-card-head">
        <h2 className="orbit-card-title">{t('settings.feishuYourApp')}</h2>
        {badge}
      </div>
      <div className="orbit-card-body feishu-fields">
        {app.secretUnreadable && <div className="admin-signin-warning" role="alert">{t('settings.feishuSecretUnreadableNotice')}</div>}
        {app.lastError && (
          <Alert type="error" title={t('settings.feishuAppProblemTitle')} description={app.lastError} />
        )}
        <dl className="feishu-facts">
          <dt>{t('settings.feishuPlatformLabel')}</dt>
          <dd>
            {platformLabel(app.platform, t)} <span className="feishu-hint">({hostOf(app.platform)})</span>
          </dd>
          <dt>{t('settings.feishuAppIdLabel')}</dt>
          <dd>
            <code className="feishu-app-id">{app.appId}</code>
          </dd>
          <dt>{t('settings.feishuAppSecretLabel')}</dt>
          <dd className="feishu-hint">
            {app.secretUnreadable ? t('settings.feishuSecretUnreadableState') : t('settings.feishuSecretSavedState')}
          </dd>
          <dt>{t('settings.feishuConnectionLabel')}</dt>
          <dd>{connectionText(app, t)}</dd>
          {app.botName && (
            <>
              <dt>{t('settings.feishuBotLabel')}</dt>
              <dd>{app.botName}</dd>
            </>
          )}
          <dt>{t('settings.feishuLastEventLabel')}</dt>
          <dd className="feishu-hint">
            {app.lastEventAt
              ? formatUiDate(new Date(app.lastEventAt), resolved, { dateStyle: 'medium', timeStyle: 'short' })
              : t('settings.feishuNoEventsYet')}
          </dd>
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
            loading={change.isPending && change.variables?.enabled !== undefined}
            onCheckedChange={(enabled) => change.mutate({ enabled })}
          />
        </div>
        <div className="admin-signin-row">
          <div>
            <div className="admin-signin-label" id={alertsId}>
              {t('settings.feishuSendAlerts')}
            </div>
            <div className="admin-signin-hint">{t('settings.feishuAlertsHint')}</div>
          </div>
          <Switch
            aria-labelledby={alertsId}
            checked={app.alertsInFeishu}
            loading={change.isPending && change.variables?.alertsInFeishu !== undefined}
            onCheckedChange={(alertsInFeishu) => change.mutate({ alertsInFeishu })}
          />
        </div>
        {/* These two only shape alert cards, so they are shown only while alerts are sent; their values are kept. */}
        {app.alertsInFeishu && (
          <>
            <div className="admin-signin-row">
              <div>
                <div className="admin-signin-label" id={detailId}>
                  {t('settings.feishuIncludeDetails')}
                </div>
                <div className="admin-signin-hint">{t('settings.feishuMessageDetailHint')}</div>
              </div>
              <Switch
                aria-labelledby={detailId}
                checked={app.messageDetail === 'FULL'}
                loading={change.isPending && change.variables?.messageDetail !== undefined}
                onCheckedChange={(on) => change.mutate({ messageDetail: on ? 'FULL' : 'TITLES_ONLY' })}
              />
            </div>
            <div className="admin-signin-row">
              <div>
                <div className="admin-signin-label" id={approvalsId}>
                  {t('settings.feishuAnswerApprovals')}
                </div>
                <div className="admin-signin-hint">{t('settings.feishuApprovalsHint')}</div>
              </div>
              <Switch
                aria-labelledby={approvalsId}
                checked={app.approvalsInFeishu}
                loading={change.isPending && change.variables?.approvalsInFeishu !== undefined}
                onCheckedChange={(approvalsInFeishu) => change.mutate({ approvalsInFeishu })}
              />
            </div>
          </>
        )}
        <div className="admin-signin-row">
          <div>
            <div className="admin-signin-label" id={showOrbitId}>
              {t('settings.feishuShowOrbit')}
            </div>
            <div className="admin-signin-hint">{t('settings.feishuShowOrbitHint')}</div>
          </div>
          <Switch
            aria-labelledby={showOrbitId}
            checked={app.showOrbit}
            loading={change.isPending && change.variables?.showOrbit !== undefined}
            onCheckedChange={(showOrbit) => change.mutate({ showOrbit })}
          />
        </div>
        <div className="admin-signin-row">
          <div>
            <div className="admin-signin-label" id={workspaceId}>
              {t('settings.feishuDefaultWorkspace')}
            </div>
            <div className="admin-signin-hint">{t('settings.feishuDefaultWorkspaceHint')}</div>
          </div>
          <Select
            aria-labelledby={workspaceId}
            style={{ minWidth: 200 }}
            placeholder={t('common.none')}
            clearable
            clearLabel={t('settings.feishuNoDefaultWorkspace')}
            loading={workspaces.isPending || (change.isPending && change.variables?.defaultWorkspaceId !== undefined)}
            value={app.defaultWorkspaceId}
            onValueChange={(defaultWorkspaceId) => change.mutate({ defaultWorkspaceId })}
            options={(workspaces.data ?? []).map((w: { id: string; name: string }) => ({ value: w.id, label: w.name }))}
          />
        </div>
        <div className="feishu-actions">
          <Button onClick={onReplace} disabled={!allowed}>
            {t('settings.feishuReplaceCredentials')}
          </Button>
          <Popconfirm
            title={t('settings.feishuRemoveAppTitle')}
            description={t('settings.feishuRemoveAppDescription')}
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
      </div>
    </section>
  );
}

export const CONNECT_ACCOUNT = enT('settings.feishuConnectAccount');
export const OPEN_BOT = enT('settings.feishuOpenBot');
export const SEND_TEST = enT('settings.feishuSendTest');
export const DISCONNECT_OWNER = enT('settings.githubDisconnect');
/** §5.1: what the owner's identity is for, and who can take it. */
export const OWNER_HINT = enT('settings.feishuOwnerHint');

/**
 * Who the app's owner is (docs/feishu-bot-design.md §5): the Feishu account Orbit sends alerts to. Connect your Feishu
 * account generates a one-time code (8 characters, 10 minutes) to send the bot in a direct message; while one is shown,
 * the page reads the app again every few seconds, so the owner's name appears as soon as the bot has the code.
 * Disconnect clears it; the app stays connected. Send me a test message checks the whole way to the owner's chat.
 */
function OwnerSection({ app }: { app: FeishuAppSettings }) {
  const { t, segments, resolved } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const [code, setCode] = useState<FeishuConnectCode | null>(null);
  const owner = app.ownerOpenId;
  // The code was answered while someone else, or nobody, was the owner: a new owner means it was used.
  const [ownerAtCode, setOwnerAtCode] = useState<string | null>(null);
  const waiting = code !== null && owner === ownerAtCode && Date.parse(code.expiresAt) > Date.now();
  useQuery({ ...feishuIntegrationQuery(), refetchInterval: waiting ? 3_000 : false, enabled: waiting });
  const shown = code !== null && owner === ownerAtCode ? code : null;
  const generate = useMutation({
    mutationFn: () => api<FeishuConnectCode>('/integrations/feishu/connect-codes', { method: 'POST' }),
    onSuccess: (answer) => {
      setOwnerAtCode(owner);
      setCode(answer);
    },
    onError: (e: Error) => message.error(t('settings.feishuGenerateCodeFailed'), e.message),
  });
  const disconnect = useMutation({
    mutationFn: () => api<FeishuIntegration>('/integrations/feishu/owner', { method: 'DELETE' }),
    onSuccess: (integration) => {
      qc.setQueryData(feishuIntegrationQuery().queryKey, integration);
      setCode(null);
      message.success(t('settings.feishuOwnerDisconnected'), t('settings.feishuOwnerDisconnectedDetail'));
    },
    onError: (e: Error) => message.error(t('settings.feishuDisconnectFailed'), e.message),
  });
  const test = useMutation({
    mutationFn: () => api<FeishuTestMessageResult>('/integrations/feishu/test', { method: 'POST' }),
    onSuccess: () => message.success(t('settings.feishuTestSent'), t('settings.feishuTestSentDetail')),
    onError: (e: Error) => message.error(t('settings.feishuTestFailed'), e.message),
  });
  const copy = async (text: string) => {
    if (await copyText(text)) message.success(t('settings.feishuCodeCopied'));
    else message.error(t('settings.feishuCopyCodeFailed'), t('settings.feishuCopyByHand'));
  };
  return (
    <section className="orbit-card feishu-card" aria-label={t('settings.feishuYourFeishuAccount')}>
      <div className="orbit-card-head">
        <h2 className="orbit-card-title">{t('settings.feishuYourFeishuAccount')}</h2>
        {owner ? <Badge tone="success">{t('settings.githubBadgeConnected')}</Badge> : <Badge>{t('settings.feishuNotConnected')}</Badge>}
      </div>
      <div className="orbit-card-body feishu-fields">
        <p className="feishu-owner-state">
          {owner ? (
            renderSegments(
              segments('settings.feishuConnectedAs', { name: app.ownerName ?? t('settings.feishuUnknownOwnerName') }),
              [(children) => <strong className="feishu-owner-name">{children}</strong>],
            )
          ) : (
            t('settings.feishuNoOwnerYet')
          )}
        </p>
        {owner && !app.ownerName && (
          <Alert
            type="warning"
            title={t('settings.feishuOwnerNameMissingTitle')}
            description={t('settings.feishuOwnerNameMissingDesc')}
            action={
              <Button
                size="small"
                onClick={() => void copy(feishuOwnerNameFixPrompt(feishuOrigin(), app))}
              >
                {t('settings.feishuCopyFixPrompt')}
              </Button>
            }
          />
        )}
        <p className="feishu-hint">{t('settings.feishuOwnerHint')}</p>
        {shown && (
          <div className="feishu-code" aria-label={t('settings.feishuYourCodeAria')}>
            <div className="feishu-code-row">
              <code className="feishu-code-value">{shown.code}</code>
              <Button size="small" onClick={() => void copy(shown.code)}>
                {t('settings.accessTokensCopy')}
              </Button>
            </div>
            <p className="feishu-hint">
              {t('settings.feishuSendCodeHint', {
                time: formatUiTime(new Date(shown.expiresAt), resolved, { hour: '2-digit', minute: '2-digit' }),
              })}
            </p>
            <div>
              <LinkButton variant="primary" href={shown.applink} target="_blank" rel="noreferrer">
                {t('settings.feishuOpenBot')}
              </LinkButton>
            </div>
          </div>
        )}
        <div className="feishu-actions">
          {owner && (
            <Popconfirm
              title={t('settings.feishuDisconnectOwnerTitle')}
              description={t('settings.feishuDisconnectOwnerDesc')}
              confirmText={t('settings.githubDisconnect')}
              danger
              onConfirm={() => disconnect.mutateAsync()}
              trigger={
                <Button danger loading={disconnect.isPending}>
                  {t('settings.githubDisconnect')}
                </Button>
              }
            />
          )}
          {/* The span takes the pointer while the button is disabled, so the reason still shows. */}
          <Tooltip content={owner ? undefined : t('settings.feishuConnectAccountFirst')}>
            <span style={{ display: 'inline-flex' }}>
              <Button disabled={!owner} loading={test.isPending} onClick={() => test.mutate()}>
                {t('settings.feishuSendTest')}
              </Button>
            </span>
          </Tooltip>
          <Button variant={owner ? 'default' : 'primary'} loading={generate.isPending} onClick={() => generate.mutate()}>
            {owner
              ? (shown ? t('settings.feishuGenerateAnotherCode') : t('settings.feishuConnectDifferentAccount'))
              : shown ? t('settings.feishuGenerateAnotherCode') : t('settings.feishuConnectAccount')}
          </Button>
        </div>
      </div>
    </section>
  );
}

const ACCESS_CHOICE_KEYS = [
  { value: 'OWNER_ONLY' as FeishuAccessMode, labelKey: 'settings.feishuAccessOwnerOnly', hintKey: 'settings.feishuAccessOwnerOnlyHint' },
  { value: 'AVAILABILITY_SCOPE' as FeishuAccessMode, labelKey: 'settings.feishuAccessAvailability', hintKey: 'settings.feishuAccessAvailabilityHint' },
] as const;

/** §14.1: the two answers to "Who can use the bot", each with what it means. */
export const ACCESS_CHOICES: ReadonlyArray<{ value: FeishuAccessMode; label: string; hint: string }> =
  ACCESS_CHOICE_KEYS.map((c) => ({ value: c.value, label: enT(c.labelKey), hint: enT(c.hintKey) }));
export const OPEN_TO_OTHERS = enT('settings.feishuOpenToOthers');
/** §14.5: what opening the bot means, under the consequence's title. */
export const OPEN_ACCESS_CONSEQUENCE = enT('settings.feishuOpenAccessConsequence');
export const OPEN_ACCESS_AVAILABILITY = enT('settings.feishuOpenAccessAvailability');
export const ACCESS_OWNER_CHANNEL_NOTE = enT('settings.feishuAccessOwnerChannelNote');
export const openAccessConsequence = (runner: string, mode: string, t?: TranslateFn) =>
  pickT(t)('settings.feishuOpenAccessConsequenceTitle', { runner, mode: modeLabel(mode, t) });

type AccessDraft = Omit<FeishuAccessSettings, 'maxRunningPerPerson' | 'sessionsPerDayPerPerson' | 'maxRunningTotal' | 'sessionsPerDayTotal'> & {
  maxRunningPerPerson: number | null;
  sessionsPerDayPerPerson: number | null;
  maxRunningTotal: number | null;
  sessionsPerDayTotal: number | null;
};
const LIMIT_KEYS = ['maxRunningPerPerson', 'sessionsPerDayPerPerson', 'maxRunningTotal', 'sessionsPerDayTotal'] as const;

/**
 * Who can use the bot (docs/feishu-bot-design.md §14.1): only the owner, or everyone the app is available to in
 * Feishu, with the workspace, permission mode and limits of the sessions other people start. Saved with
 * PUT /integrations/feishu/access, an owner-channel route: the signed-in owner only, never an access token.
 */
function AccessSection({ app }: { app: FeishuAppSettings }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const managedRunnerId = useManagedRunnerId();
  const workspaces = useQuery(workspacesQuery());
  const saved = app.access;
  const [draft, setDraft] = useState<AccessDraft>(saved);
  const ids = { title: useId(), mode: useId(), workspace: useId(), permission: useId(), limits: useId() };
  const live = ((workspaces.data ?? []) as WorkspaceRow[]).filter((w) => !w.deletedAt && w.enabled !== false);
  const workspace = live.find((w) => w.id === draft.workspaceId);
  const open = draft.mode === 'AVAILABILITY_SCOPE';
  const groupModes = getFeishuGroupModes(t);
  const save = useMutation({
    mutationFn: (body: FeishuAccessChange) => api<FeishuIntegration>('/integrations/feishu/access', { method: 'PUT', body }),
    onSuccess: (integration) => {
      qc.setQueryData(feishuIntegrationQuery().queryKey, integration);
      if (integration.app) setDraft(integration.app.access);
      void qc.invalidateQueries({ queryKey: ['integrations', 'feishu', 'chats'] });
      message.success(
        integration.app?.access.mode === 'AVAILABILITY_SCOPE' ? t('settings.feishuBotOpenToast') : t('settings.feishuBotOwnerOnlyToast'),
      );
    },
  });
  const edit = (change: Partial<AccessDraft>) => {
    setDraft((was) => ({ ...was, ...change }));
    if (save.isError) save.reset();
  };
  const changed = (Object.keys(draft) as Array<keyof AccessDraft>).some((key) => draft[key] !== saved[key]);
  const ready = changed && (!open || (draft.workspaceId !== null && LIMIT_KEYS.every((key) => draft[key] !== null)));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || save.isPending) return;
    // Only you leaves the rest as saved, so opening the bot again needs nothing re-entered (§14.1).
    save.mutate(open
      ? {
        mode: draft.mode,
        workspaceId: draft.workspaceId,
        permissionMode: draft.permissionMode,
        maxRunningPerPerson: draft.maxRunningPerPerson!,
        sessionsPerDayPerPerson: draft.sessionsPerDayPerPerson!,
        maxRunningTotal: draft.maxRunningTotal!,
        sessionsPerDayTotal: draft.sessionsPerDayTotal!,
      }
      : { mode: draft.mode });
  };
  const limit = (key: (typeof LIMIT_KEYS)[number], label: string, max: number) => (
    <NumberInput
      aria-label={label}
      className="feishu-limit-input"
      value={draft[key]}
      min={1}
      max={max}
      step={1}
      precision={0}
      onValueChange={(value) => edit({ [key]: value } as Partial<AccessDraft>)}
    />
  );
  return (
    <form className="orbit-card feishu-card" onSubmit={submit} aria-labelledby={ids.title}>
      <div className="orbit-card-head">
        <h2 className="orbit-card-title" id={ids.title}>
          {t('settings.feishuWhoCanUseBot')}
        </h2>
        {saved.mode === 'AVAILABILITY_SCOPE' && <Badge tone="warning">{t('settings.feishuOpenToOthers')}</Badge>}
      </div>
      <div className="orbit-card-body feishu-fields">
        <RadioGroup<FeishuAccessMode>
          aria-labelledby={ids.title}
          className="feishu-modes"
          value={draft.mode}
          onValueChange={(mode) => edit({ mode })}
        >
          {ACCESS_CHOICE_KEYS.map((choice) => (
            <Radio key={choice.value} value={choice.value}>
              <span className="admin-signin-choice">{t(choice.labelKey)}</span>
              <span className="admin-signin-hint">{t(choice.hintKey)}</span>
            </Radio>
          ))}
        </RadioGroup>
        {open && (
          <div className="feishu-open" role="group" aria-label={t('settings.feishuSessionsOthersStart')}>
            <div className="admin-signin-label">{t('settings.feishuSessionsOthersStart')}</div>
            <div className="admin-signin-row">
              <div>
                <div className="admin-signin-label" id={ids.workspace}>
                  {t('settings.feishuWorkspaceLabel')}
                </div>
                <div className="admin-signin-hint">{t('settings.feishuWorkspaceSafeHint')}</div>
              </div>
              <Select
                aria-labelledby={ids.workspace}
                style={{ minWidth: 220 }}
                placeholder={t('settings.feishuChooseWorkspace')}
                loading={workspaces.isPending}
                value={draft.workspaceId}
                options={live.map((w) => ({ value: w.id, label: `${w.name} · ${runnerName(w, managedRunnerId, t)}` }))}
                onValueChange={(workspaceId) => edit({ workspaceId })}
              />
            </div>
            <div className="admin-signin-row">
              <div>
                <div className="admin-signin-label" id={ids.permission}>
                  {t('settings.feishuPermissionModeLabel')}
                </div>
                <div className="admin-signin-hint">{groupModes.find((m) => m.value === draft.permissionMode)?.hint}</div>
              </div>
              <Select
                aria-labelledby={ids.permission}
                style={{ minWidth: 220 }}
                value={draft.permissionMode}
                options={groupModes.map((m) => ({ value: m.value, label: m.label }))}
                onValueChange={(permissionMode) => permissionMode && edit({ permissionMode })}
              />
            </div>
            <div>
              <div className="admin-signin-label" id={ids.limits}>
                {t('settings.feishuLimitsLabel')}
              </div>
              <div className="admin-signin-hint">{t('settings.feishuLimitsHint')}</div>
              <div className="feishu-open-limits" role="group" aria-labelledby={ids.limits}>
                <span>{t('settings.feishuEachPerson')}</span>
                <span className="feishu-open-limit">
                  {limit('maxRunningPerPerson', t('settings.feishuEachPersonAtATime'), FEISHU_CHAT_MAX_CONCURRENT_LIMIT)} {t('settings.feishuAtATime')}
                  {limit('sessionsPerDayPerPerson', t('settings.feishuEachPersonADay'), FEISHU_CHAT_SESSIONS_PER_DAY_LIMIT)} {t('settings.feishuADay')}
                </span>
                <span>{t('settings.feishuEveryoneTogether')}</span>
                <span className="feishu-open-limit">
                  {limit('maxRunningTotal', t('settings.feishuEveryoneAtATime'), FEISHU_CHAT_MAX_CONCURRENT_LIMIT)} {t('settings.feishuAtATime')}
                  {limit('sessionsPerDayTotal', t('settings.feishuEveryoneADay'), FEISHU_CHAT_SESSIONS_PER_DAY_LIMIT)} {t('settings.feishuADay')}
                </span>
              </div>
            </div>
            <Alert
              type="warning"
              className="feishu-consequence"
              title={openAccessConsequence(runnerName(workspace, managedRunnerId, t), draft.permissionMode, t)}
              description={
                <>
                  {t('settings.feishuOpenAccessConsequence')} {t('settings.feishuOpenAccessAvailability')}{' '}
                  <a href={`${consoleOf(app.platform)}/${encodeURIComponent(app.appId)}`} target="_blank" rel="noreferrer">
                    {t('settings.feishuOpenDevConsole')}
                  </a>
                </>
              }
            />
          </div>
        )}
        {save.isError && <Alert type="error" title={t('settings.feishuSaveAccessFailed')} description={save.error.message} />}
        <div className="feishu-actions">
          <span className="feishu-hint feishu-access-note">{t('settings.feishuAccessOwnerChannelNote')}</span>
          <Button onClick={() => edit(saved)} disabled={!changed || save.isPending}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" disabled={!ready} loading={save.isPending}>
            {t('common.save')}
          </Button>
        </div>
      </div>
    </form>
  );
}

/** Why a connected group is off, in a sentence. */
const offReasonText = (reason: string, t?: TranslateFn): string | undefined => {
  const tr = pickT(t);
  if (reason === 'BOT_REMOVED') return tr('settings.feishuOffReasonBotRemoved');
  if (reason === 'OWNER') return tr('settings.feishuOffReasonOwner');
  return undefined;
};

export const OWN_SETTINGS = enT('settings.feishuOwnSettings');
export const USES_SETTINGS_ABOVE = enT('settings.feishuUsesSettingsAbove');
/** An OPEN_ACCESS group switched off by the owner (§14.2): the bot answers a mention there with a sentence. */
export const OPEN_GROUP_OFF = enT('settings.feishuOpenGroupOff');
/** An OPEN_ACCESS group while only the owner can use the bot (§14.2): it answers as an unconnected group. */
export const OPEN_GROUP_IDLE = enT('settings.feishuOpenGroupIdle');

/** Who first used a group that uses the settings above, when, and how many sessions it started today (§14.2). */
export function firstUseText(
  route: Pick<FeishuChatRoute, 'firstUsedByName' | 'firstUsedAt' | 'sessionsToday'>,
  now = new Date(),
  t?: TranslateFn,
  locale?: UiLanguage,
): string {
  const tr = pickT(t);
  const loc = pickLocale(locale);
  const at = route.firstUsedAt ? new Date(route.firstUsedAt) : null;
  const time = at ? formatUiTime(at, loc, { hour: '2-digit', minute: '2-digit' }) : '';
  const when = !at
    ? ''
    : at.toDateString() === now.toDateString()
      ? tr('settings.feishuFirstUseTodayAt', { time })
      : tr('settings.feishuFirstUseOnDateAt', { date: formatUiDate(at, loc, { dateStyle: 'short' }), time });
  const today = tr('settings.feishuSessionsToday', { count: route.sessionsToday });
  return tr('settings.feishuFirstUsedBy', {
    who: route.firstUsedByName ?? tr('settings.feishuFirstUseUnknown'),
    when,
    today,
  });
}

/** One group that uses the settings above: who used it first, today's sessions, and its own switch. No removal: it comes back with the next mention. */
function OpenGroupRow({ route, open }: { route: FeishuChatRoute; open: boolean }) {
  const { t, resolved } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const switchId = useId();
  const change = useMutation({
    mutationFn: (body: FeishuChatChange) => api<FeishuChatRoute>(`/integrations/feishu/chats/${route.id}`, { method: 'PATCH', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['integrations', 'feishu', 'chats'] }),
    onError: (e: Error) => message.error(t('settings.feishuChangeGroupFailed'), e.message),
  });
  const name = route.chatName ?? t('settings.feishuUnnamedGroup');
  const state = !route.enabled
    ? route.disabledReason === 'BOT_REMOVED' ? offReasonText('BOT_REMOVED', t) : t('settings.feishuOpenGroupOff')
    : open ? firstUseText(route, new Date(), t, resolved) : t('settings.feishuOpenGroupIdle');
  return (
    <li className="feishu-group" aria-label={name}>
      <div className="admin-signin-row">
        <div>
          <div className="admin-signin-label">
            <span id={switchId}>{name}</span> <Badge tone="info">{t('settings.feishuUsesSettingsAbove')}</Badge>
          </div>
          <div className="admin-signin-hint">{state}</div>
        </div>
        <div className="feishu-group-actions">
          <Switch
            aria-labelledby={switchId}
            checked={route.enabled}
            disabled={!route.enabled && route.disabledReason === 'BOT_REMOVED'}
            loading={change.isPending}
            onCheckedChange={(enabled) => change.mutate({ enabled })}
          />
        </div>
      </div>
    </li>
  );
}

/** One connected group: where its sessions open and how, or the session it follows, with its switch and its removal. */
function GroupRow({ route, workspaceName, ownerOpenId }: { route: FeishuChatRoute; workspaceName: string; ownerOpenId: string | null }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const switchId = useId();
  const refresh = () => qc.invalidateQueries({ queryKey: ['integrations', 'feishu', 'chats'] });
  const change = useMutation({
    mutationFn: (body: FeishuChatChange) => api<FeishuChatRoute>(`/integrations/feishu/chats/${route.id}`, { method: 'PATCH', body }),
    onSuccess: () => void refresh(),
    onError: (e: Error) => message.error(t('settings.feishuChangeGroupFailed'), e.message),
  });
  const remove = useMutation({
    mutationFn: () => api<{ removed: true }>(`/integrations/feishu/chats/${route.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void refresh();
      message.success(t('settings.feishuGroupRemoved'));
    },
    onError: (e: Error) => message.error(t('settings.feishuRemoveGroupFailed'), e.message),
  });
  const name = route.chatName ?? t('settings.feishuUnnamedGroup');
  const others = route.allowedOpenIds.filter((id) => id !== ownerOpenId).length;
  const who = route.allowedOpenIds.length === 0
    ? t('settings.feishuEveryoneInGroup')
    : others === 0 ? t('settings.dingtalkOnlyYou') : t('settings.feishuPeopleAndYou', { count: others });
  return (
    <li className="feishu-group" aria-label={name}>
      <div className="admin-signin-row">
        <div>
          <div className="admin-signin-label">
            <span id={switchId}>{name}</span> <Badge tone="success">{t('settings.feishuOwnSettings')}</Badge>
          </div>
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
          {!route.enabled && route.disabledReason && (
            <div className="admin-signin-hint">
              {offReasonText(route.disabledReason, t)}
              {route.disabledReason === 'BOT_REMOVED' && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="runner-link feishu-inline-fix"
                    onClick={() => {
                      void copyText(feishuGroupRemovedFixPrompt(feishuOrigin(), name)).then((ok) => {
                        if (ok) message.success(t('settings.feishuCopiedFixPrompt'));
                      });
                    }}
                  >
                    {t('settings.feishuCopyFixPrompt')}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        <div className="feishu-group-actions">
          <Switch
            aria-labelledby={switchId}
            checked={route.enabled}
            disabled={!route.enabled && route.disabledReason === 'BOT_REMOVED'}
            loading={change.isPending}
            onCheckedChange={(enabled) => change.mutate({ enabled })}
          />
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
        </div>
      </div>
    </li>
  );
}

/** What the Groups card says, by who can use the bot (§8.1, §14.2). */
export const GROUPS_HINT_OWNER_ONLY = enT('settings.feishuGroupsHintOwnerOnly');
export const GROUPS_HINT_OPEN = enT('settings.feishuGroupsHintOpen');

/**
 * §8.1, §8.5, §14.2: the groups connected to Orbit — a group is connected from Feishu, the owner sends `@bot connect` in it, or
 * the bot made it for `/group` —
 * and, once the bot is open to others, the groups that used it with the settings above, each with its own switch.
 */
function GroupsSection({ open, ownerOpenId }: { open: boolean; ownerOpenId: string | null }) {
  const { t } = useLocale();
  const chats = useQuery(feishuChatsQuery());
  const workspaces = useQuery(workspacesQuery());
  const nameOf = (id: string) => ((workspaces.data ?? []) as Array<{ id: string; name: string }>).find((w) => w.id === id)?.name ?? t('settings.feishuAWorkspace');
  return (
    <section className="orbit-card feishu-card" aria-label={t('settings.feishuGroupsTitle')}>
      <div className="orbit-card-head">
        <h2 className="orbit-card-title">{t('settings.feishuGroupsTitle')}</h2>
      </div>
      <div className="orbit-card-body feishu-fields">
        <p className="feishu-hint">{open ? t('settings.feishuGroupsHintOpen') : t('settings.feishuGroupsHintOwnerOnly')}</p>
        {chats.isPending && <Spinner />}
        {chats.isError && <Alert type="error" title={t('settings.feishuLoadGroupsFailed')} description={chats.error.message} />}
        {chats.isSuccess && chats.data.routes.length === 0 && (
          <p className="feishu-hint">{open ? t('settings.feishuNoGroupUsedYet') : t('settings.feishuNoGroupsConnected')}</p>
        )}
        {chats.isSuccess && chats.data.routes.length > 0 && (
          <ul className="feishu-groups">
            {chats.data.routes.map((route) =>
              route.source === 'OPEN_ACCESS'
                ? <OpenGroupRow key={route.id} route={route} open={open} />
                : <GroupRow key={route.id} route={route} workspaceName={nameOf(route.workspaceId)} ownerOpenId={ownerOpenId} />)}
          </ul>
        )}
      </div>
    </section>
  );
}

/** The App ID and App Secret form: a new app, or new credentials for the one connected. Feishu checks them before anything is saved. */
function CredentialsForm({
  app, allowed, onDone,
}: { app: FeishuAppSettings | null; allowed: boolean; onDone?: () => void }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const [platform, setPlatform] = useState<FeishuPlatform>(app?.platform ?? 'FEISHU');
  const [appId, setAppId] = useState(app?.appId ?? '');
  const [secret, setSecret] = useState('');
  const ids = { title: useId(), platform: useId(), appId: useId(), secret: useId() };
  const save = useMutation({
    mutationFn: (body: FeishuAppConnect) => api<FeishuIntegration>('/integrations/feishu', { method: 'PUT', body }),
    onSuccess: (integration) => {
      qc.setQueryData(feishuIntegrationQuery().queryKey, integration);
      setSecret('');
      message.success(t('settings.feishuAppSaved'), t('settings.feishuAppSavedDetail'));
      onDone?.();
    },
  });
  const edit = (apply: () => void) => {
    apply();
    if (save.isError) save.reset();
  };
  const ready = allowed && appId.trim() !== '' && secret.trim() !== '';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || save.isPending) return;
    save.mutate({ platform, appId: appId.trim(), appSecret: secret.trim() });
  };
  return (
    <form className="orbit-card feishu-card" onSubmit={submit} aria-labelledby={ids.title}>
      <div className="orbit-card-head">
        <h2 className="orbit-card-title" id={ids.title}>
          {app ? t('settings.feishuReplaceCredentials') : t('settings.feishuConnectYourApp')}
        </h2>
      </div>
      <div className="orbit-card-body feishu-fields">
        <div className="admin-signin-field">
          <div className="admin-signin-label" id={ids.platform}>
            {t('settings.feishuPlatformLabel')}
          </div>
          <RadioGroup<FeishuPlatform>
            aria-labelledby={ids.platform}
            className="feishu-platforms"
            value={platform}
            disabled={!allowed}
            onValueChange={(value) => edit(() => setPlatform(value))}
          >
            {FEISHU_PLATFORMS.map((value) => (
              <Radio key={value} value={value}>
                <span className="admin-signin-choice">{platformLabel(value, t)}</span>
                <span className="admin-signin-hint">{hostOf(value)}</span>
              </Radio>
            ))}
          </RadioGroup>
        </div>
        <div className="admin-signin-field">
          <label className="admin-signin-label" htmlFor={ids.appId}>
            {t('settings.feishuAppIdLabel')}
          </label>
          <Input
            id={ids.appId}
            value={appId}
            placeholder="cli_a1b2c3d4e5f6g7h8"
            autoComplete="off"
            spellCheck={false}
            disabled={!allowed}
            onChange={(e) => edit(() => setAppId(e.target.value))}
          />
        </div>
        <div className="admin-signin-field">
          <label className="admin-signin-label" htmlFor={ids.secret}>
            {t('settings.feishuAppSecretLabel')}
          </label>
          <Input
            id={ids.secret}
            type="password"
            value={secret}
            placeholder={app ? t('settings.feishuSecretReenterPlaceholder') : t('settings.feishuSecretPastePlaceholder')}
            autoComplete="new-password"
            spellCheck={false}
            disabled={!allowed}
            onChange={(e) => edit(() => setSecret(e.target.value))}
          />
          <div className="admin-signin-hint">
            {t('settings.feishuSecretVerifyHint')}
          </div>
        </div>
        {save.isError && (
          <Alert type="error" title={t('settings.feishuSaveAppFailed')} description={save.error.message} className="feishu-save-error" />
        )}
        <div className="feishu-actions">
          {onDone && (
            <Button onClick={onDone} disabled={save.isPending}>
              {t('common.cancel')}
            </Button>
          )}
          <Button variant="primary" type="submit" disabled={!ready} loading={save.isPending}>
            {app ? t('common.save') : t('settings.githubConnect')}
          </Button>
        </div>
      </div>
    </form>
  );
}

/** §4.2: what to do in Feishu's developer console, in the order that works. */
function SetupSteps() {
  const { t, segments } = useLocale();
  const message = useToast();
  const copy = async (name: string) => {
    if (await copyText(name)) message.success(t('settings.feishuCopiedName', { name }));
    else message.error(t('settings.feishuCopyNameFailed', { name }), t('settings.feishuCopyByHand'));
  };
  return (
    <section className="orbit-card feishu-card" aria-label={t('settings.feishuSetupStepsTitle')}>
      <div className="orbit-card-head">
        <h2 className="orbit-card-title">{t('settings.feishuSetupStepsTitle')}</h2>
      </div>
      <div className="orbit-card-body">
        <ol className="feishu-steps">
          <li>
            <div className="admin-signin-label">{t('settings.feishuStep1Title')}</div>
            <p>
              {renderSegments(segments('settings.feishuStep1Body'), [
                (children) => <a href={consoleOf('FEISHU')} target="_blank" rel="noreferrer">{children}</a>,
                (children) => <a href={consoleOf('LARK')} target="_blank" rel="noreferrer">{children}</a>,
              ])}
            </p>
          </li>
          <li>
            <div className="admin-signin-label">{t('settings.feishuStep2Title')}</div>
            <ul className="feishu-names">
              {FEISHU_APP_SCOPES.map((scope) => (
                <li key={scope}>
                  <CopyName name={scope} onCopy={(n) => void copy(n)} />
                  <span className="feishu-hint">{t(FEISHU_SCOPE_PURPOSE_KEYS[scope])}</span>
                </li>
              ))}
            </ul>
            <p className="feishu-hint">
              {t('settings.feishuStep2Note')}
            </p>
          </li>
          <li>
            <div className="admin-signin-label">{t('settings.feishuStep3Title')}</div>
            <p>
              {t('settings.feishuStep3Body')}
            </p>
          </li>
          <li>
            <div className="admin-signin-label">{t('settings.feishuStep4Title')}</div>
            <p>
              {t('settings.feishuStep4Body')}
            </p>
            <ul className="feishu-names">
              {FEISHU_APP_EVENTS.map((event) => (
                <li key={event}>
                  <CopyName name={event} onCopy={(n) => void copy(n)} />
                </li>
              ))}
            </ul>
            <p>{t('settings.feishuStep4CallbackIntro')}</p>
            <ul className="feishu-names">
              {FEISHU_APP_CALLBACKS.map((callback) => (
                <li key={callback}>
                  <CopyName name={callback} onCopy={(n) => void copy(n)} />
                </li>
              ))}
            </ul>
            <p className="feishu-hint">
              {t('settings.feishuStep4Note')}
            </p>
          </li>
          <li>
            <div className="admin-signin-label">{t('settings.feishuStep5Title')}</div>
            <p>
              {t('settings.feishuStep5Body')}
            </p>
          </li>
        </ol>
        <p className="feishu-hint">{t('settings.feishuOneConsumerNote')}</p>
      </div>
    </section>
  );
}

/**
 * Settings → Integrations → Feishu (docs/feishu-bot-design.md §4.1, §4.2): the account's own Feishu or Lark app.
 * The App Secret goes in and never comes back: Orbit saves it only once Feishu has traded the pair for a token, and
 * a refusal shows Feishu's own reason. Below the app, the steps in Feishu's developer console, in the order that works:
 * the console accepts the long connection only once Orbit holds the credentials.
 */
export function FeishuIntegrationPage() {
  const { t } = useLocale();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [replacing, setReplacing] = useState(false);
  const [activeSetupCode, setActiveSetupCode] = useState<string | null>(() => {
    const raw = searchParams.get('setup');
    return raw ? feishuSetupCodeOf(raw) : null;
  });

  // Strip `?setup=` from the URL bar once captured so reloads do not burn lookup throttle or flash expired banners.
  useEffect(() => {
    const raw = searchParams.get('setup');
    if (!raw) return;
    const extracted = feishuSetupCodeOf(raw);
    if (extracted) setActiveSetupCode(extracted);
    navigate('/settings/integrations/feishu', { replace: true });
  }, [searchParams, navigate]);

  const integration = useQuery({
    ...feishuIntegrationQuery(),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data || !data.allowed) return false;
      return !data.app || !data.app.ownerOpenId ? 3000 : false;
    },
  });

  const onSetupApproved = (updated: FeishuIntegration) => {
    qc.setQueryData(feishuIntegrationQuery().queryKey, updated);
    setReplacing(false);
  };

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
        <SettingsHeader title={t('settings.pageFeishu')} />
        <Alert
          type="error"
          title={t('settings.feishuLoadFailed')}
          description={integration.error.message}
          action={<Button size="small" onClick={() => void integration.refetch()}>{t('common.retry')}</Button>}
        />
      </div>
    );
  }
  const { allowed, app, agentSetupReady } = integration.data;
  const showStepper = allowed && (!app || !app.ownerOpenId);
  return (
    <div className="settings-page feishu-page">
      <SettingsHeader
        title={t('settings.pageFeishu')}
        description={t('settings.feishuPageDescription')}
      />
      {!allowed && (
        <Alert
          type="warning"
          title={t('settings.feishuNotAllowedNotice')}
          description={app ? t('settings.feishuNotAllowedWithApp') : t('settings.feishuNotAllowedNoApp')}
          className="feishu-not-allowed"
        />
      )}
      {allowed && activeSetupCode && !showStepper && (
        <FeishuSetupApprovalCard
          code={activeSetupCode}
          onDone={(updated) => {
            setActiveSetupCode(null);
            onSetupApproved(updated);
          }}
          onCancel={() => setActiveSetupCode(null)}
        />
      )}
      {allowed && !app && <FeishuAgentSetupHero agentSetupReady={Boolean(agentSetupReady)} />}
      {allowed && app && (
        <FeishuAgentManageCard
          app={app}
          agentSetupReady={Boolean(agentSetupReady)}
          activeCode={activeSetupCode}
          onSelectCode={setActiveSetupCode}
        />
      )}
      {app && <AppSummary app={app} allowed={allowed} onReplace={() => setReplacing(true)} />}
      {app && allowed && <OwnerSection app={app} />}
      {app && allowed && <AccessSection key={`access:${app.platform}:${app.appId}`} app={app} />}
      {app && allowed && <GroupsSection open={app.access.mode === 'AVAILABILITY_SCOPE'} ownerOpenId={app.ownerOpenId} />}
      {(!app || replacing) && (
        <CredentialsForm key={app ? `${app.platform}:${app.appId}` : 'new'} app={app} allowed={allowed} onDone={app ? () => setReplacing(false) : undefined} />
      )}
      {showStepper && (
        <FeishuSetupStepper
          app={app}
          activeCode={activeSetupCode}
          onSelectCode={setActiveSetupCode}
          onApproved={onSetupApproved}
        />
      )}
      <SetupSteps />
    </div>
  );
}
