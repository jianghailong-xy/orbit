import type { ReactNode } from 'react';
import { CheckOutlined } from '@ant-design/icons';
import { AgentProvider } from '@orbit/shared';
import type { TaskRunRoute } from '../api';
import { cursorSettingRows, CURSOR_AUTO_NOTE } from '../lib/cursorRuntime';
import { PROVIDER_GLYPHS } from '../lib/providerGlyphs';
import type { engineTitleFor } from '../lib/sessionProviderChoices';
import type { ModelOption } from '../lib/workspaceDefaults';
import { CONNECT_OWN_MODEL_HREF, CONNECT_OWN_MODEL_LABEL, FREE_MODELS_NOTE, ModelGroupLabel, ModelOptionName } from './ModelOptionName';
import type { MenuItem } from './ui/Menu';

/**
 * The composer's model menu (provider, model, effort, speed), as the session page and the wiki chat draw it, and as a new
 * coordinator's model is picked (CoordinatorHandoff's SuccessorPicker): one menu wherever a model is picked.
 */

/** Whether a model menu offers only OpenCode's free models: its heading then says so, and a link to connect a model
 *  of one's own ends them. */
const freeModelsOnly = (options: ReadonlyArray<ModelOption>): boolean =>
  options.some((option) => option.group) && options.every((option) => option.group === 'safe' || option.group === 'unsafe');

/** A model menu's model rows. OpenCode's own models come grouped (board
 *  docs/mocks/free-model-trial/03-opencode-picker.png): the free ones that keep nothing, then, in amber, those that
 *  may keep or train on code, then a link to connect a model of one's own; where its config brings models of its
 *  own, those lead and the free ones fold behind one row. Every other engine's rows come as they are. */
function modelRows(
  options: ReadonlyArray<ModelOption>,
  row: (option: ModelOption) => MenuItem,
  connectModel?: () => void,
): MenuItem[] {
  if (!options.some((option) => option.group)) return options.map(row);
  const of = (group: 'own' | 'safe' | 'unsafe') => options.filter((option) => (option.group ?? 'own') === group);
  const own = of('own');
  const free: MenuItem[] = (['safe', 'unsafe'] as const)
    .filter((group) => of(group).length > 0)
    .map((group) => ({ key: `models-${group}`, type: 'group' as const, label: <ModelGroupLabel group={group} />, children: of(group).map(row) }));
  if (own.length > 0) {
    const freeCount = of('safe').length + of('unsafe').length;
    return [
      { key: 'models-own', type: 'group' as const, label: <ModelGroupLabel group="own" />, children: own.map(row) },
      ...(freeCount > 0
        ? [{ key: 'models-free', label: <span className="scope-menu-row">Free models{menuValue(String(freeCount))}</span>, children: free }]
        : []),
    ];
  }
  return [
    ...free,
    {
      key: 'connect-own-model',
      label: <span className="model-connect-link">{CONNECT_OWN_MODEL_LABEL}</span>,
      onSelect: connectModel ?? (() => window.open(CONNECT_OWN_MODEL_HREF, '_blank', 'noopener')),
    },
  ];
}

