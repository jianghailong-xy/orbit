import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  FEISHU_OPEN_PLATFORM_ORIGINS,
  type FeishuAgentSetupResponse,
  type FeishuAppSettings,
  type FeishuConnectCode,
  type FeishuIntegration,
  type FeishuPlatform,
  type FeishuSetupLookupResponse,
} from '@orbit/shared';
import { api, ApiError } from '../api';
import { AgentPromptBox, SetupStep, useCopiedState, type SetupStepState } from '../components/AgentSetupKit';
import { Alert } from '../components/ui/Alert';
import { Badge } from '../components/ui/Badge';
import { Button, LinkButton } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Spinner } from '../components/ui/Spinner';
import { copyText } from '../lib/clipboard';
import { routeId } from '../lib/idCodec';
import { meQuery } from '../lib/queries';
import { useToast } from '../lib/toast';

declare const __PUBLIC_ORIGIN__: string;

const PLATFORM_NAMES: Readonly<Record<FeishuPlatform, string>> = { FEISHU: 'Feishu', LARK: 'Lark' };
const hostOf = (platform: FeishuPlatform) => new URL(FEISHU_OPEN_PLATFORM_ORIGINS[platform]).host;

/** What the agent prompt tells a coding agent to do (mirrors Add a machine's `/runner-setup.md` prompt). */
export function feishuAgentPrompt(origin: string): string {
  return `Connect a Feishu or Lark bot to my Orbit at ${origin}. Follow ${origin}/feishu-setup.md and tell me when it needs my approval.`;
}

/** What "Having trouble?" copies for an agent to diagnose a stuck Feishu setup. */
export function feishuTroublePrompt(origin: string): string {
  return `Setting up my Feishu or Lark bot in Orbit at ${origin} isn't working. Follow ${origin}/feishu-setup.md#troubleshooting and help me fix it.`;
}

/** Context-aware prompt for configuring, fixing, or replacing an already-connected Feishu/Lark app. */
export function feishuManagePrompt(origin: string, app: FeishuAppSettings): string {
  const platform = PLATFORM_NAMES[app.platform];
  const label = app.botName ? `${platform} bot "${app.botName}" (${app.appId})` : `${platform} app (${app.appId})`;
  const issues: string[] = [];
  if (app.secretUnreadable) issues.push('the saved App Secret can no longer be decrypted');
  if (app.enabled && app.connectedReplicas === 0) {
    issues.push(app.lastError ? `it is not connected (${app.lastError})` : 'it is not connected');
  }
  if (app.ownerOpenId && !app.ownerName) {
    issues.push('Orbit could not read my Feishu user name (check contact:user.base:readonly)');
  }
  const detail = issues.length > 0 ? ` Current issue: ${issues.join('; ')}.` : '';
  return `Help me configure or troubleshoot my ${label} in Orbit at ${origin}.${detail} Follow ${origin}/feishu-setup.md#troubleshooting and tell me when anything needs my approval.`;
}

/** Targeted fix prompt for the unreadable owner name warning (`contact:user.base:readonly`). */
export function feishuOwnerNameFixPrompt(origin: string, app: FeishuAppSettings): string {
  const platform = PLATFORM_NAMES[app.platform];
  return `My ${platform} app (${app.appId}) in Orbit at ${origin} says "Connected as a Feishu user whose name Orbit could not read." Follow ${origin}/feishu-setup.md#troubleshooting to grant and publish contact:user.base:readonly and verify my name shows up.`;
}

/** Targeted fix prompt when a Feishu group route was disabled because the bot was removed. */
export function feishuGroupRemovedFixPrompt(origin: string, groupName: string): string {
  return `My Orbit Feishu bot was removed from the group "${groupName}" (BOT_REMOVED) on ${origin}. Follow ${origin}/feishu-setup.md#troubleshooting and walk me through reconnecting it.`;
}

