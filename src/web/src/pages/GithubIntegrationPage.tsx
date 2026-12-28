import { ExportOutlined, GithubOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  formatUiDate,
  type GithubIntegration,
  type GithubWorkspace,
} from '@orbit/shared';
import { api } from '../api';
import { Alert } from '../components/ui/Alert';
import { SettingsHeader } from '../components/settings';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Popconfirm } from '../components/ui/Popconfirm';
import { Spinner } from '../components/ui/Spinner';
import '../components/ui/Card.css';
import {
  connectGithub,
  githubErrorText,
  githubIntegrationQuery,
  installationSettingsUrl,
  installationText,
} from '../lib/githubIntegration';
import { englishTranslator, useLocale, type Translator } from '../lib/locale';
import { useToast } from '../lib/toast';

const PAGE = '/settings/integrations/github';
type TranslateFn = Translator['t'];
const pickT = (t?: TranslateFn): TranslateFn => (typeof t === 'function' ? t : englishTranslator.t);

/** "2 workspaces keep their folders. …" — said before Disconnect when any workspace came from GitHub (board 02, note 3). */
export function disconnectWarning(workspaceCount: number, t?: TranslateFn): string {
  return pickT(t)('settings.githubDisconnectWarning', { count: workspaceCount });
}

/** Which credential a workspace from GitHub uses, as its clone reported it (board 02, note 3). */
export function githubWorkspaceCredentialText(
  workspace: Pick<GithubWorkspace, 'credential' | 'cloneState'>,
  t?: TranslateFn,
): string {
  const tr = pickT(t);
  if (workspace.credential === 'github-app') return tr('settings.githubCredentialApp');
  if (workspace.credential === 'machine') return tr('settings.githubCredentialMachine');
  switch (workspace.cloneState) {
    case 'PENDING':
    case 'CLONING':
      return tr('settings.githubCredentialCloning');
    case 'FAILED':
      return tr('settings.githubCredentialFailed');
    default:
      return tr('settings.githubCredentialNotReported');
  }
}

/**
 * Settings → Integrations → GitHub (docs/github-workspace-design.md §8, board 02): the account's GitHub
 * connection, and where Orbit's app is installed. Which repositories the app reaches is managed on GitHub;
 * this page lists the installations and links there.
 */
