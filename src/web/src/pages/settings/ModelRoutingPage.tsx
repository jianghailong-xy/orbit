import { Fragment, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { WorkflowReportGroup } from '@orbit/shared';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../../components/settings';
import { ModelTierCell, QualityCell } from '../../components/ModelTiers';
import { BlockedProviders } from '../../components/SubagentSettings';
import { Button } from '../../components/ui/Button';
import { Segmented } from '../../components/ui/Segmented';
import { Select } from '../../components/ui/Select';
import { Spinner } from '../../components/ui/Spinner';
import { Switch } from '../../components/ui/Switch';
import { englishTranslator, renderSegments, useLocale, type Translator } from '../../lib/locale';
import { workspacesQuery } from '../../lib/queries';
import {
  DEFAULT_REPORT_PERIOD,
  REPORT_PERIODS,
  costText,
  durationText,
  noSubagentsSentence,
  noWorkflowsSentence,
  percent,
  quotaPaceSentence,
  reportPeriod,
  routingSections,
  subagentRoutingReportQuery,
  subagentTotals,
  taskRoutingReportQuery,
  workflowTotals,
  type ReportPeriod,
  type ReportView,
  type RoutingModelBlock,
  type RoutingModelRow,
  type RunFigures,
  type TierRuns,
} from '../../lib/routingReport';
import { modelTierText, priceText, subagentTiersQuery, tierText, type ProviderTierRow } from '../../lib/subagentTiers';
import { usePreferences } from './preferences';
import { PERSONAL_SETTINGS as S } from './settingsIndex';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from '../../components/ui/Tooltip';

/** The Agent filter's value for every Agent: a public id is never this word. */
const ALL_AGENTS = 'all';

const enTranslator = englishTranslator;

/** Each row's one line, kept with its title in the Settings index; the full text is the control's tooltip. */
export const ROUTING_HINTS = {
  modelRouting: {
    short: enTranslator.t('settings.routeByTierShort'),
    full: enTranslator.t('settings.routeByTierFull'),
  },
  optimizeFor: {
    short: enTranslator.t('settings.optimizeForDescription'),
    full: enTranslator.t('settings.optimizeForFull'),
  },
} as const;

/**
 * Settings → Providers → Model routing: what was Model tiers and the Routing report, on one page. First the account's
 * two routing switches (Route by tier, and Optimize For under it), then every model with the tier it is
 * routed at — set here — beside how its runs went in the period (docs/subagent-design.md §7,
 * docs/subagent-workflow-design.md §8 P4). The view, period and Agent live in the address, so a link opens the same
 * report; they filter the runs, not the tiers.
 */
export function ModelRoutingPage() {
  const { t } = useLocale();
  const [editingProviders, setEditingProviders] = useState(false);
  const { prefs, save } = usePreferences();
  const [params, setParams] = useSearchParams();
  const view: ReportView = params.get('view') === 'workflows' ? 'workflows' : 'subagents';
  const period = reportPeriod(params.get('period'));
  const agentId = params.get('agent');
  const report = useQuery(subagentRoutingReportQuery(period, agentId));
  const taskReport = useQuery(taskRoutingReportQuery(period, agentId));
  const tiers = useQuery(subagentTiersQuery());
  const workspaces = useQuery(workspacesQuery());
  const setParam = (key: string, value: string | null) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value === null) next.delete(key);
      else next.set(key, value);
      return next;
    }, { replace: true });

  const subagents = report.data?.subagents ?? [];
  const workflows = report.data?.workflows ?? [];
  const providers = tiers.data?.providers ?? [];
  const agents = [
    { value: ALL_AGENTS, label: t('settings.modelRoutingAllAgents') },
    ...((workspaces.data ?? []) as Array<{ id: string; name: string }>).map((agent) => ({ value: agent.id, label: agent.name })),
  ];
  const periodOptions = REPORT_PERIODS.map((option) => ({ value: option.value, label: t(option.labelKey) }));
  const tabs: Array<{ key: ReportView; label: string; count: number | null }> = [
    { key: 'subagents', label: t('settings.modelRoutingTabSubagents'), count: report.data ? subagentTotals(subagents).runs : null },
    { key: 'workflows', label: t('settings.modelRoutingTabWorkflows'), count: report.data ? workflowTotals(workflows).runs : null },
  ];

  return (
    <div className="settings-page settings-page--wide routing-report-page">
      <SettingsHeader title={t('settings.pageModelRouting')} description={t('settings.modelRoutingDescription')} />

      <SettingsSection title={t('settings.modelRoutingSectionRouting')}>
        <SettingsCard>
          {/* Absent means on: only turning it off is ever written. */}
          <SettingsRow
            anchor={S.modelRouting.anchor}
            title={t('settings.routeByTier')}
            description={t('settings.routeByTierShort')}
            tooltip={t('settings.routeByTierFull')}
            control={
              <Switch
                aria-label={t('settings.routeByTier')}
                checked={prefs.modelRouting !== false}
                onCheckedChange={(v) => save.mutate({ modelRouting: v })}
                loading={save.isPending}
              />
            }
          />
          {/* Account-wide since 2026-11-19 (board docs/mocks/routing-mode-account); absent means Balance. Only
              Route by tier reads it, so it shows only while that is on (owner, 2026-11-20); the saved
              value is kept while it is off. */}
          {prefs.modelRouting !== false && (
            <SettingsRow
              anchor={S.optimizeFor.anchor}
              title={t('settings.optimizeFor')}
              description={t('settings.optimizeForDescription')}
              tooltip={t('settings.optimizeForFull')}
              control={
                <Segmented<'cost' | 'balance' | 'intelligence'>
                  aria-label={t('settings.optimizeFor')}
                  value={prefs.optimizeFor ?? 'balance'}
                  onValueChange={(v) => save.mutate({ optimizeFor: v })}
                  options={[
                    { value: 'cost', label: t('settings.optimizeCost') },
                    { value: 'balance', label: t('settings.optimizeBalance') },
                    { value: 'intelligence', label: t('settings.optimizeIntelligence') },
                  ]}
                />
              }
            />
          )}
          {/* Absent means off (docs/routing-account-health-design.md §7.5): a pinned task whose account can't run holds. */}
          <SettingsRow
            anchor={S.relaxBlockedPins.anchor}
            title={t('settings.runPinnedElsewhere')}
            description={t('settings.runPinnedElsewhereDescription')}
            control={
              <Switch
                aria-label={t('settings.runPinnedElsewhere')}
                checked={prefs.relaxBlockedPins === true}
                onCheckedChange={(v) => save.mutate({ relaxBlockedPins: v })}
                loading={save.isPending}
              />
            }
          />
          <SettingsRow
            anchor={S.subagentBlockedProviders.anchor}
            title={t('settings.subagentBlockedProviders')}
            description={
              tiers.isSuccess && tiers.data?.providers
                ? t('settings.subagentsAccountProvidersLine', {
                    allowed: String(providers.filter((provider) => !(prefs.subagentBlockedProviders ?? []).includes(provider.slug)).length),
                    total: String(providers.length),
                  })
                : t('settings.subagentBlockedProvidersDescription')
            }
            control={
              <Button onClick={() => setEditingProviders(true)} disabled={!tiers.isSuccess || !tiers.data?.providers}>
                {t('common.edit')}
              </Button>
            }
          />
        </SettingsCard>
      </SettingsSection>
      {editingProviders && tiers.isSuccess && tiers.data?.providers && (
        <BlockedProviders
          providers={providers}
          blocked={prefs.subagentBlockedProviders ?? []}
          onClose={() => setEditingProviders(false)}
        />
      )}

      <SettingsSection
        title={t('settings.modelRoutingSectionModels')}
        action={
          <div className="routing-report-filters">
            <Select<ReportPeriod>
              aria-label={t('settings.modelRoutingPeriod')}
              options={periodOptions}
              value={period}
              onValueChange={(value) => setParam('period', !value || value === DEFAULT_REPORT_PERIOD ? null : value)}
            />
            <Select
              aria-label={t('settings.modelRoutingAgent')}
              options={agents}
              value={agentId ?? ALL_AGENTS}
              onValueChange={(value) => setParam('agent', !value || value === ALL_AGENTS ? null : value)}
            />
          </div>
        }
      >
        {/* Task runs sent to a subscription behind pace (docs/model-routing-design.md §6.1), in the same period and Agent. */}
        {taskReport.data && (
          <p className="routing-report-totals routing-report-pace">{quotaPaceSentence(taskReport.data.quotaPaceRuns, period, t)}</p>
        )}
        <div className="following-tabs" role="tablist" aria-label={t('settings.pageModelRouting')}>
          {tabs.map(({ key, label, count }) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={view === key}
              className={`following-tab${view === key ? ' is-on' : ''}`}
              onClick={() => setParam('view', key === 'subagents' ? null : key)}
            >
              {label}
              {count !== null && <span className="following-count">{count}</span>}
            </button>
          ))}
        </div>
        <div role="tabpanel" className="routing-report-panel">
          {report.isPending || (view === 'subagents' && tiers.isPending) ? (
            <div className="following-empty">
              <Spinner aria-busy="true" />
            </div>
          ) : report.isError || (view === 'subagents' && tiers.isError) ? (
            <div className="following-empty">
              {t('settings.modelRoutingLoadFailed', { reason: (report.error ?? tiers.error)?.message ?? '' })}{' '}
              <Button size="small" onClick={() => void (report.isError ? report.refetch() : tiers.refetch())}>
                {t('common.retry')}
              </Button>
            </div>
          ) : view === 'subagents' ? (
            <ModelsView providers={tiers.data?.providers ?? []} report={report.data} period={period} />
          ) : (
            <WorkflowsView groups={workflows} period={period} />
          )}
        </div>
      </SettingsSection>
    </div>
  );
}

