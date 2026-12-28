import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type {
  DingTalkAgentSetupResponse,
  DingTalkAppSettings,
  DingTalkIntegration,
  DingTalkSetupLookupResponse,
} from '@orbit/shared';
import { api, ApiError } from '../api';
import { AgentPromptBox, SetupStep, useCopiedState } from '../components/AgentSetupKit';
import { Alert } from '../components/ui/Alert';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Spinner } from '../components/ui/Spinner';
import { routeId } from '../lib/idCodec';
import { useLocale } from '../lib/locale';
import { meQuery } from '../lib/queries';
import { useToast } from '../lib/toast';
import { feishuSetupCodeOf } from './FeishuAgentSetup';

/** What the agent prompt asks for: a new app, or work on the one that is connected, with what is wrong with it now. */
export function dingtalkAgentPrompt(origin: string, app: DingTalkAppSettings | null): string {
  if (!app) return `Connect a DingTalk bot to my Orbit at ${origin}. Follow ${origin}/dingtalk-setup.md and tell me when it needs my approval.`;
  const issues: string[] = [];
  if (app.secretUnreadable) issues.push('the saved Client Secret can no longer be decrypted');
  else if (app.enabled && app.connection !== 'CONNECTED') issues.push(app.lastError ? `it is not connected (${app.lastError})` : 'it is not connected');
  else if (app.lastError) issues.push(`the last problem was "${app.lastError}"`);
  if (app.quotaExceededAt) issues.push("my organization is over DingTalk's monthly API quota");
  if (!app.ownerStaffId) issues.push('my DingTalk account is not connected yet');
  const detail = issues.length > 0 ? ` Current issue: ${issues.join('; ')}.` : '';
  return `Help me configure or troubleshoot my DingTalk app (${app.clientId}) in Orbit at ${origin}.${detail} Follow ${origin}/dingtalk-setup.md#troubleshooting and tell me when anything needs my approval.`;
}

/** What "Having trouble?" copies while no app is connected. */
export function dingtalkTroublePrompt(origin: string): string {
  return `Setting up my DingTalk bot in Orbit at ${origin} isn't working. Follow ${origin}/dingtalk-setup.md#troubleshooting and help me fix it.`;
}

/**
 * The app an agent staged under a code (`?setup=XXXXX-XXXXX`, docs/design/dingtalk-bot.md §10). The owner checks the code and
 * the Client ID, and enters the Client Secret here, never in the chat with the agent.
 */
