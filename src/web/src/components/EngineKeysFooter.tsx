import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { ALL_ENGINES, ENGINE_CLI_NAMES } from '@orbit/shared';
import { api } from '../api';
import { PROVIDERS_BASE, PROVIDERS_LIST_KEY, type ProviderRow } from '../lib/providerAdmin';
import { vendorName, vendorOf } from './ProviderGallery';
import type { Runner } from './TasksSidePanel';
import { Button } from './ui/Button';
import { useManagesMachines } from '../lib/teamMachines';
import { type createTranslator } from '@orbit/shared';
import { useLocale } from '../lib/locale';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

const listOf = (items: string[], t: TranslateFn): string =>
  items.length <= 1
    ? (items[0] ?? '')
    : t('settings.runnerNamesTwo', { first: items.slice(0, -1).join(t('settings.runnerNamesComma')), second: items[items.length - 1] });

/** With keys: `3 API keys` in bold, then whose they are and which engines installed here they run. */
function keysSummary(count: number, vendors: string[], engines: string[], t: TranslateFn): { count: string; rest: string } {
  const whose = vendors.join(t('settings.runnerNamesComma'));
  return {
    count: t('projects.runnerKeysCount', { count }),
    rest: engines.length
      ? t(count === 1 ? 'projects.runnerKeysAlsoRunOne' : 'projects.runnerKeysAlsoRunMany', { vendors: whose, engines: listOf(engines, t) })
      : t(count === 1 ? 'projects.runnerKeysNoneOne' : 'projects.runnerKeysNoneMany', { vendors: whose }),
  };
}

/**
 * The foot of a machine's Engines card (docs/mocks/engine-api-key board 10): an account's API keys as
 * the other way to run every engine above, besides a sign-in on this machine. A footer, not a row, so
 * it is never read as one more engine beside DeepSeek Harness, which runs on a DeepSeek key alone.
 *
 * With no key on the account it says what a key is and offers Connect a provider; with keys, how many,
 * whose, and which of the engines installed here they run, with Manage.
 */
export function EngineKeysFooter({ runner }: { runner: Runner }) {
  const { t } = useLocale();
  const navigate = useNavigate();
  const manages = useManagesMachines();
  const keys = useQuery({
    queryKey: PROVIDERS_LIST_KEY,
    meta: { entities: ['provider'] },
    queryFn: () => api<ProviderRow[]>(PROVIDERS_BASE),
  });
  if (!keys.data) return null;
  const enabled = keys.data.filter((row) => row.enabled);
  if (enabled.length === 0) {
    return (
      <div className="re-keys-foot">
        <span className="re-keys-tag">{t('settings.engineKeysOr')}</span>
        <span className="re-keys-text">
          <b>{t('settings.engineKeysLead')}</b> {t('settings.engineKeysRest')}
        </span>
        <div className="re-act" inert={!manages}>
          <Button size="small" className="re-action" onClick={() => navigate('/settings/providers/new')}>
            {t('settings.engineKeysConnect')}
          </Button>
        </div>
      </div>
    );
  }
  const vendors = [...new Set(enabled.map((row) => vendorName(vendorOf(row.presetSlug))))];
  const installed = new Set((runner.engines ?? []).filter((engine) => engine.installed).map((engine) => engine.engine as string));
  const runs = ALL_ENGINES.filter(
    (engine) => installed.has(engine) && enabled.some((row) => (row.engines as string[]).includes(engine)),
  ).map((engine) => ENGINE_CLI_NAMES[engine]);
  const summary = keysSummary(enabled.length, vendors, runs, t);
  return (
    <div className="re-keys-foot">
      <span className="re-keys-tag">{t('settings.engineKeysTag')}</span>
      <span className="re-keys-text">
        <b>{summary.count}</b> {summary.rest}
      </span>
      <div className="re-act" inert={!manages}>
        <Button size="small" className="re-action" onClick={() => navigate('/settings/providers')}>
          {t('settings.engineKeysManage')}
        </Button>
      </div>
    </div>
  );
}