/** Extract a setup code from either a bare code (`WXYZ4-8K2QP`) or a full `?setup=…` URL. */
export function feishuSetupCodeOf(raw: string): string {
  const text = raw.trim();
  const inLink = /[?&]setup=([^&\s#]+)/.exec(text);
  return (inLink ? decodeURIComponent(inLink[1]) : text).toUpperCase();
}

export function feishuOrigin(): string {
  const baked = typeof __PUBLIC_ORIGIN__ === 'string' && __PUBLIC_ORIGIN__ ? __PUBLIC_ORIGIN__ : '';
  return (baked || (typeof window !== 'undefined' ? window.location.origin : 'https://orbitd.io')).replace(/\/+$/, '');
}

/**
 * Signed-in owner approval card for a staged Feishu setup code (`?setup=XXXXX-XXXXX`, docs/design/feishu-agent-setup.md §6.2).
 * Secret-free staging: the owner verifies the code, requester IP, account and App ID, pastes App Secret directly
 * into the masked field here (never in chat), and clicks Approve & connect.
 */
export function FeishuSetupApprovalCard({
  code,
  onDone,
  onCancel,
}: {
  code: string;
  onDone: (integration: FeishuIntegration) => void;
  onCancel: () => void;
}) {
  const message = useToast();
  const me = useQuery(meQuery());
  const secretId = useId();
  const replaceId = useId();
  const [appSecret, setAppSecret] = useState('');
  const [confirmReplace, setConfirmReplace] = useState(false);

  const lookup = useQuery({
    queryKey: ['integrations', 'feishu', 'setup-session', code] as const,
    queryFn: () => api<FeishuSetupLookupResponse>(`/integrations/feishu/setup-sessions/${encodeURIComponent(code)}`),
    retry: false,
  });

  const approve = useMutation({
    mutationFn: () =>
      api<FeishuIntegration>(`/integrations/feishu/setup-sessions/${encodeURIComponent(code)}/approve`, {
        method: 'POST',
        body: { appSecret: appSecret.trim(), ...(confirmReplace ? { confirmReplace: true } : {}) },
      }),
    onSuccess: (integration) => {
      setAppSecret('');
      message.success('Feishu app approved', 'Orbit saved your app and started connecting to Feishu.');
      onDone(integration);
    },
  });

  const deny = useMutation({
    mutationFn: () => api<{ status: 'DENIED' }>(`/integrations/feishu/setup-sessions/${encodeURIComponent(code)}/deny`, { method: 'POST' }),
    onSuccess: () => {
      message.info('Setup request declined');
      onCancel();
    },
  });

  if (lookup.isPending) {
    return (
      <section className="orbit-card feishu-card" aria-label="Approve Feishu app">
        <div className="orbit-card-head">
          <h2 className="orbit-card-title">Approve Feishu app?</h2>
        </div>
        <div className="orbit-card-body">
          <Spinner />
        </div>
      </section>
    );
  }

  if (lookup.isError) {
    const errText = lookup.error instanceof ApiError && lookup.error.status === 404
      ? 'This setup code was not found. Ask your agent to start a new setup request.'
      : lookup.error.message;
    return (
      <section className="orbit-card feishu-card" aria-label="Approve Feishu app">
        <div className="orbit-card-head">
          <h2 className="orbit-card-title">Approve Feishu app?</h2>
        </div>
        <div className="orbit-card-body feishu-fields">
          <Alert type="warning" title="Setup code unavailable" description={errText} />
          <div className="feishu-actions">
            <Button onClick={onCancel}>Dismiss</Button>
          </div>
        </div>
      </section>
    );
  }

  const req = lookup.data;
  const isPending = req.status === 'PENDING';
  const replacingDifferent = Boolean(req.existingApp && !req.existingApp.isSameApp);
  const canApprove = isPending && appSecret.trim() !== '' && (!replacingDifferent || confirmReplace) && !approve.isPending;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canApprove) return;
    approve.mutate();
  };

  return (
    <form className="orbit-card feishu-card feishu-setup-approval" onSubmit={submit} aria-label="Approve Feishu app">
      <div className="orbit-card-head">
        <h2 className="orbit-card-title">Approve Feishu app?</h2>
        <Badge tone={isPending ? 'info' : 'default'}>{req.status}</Badge>
      </div>
      <div className="orbit-card-body feishu-fields">
        <dl className="feishu-facts">
          <dt>Verification code</dt>
          <dd>
            <code>{req.userCode}</code>
          </dd>
          <dt>Platform</dt>
          <dd>
            {PLATFORM_NAMES[req.platform]} <span className="feishu-hint">({hostOf(req.platform)})</span>
          </dd>
          <dt>App ID</dt>
          <dd>
            <code>{req.appId}</code>
          </dd>
          {req.requesterIp && (
            <>
              <dt>Requested from</dt>
              <dd>
                <code>{req.requesterIp}</code>
                {req.sameNetworkAsBrowser && (
                  <>
                    {' '}
                    <Badge tone="success">Same network as this browser</Badge>
                  </>
                )}
              </dd>
            </>
          )}
          {me.data?.email && (
            <>
              <dt>Orbit account</dt>
              <dd>{me.data.email}</dd>
            </>
          )}
        </dl>

        {!isPending && (
          <Alert
            type="warning"
            title={req.status === 'EXPIRED' ? 'This setup request has expired' : `This setup request is ${req.status.toLowerCase()}`}
            description="Ask your agent to start a new setup request if you still want to connect this app."
          />
        )}

        {isPending && replacingDifferent && req.existingApp && (
          <Alert
            type="warning"
            title="This will replace your current Feishu app"
            description={
              `Replacing ${req.existingApp.botName ?? req.existingApp.appId} (${req.existingApp.appId}) permanently deletes `
              + `${req.existingApp.connectedGroupCount === 0 ? 'its connected group settings' : `all ${req.existingApp.connectedGroupCount} connected group route(s)`}, `
              + 'allowed-sender lists, and Feishu thread mappings. Your Feishu account will need to be linked again, and "Who can use the bot" resets to Only you.'
            }
          />
        )}

        {isPending && (
          <div className="admin-signin-field">
            <label className="admin-signin-label" htmlFor={secretId}>
              App Secret
            </label>
            <Input
              id={secretId}
              type="password"
              value={appSecret}
              placeholder="Paste the App Secret from the Feishu or Lark console"
              autoComplete="new-password"
              spellCheck={false}
              onChange={(e) => {
                setAppSecret(e.target.value);
                if (approve.isError) approve.reset();
              }}
            />
            <div className="admin-signin-hint">
              Orbit verifies this App Secret with Feishu, stores it encrypted, and never shows it to the agent or again here.
            </div>
          </div>
        )}

        {isPending && replacingDifferent && (
          <label className="feishu-replace-confirm" htmlFor={replaceId}>
            <input
              id={replaceId}
              type="checkbox"
              checked={confirmReplace}
              onChange={(e) => setConfirmReplace(e.target.checked)}
            />
            <span>I understand this replaces my current Feishu app and deletes its connected group settings.</span>
          </label>
        )}

        {approve.isError && <Alert type="error" title="Couldn't approve the app" description={approve.error.message} />}
        {deny.isError && <Alert type="error" title="Couldn't decline the request" description={deny.error.message} />}

        <div className="feishu-actions">
          {isPending ? (
            <>
              <Button onClick={() => deny.mutate()} disabled={approve.isPending} loading={deny.isPending}>
                Decline
              </Button>
              <Button variant="primary" type="submit" disabled={!canApprove} loading={approve.isPending}>
                Approve &amp; connect
              </Button>
            </>
          ) : (
            <Button onClick={onCancel}>Dismiss</Button>
          )}
        </div>
      </div>
    </form>
  );
}