export function DingTalkSetupApprovalCard({
  code, onDone, onCancel,
}: { code: string; onDone: (integration: DingTalkIntegration) => void; onCancel: () => void }) {
  const { t } = useLocale();
  const message = useToast();
  const me = useQuery(meQuery());
  const secretId = useId();
  const [clientSecret, setClientSecret] = useState('');
  const [confirmReplace, setConfirmReplace] = useState(false);
  const route = `/integrations/dingtalk/setup-sessions/${encodeURIComponent(code)}`;
  const lookup = useQuery({
    queryKey: ['integrations', 'dingtalk', 'setup-session', code] as const,
    queryFn: () => api<DingTalkSetupLookupResponse>(route),
    retry: false,
  });
  const approve = useMutation({
    mutationFn: () => api<DingTalkIntegration>(`${route}/approve`, {
      method: 'POST', body: { clientSecret: clientSecret.trim(), ...(confirmReplace ? { confirmReplace: true } : {}) },
    }),
    onSuccess: (integration) => {
      message.success(t('settings.dingtalkAppApprovedToast'), t('settings.dingtalkAppApprovedDetail'));
      onDone(integration);
    },
  });
  const deny = useMutation({
    mutationFn: () => api<{ status: 'DENIED' }>(`${route}/deny`, { method: 'POST' }),
    onSuccess: () => {
      message.info(t('settings.feishuSetupDeclinedToast'));
      onCancel();
    },
  });
  const request = lookup.data;
  const pending = request?.status === 'PENDING';
  const replaced = pending && request.existingApp && !request.existingApp.isSameApp ? request.existingApp : null;
  const ready = pending && clientSecret.trim() !== '' && (!replaced || confirmReplace);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready && !approve.isPending) approve.mutate();
  };
  return (
    <form className="orbit-card feishu-card feishu-setup-approval" onSubmit={submit} aria-label={t('settings.dingtalkApproveAppTitle')}>
      <div className="orbit-card-head">
        <h2 className="orbit-card-title">{t('settings.dingtalkApproveAppTitle')}</h2>
      </div>
      <div className="orbit-card-body feishu-fields">
        {lookup.isPending && <Spinner />}
        {lookup.isError && (
          <Alert
            type="warning"
            title={t('settings.feishuSetupCodeUnavailable')}
            description={lookup.error instanceof ApiError && lookup.error.status === 404 ? t('settings.feishuSetupCodeNotFound') : lookup.error.message}
          />
        )}
        {request && (
          <dl className="feishu-facts">
            <dt>{t('settings.feishuVerificationCode')}</dt>
            <dd><code>{request.userCode}</code></dd>
            <dt>{t('settings.dingtalkClientIdLabel')}</dt>
            <dd><code>{request.clientId}</code></dd>
            {request.requesterIp && (
              <>
                <dt>{t('settings.feishuRequestedFrom')}</dt>
                <dd>
                  <code>{request.requesterIp}</code>
                  {request.sameNetworkAsBrowser && <>{' '}<Badge tone="success">{t('settings.feishuSameNetworkBadge')}</Badge></>}
                </dd>
              </>
            )}
            {me.data?.email && (
              <>
                <dt>{t('settings.feishuOrbitAccount')}</dt>
                <dd>{me.data.email}</dd>
              </>
            )}
          </dl>
        )}
        {request && !pending && (
          <Alert
            type="warning"
            title={request.status === 'EXPIRED' ? t('settings.feishuSetupExpiredTitle') : t('settings.dingtalkSetupDecidedTitle')}
            description={t('settings.feishuSetupRetryDesc')}
          />
        )}
        {replaced && (
          <Alert
            type="warning"
            title={t('settings.dingtalkReplaceAppWarningTitle')}
            description={t('settings.dingtalkReplaceAppWarning', { clientId: replaced.clientId, count: replaced.connectedGroupCount })}
          />
        )}
        {pending && (
          <div className="admin-signin-field">
            <label className="admin-signin-label" htmlFor={secretId}>{t('settings.dingtalkClientSecretLabel')}</label>
            <Input
              id={secretId}
              type="password"
              value={clientSecret}
              placeholder={t('settings.dingtalkApproveSecretPlaceholder')}
              autoComplete="new-password"
              spellCheck={false}
              onChange={(e) => {
                setClientSecret(e.target.value);
                if (approve.isError) approve.reset();
              }}
            />
            <div className="admin-signin-hint">{t('settings.dingtalkApproveSecretHint')}</div>
          </div>
        )}
        {replaced && (
          <label className="feishu-replace-confirm">
            <input type="checkbox" checked={confirmReplace} onChange={(e) => setConfirmReplace(e.target.checked)} />
            <span>{t('settings.dingtalkReplaceConfirmCheck')}</span>
          </label>
        )}
        {approve.isError && <Alert type="error" title={t('settings.feishuApproveFailed')} description={approve.error.message} />}
        {deny.isError && <Alert type="error" title={t('settings.feishuDeclineFailed')} description={deny.error.message} />}
        <div className="feishu-actions">
          {pending ? (
            <>
              <Button onClick={() => deny.mutate()} disabled={approve.isPending} loading={deny.isPending}>{t('settings.feishuDecline')}</Button>
              <Button variant="primary" type="submit" disabled={!ready} loading={approve.isPending}>{t('settings.feishuApproveAndConnect')}</Button>
            </>
          ) : (
            <Button onClick={onCancel}>{t('common.dismiss')}</Button>
          )}
        </div>
      </div>
    </form>
  );
}

