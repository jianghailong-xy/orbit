import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  DINGTALK_APP_PERMISSIONS,
  DINGTALK_CONSOLE_URL,
  type DingTalkAppChange,
  type DingTalkAppConnect,
  type DingTalkAppSettings,
  type DingTalkConnectCode,
  type DingTalkIntegration,
  type DingTalkTestMessageResult,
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
import { workspacesQuery } from '../lib/queries';
import { useToast } from '../lib/toast';

/** `GET /integrations/dingtalk`: never the Client Secret, only whether one is saved and readable. */
export const dingtalkIntegrationQuery = () =>
  queryOptions({
    queryKey: ['integrations', 'dingtalk'] as const,
    queryFn: () => api<DingTalkIntegration>('/integrations/dingtalk'),
  });

export const NOT_ALLOWED_NOTICE = 'DingTalk bots are not turned on for this Orbit server';
export const SECRET_UNREADABLE_NOTICE =
  'The saved Client Secret can no longer be decrypted, usually because PROVIDER_SECRET_KEY changed on this server. '
  + 'Orbit cannot reach DingTalk as this app until you enter the Client Secret again.';
export const QUOTA_NOTICE =
  "Your organization is over DingTalk's monthly quota of API calls. Until the quota resets or your organization buys more, "
  + 'messages reach Orbit without their text and Orbit cannot reply.';
export const PAUSED_NOTICE =
  'DingTalk is refusing calls from this server because it received too many. Orbit stops calling it for a while, for every account.';
/** One Stream service per Client ID: a second one takes messages from the first. */
export const ONE_CONSUMER_NOTE =
  'Use this app for Orbit alone. DingTalk serves one Stream connection service per Client ID, so another tool or another '
  + 'Orbit server connected with the same app would take some of its messages.';
export const SEND_TEST = 'Send me a test message';
export const NO_OWNER_HINT = 'Nobody is connected as the owner of this app yet, so there is no one to send a test message to.';
export const CONNECT_ACCOUNT = 'Connect your DingTalk account';
export const OWNER_HINT =
  'Orbit only takes direct messages from this DingTalk account, and sends its sessions’ replies there. '
  + 'Whoever sends the bot a code you generate here becomes the owner, so keep the code to yourself.';
export const DEFAULT_WORKSPACE_HINT =
  'A direct message that starts a session starts it here. With none chosen, Orbit uses your only workspace, or asks you to choose when you have several.';

const at = (time: string) => new Date(time).toLocaleString();

/** The connection in a badge's words; the settings page says the rest. */
export function connectionBadge(app: DingTalkAppSettings, allowed: boolean): { text: string; tone?: 'success' | 'warning' } {
  if (!allowed || !app.enabled) return { text: 'Off' };
  if (app.secretUnreadable) return { text: 'Needs its Client Secret', tone: 'warning' };
  switch (app.connection) {
    case 'CONNECTED':
      return { text: 'Connected', tone: 'success' };
    case 'CONNECTING':
      return { text: 'Connecting' };
    case 'RETRYING':
      return { text: 'Not connected', tone: 'warning' };
    case 'DISCONNECTED':
      return { text: 'Not connected' };
  }
}