function ModelsView({
  providers,
  report,
  period,
}: {
  providers: ProviderTierRow[];
  report: { subagents: Parameters<typeof subagentTotals>[0] };
  period: ReportPeriod;
}) {
  const { t, segments } = useLocale();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [showIdle, setShowIdle] = useState(false);
  const groups = report.subagents;
  const sections = routingSections(providers, groups, t);
  if (groups.length === 0 && sections.tiered.length === 0 && sections.idle.length === 0)
    return <div className="following-empty">{noSubagentsSentence(period, t)}</div>;

  const totals = subagentTotals(groups);
  const done = percent(totals.done, totals.ended);
  const noSize = percent(totals.noSize, totals.routed);
  const outside = sections.tiered.filter((row) => row.outsideRuns > 0).length;
  const toggle = (key: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <>
      {groups.length === 0 ? (
        <p className="routing-report-totals">{noSubagentsSentence(period, t)}</p>
      ) : (
        <p className="routing-report-totals">
          <b>{t('settings.modelRoutingRunsCount', { count: totals.runs })}</b>
          {totals.workflowCalls > 0 && `, ${t('settings.modelRoutingWorkflowCallsOfThem', { count: totals.workflowCalls })}`}
          {done !== null && (
            <>
              {' · '}
              {renderSegments(segments('settings.modelRoutingDonePercentRich', { percent: String(done) }), { 0: (c) => <b>{c}</b> })}
            </>
          )}
          {` · ${t('settings.modelRoutingMovedOnCount', { count: String(totals.movedOn) })}`}
          {noSize !== null && ` · ${t('settings.modelRoutingWithoutSizePercent', { percent: String(noSize) })}`}
          {outside > 0 && (
            <>
              {' · '}
              <span className="model-routing-outside">
                {t('settings.modelRoutingModelsOutsideTier', { count: outside })}
              </span>
            </>
          )}
        </p>
      )}
      <div className="routing-report-scroll">
        <table className="routing-report-table model-routing-table">
          <thead>
            <tr>
              <th>{t('settings.modelRoutingColModel')}</th>
              <th>{t('settings.modelRoutingColTier')}</th>
              <th>{t('settings.modelRoutingColQuality')}</th>
              <th>{t('settings.modelRoutingColPrice')}</th>
              <th>{t('settings.modelRoutingColRanAt')}</th>
              <th className="is-num">{t('settings.modelRoutingColRuns')}</th>
              <th className="is-num">{t('settings.modelRoutingColDone')}</th>
            </tr>
          </thead>
          <tbody>
            {sections.tiered.length > 0 && <SectionRow title={t('settings.modelRoutingRoutedByTier')} />}
            {sections.tiered.map((block) => (
              <ModelBlock key={block.key} block={block} ranAt="tiers" open={open.has(block.key)} onToggle={() => toggle(block.key)} />
            ))}
            {sections.named.length > 0 && <SectionRow title={t('settings.modelRoutingCalledByName')} note={t('settings.modelRoutingCalledByNameNote')} />}
            {sections.named.map((block) => (
              <ModelBlock key={block.key} block={block} ranAt="named" open={open.has(`named:${block.key}`)} onToggle={() => toggle(`named:${block.key}`)} />
            ))}
            {sections.notRouted.length > 0 && <SectionRow title={t('settings.modelRoutingNotRouted')} />}
            {sections.notRouted.map((block) => (
              <ModelBlock key={block.key} block={block} ranAt="not-routed" open={open.has(`not-routed:${block.key}`)}
                onToggle={() => toggle(`not-routed:${block.key}`)} />
            ))}
            {sections.idle.length > 0 && (
              <tr className="model-routing-section">
                <td colSpan={COLUMNS}>
                  <button type="button" className="model-routing-fold" aria-expanded={showIdle} onClick={() => setShowIdle(!showIdle)}>
                    {showIdle ? '▾' : '▸'} {t('settings.modelRoutingNoTierNoRuns', { count: sections.idle.length })}
                  </button>
                </td>
              </tr>
            )}
            {showIdle && sections.idle.map((block) => (
              <ModelBlock key={block.key} block={block} ranAt="tiers" open={open.has(`idle:${block.key}`)} onToggle={() => toggle(`idle:${block.key}`)} />
            ))}
          </tbody>
        </table>
      </div>
      <p className="routing-report-foot">{t('settings.modelRoutingSubagentsFoot')}</p>
      <p className="routing-report-foot">{t('settings.subagentsQualityFoot')}</p>
    </>
  );
}