export function GithubIntegrationPage() {
  const { t, resolved } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const integration = useQuery(githubIntegrationQuery());
  const [params, setParams] = useSearchParams();
  const [connecting, setConnecting] = useState(false);
  const returned = params.get('github');
  const failed = params.get('github_error');

  // The callback's answer, said once; the address loses it so a reload does not say it again.
  useEffect(() => {
    if (returned === 'connected') message.success(t('settings.githubConnectedToast'));
    if (returned !== null || failed !== null) {
      if (returned === 'installed') void qc.invalidateQueries({ queryKey: githubIntegrationQuery().queryKey });
      setParams((p) => {
        p.delete('github');
        p.delete('github_error');
        return p;
      }, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [returned]);
  const [error] = useState(failed);

  const disconnect = useMutation({
    mutationFn: () => api<GithubIntegration>('/integrations/github', { method: 'DELETE' }),
    onSuccess: (view) => {
      qc.setQueryData(githubIntegrationQuery().queryKey, view);
      message.success(t('settings.githubDisconnectedToast'));
    },
    onError: (e: Error) => message.error(t('settings.githubDisconnectFailed'), e.message),
  });

  const connect = async () => {
    setConnecting(true);
    try {
      await connectGithub(PAGE);
    } catch (e) {
      setConnecting(false);
      message.error(t('settings.githubConnectFailed'), (e as Error).message);
    }
  };

  if (integration.isPending) {
    return (
      <div className="settings-page github-page">
        <Spinner />
      </div>
    );
  }
  if (integration.isError) {
    return (
      <div className="settings-page github-page">
        <SettingsHeader title={t('settings.pageGithub')} />
        <Alert
          type="error"
          title={t('settings.githubLoadFailed')}
          description={integration.error.message}
          action={<Button size="small" onClick={() => void integration.refetch()}>{t('common.retry')}</Button>}
        />
      </div>
    );
  }

  const view = integration.data;
  const connectedDate = formatUiDate(new Date(view.connectedAt ?? Date.now()), resolved, { month: 'short', day: 'numeric' });
  return (
    <div className="settings-page github-page">
      <SettingsHeader title={t('settings.pageGithub')} description={t('settings.githubRowHint')} />
      {error && <Alert type="error" title={githubErrorText(error, t)} className="github-alert" />}
      {!view.available && <Alert type="warning" title={t('settings.githubNotSetUp')} className="github-alert" />}

      <section className="orbit-card github-card" aria-label={t('settings.githubAccount')}>
        <div className="orbit-card-head">
          <h2 className="orbit-card-title">{t('settings.githubAccount')}</h2>
          {view.connected && (
            <Badge tone={view.needsReconnect ? 'warning' : 'success'}>
              {view.needsReconnect ? t('settings.githubBadgeSignInAgain') : t('settings.githubBadgeConnected')}
            </Badge>
          )}
        </div>
        <div className="orbit-card-body">
          {view.connected ? (
            <div className="github-account">
              <span className="github-avatar" aria-hidden>
                {(view.login ?? '?').slice(0, 1).toUpperCase()}
              </span>
              <div className="github-account-text">
                <div className="github-login">@{view.login}</div>
                <div className={view.needsReconnect ? 'github-hint github-warn' : 'github-hint'}>
                  {view.needsReconnect
                    ? t('settings.githubNeedsSignInAgain', { login: view.login ?? '' })
                    : t('settings.githubConnectedSince', { date: connectedDate })}
                </div>
              </div>
              {view.needsReconnect && view.available && (
                <Button variant="primary" icon={<GithubOutlined />} loading={connecting} onClick={() => void connect()}>
                  {t('settings.githubReconnect')}
                </Button>
              )}
              <Popconfirm
                title={t('settings.githubDisconnectTitle')}
                description={view.workspaceCount > 0 ? disconnectWarning(view.workspaceCount, t) : t('settings.githubDisconnectNoWorkspaces')}
                confirmText={t('settings.githubDisconnect')}
                danger
                onConfirm={() => disconnect.mutateAsync()}
                trigger={
                  <Button danger loading={disconnect.isPending}>
                    {t('settings.githubDisconnect')}
                  </Button>
                }
              />
            </div>
          ) : (
            <div className="github-account">
              <div className="github-account-text">
                <div className="github-hint">{t('settings.githubConnectLead')}</div>
              </div>
              {view.available && (
                <Button variant="primary" icon={<GithubOutlined />} loading={connecting} onClick={() => void connect()}>
                  {t('settings.githubConnect')}
                </Button>
              )}
            </div>
          )}
        </div>
      </section>

      {view.connected && !view.needsReconnect && (
        <section className="orbit-card github-card" aria-label={t('settings.githubInstalledWhere')}>
          <div className="orbit-card-head">
            <h2 className="orbit-card-title">{t('settings.githubInstalledWhere')}</h2>
          </div>
          <div className="orbit-card-body">
            {view.installations === null ? (
              <div className="github-hint">{t('settings.githubNoAnswer')}</div>
            ) : (
              <ul className="github-installations">
                {view.installations.map((installation) => (
                  <li key={installation.id} className="github-installation">
                    <span className="github-installation-name">{installation.account}</span>
                    <a href={installationSettingsUrl(installation)} target="_blank" rel="noreferrer">
                      {t('settings.githubConfigureOnGithub')} <ExportOutlined />
                    </a>
                    <span className="github-hint">{installationText(installation, t)}</span>
                  </li>
                ))}
                {view.installUrl && (
                  <li className="github-installation">
                    <span />
                    <a href={view.installUrl} target="_blank" rel="noreferrer">
                      {view.installations.length === 0 ? t('settings.githubInstallOnGithub') : t('settings.githubInstallOnAnother')} <ExportOutlined />
                    </a>
                  </li>
                )}
              </ul>
            )}
          </div>
        </section>
      )}

      {(view.workspaces?.length ?? 0) > 0 && (
        <section className="orbit-card github-card" aria-label={t('settings.githubWorkspacesFromGithub')}>
          <div className="orbit-card-head">
            <h2 className="orbit-card-title">{t('settings.githubWorkspacesFromGithub')}</h2>
          </div>
          <div className="orbit-card-body">
            <ul className="github-installations">
              {view.workspaces!.map((workspace) => (
                <li key={workspace.id} className="github-installation github-workspace">
                  <span>
                    <b>{workspace.name}</b>
                    {workspace.machine && <> {t('settings.githubOnMachine', { machine: workspace.machine })}</>}
                  </span>
                  <span className="github-hint">{workspace.repository}</span>
                  <span className="github-hint">{githubWorkspaceCredentialText(workspace, t)}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
    </div>
  );
}