/** The app as it stands: its connection and last error, its switch, the test message, and its removal. */
function AppSummary({ app, allowed, onReplace }: { app: DingTalkAppSettings; allowed: boolean; onReplace: () => void }) {
  const qc = useQueryClient();
  const message = useToast();
  const switchId = useId();
  const testId = useId();
  const workspaceId = useId();
  const workspaces = useQuery(workspacesQuery());
  const change = useMutation({
    mutationFn: (body: DingTalkAppChange) => api<DingTalkIntegration>('/integrations/dingtalk', { method: 'PATCH', body }),
    onSuccess: (integration) => qc.setQueryData(dingtalkIntegrationQuery().queryKey, integration),
    onError: (e: Error) => message.error("Couldn't change the app", e.message),
  });
  const remove = useMutation({
    mutationFn: () => api<DingTalkIntegration>('/integrations/dingtalk', { method: 'DELETE' }),
    onSuccess: (integration) => {
      qc.setQueryData(dingtalkIntegrationQuery().queryKey, integration);
      message.success('DingTalk app removed');
    },
    onError: (e: Error) => message.error("Couldn't remove the app", e.message),
  });
  const test = useMutation({
    mutationFn: () => api<DingTalkTestMessageResult>('/integrations/dingtalk/test', { method: 'POST' }),
    onSuccess: () => message.success('Test message sent', 'Look for it in your chat with the bot.'),
    onError: (e: Error) => message.error("Couldn't send the test message", e.message),
  });
  const badge = connectionBadge(app, allowed);
  const retrying = allowed && app.enabled && app.connection === 'RETRYING' && app.nextAttemptAt !== null;
  return (
    <section className="orbit-card feishu-card" aria-label="Your app">
      <div className="orbit-card-head">
        <h2 className="orbit-card-title">Your app</h2>
        <Badge tone={badge.tone}>{badge.text}</Badge>
      </div>
      <div className="orbit-card-body feishu-fields">
        {app.secretUnreadable && <div className="admin-signin-warning" role="alert">{SECRET_UNREADABLE_NOTICE}</div>}
        {app.quotaExceededAt && (
          <Alert type="warning" title="Over DingTalk's monthly quota" description={`${QUOTA_NOTICE} Last seen ${at(app.quotaExceededAt)}.`} />
        )}
        {app.lastError && (
          <Alert
            type="error"
            title="The last problem with this app"
            description={retrying ? `${app.lastError}. Orbit tries again at ${at(app.nextAttemptAt!)}.` : app.lastError}
          />
        )}
        <dl className="feishu-facts">
          <dt>Client ID</dt>
          <dd>
            <code>{app.clientId}</code>
          </dd>
          <dt>Client Secret</dt>
          <dd className="feishu-hint">{app.secretUnreadable ? 'Saved, but no longer readable' : 'Saved. It is never shown again.'}</dd>
          <dt>Last connected</dt>
          <dd className="feishu-hint">{app.lastConnectedAt ? at(app.lastConnectedAt) : 'Never'}</dd>
          <dt>Last message</dt>
          <dd className="feishu-hint">{app.lastMessageAt ? at(app.lastMessageAt) : 'None received yet'}</dd>
        </dl>
        <div className="admin-signin-row">
          <div>
            <div className="admin-signin-label" id={switchId}>
              Use this app
            </div>
            <div className="admin-signin-hint">Off, Orbit keeps the app but neither connects it nor sends anything through it.</div>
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
            <div className="admin-signin-label" id={workspaceId}>
              Default workspace
            </div>
            <div className="admin-signin-hint">{DEFAULT_WORKSPACE_HINT}</div>
          </div>
          <Select
            aria-labelledby={workspaceId}
            style={{ minWidth: 200 }}
            placeholder="None"
            clearable
            clearLabel="No default workspace"
            loading={workspaces.isPending || (change.isPending && change.variables?.defaultWorkspaceId !== undefined)}
            value={app.defaultWorkspaceId}
            onValueChange={(defaultWorkspaceId) => change.mutate({ defaultWorkspaceId })}
            options={(workspaces.data ?? []).map((w: { id: string; name: string }) => ({ value: w.id, label: w.name }))}
          />
        </div>
        <div className="admin-signin-row">
          <div>
            <div className="admin-signin-label">Test message</div>
            <div className="admin-signin-hint" id={testId}>
              {app.ownerStaffId ? `Goes to ${app.ownerName ?? "the app's owner"} in their chat with the bot.` : NO_OWNER_HINT}
            </div>
          </div>
          <Button
            aria-describedby={testId}
            disabled={!allowed || !app.enabled || app.secretUnreadable || !app.ownerStaffId}
            loading={test.isPending}
            onClick={() => test.mutate()}
          >
            {SEND_TEST}
          </Button>
        </div>
        <div className="feishu-actions">
          <Button onClick={onReplace} disabled={!allowed}>
            Replace credentials
          </Button>
          <Popconfirm
            title="Remove this DingTalk app from Orbit?"
            description="Orbit forgets its Client ID and Client Secret. The app itself stays in DingTalk's developer console."
            confirmText="Remove app"
            danger
            onConfirm={() => remove.mutateAsync()}
            trigger={
              <Button danger loading={remove.isPending}>
                Remove app
              </Button>
            }
          />
        </div>
      </div>
    </section>
  );
}