/** The prompt to paste into an agent, Orbit's own agent where the account can run it, and the code an agent gave. */
export function DingTalkAgentCard({
  app, agentSetupReady, onSelectCode,
}: { app: DingTalkAppSettings | null; agentSetupReady: boolean; onSelectCode: (code: string) => void }) {
  const { t } = useLocale();
  const navigate = useNavigate();
  const message = useToast();
  const { copied, copy } = useCopiedState();
  const [codeOpen, setCodeOpen] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const prompt = dingtalkAgentPrompt(window.location.origin, app);
  const title = app ? t('settings.feishuConfigureWithAgentTitle') : t('settings.feishuSetUpWithAgent');
  const launch = useMutation({
    mutationFn: () => api<DingTalkAgentSetupResponse>('/integrations/dingtalk/agent-setup', { method: 'POST' }),
    onSuccess: (started) => navigate(`/sessions/${routeId(started.sessionId)}`),
    onError: (e: Error) => message.error(t('settings.feishuStartAgentFailed'), e.message),
  });
  const submitCode = (event: FormEvent) => {
    event.preventDefault();
    const code = feishuSetupCodeOf(codeInput);
    if (!code) return;
    onSelectCode(code);
    setCodeInput('');
    setCodeOpen(false);
  };
  return (
    <div className="feishu-agent-setup">
      <div className="runner-way runner-way-agent" role="group" aria-label={title}>
        <div className="runner-way-title">
          <span className="runner-way-spark" aria-hidden>✦</span>
          {title}
        </div>
        <p className="runner-way-help">{app ? t('settings.dingtalkConfigureWithAgentHelp') : t('settings.dingtalkSetUpWithAgentHelp')}</p>
        {agentSetupReady && (
          <div className="feishu-agent-launch">
            <Button variant="primary" loading={launch.isPending} onClick={() => launch.mutate()}>
              {app ? t('settings.feishuConfigureWithOrbitAgent') : t('settings.feishuSetUpWithOrbitAgent')}
            </Button>
            <span className="feishu-hint">{t('settings.feishuOpensCloudBrowser')}</span>
          </div>
        )}
        <AgentPromptBox text={prompt} copied={copied === 'prompt'} onCopy={() => copy('prompt', prompt)} />
        <div className="feishu-agent-code-entry">
          <button type="button" className="runner-link" aria-expanded={codeOpen} onClick={() => setCodeOpen((open) => !open)}>
            {t('settings.feishuHaveSetupCodeLink')}
          </button>
          {codeOpen && (
            <form className="runner-code-row" onSubmit={submitCode}>
              <Input
                className="runner-code-input"
                value={codeInput}
                placeholder="XXXXX-XXXXX"
                aria-label={t('settings.dingtalkSetupCodeAria')}
                onChange={(e) => setCodeInput(e.target.value)}
              />
              <Button type="submit" variant="primary" size="small" disabled={!codeInput.trim()}>{t('settings.feishuCheckCode')}</Button>
            </form>
          )}
        </div>
      </div>
      {!app && <div className="runner-ways-or" aria-hidden><span>{t('settings.feishuOr')}</span></div>}
    </div>
  );
}

/** How far the setup is, until the owner's DingTalk account is connected. */
export function DingTalkSetupProgress({ app, staged }: { app: DingTalkAppSettings | null; staged: boolean }) {
  const { t } = useLocale();
  const { copied, copy } = useCopiedState();
  const [troubleOpen, setTroubleOpen] = useState(false);
  const trouble = dingtalkTroublePrompt(window.location.origin);
  const connected = app?.connection === 'CONNECTED';
  return (
    <div className="feishu-stepper-wrap">
      <div className="runner-steps feishu-card" role="group" aria-label={t('settings.dingtalkSetupProgressAria')}>
        <SetupStep n={1} state={app || staged ? 'done' : 'waiting'} title={t('settings.feishuTrackerStep1Title')}>
          <div className="runner-step-sub">
            {app
              ? t('settings.dingtalkTrackerStep1Saved', { clientId: app.clientId })
              : staged ? t('settings.dingtalkTrackerStep1Staged') : t('settings.dingtalkTrackerStep1Default')}
          </div>
        </SetupStep>
        <SetupStep n={2} state={app ? 'done' : 'current'} title={t('settings.feishuTrackerStep2Title')}>
          <div className="runner-step-sub">{app ? t('settings.dingtalkTrackerStep2Done') : t('settings.dingtalkTrackerStep2Pending')}</div>
        </SetupStep>
        <SetupStep n={3} state={!app ? 'later' : connected ? 'done' : 'waiting'} title={t('settings.dingtalkTrackerStep3Title')}>
          <div className="runner-step-sub">
            {!app
              ? t('settings.dingtalkTrackerStep3WaitApproval')
              : connected ? t('settings.dingtalkTrackerStep3Connected') : t('settings.dingtalkTrackerStep3Connecting')}
          </div>
        </SetupStep>
        <SetupStep n={4} state={connected ? 'current' : 'later'} title={t('settings.dingtalkConnectAccount')}>
          <div className="runner-step-sub">{t('settings.dingtalkTrackerStep4')}</div>
        </SetupStep>
      </div>
      {!app && (
        <div className="feishu-trouble-wrap">
          <button type="button" className="runner-link" aria-expanded={troubleOpen} onClick={() => setTroubleOpen((open) => !open)}>
            {t('settings.feishuHavingTrouble')}
          </button>
          {troubleOpen && (
            <div className="runner-trouble">
              <p className="feishu-hint">{t('settings.dingtalkTroublePromptHint')}</p>
              <AgentPromptBox text={trouble} copied={copied === 'trouble'} onCopy={() => copy('trouble', trouble)} primary={false} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
