import { useQuery } from '@tanstack/react-query';
import { useId, useMemo } from 'react';
import { AgentProvider, ENGINE_CLI_NAMES, type DingTalkSessionModel } from '@orbit/shared';
import { api } from '../api';
import { Select } from '../components/ui/Select';
import { useLocale } from '../lib/locale';
import { PROVIDERS_BASE, PROVIDERS_LIST_KEY, type ProviderRow } from '../lib/providerAdmin';
import { poolsAsProviders, providerPoolsQuery } from '../lib/providerPools';
import { providersQuery, runnersQuery, workspacesQuery } from '../lib/queries';
import { webShowsEngine } from '../lib/runnerEngines';
import { sharedPoolAsProviderPool, sharedPoolsQuery } from '../lib/sharedPools';
import { isLoginProvider, modelOptionsFor, providerEngines, type ConfiguredProvider } from '../lib/workspaceDefaults';

/**
 * "Model for new sessions" (docs/design/dingtalk-images-model-streaming.md §3): what the sessions the bot starts run on.
 * One of the account's API keys or account pools, never a machine's own sign-in, since a group may run on another machine.
 * Engine is shown only where there is one to choose.
 */
export function SessionModelField({ chosen, workspaceId, disabled, loading, onChange }: {
  chosen: DingTalkSessionModel | null;
  /** The bot's default workspace, whose machine says which models there are. */
  workspaceId: string | null;
  disabled: boolean;
  loading: boolean;
  onChange: (choice: DingTalkSessionModel | null) => void;
}) {
  const { t } = useLocale();
  const labelId = useId();
  const engineId = useId();
  const modelId = useId();
  const keysQ = useQuery(providersQuery());
  const poolsQ = useQuery(providerPoolsQuery());
  const sharedQ = useQuery(sharedPoolsQuery());
  const runners = useQuery(runnersQuery()).data;
  const workspaces = useQuery(workspacesQuery()).data;
  const pools = useMemo(
    () => poolsAsProviders([...(sharedQ.data ?? []).map((p) => sharedPoolAsProviderPool(p)), ...(poolsQ.data ?? [])]),
    [sharedQ.data, poolsQ.data],
  );
  const configured = useMemo(() => [...(keysQ.data ?? []), ...pools], [keysQ.data, pools]);
  const enginesOf = (slug: string) => providerEngines(slug, configured).filter((engine) => webShowsEngine(engine, runners));
  const offered = (rows: ConfiguredProvider[]) => rows
    .filter((p) => !isLoginProvider(p.slug) && p.slug !== AgentProvider.OPENCODE && p.slug !== AgentProvider.PI && enginesOf(p.slug).length > 0)
    .map((p) => ({ value: p.slug, label: p.label }));
  const keyOptions = offered(keysQ.data ?? []);
  const poolOptions = offered(pools);
  const listed = [...keyOptions, ...poolOptions].find((o) => o.value === chosen?.provider);
  const loaded = keysQ.isSuccess && poolsQ.isSuccess && sharedQ.isSuccess;
  // The pickers' list leaves out a key that is turned off; the owner's own list still has its name.
  const missing = loaded && chosen !== null && !listed;
  const ownKeys = useQuery({ queryKey: PROVIDERS_LIST_KEY, meta: { entities: ['provider'] }, queryFn: () => api<ProviderRow[]>(PROVIDERS_BASE), enabled: missing });
  const turnedOff = missing ? ownKeys.data?.find((key) => key.slug === chosen.provider) : undefined;
  const providerLabel = listed?.label ?? turnedOff?.label ?? chosen?.provider ?? '';

  const engines = chosen ? enginesOf(chosen.provider) : [];
  const engine = engines.find((e) => e === chosen?.engine) ?? null;
  // The default workspace's machine, or the only workspace's, as the bot picks where to start; else any that reported models.
  const workspace = workspaces?.find((w) => w.id === workspaceId) ?? (workspaces?.length === 1 ? workspaces[0] : undefined);
  const runner = runners?.find((r) => r.id === workspace?.runnerId) ?? runners?.find((r) => r.modelCatalog);
  // '' in the list of a machine that reported none is the default, which is the first option already.
  const models = chosen && engine
    ? modelOptionsFor(engine, chosen.provider, runner?.modelCatalog, configured).filter((m) => m.value !== '')
    : [];
  const model = chosen?.model ?? null;

  return (
    <div>
      <div className="admin-signin-row">
        <div>
          <div className="admin-signin-label" id={labelId}>{t('settings.dingtalkSessionModel')}</div>
          <div className="admin-signin-hint">{t('settings.dingtalkSessionModelHint')}</div>
        </div>
        <Select
          aria-labelledby={labelId}
          style={{ minWidth: 200 }}
          disabled={disabled}
          loading={loading || !loaded}
          value={chosen?.provider ?? ''}
          renderValue={(_, option) => option?.label ?? providerLabel}
          options={[
            { value: '', label: t('settings.dingtalkSessionModelWorkspace') },
            ...(keyOptions.length > 0 ? [{ label: t('settings.pageApiKeys'), options: keyOptions }] : []),
            ...(poolOptions.length > 0 ? [{ label: t('settings.pageAccountPools'), options: poolOptions }] : []),
          ]}
          onValueChange={(provider) => {
            if (provider !== (chosen?.provider ?? '')) onChange(provider ? { engine: enginesOf(provider)[0], provider, model: null } : null);
          }}
        />
      </div>
      {chosen && listed && (
        <div className="dingtalk-session-model">
          {(engines.length > 1 || engine === null) && (
            <div>
              <span id={engineId}>{t('sessions.listEngine')}</span>
              <Select
                aria-labelledby={engineId}
                disabled={disabled || loading}
                value={engine}
                options={engines.map((e) => ({ value: e, label: ENGINE_CLI_NAMES[e] }))}
                // A model of one engine may not be another's.
                onValueChange={(next) => { if (next && next !== engine) onChange({ engine: next, provider: chosen.provider, model: null }); }}
              />
            </div>
          )}
          <div>
            <span id={modelId}>{t('sessions.pickerModel')}</span>
            <Select
              aria-labelledby={modelId}
              disabled={disabled || loading || engine === null}
              value={model ?? ''}
              options={[
                { value: '', label: t('settings.providersDefaultModel') },
                ...(model && !models.some((m) => m.value === model) ? [{ value: model, label: model }] : []),
                ...models.map((m) => ({ value: m.value, label: m.label })),
              ]}
              onValueChange={(next) => { if ((next || null) !== model) onChange({ ...chosen, model: next || null }); }}
            />
          </div>
        </div>
      )}
      {missing && !ownKeys.isLoading && (
        <div className="admin-signin-warning dingtalk-session-model-warning" role="alert">
          {t(turnedOff ? 'settings.dingtalkSessionModelOff' : 'settings.dingtalkSessionModelGone', { provider: providerLabel })}
        </div>
      )}
    </div>
  );
}