/**
 * Top blue hero card (`Set up with an agent`, mirrors `Add a machine`), shown when no app is connected yet.
 */
export function FeishuAgentSetupHero({ agentSetupReady }: { agentSetupReady: boolean }) {
  const navigate = useNavigate();
  const message = useToast();
  const { copied, copy } = useCopiedState();
  const origin = feishuOrigin();
  const prompt = feishuAgentPrompt(origin);

  const launch = useMutation({
    mutationFn: () => api<FeishuAgentSetupResponse>('/integrations/feishu/agent-setup', { method: 'POST' }),
    onSuccess: (res) => {
      navigate(`/sessions/${routeId(res.sessionId)}`);
    },
    onError: (err) => {
      message.error("Couldn't start Orbit setup agent", (err as Error).message);
    },
  });

  return (
    <div className="feishu-agent-setup">
      <div className="runner-way runner-way-agent" aria-label="Set up with an agent">
        <div className="runner-way-title">
          <span className="runner-way-spark" aria-hidden>✦</span>
          Set up with an agent
        </div>
        <p className="runner-way-help">
          Paste this into Claude Code, Codex, or Kimi — it walks through or configures the Feishu or Lark Developer
          Console, stages your App ID here, and pauses only when it needs your approval and App Secret.
        </p>
        {agentSetupReady && (
          <div className="feishu-agent-launch">
            <Button variant="primary" loading={launch.isPending} onClick={() => launch.mutate()}>
              Set up with Orbit agent
            </Button>
            <span className="feishu-hint">Opens a session with Orbit Cloud Browser</span>
          </div>
        )}
        <AgentPromptBox text={prompt} copied={copied === 'setup'} onCopy={() => copy('setup', prompt)} />
      </div>
      <div className="runner-ways-or" aria-hidden>
        <span>or</span>
      </div>
    </div>
  );
}