/** The table's columns: Model, Tier, Quality, Price, Ran at, Runs, Done. */
const COLUMNS = 7;

function SectionRow({ title, note }: { title: string; note?: string }) {
  return (
    <tr className="model-routing-section">
      <td colSpan={COLUMNS}>
        {title}
        {note && <span className="model-routing-section-note">{note}</span>}
      </td>
    </tr>
  );
}

/**
 * One model: its name, Quality and the runs of every account listing it, summed. A model on one account is one row,
 * its provider beside its name. A model on several reads "N accounts" and opens, closed at first, to a row per account:
 * its provider, its tier (a menu where the owner may set it), its price and its runs. The model's own Tier and Price are
 * its accounts' when they all agree, else "Varies".
 */
function ModelBlock({
  block,
  ranAt,
  open,
  onToggle,
}: {
  block: RoutingModelBlock;
  ranAt: 'tiers' | 'named' | 'not-routed';
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useLocale();
  const single = block.accounts.length === 1 ? block.accounts[0] : null;
  const first = block.accounts[0];
  const quality = block.accounts.find((account) => account.model)?.model ?? null;
  const tiers = new Set(block.accounts.map((account) => (account.model ? modelTierText(account.model, t) : '—')));
  const prices = new Set(block.accounts.map((account) => (account.provider && account.model ? priceText(account.model, account.provider.billing, t) : '—')));
  const varies = <span className="model-tiers-muted">{t('settings.subagentsVaries')}</span>;
  return (
    <>
      <tr className={open ? 'is-open' : undefined}>
        <td>
          {single ? (
            // The arrow's room kept, so every model's name starts in the same place whether or not it opens.
            <span className="model-routing-open model-routing-no-open">
              <span aria-hidden="true">▸</span>
              <span className="routing-report-model">{block.modelLabel}</span>
            </span>
          ) : (
            <button type="button" className="model-routing-open" aria-expanded={open} onClick={onToggle}>
              <span aria-hidden="true">{open ? '▾' : '▸'}</span>
              <span className="routing-report-model">{block.modelLabel}</span>
            </button>
          )}
          <span className="routing-report-provider">{single ? single.providerLabel : t('settings.modelRoutingAccountsCount', { count: block.accounts.length })}</span>
          {ranAt === 'tiers' && block.outsideRuns > 0 && (
            <div className="model-routing-flag">{single ? outsideText(single, t) : t('settings.modelRoutingRunsOutsideTier', { count: block.outsideRuns })}</div>
          )}
        </td>
        <td>
          {single?.provider && single.model ? <ModelTierCell provider={single.provider} model={single.model} />
            : tiers.size === 1 ? [...tiers][0] : varies}
        </td>
        <td className="model-tiers-quality">{quality ? <QualityCell model={quality} /> : '—'}</td>
        <td className="model-tiers-price">{prices.size === 1 ? [...prices][0] : varies}</td>
        <RunCells figures={block} tiers={block.tiers} ranAt={ranAt} />
      </tr>
      {open && !single && block.accounts.map((account) => (
        <tr key={account.key} className="model-routing-account">
          <td>
            <span className="model-routing-account-name">{account.providerLabel ?? first.providerLabel}</span>
            {ranAt === 'tiers' && account.outsideRuns > 0 && <div className="model-routing-flag">{outsideText(account, t)}</div>}
          </td>
          <td>{account.provider && account.model ? <ModelTierCell provider={account.provider} model={account.model} /> : '—'}</td>
          <td />
          <td className="model-tiers-price">{account.provider && account.model ? priceText(account.model, account.provider.billing, t) : '—'}</td>
          <RunCells figures={account} tiers={account.tiers} ranAt={ranAt} />
        </tr>
      ))}
    </>
  );
}

/** "20 runs at S, outside M", or for a model with no tier "No tier set, but routed 12 times". */
function outsideText(account: RoutingModelRow, t: Translator['t']): string {
  const at = account.tiers.filter((tier) => tier.outside).map((tier) => tier.tier);
  return account.model && account.model.levels.length === 0
    ? t('settings.modelRoutingNoTierRoutedTimes', { count: account.outsideRuns })
    : t('settings.modelRoutingRunsAtOutside', {
        count: account.outsideRuns,
        at: at.join(' · '),
        tiers: tierText(account.model?.levels ?? [], t),
      });
}

/** Ran at, Runs and Done of a model or one of its accounts. */
function RunCells({ figures, tiers, ranAt }: { figures: RunFigures; tiers: TierRuns[]; ranAt: 'tiers' | 'named' | 'not-routed' }) {
  const { t } = useLocale();
  const share = percent(figures.done, figures.ended);
  return (
    <>
      <td>
        {ranAt === 'named' ? (
          <span className="routing-report-tier-word">{t('settings.modelRoutingNamed')}</span>
        ) : ranAt === 'not-routed' ? (
          <span className="routing-report-tier-word">{t('settings.modelRoutingNotRouted')}</span>
        ) : figures.runs === 0 ? (
          <span className="routing-report-tier-word">{t('settings.modelRoutingNoRuns')}</span>
        ) : (
          <TierBar tiers={tiers} runs={figures.runs} />
        )}
      </td>
      <td className={`is-num${figures.runs === 0 ? ' is-zero' : ''}`}>{figures.runs}</td>
      <td className={`is-num${share === null ? ' is-zero' : ''}`}>{share === null ? '—' : `${share}%`}</td>
    </>
  );
}

/** The tiers a model's runs were routed at, as one bar: a segment per tier, striped where it is outside the tier. Its
 *  tooltip, per segment, gives that tier's runs and share done. */
function TierBar({ tiers, runs }: { tiers: TierRuns[]; runs: number }) {
  const { t } = useLocale();
  const label = tiers
    .map((tier) =>
      tier.outside
        ? t('settings.modelRoutingBarSegmentOutside', { tier: tier.tier, runs: String(tier.runs) })
        : `${tier.tier} ${tier.runs}`,
    )
    .join(', ');
  return (
    <div className="model-routing-bar" role="img" aria-label={t('settings.modelRoutingBarAriaLabel', { label })}>
      {tiers.map((tier) => {
        const tierDone = percent(tier.done, tier.ended);
        const runsText = t('settings.modelRoutingRunsCount', { count: tier.runs });
        const tip =
          tierDone === null
            ? t('settings.modelRoutingBarTooltip', { tier: tier.tier, runs: runsText })
            : t('settings.modelRoutingBarTooltipDone', { tier: tier.tier, runs: runsText, percent: String(tierDone) });
        return (
          <Fragment key={tier.tier}>
            <Tooltip content={tip} delay={TEXT_TOOLTIP_DELAY_MS}>
              <i
                className={`model-routing-bar-${tier.tier}${tier.outside ? ' is-outside' : ''}`}
                style={{ flexGrow: tier.runs }}
              >
                {tier.runs / runs >= 0.15 ? tier.tier : ''}
              </i>
            </Tooltip>
          </Fragment>
        );
      })}
    </div>
  );
}

function WorkflowsView({ groups, period }: { groups: WorkflowReportGroup[]; period: ReportPeriod }) {
  const { t, segments } = useLocale();
  if (groups.length === 0) return <div className="following-empty">{noWorkflowsSentence(period, t)}</div>;
  const totals = workflowTotals(groups);
  return (
    <>
      <p className="routing-report-totals">
        {renderSegments(
          segments('settings.modelRoutingWorkflowsTotals', {
            runs: t('settings.modelRoutingRunsCount', { count: totals.runs }),
            workflows: t('settings.modelRoutingWorkflowsCount', { count: totals.workflows }),
            calls: t('settings.modelRoutingCallsCount', { count: totals.calls }),
            failed: String(totals.failedCalls),
            cost: costText(totals.costUsd),
          }),
          { 0: (c) => <b>{c}</b>, 1: (c) => <b>{c}</b>, 2: (c) => <b>{c}</b> },
        )}
      </p>
      <div className="routing-report-scroll">
        <table className="routing-report-table">
          <thead>
            <tr>
              <th>{t('settings.modelRoutingColWorkflow')}</th>
              <th className="is-num">{t('settings.modelRoutingColRuns')}</th>
              <th className="is-num">{t('settings.modelRoutingColCalls')}</th>
              <th className="is-num">{t('settings.modelRoutingColFailed')}</th>
              <th className="is-num">{t('settings.modelRoutingColCost')}</th>
              <th className="is-num">{t('settings.modelRoutingColDuration')}</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => (
              <tr key={group.name}>
                <td>
                  <div className="routing-report-name">
                    {group.name}
                    {group.running > 0 && (
                      <span className="routing-report-running chat-tone-agent">
                        {t('settings.modelRoutingRunningCount', { count: String(group.running) })}
                      </span>
                    )}
                  </div>
                  {group.description && <div className="routing-report-desc">{group.description}</div>}
                </td>
                <td className="is-num">{group.runs}</td>
                <td className="is-num">{group.calls}</td>
                <td className={`is-num${group.failedCalls > 0 ? ' is-bad' : ' is-zero'}`}>{group.failedCalls}</td>
                <td className="is-num">{costText(group.costUsd)}</td>
                <td className="is-num">{durationText(group.durationP50Ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="routing-report-foot">{t('settings.modelRoutingWorkflowsFoot')}</p>
    </>
  );
}