/** The app's owner, and the one-time code that makes whoever sends it to the bot the owner. */
function OwnerSection({ app, allowed }: { app: DingTalkAppSettings; allowed: boolean }) {
  const message = useToast();
  const [made, setMade] = useState<{ code: DingTalkConnectCode; owner: string | null } | null>(null);
  const owner = app.ownerStaffId;
  // Made while someone else, or nobody, was the owner: a new owner means it was used.
  const shown = made !== null && made.owner === owner ? made.code : null;
  const generate = useMutation({
    mutationFn: () => api<DingTalkConnectCode>('/integrations/dingtalk/connect-codes', { method: 'POST' }),
    onSuccess: (code) => setMade({ code, owner }),
    onError: (e: Error) => message.error("Couldn't generate a code", e.message),
  });
  const copy = async (code: string) => {
    if (await copyText(code)) message.success('Code copied');
    else message.error("Couldn't copy the code", 'Select it and copy it by hand.');
  };
  return (
    <section className="orbit-card feishu-card" aria-label="Your DingTalk account">
      <div className="orbit-card-head">
        <h2 className="orbit-card-title">Your DingTalk account</h2>
        {owner ? <Badge tone="success">Connected</Badge> : <Badge>Not connected</Badge>}
      </div>
      <div className="orbit-card-body feishu-fields">
        <p className="feishu-owner-state">
          {owner ? (
            <>
              Connected as <strong className="feishu-owner-name">{app.ownerName ?? owner}</strong>.
            </>
          ) : (
            'No DingTalk account is connected yet, so the bot takes messages from nobody.'
          )}
        </p>
        <p className="feishu-hint">{OWNER_HINT}</p>
        {shown && (
          <div className="feishu-code" aria-label="Your code">
            <div className="feishu-code-row">
              <code className="feishu-code-value">{shown.code}</code>
              <Button size="small" onClick={() => void copy(shown.code)}>
                Copy
              </Button>
            </div>
            <p className="feishu-hint">
              Publish the app first, then send this code to the bot in a direct message, not in a group. It works once, until{' '}
              {new Date(shown.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
            </p>
          </div>
        )}
        <div className="feishu-actions">
          <Button variant={owner ? 'default' : 'primary'} disabled={!allowed} loading={generate.isPending} onClick={() => generate.mutate()}>
            {shown ? 'Generate another code' : owner ? 'Connect a different account' : CONNECT_ACCOUNT}
          </Button>
        </div>
      </div>
    </section>
  );
}

/** Replies that did not reach the owner, or may not have: DingTalk gives no way to ask, so nothing is sent twice. */
function UndeliveredSection({ app }: { app: DingTalkAppSettings }) {
  return (
    <section className="orbit-card feishu-card" aria-label="Replies that may not have arrived">
      <div className="orbit-card-head">
        <h2 className="orbit-card-title">Replies that may not have arrived</h2>
      </div>
      <div className="orbit-card-body feishu-fields">
        <p className="feishu-hint">Orbit does not send these again. Read them in their sessions.</p>
        <ul className="feishu-names">
          {app.undelivered.map((reply) => (
            <li key={`${reply.sessionId} ${reply.at}`}>
              <span className="feishu-copy">
                {reply.sessionTitle === null ? 'A deleted session' : <Link to={`/sessions/${reply.sessionId}`}>{reply.sessionTitle}</Link>}
                <Badge tone="warning">{reply.state === 'UNKNOWN' ? 'Delivery unknown' : 'Not delivered'}</Badge>
              </span>
              <span className="feishu-hint">
                {at(reply.at)}
                {reply.error && `. ${reply.error}`}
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
      message.success('DingTalk app saved', 'DingTalk accepted the Client ID and Client Secret.');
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
          {app ? 'Replace credentials' : 'Connect your app'}
        </h2>
      </div>
      <div className="orbit-card-body feishu-fields">
        <div className="admin-signin-field">
          <label className="admin-signin-label" htmlFor={ids.clientId}>
            Client ID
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
            Client Secret
          </label>
          <Input
            id={ids.secret}
            type="password"
            value={secret}
            placeholder={app ? 'Enter the Client Secret again' : 'Paste the Client Secret'}
            autoComplete="new-password"
            spellCheck={false}
            disabled={!allowed}
            onChange={(e) => edit(() => setSecret(e.target.value))}
          />
          <div className="admin-signin-hint">
            Orbit asks DingTalk whether these credentials work before saving them, keeps the secret encrypted, and never shows it again.
          </div>
        </div>
        {save.isError && <Alert type="error" title="Couldn't save the app" description={save.error.message} />}
        <div className="feishu-actions">
          {onDone && (
            <Button onClick={onDone} disabled={save.isPending}>
              Cancel
            </Button>
          )}
          <Button variant="primary" type="submit" disabled={!ready} loading={save.isPending}>
            {app ? 'Save' : 'Connect'}
          </Button>
        </div>
      </div>
    </form>
  );
}

/** What to do in DingTalk's developer console, in the order its documentation gives. */
function SetupSteps() {
  const message = useToast();
  const copy = async (name: string) => {
    if (await copyText(name)) message.success(`Copied ${name}`);
    else message.error(`Couldn't copy ${name}`, 'Select it and copy it by hand.');
  };
  return (
    <section className="orbit-card feishu-card" aria-label="Set up the app in DingTalk">
      <div className="orbit-card-head">
        <h2 className="orbit-card-title">Set up the app in DingTalk</h2>
      </div>
      <div className="orbit-card-body">
        <ol className="feishu-steps">
          <li>
            <div className="admin-signin-label">Create an internal app</div>
            <p>
              In{' '}
              <a href={DINGTALK_CONSOLE_URL} target="_blank" rel="noreferrer">
                DingTalk&apos;s developer console
              </a>
              , create an internal app for your organization. Your organization has to let you develop apps; an administrator can
              grant that.
            </p>
          </li>
          <li>
            <div className="admin-signin-label">Add a robot that receives messages in Stream mode</div>
            <p>
              Under App capabilities, add the Robot capability and turn it on, fill in its name and description, choose Stream mode
              for receiving messages, and publish the robot.
            </p>
          </li>
          <li>
            <div className="admin-signin-label">Grant it this permission</div>
            <ul className="feishu-names">
              {DINGTALK_APP_PERMISSIONS.map((name) => (
                <li key={name}>
                  <span className="feishu-copy">
                    <code>{name}</code>
                    <Button size="small" aria-label={`Copy ${name}`} onClick={() => void copy(name)}>
                      Copy
                    </Button>
                  </span>
                  <span className="feishu-hint">Send messages as the robot</span>
                </li>
              ))}
            </ul>
          </li>
          <li>
            <div className="admin-signin-label">Enter its Client ID and Client Secret in Orbit</div>
            <p>Copy them from the app&apos;s credentials page into the form on this page, and wait until Orbit shows the app as connected.</p>
          </li>
          <li>
            <div className="admin-signin-label">Publish the app</div>
            <p>Create a version, set who can use the app (at least you), and publish it.</p>
          </li>
          <li>
            <div className="admin-signin-label">Connect your DingTalk account</div>
            <p>Generate a code on this page and send it to the bot in a direct message. After that, any message you send it starts or continues a session.</p>
          </li>
        </ol>
        <p className="feishu-hint">{ONE_CONSUMER_NOTE}</p>
      </div>
    </section>
  );
}

/**
 * Settings → Integrations → DingTalk: the account's own DingTalk internal app. The Client Secret goes in and never comes
 * back. Nothing announces a change of the connection, so while an app is on the page reads it again every few seconds.
 */
export function DingTalkIntegrationPage() {
  const [replacing, setReplacing] = useState(false);
  const integration = useQuery({
    ...dingtalkIntegrationQuery(),
    refetchInterval: ({ state: { data } }) => (data?.allowed && data.app?.enabled ? 5_000 : false),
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
        <SettingsHeader title="DingTalk" />
        <Alert
          type="error"
          title="Couldn't load your DingTalk settings"
          description={integration.error.message}
          action={<Button size="small" onClick={() => void integration.refetch()}>Retry</Button>}
        />
      </div>
    );
  }
  const { allowed, pausedUntil, app } = integration.data;
  return (
    <div className="settings-page feishu-page">
      <SettingsHeader
        title="DingTalk"
        description="Connect a DingTalk app of your own to Orbit as its bot. Orbit reaches DingTalk over a connection it opens itself, so this server needs no public address."
      />
      {!allowed && (
        <Alert
          type="warning"
          title={NOT_ALLOWED_NOTICE}
          description={app ? 'Your app stays saved, but Orbit does not connect it.' : 'You can connect an app once an administrator turns them on.'}
          className="feishu-not-allowed"
        />
      )}
      {pausedUntil && (
        <Alert
          type="warning"
          title="DingTalk is paused on this server"
          description={`${PAUSED_NOTICE} It tries again at ${at(pausedUntil)}.`}
          className="feishu-not-allowed"
        />
      )}
      {app && <AppSummary app={app} allowed={allowed} onReplace={() => setReplacing(true)} />}
      {app && <OwnerSection app={app} allowed={allowed} />}
      {app && app.undelivered.length > 0 && <UndeliveredSection app={app} />}
      {(!app || replacing) && (
        <CredentialsForm key={app?.clientId ?? 'new'} app={app} allowed={allowed} onDone={app ? () => setReplacing(false) : undefined} />
      )}
      <SetupSteps />
    </div>
  );
}