/**
 * Day-2 Agent-First card shown when an app is already connected: gives owners an immediate copyable prompt
 * tailored to their live app (including any active health warnings), a conditional Orbit Cloud Browser launch
 * button, and inline setup-code entry for agent-assisted app replacement.
 */
export function FeishuAgentManageCard({
  app,
  agentSetupReady,
  activeCode,
  onSelectCode,
}: {
  app: FeishuAppSettings;
  agentSetupReady: boolean;
  activeCode: string | null;
  onSelectCode: (code: string) => void;
}) {
  const navigate = useNavigate();
  const message = useToast();
  const { copied, copy } = useCopiedState();
  const origin = feishuOrigin();
  const prompt = feishuManagePrompt(origin, app);
  const [codeOpen, setCodeOpen] = useState(false);
  const [codeInput, setCodeInput] = useState('');

  const launch = useMutation({
    mutationFn: () => api<FeishuAgentSetupResponse>('/integrations/feishu/agent-setup', { method: 'POST' }),
    onSuccess: (res) => {
      navigate(`/sessions/${routeId(res.sessionId)}`);
    },
    onError: (err) => {
      message.error("Couldn't start Orbit setup agent", (err as Error).message);
    },
  });

  const submitCode = (event: FormEvent) => {
    event.preventDefault();
    const extracted = feishuSetupCodeOf(codeInput);
    if (!extracted) return;
    onSelectCode(extracted);
    setCodeInput('');
    setCodeOpen(false);
  };

  return (
    <div className="feishu-agent-setup">
      <div className="runner-way runner-way-agent" aria-label="Configure with an agent">
        <div className="runner-way-title">
          <span className="runner-way-spark" aria-hidden>✦</span>
          Configure or troubleshoot with an agent
        </div>
        <p className="runner-way-help">
          Paste this into Claude Code, Codex, or Kimi to fix permissions, troubleshoot connections, or replace this
          app — Orbit pauses whenever it needs your approval or App Secret.
        </p>
        {agentSetupReady && (
          <div className="feishu-agent-launch">
            <Button variant="primary" loading={launch.isPending} onClick={() => launch.mutate()}>
              Configure with Orbit agent
            </Button>
            <span className="feishu-hint">Opens a session with Orbit Cloud Browser</span>
          </div>
        )}
        <AgentPromptBox text={prompt} copied={copied === 'manage'} onCopy={() => copy('manage', prompt)} />
        {!activeCode && (
          <div className="feishu-agent-code-entry">
            <button type="button" className="runner-link" onClick={() => setCodeOpen((v) => !v)}>
              Have a setup code from an agent? Enter it here
            </button>
            {codeOpen && (
              <form className="runner-code-row" onSubmit={submitCode}>
                <Input
                  className="runner-code-input"
                  value={codeInput}
                  placeholder="XXXXX-XXXXX"
                  aria-label="Feishu setup code"
                  onChange={(e) => setCodeInput(e.target.value)}
                />
                <Button type="submit" variant="primary" size="small" disabled={!codeInput.trim()}>
                  Check code
                </Button>
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Live 4-step Feishu setup progress tracker + inline code fallback + "Having trouble?" prompt
 * (docs/design/feishu-agent-setup.md §6.1). Shown while setup is incomplete (`!app || !app.ownerOpenId`).
 */
export function FeishuSetupStepper({
  app,
  activeCode,
  onSelectCode,
  onApproved,
}: {
  app: FeishuAppSettings | null;
  activeCode: string | null;
  onSelectCode: (code: string | null) => void;
  onApproved: (integration: FeishuIntegration) => void;
}) {
  const qc = useQueryClient();
  const message = useToast();
  const { copied, copy } = useCopiedState();
  const origin = feishuOrigin();
  const troublePrompt = feishuTroublePrompt(origin);

  const [codeOpen, setCodeOpen] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const [troubleOpen, setTroubleOpen] = useState(false);
  const [ownerCode, setOwnerCode] = useState<FeishuConnectCode | null>(null);

  // Clear any generated owner code once the owner binds.
  useEffect(() => {
    if (app?.ownerOpenId) setOwnerCode(null);
  }, [app?.ownerOpenId]);

  const generateOwnerCode = useMutation({
    mutationFn: () => api<FeishuConnectCode>('/integrations/feishu/connect-codes', { method: 'POST' }),
    onSuccess: (created) => {
      setOwnerCode(created);
      void qc.invalidateQueries({ queryKey: ['integrations', 'feishu'] });
    },
    onError: (err) => {
      message.error("Couldn't generate owner code", (err as Error).message);
    },
  });

  const copyOwnerCode = async (value: string) => {
    if (await copyText(value)) message.success('Copied code');
    else message.error("Couldn't copy code", 'Select it and copy it by hand.');
  };

  const step1State: SetupStepState = app || activeCode ? 'done' : 'waiting';
  const step2State: SetupStepState = app ? 'done' : 'current';
  const step3State: SetupStepState = !app ? 'later' : app.connectedReplicas >= 1 ? 'done' : 'waiting';
  const step4State: SetupStepState =
    !app || app.connectedReplicas === 0
      ? 'later'
      : !app.ownerOpenId
        ? 'current'
        : app.ownerName
          ? 'done'
          : 'warn';

  const submitCode = (event: FormEvent) => {
    event.preventDefault();
    const extracted = feishuSetupCodeOf(codeInput);
    if (!extracted) return;
    onSelectCode(extracted);
    setCodeInput('');
    setCodeOpen(false);
  };

  return (
    <div className="feishu-stepper-wrap">
      {activeCode && (
        <FeishuSetupApprovalCard
          code={activeCode}
          onDone={(integration) => {
            onSelectCode(null);
            onApproved(integration);
          }}
          onCancel={() => onSelectCode(null)}
        />
      )}

      <div className="runner-steps feishu-card" aria-label="Feishu setup progress">
        <SetupStep n={1} state={step1State} title="Create & configure app">
          <div className="runner-step-sub">
            {app
              ? `${PLATFORM_NAMES[app.platform]} app ${app.appId} is saved.`
              : activeCode
                ? 'Your agent staged a Feishu app and is waiting for your approval.'
                : 'Your agent creates the app in Feishu or Lark, adds Bot, grants the 6 scopes, and stages its App ID.'}
          </div>
        </SetupStep>

        <SetupStep n={2} state={step2State} title="Approve in Orbit">
          <div className="runner-step-sub">
            {app
              ? 'Approved and saved with your encrypted App Secret.'
              : 'Confirm the verification code and paste App Secret in the approval card or browser tab that opens.'}
          </div>
          {!app && !activeCode && (
            <>
              <button type="button" className="runner-link" onClick={() => setCodeOpen((v) => !v)}>
                No browser on that machine? Enter its setup code
              </button>
              {codeOpen && (
                <form className="runner-code-row" onSubmit={submitCode}>
                  <Input
                    className="runner-code-input"
                    value={codeInput}
                    placeholder="XXXXX-XXXXX"
                    aria-label="Feishu setup code"
                    onChange={(e) => setCodeInput(e.target.value)}
                  />
                  <Button type="submit" variant="primary" size="small" disabled={!codeInput.trim()}>
                    Check code
                  </Button>
                </form>
              )}
            </>
          )}
        </SetupStep>

        <SetupStep n={3} state={step3State} title="Connected & events active">
          <div className="runner-step-sub">
            {!app
              ? 'Once approved, Orbit opens the long connection so your agent can enable events and publish.'
              : app.connectedReplicas >= 1
                ? `Connected on ${app.connectedReplicas} Orbit server${app.connectedReplicas === 1 ? '' : 's'}${app.botName ? ` as ${app.botName}` : ''}. Your agent can now finish Long Connection & publish.`
                : 'Connecting to Feishu over a long connection…'}
          </div>
        </SetupStep>

        <SetupStep n={4} state={step4State} title="Account linked & verified">
          <div className="runner-step-sub">
            {!app || app.connectedReplicas === 0
              ? 'After publishing, generate a one-time code here and DM it to the bot (never shared with the agent).'
              : !app.ownerOpenId
                ? 'Once your app is published, generate a one-time code here and send it to the bot in a direct message.'
                : app.ownerName
                  ? `Connected as ${app.ownerName}.`
                  : 'Connected, but Orbit could not read your name — check that contact:user.base:readonly is granted and published.'}
          </div>
          {app && app.connectedReplicas >= 1 && !app.ownerOpenId && (
            <div className="feishu-step-owner-actions">
              {ownerCode && (
                <div className="feishu-code" aria-label="Your one-time owner code">
                  <div className="feishu-code-row">
                    <code className="feishu-code-value">{ownerCode.code}</code>
                    <Button size="small" onClick={() => void copyOwnerCode(ownerCode.code)}>
                      Copy
                    </Button>
                    <LinkButton size="small" variant="primary" href={ownerCode.applink} target="_blank" rel="noreferrer">
                      Open bot in Feishu
                    </LinkButton>
                  </div>
                </div>
              )}
              <Button
                size="small"
                variant={ownerCode ? 'default' : 'primary'}
                loading={generateOwnerCode.isPending}
                onClick={() => generateOwnerCode.mutate()}
              >
                {ownerCode ? 'Generate another code' : 'Generate owner code'}
              </Button>
            </div>
          )}
        </SetupStep>
      </div>

      <div className="feishu-trouble-wrap">
        <button type="button" className="runner-link" onClick={() => setTroubleOpen((v) => !v)}>
          Having trouble?
        </button>
        {troubleOpen && (
          <div className="runner-trouble">
            <p className="feishu-hint">Paste this into your coding agent to diagnose and fix Feishu setup issues:</p>
            <AgentPromptBox
              text={troublePrompt}
              copied={copied === 'trouble'}
              onCopy={() => copy('trouble', troublePrompt)}
              primary={false}
            />
          </div>
        )}
      </div>
    </div>
  );
}