export function composerModelMenuItems({
  shownEngine,
  engineTitle,
  smartRoute,
  providerSwitchable,
  providerMenuOpen,
  setProviderMenuOpen,
  shownKeyGone,
  shownProviderValue,
  providerMenuGroups,
  shownModelOptions,
  shownProviderCapabilitiesResolved,
  shownModelName,
  pickModel,
  cursorAuto,
  shownEffortLabel,
  shownEffortOptions,
  shownEffort,
  pickEffort,
  cursorSettings,
  pickCursorSetting,
  fastModeUsable,
  shownFastMode,
  pickFastMode,
  openTask,
  connectModel,
}: {
  shownEngine: AgentProvider;
  /** The menu's title: the engine the session runs on (`engineTitleFor`). */
  engineTitle: ReturnType<typeof engineTitleFor>;
  smartRoute: Pick<TaskRunRoute, 'level' | 'reasons'> | null;
  /** Another credential the session's engine runs, or another of the runner's accounts, to switch to. */
  providerSwitchable: boolean;
  providerMenuOpen?: boolean;
  setProviderMenuOpen?: (open: boolean) => void;
  shownKeyGone: { status: string } | null;
  shownProviderValue: string;
  providerMenuGroups: MenuItem[];
  shownModelOptions: ReadonlyArray<ModelOption>;
  shownProviderCapabilitiesResolved: boolean;
  shownModelName: string;
  pickModel: (model: string) => void;
  cursorAuto: boolean;
  shownEffortLabel: string;
  shownEffortOptions: ReadonlyArray<{ value: string; label: string }>;
  shownEffort: string;
  pickEffort: (effort: string) => void;
  cursorSettings: ReturnType<typeof cursorSettingRows>;
  pickCursorSetting: (id: string, value: string) => void;
  fastModeUsable: boolean;
  shownFastMode: boolean;
  pickFastMode: (fast: boolean) => void;
  openTask: () => void;
  /** Opens Connect a model where the host has it; else the free models' link opens a new key in a tab. */
  connectModel?: () => void;
}): MenuItem[] {
  const engineTitleGlyph = engineTitle.glyphKey ? PROVIDER_GLYPHS[engineTitle.glyphKey] : undefined;
  const modelMenuItems: MenuItem[] = [
    // The menu's own title, and not a control: the one fact none of the rows below states is which
    // CLI executes at all. It is never picked here — a run keeps its engine for its whole life, and
    // moving it is the Provider row's job — so the row carries no onClick, no chevron, and the
    // class drops the item's pointer and hover fill.
    {
      key: 'engine-title',
      className: 'composer-engine-title',
      label: (
        <span className="composer-engine-title-row">
          {/* In the brand's colour — except Cursor's and xAI's, which are black and would vanish on a dark menu:
              the text's own colour carries its mark. */}
          <span
            className="composer-engine-title-glyph"
            style={{ color: shownEngine === AgentProvider.CURSOR || shownEngine === AgentProvider.GROK ? 'var(--text-1)' : engineTitle.brand.from }}
          >
            {engineTitleGlyph ? (
              <svg
                viewBox="0 0 24 24"
                width={14}
                height={14}
                fill="currentColor"
                aria-hidden="true"
                dangerouslySetInnerHTML={{ __html: engineTitleGlyph }}
              />
            ) : (
              <span className="composer-engine-title-mono">{engineTitle.brand.mono}</span>
            )}
          </span>
          <span className="composer-engine-title-name">{engineTitle.name}</span>
          {freeModelsOnly(shownModelOptions) && <span className="composer-engine-title-note">{FREE_MODELS_NOTE}</span>}
        </span>
      ),
    },
    ...(smartRoute
      ? [
          {
            key: 'smart-route',
            type: 'group' as const,
            label: (
              <div className="composer-route-note">
                <div className="composer-route-head">
                  <span className="composer-model-spark">✦</span>
                  Picked by smart selection · tier {smartRoute.level}
                </div>
                {smartRoute.reasons[0] && <div className="composer-route-reason">{smartRoute.reasons[0]}</div>}
                <div className="composer-route-reason">
                  Changing the model here applies to this run only. To fix the model for every run, set it on the
                  task.
                </div>
              </div>
            ),
          },
          { key: 'smart-route-divider', type: 'separator' as const },
        ]
      : []),
    // Only when there is somewhere to go: another credential the session's engine runs — a key, a
    // pool, its own sign-in — or another of the runner's accounts. One entry means no switch is
    // possible, and the row is left out rather than shown inert — the common case, one Claude sign-in
    // and no keys.
    ...(providerSwitchable
      ? [
          {
            key: 'provider',
            // Opened by the region card's Use another provider, as well as by hover and press.
            open: providerMenuOpen,
            onOpenChange: setProviderMenuOpen,
            label: (
              <span className="scope-menu-row">
                Provider
                {shownKeyGone ? (
                  <span className="scope-menu-value is-warning">
                    <span className="scope-menu-value-text">{shownKeyGone.status}</span>
                  </span>
                ) : (
                  menuValue(shownProviderValue)
                )}
              </span>
            ),
            children: providerMenuGroups,
          },
          { key: 'provider-divider', type: 'separator' as const },
        ]
      : []),
    ...modelRows(shownModelOptions, (option) => ({
      key: `model:${option.value}`,
      disabled: !shownProviderCapabilitiesResolved,
      label: (
        <span className="scope-menu-row">
          <ModelOptionName option={option} />
          {checkSlot(option.value === shownModelName)}
        </span>
      ),
      onSelect: () => pickModel(option.value),
    }), connectModel),
    { key: 'effort-divider', type: 'separator' as const },
    // Cursor CLI's Auto takes no parameters (contract §10): no Effort to offer, and a line on what it
    // does instead. Every other Cursor model offers the efforts it takes, by their own values.
    ...(cursorAuto
      ? [
          {
            key: 'cursor-auto-note',
            type: 'group' as const,
            label: (
              <div className="composer-route-note">
                <div className="composer-route-reason">{CURSOR_AUTO_NOTE}</div>
              </div>
            ),
          },
        ]
      : [
          {
            key: 'effort',
            label: (
              <span className="scope-menu-row">
                Effort
                {menuValue(shownEffortLabel)}
              </span>
            ),
            children: shownEffortOptions.map((option) => ({
              key: `effort:${option.value}`,
              label: (
                <span className="scope-menu-row">
                  {option.label}
                  {checkSlot(option.value === shownEffort)}
                </span>
              ),
              onSelect: () => pickEffort(option.value),
            })),
          },
        ]),
    // A Cursor model's own settings (board Web 5 ① ③ ④): its context size, and Speed, its fast lane —
    // a setting of the model, unlike the engine-level fast mode below, which Cursor CLI does not have.
    // Each row offers the values the runner's catalogue lists for the model, under their own names.
    ...cursorSettings.map((setting) => ({
      key: `cursor-setting:${setting.id}`,
      label: (
        <span className="scope-menu-row">
          {setting.title}
          {menuValue(setting.label)}
        </span>
      ),
      children: setting.values.map((option) => ({
        key: `cursor-setting:${setting.id}:${option.value}`,
        label: (
          <span className="scope-menu-row">
            {option.label}
            {checkSlot(option.value === setting.value)}
          </span>
        ),
        onSelect: () => pickCursorSetting(setting.id, option.value),
      })),
    })),
    // Fast mode, and only where there is one to offer: Claude's `/fast` and Codex's "Fast" tier
    // both exist on some models and not others. A row offered to a session that cannot have it
    // would be a control whose only outcome is being ignored — the server clamps it at dispatch
    // either way. A session that stored `true` and then moved to a model without a fast lane keeps
    // the stored value while the row is away, so going back to a model that has one restores what
    // was asked for rather than silently dropping it.
    ...(fastModeUsable
      ? [
          {
            key: 'speed',
            label: (
              <span className="scope-menu-row">
                Speed
                {menuValue(shownFastMode ? 'Fast' : 'Standard')}
              </span>
            ),
            children: [
              { value: false, label: 'Standard' },
              { value: true, label: 'Fast' },
            ].map((option) => ({
              key: `speed:${option.value ? 'fast' : 'standard'}`,
              label: (
                <span className="scope-menu-row">
                  {option.label}
                  {checkSlot(option.value === shownFastMode)}
                </span>
              ),
              onSelect: () => pickFastMode(option.value),
            })),
          },
        ]
      : []),
    ...(smartRoute
      ? [
          { key: 'smart-route-open-divider', type: 'separator' as const },
          {
            key: 'open-task',
            label: <span className="composer-route-open">Open task ›</span>,
            onSelect: openTask,
          },
        ]
      : []),
  ];
  return modelMenuItems;
}

// Selection reads on the trailing edge, not in a leading icon column. The tag names already
// need a swatch in front of them, and a leading check on top of that pushed every label so
// far off the left edge that the menu read as right-heavy. Always rendered (blank when off)
// so a row's width doesn't change as the selection moves.
export function checkSlot(on: boolean): ReactNode {
  return <span className="scope-menu-check">{on ? <CheckOutlined /> : null}</span>;
}

/** A menu row's current value, at its trailing edge. */
export function menuValue(value: string): ReactNode {
  return (
    <span className="scope-menu-value">
      <span className="scope-menu-value-text">{value}</span>
    </span>
  );
}
