import { type ReactNode, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { api } from '../api';
import { useManagesAccount, useTeam } from '../lib/accounts';
import { renderSegments, useLocale } from '../lib/locale';
import { presetModelsQuery, providersQuery, workspacesQuery, type PresetCatalogEntry } from '../lib/queries';
import { keyFixPrompt, keyFixTarget, setKeyFixHandoff } from '../lib/keyFixPrompt';
import { settingsReturnPath } from '../lib/settingsReturn';
import {
  AgentProvider,
  ENGINE_CLI_NAMES,
  PROVIDER_PRESETS,
  presetRegionOf,
  providerPreset,
  type CursorKeyCheckAnswer,
  type ProviderKeyUsage,
  type ProviderPreset,
} from '@orbit/shared';
import {
  PROVIDERS_BASE,
  PROVIDERS_LIST_KEY,
  suggestProviderName,
  type ProviderModelRow,
  type ProviderRow,
} from '../lib/providerAdmin';
import { EngineTile, newKeyEngines, ProviderGallery, ProviderTile, vendorName, vendorOf } from '../components/ProviderGallery';
import { DeepSeekBalanceSection } from '../components/DeepSeekBalance';
import { KeyImpact, keyInUse, KeyUse, keyUsageQuery } from '../components/KeyImpact';
import { hasDeepSeekBalance } from '../lib/deepseekBalance';
import { DSH_PRESET_SLUG } from '../lib/dshRuntime';
import { Button } from '../components/ui/Button';
import { useConfirm } from '../components/ui/ConfirmDialog';
import { Input } from '../components/ui/Input';
import { NumberInput } from '../components/ui/NumberInput';
import { PasswordInput } from '../components/ui/PasswordInput';
import { Segmented } from '../components/ui/Segmented';
import { Select } from '../components/ui/Select';
import { Spinner } from '../components/ui/Spinner';
import { Switch } from '../components/ui/Switch';
import { useToast } from '../lib/toast';

// A model row while it's being edited in the form. contextWindow is a free number field (null when
// blank) rather than the wire's optional number, so an empty cell round-trips cleanly.
interface DraftModel {
  value: string;
  label: string;
  contextWindow: number | null;
}

/** The protocol a key's endpoint speaks, named by the engine that speaks it natively
 *  (ProviderPreset.runtime, and apiserver providers/dto.ts). */
type Runtime = NonNullable<ProviderPreset['runtime']>;

/** "Claude Code, OpenCode and DeepSeek Harness": engines named in a sentence. */
const engineList = (engines: AgentProvider[]): string => {
  const names = engines.map((engine) => ENGINE_CLI_NAMES[engine]);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');
};

/** A key's models as one line, its default first: "DeepSeek V4 Pro, V4 Flash" — the rest drop the
 *  first one's leading word they share, which only repeats the vendor. */
function modelLine(models: Pick<ProviderModelRow, 'value' | 'label'>[], defaultModel: string | null | undefined, emphasize: boolean): ReactNode {
  const first = models.find((m) => m.value === defaultModel) ?? models[0];
  if (!first) return null;
  const head = first.label || first.value;
  const lead = `${head.split(' ')[0]} `;
  const rest = models
    .filter((m) => m !== first)
    .map((m) => {
      const name = m.label || m.value;
      return name.startsWith(lead) ? name.slice(lead.length) : name;
    });
  return (
    <>
      {emphasize ? <b>{head}</b> : head}
      {rest.length > 0 && `, ${rest.join(', ')}`}
    </>
  );
}

/**
 * The engines a DeepSeek key works with and how each uses it (docs/mocks/provider-engine-decoupling,
 * boards 2 and 3): its models on Claude Code and OpenCode, Harness's own catalogue on each machine —
 * and on a saved key's page, what uses it on each right now (`usage`). The engine is picked when a
 * session starts; nothing is ticked here.
 */
function WorksWith({ engines, models, defaultModel, usage }: {
  engines: AgentProvider[];
  models: Pick<ProviderModelRow, 'value' | 'label'>[];
  defaultModel: string | null | undefined;
  /** A saved key's use, per engine; absent while connecting one. */
  usage?: { data?: ProviderKeyUsage };
}) {
  const { t } = useLocale();
  const connecting = !usage;
  return (
    <div className={`provider-works${connecting ? '' : ' with-use'}`}>
      <div className="provider-works-head">
        {t('settings.providersWorksWith')}
        <small>
          {t(connecting ? 'settings.providersWorksWithConnectingNote' : 'settings.providersWorksWithSavedNote')}
        </small>
      </div>
      {engines.map((engine) => {
        // How the engine reaches DeepSeek, said while connecting; then the models it offers there.
        const how = !connecting
          ? null
          : engine === AgentProvider.DSH
            ? t('settings.providersWorksWithDshHow')
            : engine === AgentProvider.OPENCODE
              ? t('settings.providersWorksWithOpenCodeHow')
              : engine === AgentProvider.PI
                ? t('settings.providersWorksWithPiHow')
                : t('settings.providersWorksWithAnthropicHow');
        const offers = engine === AgentProvider.DSH ? t('settings.providersWorksWithDshModels') : modelLine(models, defaultModel, connecting);
        return (
          <div className="provider-works-row" key={engine}>
            <span className="provider-works-engine">
              <EngineTile engine={engine} size={18} />
              {ENGINE_CLI_NAMES[engine]}
            </span>
            <span className="provider-works-how">
              {how}
              {how && offers && ' · '}
              {offers}
            </span>
            {!connecting && (
              <span className="provider-works-use">
                {usage.data && (
                  <KeyUse use={usage.data.engines.find((e) => e.engine === engine)} separator=" · " idle={t('settings.providersImpactNotInUseTitle')} />
                )}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Step 1 of adding a provider (/settings/providers/new): pick a vendor. Its own page rather than a modal
 * step, so picking a vendor is a normal navigation — back button included.
 */
export function ProviderPickPage() {
  const { t } = useLocale();
  if (!useManagesAccount()) return <Navigate to="/settings/providers" replace />;
  return (
    <div>
      <h1 className="page-title" style={{ marginTop: 8 }}>
        {t('settings.providersAddProviderTitle')}
      </h1>
      <p style={{ color: 'var(--text-3)', fontSize: 13, marginTop: -8, marginBottom: 20 }}>
        {t('settings.providersAddProviderSubtitle')}
      </p>
      <ProviderGallery />
      <div style={{ color: 'var(--text-3)', fontSize: 12, marginTop: 14 }}>
        {t('settings.providersCantFindProvider')}
      </div>
    </div>
  );
}

/**
 * Step 2 of adding a provider (/settings/providers/new/:slug), and the edit form
 * (/settings/providers/keys/:id), both in Settings' right-hand column: paste a key, optionally probe it,
 * and save.
 *
 * Editing needs the row, and the management API only lists — so the page reads the same cached
 * list Infrastructure fills and picks its id out of it.
 */
export function ProviderConnectPage() {
  const { t } = useLocale();
  const { slug, id } = useParams();
  const manages = useManagesAccount();

  // Read on both paths: editing needs the row itself, and connecting needs to know which vendors
  // are already set up — the form seeds its name from that. Same cached list Infrastructure
  // fills, so arriving from there costs nothing.
  const providers = useQuery({
    queryKey: PROVIDERS_LIST_KEY,
    meta: { entities: ['provider'] },
    queryFn: () => api<ProviderRow[]>(PROVIDERS_BASE),
  });
  // A vendor's list is refreshed server-side, so the form asks for the current one rather than
  // seeding from the copy compiled into this bundle — otherwise the page that promises new models
  // "appear here on their own" would be the one place they don't. Waited for (it seeds state at
  // mount); a failed fetch falls through to the shipped list.
  const presetModels = useQuery(presetModelsQuery());

  // A team's keys are added and changed by its owners and admins alone.
  if (!manages) return <Navigate to="/settings/providers" replace />;
  if (presetModels.isPending || providers.isPending) {
    return (
      <div style={{ padding: 48, textAlign: 'center' }}>
        <Spinner />
      </div>
    );
  }

  const rows = providers.data ?? [];
  // The other providers this one shares a vendor with (vendorOf): a key from the retired DeepSeek
  // Harness preset is a DeepSeek key's sibling. Custom endpoints have no vendor and name themselves
  // anyway, so they are nobody's sibling.
  const siblingsOf = (presetSlug: string | null | undefined, selfId?: string) =>
    presetSlug ? rows.filter((p) => p.presetSlug && vendorOf(p.presetSlug) === vendorOf(presetSlug) && p.id !== selfId) : [];

  if (id) {
    // By id from the keys list, or by slug from a picker, whose rows carry no id (keySettingsHref).
    const row = rows.find((p) => p.id === id) ?? rows.find((p) => p.slug === id);
    if (!row) {
      return (
        <div className="provider-form">
          <Link className="provider-back" to="/settings/providers">
            {t('settings.providersBackProviders')}
          </Link>
          <div style={{ marginTop: 16, color: 'var(--text-3)' }}>{t('settings.providersKeyGone')}</div>
        </div>
      );
    }
    // The vendor a row was created from is recorded on the row, not guessed from its slug — a
    // second key for the same vendor lands on "anthropic-2" and is still an Anthropic provider. A row
    // from the retired DeepSeek Harness preset is a DeepSeek key, and is edited as one.
    const rowPreset = providerPreset(vendorOf(row.presetSlug));
    return (
      <ProviderForm
        key={row.id}
        editing={row}
        preset={rowPreset}
        catalog={rowPreset && presetModels.data?.[rowPreset.slug]}
        siblings={siblingsOf(row.presetSlug, row.id)}
      />
    );
  }

  // DeepSeek Harness is an engine now, and runs on a DeepSeek key: its old connect address (older
  // apps' "Add API key" links to it) connects one.
  if (slug === DSH_PRESET_SLUG) return <Navigate to="/settings/providers/new/deepseek" replace />;
  const preset = PROVIDER_PRESETS.find((p) => p.slug === slug);
  if (!preset && slug !== 'custom') return <Navigate to="/settings/providers/new" replace />;
  return (
    <ProviderForm
      key={slug}
      preset={preset}
      catalog={preset && presetModels.data?.[preset.slug]}
      siblings={siblingsOf(preset?.slug)}
    />
  );
}

/**
 * The connect/edit form. Mounted fresh per vendor (or per edited row), so its fields seed from the
 * preset — or the stored row — once, at mount.
 */
function ProviderForm({
  preset,
  catalog,
  editing,
  siblings = [],
}: {
  preset?: ProviderPreset;
  /** What the preset offers as the server resolves it today; falls back to the shipped catalogue. */
  catalog?: PresetCatalogEntry;
  editing?: ProviderRow;
  /** The user's other providers from this same vendor — what makes the name worth asking about. */
  siblings?: ProviderRow[];
}) {
  const { t, segments } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [confirm, confirmHolder] = useConfirm();
  // A team's key is write only: nobody reads it back, the one who saved it included.
  const team = useTeam();
  // A custom provider names itself and declares its own endpoint; a preset ships every field but
  // the key, so those fields live behind Advanced.
  const isCustom = !preset;
  // The company the key is from, as the gallery names it.
  const vendor = preset ? vendorName(preset.slug) : null;
  // The page of the vendor this key is (or will be) one of, in Settings' Providers group.
  const vendorPage = `/settings/providers/${vendorOf(editing ? editing.presetSlug : preset?.slug)}`;
  const presetModels = catalog?.models ?? preset?.models ?? [];
  // The vendor's current pick, which a following provider dispatches with — not the one this
  // bundle was built with, or the form would probe the key against a model the session won't use.
  const presetDefault = catalog?.defaultModel ?? preset?.defaultModel;

  // Where the name lives: a step of its own, or Advanced. Connecting a vendor for the first time is
  // a walkthrough the preset can answer by itself, so it stays out of the way there — but editing
  // is a settings form, not a walkthrough, and renaming a provider is one of the few things it is
  // for. From the second key of a vendor on, the name is also the only thing telling them apart in
  // the model picker, so it leads the connect flow too.
  const named = isCustom || !!editing || siblings.length > 0;

  const [advOpen, setAdvOpen] = useState(isCustom && !editing);
  const [label, setLabel] = useState(
    editing
      ? editing.label
      : preset
        ? suggestProviderName(vendorName(preset.slug), siblings.map((s) => s.label))
        : '',
  );
  // A key-type switch between a vendor's two presets carries the platform chosen on the first.
  const carried = (useLocation().state as { region?: string } | null)?.region;
  const [baseUrl, setBaseUrl] = useState(
    editing?.baseUrl ?? preset?.regions?.find((r) => r.id === carried)?.baseUrl ?? preset?.baseUrl ?? '',
  );
  // Which of the vendor's platforms the endpoint is, for a vendor with more than one.
  const region = presetRegionOf(preset, baseUrl);
  // The vendor's coding plan, as a second key type when connecting: its own preset (Qwen), or its engine's
  // sign-in on a machine (Kimi Code), which takes no key here at all.
  const plan = preset?.codingPlan ?? (preset?.planOf ? providerPreset(preset.planOf)?.codingPlan : undefined);
  const [signInPlan, setSignInPlan] = useState(false);
  const onPlan = !!preset?.planOf || signInPlan;
  const chooseKeyType = (wantPlan: boolean) => {
    if (!preset || !plan || wantPlan === onPlan) return;
    if ('signIn' in plan) return setSignInPlan(wantPlan);
    const to = wantPlan ? plan.preset : preset.planOf!;
    navigate(`/settings/providers/new/${to}`, { replace: true, state: { region: region?.id } });
  };
  const [apiKey, setApiKey] = useState('');
  // The stored key once it's been read back, so a revealed-but-untouched field still counts as
  // "keep the current key" — showing what you configured shouldn't turn Save into a re-write.
  const [storedKey, setStoredKey] = useState<string | null>(null);
  const [keyVisible, setKeyVisible] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [enabled, setEnabled] = useState(editing?.enabled ?? true);
  const [models, setModels] = useState<DraftModel[]>(
    (editing?.models ?? presetModels).map((m) => ({
      value: m.value,
      label: m.label,
      contextWindow: typeof m.contextWindow === 'number' ? m.contextWindow : null,
    })),
  );
  // Which runtime CLI this endpoint is driven by, and with it the dialect it has to speak:
  // Anthropic-compatible (claude), OpenAI-compatible (codex), Moonshot's own API (kimi), or
  // Google's Gemini API (antigravity). A preset knows its own, so only a custom provider is asked —
  // and only about the two dialects a hand-typed endpoint can implement. An edit sends the row's
  // runtime back as it is, so every one of them has to survive the round trip.
  const [runtime, setRuntime] = useState<Runtime>(
    editing
      ? editing.runtime === 'codex' || editing.runtime === 'kimi' || editing.runtime === 'antigravity' || editing.runtime === 'dsh' || editing.runtime === 'cursor' || editing.runtime === 'grok'
        ? editing.runtime
        : 'claude'
      : (preset?.runtime ?? 'claude'),
  );
  // A self-maintained list shows as a one-line summary; opening it is how you edit it.
  const [modelsOpen, setModelsOpen] = useState(isCustom && !editing);
  // Whether the list is still the preset's. The server resolves a following row's models — and its
  // default — from the catalogue on every read, so a new model reaches this provider without
  // anyone touching it.
  const [follows, setFollows] = useState(editing ? editing.followsPreset : !!preset);
  // Every vendor preset maintains its own list now: the runner's CLI reports it, or it refreshes
  // from the vendor catalogue. There is nothing to configure in either case — a list typed here
  // would only be a copy that stops updating. What's left is a custom endpoint, which has no
  // catalogue behind it, and a row saved back when editing the list was still offered.
  const maintained = !!preset && follows;
  // The pre-save probe's verdict, when it failed: shown inline, with "Save anyway" beside it — except
  // for a Cursor key Cursor itself refused, which no endpoint quirk explains (`probeRefused`).
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeRefused, setProbeRefused] = useState(false);
  // The vendor's other platform, when the key this one refused works there: offered as the fix.
  const [probeRegion, setProbeRegion] = useState<{ id: string; label: string; baseUrl: string } | null>(null);
  const [probing, setProbing] = useState(false);
  // The probe passed the key but its model could not answer (a busy Gemini model): `probeError` then holds
  // the server's note, shown as "Key accepted" with Save key in place of Connect, and nothing is saved until
  // the owner says so. Any edit that clears `probeError` clears this with it.
  const [probeAccepted, setProbeAccepted] = useState(false);
  const keyAccepted = probeAccepted && probeError !== null;
  // A test that failed in a way an agent may be able to fix: not another region's key (Switch to …), not a
  // key the vendor itself refused, not a key accepted whose model was busy.
  const testFailed = !probing && !!probeError && !probeRefused && !keyAccepted && !probeRegion;
  // Why the server refused the save — a key in use on an engine its new endpoint can't serve among the
  // reasons (PROVIDER_DIALECT_IN_USE) — shown above the buttons, as the server worded it.
  const [saveError, setSaveError] = useState<string | null>(null);
  // Which engines the key runs on: a saved key's are the server's; one being connected, what its
  // vendor or typed endpoint gets by the shared table (newKeyEngines).
  const engines = editing ? editing.engines : newKeyEngines({ runtime, presetSlug: preset?.slug ?? null, baseUrl });
  // A DeepSeek key — the one key DeepSeek Harness runs on — says which engines get it, and how
  // (docs/mocks/provider-engine-decoupling, boards 2 and 3).
  const harness = engines.includes(AgentProvider.DSH);
  // A Cursor User API Key, which Cursor CLI alone runs on and which only a runner of the owner's can
  // check: the server never uses it itself (docs/cursor-runtime-contract.md §9; the board's Web 4).
  const cursor = runtime === 'cursor';
  // What uses a saved DeepSeek key on each engine, beside each in Works with.
  const usage = useQuery({ ...keyUsageQuery(editing?.id ?? ''), enabled: !!editing && harness });
  // A list that is the key's own and holds no model (docs/mocks/provider-key-no-models): saving it is
  // allowed, and the step says what that means — and, for a saved key, who it stops.
  const noOwnModels = !maintained && !cursor && !harness && !models.some((m) => m.value.trim());
  const noModelsUsage = useQuery({ ...keyUsageQuery(editing?.id ?? ''), enabled: !!editing && noOwnModels });

  // What Save has to carry: a key that came back from Reveal is the one already stored, so only a
  // typed change is a new key — and only a new key is worth probing.
  const newKey = apiKey.trim() && apiKey !== storedKey ? apiKey.trim() : '';

  // `fix`: Fix with an agent (docs/mocks/provider-connect-fix-with-agent) — the key the test failed is saved
  // turned off, and a New Session opens with a message about it for the owner to review and send.
  const saveMut = useMutation({
    onMutate: () => setSaveError(null),
    mutationFn: (vars: { fix?: boolean } | void) => {
      const on = vars?.fix ? false : enabled;
      // Keep only complete model rows; carry contextWindow only when set.
      const modelPayload = models
        .filter((m) => m.value.trim() && m.label.trim())
        .map((m) => ({
          value: m.value.trim(),
          label: m.label.trim(),
          ...(m.contextWindow != null ? { contextWindow: m.contextWindow } : {}),
        }));
      // The default model is the system's pick, not a typed field: the preset's choice, else the
      // first row (the server's own fallback when we omit it). On edit, an omitted default keeps
      // the stored one — so it's sent only to correct a value the model list no longer contains.
      const values = modelPayload.map((m) => m.value);
      const dm = editing
        ? editing.defaultModel && values.includes(editing.defaultModel)
          ? undefined
          : values[0]
        : presetDefault && values.includes(presetDefault)
          ? presetDefault
          : undefined;
      // A maintained list isn't ours to send: the server resolves both halves from the catalogue on
      // every read, and a payload from here would only park a stale copy on the row.
      const catalogue = maintained ? {} : { models: modelPayload, defaultModel: dm };
      if (editing) {
        return api(`${PROVIDERS_BASE}/${editing.id}`, {
          method: 'PATCH',
          body: {
            label: label.trim(),
            runtime,
            baseUrl: baseUrl.trim(),
            ...catalogue,
            // Who owns the list from here on; the vendor identity is fixed at creation.
            followsPreset: follows,
            enabled: on,
            // Omit the key to keep the stored one; send it only when a new one was typed.
            ...(newKey ? { apiKey: newKey } : {}),
          },
        });
      }
      // No slug: the server derives one from the preset or the name and suffixes it until it's
      // free, so connecting a vendor someone else already connected just works.
      return api(PROVIDERS_BASE, {
        method: 'POST',
        body: {
          label: label.trim(),
          runtime,
          baseUrl: baseUrl.trim(),
          apiKey: newKey,
          ...catalogue,
          ...(preset ? { presetSlug: preset.slug, followsPreset: follows } : {}),
          enabled: on,
        },
      });
    },
    onSuccess: async (saved, vars) => {
      // Both this list and the de-sensitized ['providers'] catalog the pickers read
      // must refresh on any change.
      void qc.invalidateQueries({ queryKey: PROVIDERS_LIST_KEY });
      void qc.invalidateQueries({ queryKey: providersQuery().queryKey });
      // A new Cursor key is unchecked until a runner checks it again: what the check on connecting
      // found is not kept, so Check Again goes now, and the keys table has its answer from the start.
      const id = (saved as { id?: string } | undefined)?.id ?? editing?.id;
      if (cursor && newKey && id) {
        void api(`${PROVIDERS_BASE}/${id}/key-check`, { method: 'POST' })
          .catch(() => undefined)
          .finally(() => void qc.invalidateQueries({ queryKey: PROVIDERS_LIST_KEY }));
      }
      if (vars?.fix) {
        const row = saved as Partial<ProviderRow> | undefined;
        const presetSlug = preset?.slug ?? editing?.presetSlug ?? null;
        setKeyFixHandoff({
          label: label.trim(),
          text: keyFixPrompt(
            {
              label: label.trim(),
              slug: row?.slug ?? editing?.slug ?? '',
              kind: presetSlug ? `${vendorName(vendorOf(presetSlug))} key` : 'custom endpoint',
              runtime,
              baseUrl,
              model: probeModel || undefined,
              error: probeError ?? '',
              savedOff: true,
            },
            [newKey, apiKey],
          ),
        });
        const workspaces = await qc.fetchQuery(workspacesQuery()).catch(() => undefined);
        navigate(keyFixTarget(settingsReturnPath(), workspaces));
        return;
      }
      message.success(t(editing ? 'settings.providersUpdated' : 'settings.providersCreated'));
      navigate(vendorPage);
    },
    onError: (e: Error) => setSaveError(e.message),
  });

  // Create needs a key; edit keeps the stored one when left blank. label/baseUrl always required.
  const canSave = !signInPlan && label.trim() !== '' && baseUrl.trim() !== '' && (editing ? true : newKey !== '');
  // The model the probe pings with: the one a session would get by default.
  const probeModel = (
    presetDefault ||
    editing?.defaultModel ||
    models.find((m) => m.value.trim())?.value ||
    ''
  ).trim();

  /**
   * Load the stored key into the field. It's the caller's own key, and nothing else on this page
   * can say *which* key a provider holds — without this, checking one means re-pasting it from the
   * vendor. Fetched on demand rather than with the row, so a key reaches the browser only when
   * someone asks to see it.
   */
  const reveal = async () => {
    if (!editing) return;
    setRevealing(true);
    try {
      const r = await api<{ apiKey: string }>(`${PROVIDERS_BASE}/${editing.id}/key`);
      setStoredKey(r.apiKey);
      setApiKey(r.apiKey);
      setKeyVisible(true);
    } catch (e) {
      message.error(t('settings.providersCouldNotLoadKey'), (e as Error).message);
    } finally {
      setRevealing(false);
    }
  };

  /**
   * The single commit action. Connecting a provider *is* checking it works, so the probe rides
   * along with the save instead of sitting in its own step: one tiny request to the endpoint, then
   * the write. A failed probe stops short of saving and offers "Save anyway" — some endpoints
   * refuse a bare ping. Without a fresh key (an edit that keeps the stored one) there's nothing to
   * probe with, so it saves directly.
   */
  const connect = async () => {
    setProbeAccepted(false);
    setProbeError(null);
    setProbeRefused(false);
    setProbeRegion(null);
    // A Cursor key is checked by a runner of the owner's with Cursor CLI's `agent models`, which
    // spends no request (P2): refused by Cursor, it is not saved; Cursor or a runner out of reach says
    // nothing about the key, which may be saved anyway.
    if (newKey && cursor) {
      setProbing(true);
      try {
        const r = await api<CursorKeyCheckAnswer>('/providers/test', {
          method: 'POST',
          body: { baseUrl: baseUrl.trim(), apiKey: newKey, runtime },
        });
        if (!r.ok) {
          setProbeError(r.message);
          setProbeRefused(r.keyCheck === 'INVALID');
          return;
        }
      } catch (e) {
        setProbeError((e as Error).message || t('settings.providersCouldNotCheckKey'));
        return;
      } finally {
        setProbing(false);
      }
      saveMut.mutate();
      return;
    }
    if (newKey && probeModel) {
      setProbing(true);
      try {
        const r = await api<{ ok: boolean; message: string; note?: string; region?: { id: string; label: string; baseUrl: string } }>(
          '/providers/test',
          { method: 'POST', body: { baseUrl: baseUrl.trim(), apiKey: newKey, model: probeModel, runtime } },
        );
        if (!r.ok) {
          setProbeError(r.message);
          setProbeRegion(r.region ?? null);
          return;
        }
        if (r.note) {
          setProbeError(r.note);
          setProbeAccepted(true);
          return;
        }
      } catch (e) {
        setProbeError((e as Error).message || t('settings.providersCouldNotReachEndpoint'));
        return;
      } finally {
        setProbing(false);
      }
    }
    saveMut.mutate();
  };

  /**
   * Save, after asking first when the save turns a key off that something uses (board 3 ②, the owner's
   * choice A): it stops on every engine it works with. Nothing using it, nothing to ask.
   */
  const save = async () => {
    if (editing?.enabled && !enabled) {
      const used = await qc.fetchQuery(keyUsageQuery(editing.id)).catch(() => null);
      if (!used || keyInUse(used)) {
        void confirm({
          title: t('settings.providersTurnOffTitle', { label: editing.label }),
          description: <KeyImpact row={editing} action="turnOff" />,
          confirmText: t('settings.providersTurnOff'),
          width: 440,
          onConfirm: connect,
        });
        return;
      }
    }
    await connect();
  };

  /**
   * Test and enable (docs/mocks/provider-connect-fix-with-agent ⑤): a key that is off — saved so by Fix with
   * an agent, or turned off by hand — is tested by the server with the key it holds, and turned on only if
   * that passes. A failure shows in the same panel as a failed connect.
   */
  const testAndEnable = async () => {
    if (!editing) return;
    setProbeAccepted(false);
    setProbeError(null);
    setProbeRefused(false);
    setProbeRegion(null);
    setProbing(true);
    try {
      const r = await api<{ ok: boolean; message: string }>(`${PROVIDERS_BASE}/${editing.id}/test`, { method: 'POST' });
      if (!r.ok) {
        setProbeError(r.message);
        return;
      }
      await api(`${PROVIDERS_BASE}/${editing.id}`, { method: 'PATCH', body: { enabled: true } });
      void qc.invalidateQueries({ queryKey: PROVIDERS_LIST_KEY });
      void qc.invalidateQueries({ queryKey: providersQuery().queryKey });
      setEnabled(true);
      message.success(t('settings.providersIsOn', { label: editing.label }));
    } catch (e) {
      setProbeError((e as Error).message || t('settings.providersCouldNotTestKey'));
    } finally {
      setProbing(false);
    }
  };
  const offKey = !!editing && !editing.enabled && !enabled;

  /** Delete the key, once asked what that does to whatever uses it. */
  const deleteKey = () =>
    editing &&
    void confirm({
      title: t('settings.providersDeleteTitle', { label: editing.label }),
      description: <KeyImpact row={editing} action="delete" />,
      confirmText: t('settings.providersDeleteKey'),
      danger: true,
      width: 440,
      onConfirm: async () => {
        await api(`${PROVIDERS_BASE}/${editing.id}`, { method: 'DELETE' });
        void qc.invalidateQueries({ queryKey: PROVIDERS_LIST_KEY });
        void qc.invalidateQueries({ queryKey: providersQuery().queryKey });
        message.success(t('settings.providersDeleted'));
        navigate('/settings/providers');
      },
    });

  const title = editing
    ? t('settings.providersEditProviderTitle', { label: editing.label })
    : preset
      ? t('settings.providersConnectVendorTitle', { vendor: vendor! })
      : t('settings.providersAddCustomTitle');
  // The hero above the form: the row being edited, or the vendor being connected. A blank custom
  // provider has no identity yet, so it gets none.
  const identity = editing
    ? {
        ...editing,
        // The logo follows the vendor, not the row's identifier — a second Anthropic key sits on
        // "anthropic-2" and is still Anthropic.
        slug: editing.presetSlug ?? editing.slug,
      }
    : preset
      ? { ...preset, label: vendor! }
      : null;

  return (
    <div className="provider-form">
      <Link className="provider-back" to={editing ? vendorPage : '/settings/providers/new'}>
        {editing ? `‹ ${vendorName(vendorOf(editing.presetSlug))}` : t('settings.providersBackAll')}
      </Link>
      <h1 className="page-title" style={{ marginTop: 8 }}>
        {title}
      </h1>

      {identity && (
        <div className="provider-idbar" style={{ marginBottom: 24 }}>
          <ProviderTile slug={identity.slug} label={identity.label} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600 }}>{identity.label}</div>
            {/* Every engine the key runs on, as its row under API keys says it: never one of them alone
                (the owner's choice, docs/mocks/gemini-antigravity board 2, 2026-12-03). */}
            {engines.length > 0 && (
              <div style={{ color: 'var(--text-3)', fontSize: 12 }}>
                {t('settings.providersRunsOn')} {engines.map((engine) => ENGINE_CLI_NAMES[engine]).join(' · ')}
              </div>
            )}
          </div>
        </div>
      )}

      {/* A custom provider's dialect, endpoint and name are decisions only the user can make, so
          they lead the walkthrough. A preset already knows all three — until a second key for the
          same vendor makes the name a decision again. */}
      {named && (
        <Step
          num={1}
          title={t(editing ? 'settings.name' : 'settings.providersNameThis')}
          hideNum={!isCustom || !!editing}
        >
          <Input
            placeholder={t('settings.providersNamePlaceholder')}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
          {preset && siblings.length > 0 && (
            <div className="ps-hint">
              {t('settings.providersAlreadyHaveKeys', { count: siblings.length, vendor: vendor! })}
            </div>
          )}
        </Step>
      )}

      {isCustom && (
        <Step num={2} title={t('settings.providersEndpoint')} hideNum={!!editing}>
          <div className="provider-stack" style={{ gap: 8 }}>
            <Select<Runtime>
              aria-label={t('settings.providersApiDialect')}
              value={runtime}
              onValueChange={(v) => {
                if (!v) return;
                setRuntime(v);
                setProbeError(null);
              }}
              style={{ width: '100%' }}
              options={[
                { value: 'claude', label: t('settings.providersDialectClaude') },
                { value: 'codex', label: t('settings.providersDialectCodex') },
              ]}
            />
            <Input
              placeholder="https://api.example.com/anthropic"
              value={baseUrl}
              onChange={(e) => {
                setBaseUrl(e.target.value);
                setProbeError(null);
              }}
            />
          </div>
          <div className="ps-hint">
            {t(runtime === 'codex' ? 'settings.providersDialectHintCodex' : 'settings.providersDialectHintClaude')}
          </div>
        </Step>
      )}

      <Step
        num={isCustom ? 3 : 1}
        title={
          signInPlan
            ? t('settings.providersUsePlanTitle', { plan: plan?.label ?? '' })
            : preset
              ? t('settings.providersPasteKeyTitle', { vendor: vendor! })
              : t('settings.providersApiKey')
        }
        link={
          !signInPlan &&
          (region?.keyUrl ?? preset?.keyUrl) && (
            <a href={region?.keyUrl ?? preset?.keyUrl} target="_blank" rel="noreferrer">
              {t('settings.providersGetApiKey')}
            </a>
          )
        }
        hideNum={!isCustom || !!editing}
      >
        {/* A vendor with separate international and China platforms: a key works only on the one it was
            made on, so which one is asked here rather than left to the endpoint under Advanced. A URL
            typed by hand is neither, and is left to Advanced. */}
        {plan && !editing && (
          <div className="provider-region">
            <span className="provider-region-label">{t('settings.providersKeyType')}</span>
            <Segmented
              aria-label={t('settings.providersKeyType')}
              value={onPlan ? 'plan' : 'payg'}
              onValueChange={(v) => chooseKeyType(v === 'plan')}
              options={[
                { value: 'payg', label: t('settings.providersPayAsYouGo') },
                { value: 'plan', label: plan.label },
              ]}
            />
          </div>
        )}
        {signInPlan ? (
          <div className="provider-plan-signin">
            {renderSegments(segments('settings.providersSignInPlanLead', { plan: plan?.label ?? '' }), { 0: (c) => <b>{c}</b> })}{' '}
            <Link to="/settings/machines">{t('settings.providersOpenMachines')}</Link>
          </div>
        ) : (
          <>
        {region && preset?.regions && (
          <div className="provider-region">
            <span className="provider-region-label">{t('settings.providersYourAccountIsOn')}</span>
            <Segmented
              aria-label={t('settings.providersPlatformAria', { vendor: vendor! })}
              value={region.id}
              onValueChange={(id) => {
                const next = preset.regions!.find((r) => r.id === id);
                if (!next) return;
                setBaseUrl(next.baseUrl);
                setProbeError(null);
                setProbeRegion(null);
              }}
              options={preset.regions.map((r) => ({ value: r.id, label: `${r.label} · ${r.site}` }))}
            />
          </div>
        )}
        {/* The field starts blank even when a key is stored — reading one back is a request of its
            own — so whether one exists is said by the placeholder, and Show fills it in. */}
        <PasswordInput
          placeholder={t(editing?.hasApiKey ? 'settings.providersKeepCurrentKeyPlaceholder' : 'settings.providersProviderApiKeyPlaceholder')}
          value={apiKey}
          visible={keyVisible}
          // On an empty field the eye means "show me the key this provider has", not "show me
          // nothing" — it loads the stored one, same as the link below.
          onVisibleChange={(v) => (v && !apiKey && editing?.hasApiKey && !team ? void reveal() : setKeyVisible(v))}
          onChange={(e) => {
            setApiKey(e.target.value);
            setProbeError(null);
          }}
          autoComplete="new-password"
        />
        <div className="ps-hint">
          {!team
            ? t('settings.providersStoredEncrypted')
            : editing?.hasApiKey
              ? 'Stored encrypted. A team’s key can’t be shown again. Save a new one to replace it.'
              : 'Stored encrypted. A team’s key can’t be shown again once it is saved.'}
          {!team && editing?.hasApiKey && !apiKey ? (
            <>
              {' '}
              <a onClick={() => !revealing && void reveal()}>
                {t(revealing ? 'common.loading' : 'settings.providersShowCurrentKey')}
              </a>
            </>
          ) : (
            ''
          )}
          {newKey
            ? ` ${t(cursor ? 'settings.providersCheckWithCursorFirst' : 'settings.providersTestRequestFirst', {
                action: t(editing ? 'settings.providersActionSaving' : 'settings.providersActionConnecting'),
              })}`
            : ''}
        </div>
        {preset?.terms && <div className="ps-hint">{preset.terms}</div>}
          </>
        )}
        {/* What agy does with the key, which the owner should know before handing it over
            (docs/antigravity-runtime-contract.md §3.2 and §7; docs/provider-engine-contract.md §4.6). */}
        {runtime === 'antigravity' && (
          <div className="ps-hint">
            {t('settings.providersAgyPrivacyHint')}
          </div>
        )}
      </Step>

      {/* Right under the key: the balance is the account's that key belongs to. Only a saved key has
          one — the server asks DeepSeek with what is stored, never with what is being typed. */}
      {editing && hasDeepSeekBalance(editing) && <DeepSeekBalanceSection row={editing} />}

      {/* Where an OpenAI-dialect key goes (docs/provider-engine-contract.md §4.6). Claude Code runs on one only
          through Orbit's own gateway, which keeps the key on the server (docs/claude-engine-openai-gateway-design.md
          §3): a saved key says so when the server lists Claude Code among its engines. */}
      {runtime === 'codex' && (
        <section className="provider-step">
          <div className="provider-who">
            <b>{t('settings.providersWhoGetsKey')}</b>
            <ul>
              <li>
                {t('settings.providersWhoCliEnv', { engines: engineList(engines.filter((engine) => engine !== AgentProvider.CLAUDE)) })}
              </li>
              {engines.includes(AgentProvider.CLAUDE) && (
                <li>
                  {t('settings.providersWhoClaudeGateway', { engine: ENGINE_CLI_NAMES[AgentProvider.CLAUDE] })}
                </li>
              )}
              <li>{t('settings.providersWhoOrbitTest')}</li>
            </ul>
          </div>
        </section>
      )}

      {cursor && (
        <section className="provider-step">
          <div className="provider-works">
            <div className="provider-works-head">
              {t('settings.providersWorksWith')}
              <small>{t('settings.providersWorksWithCursorNote', { engine: ENGINE_CLI_NAMES[AgentProvider.CURSOR] })}</small>
            </div>
            <div className="provider-works-row">
              <span className="provider-works-engine">
                <EngineTile engine={AgentProvider.CURSOR} size={18} />
                {ENGINE_CLI_NAMES[AgentProvider.CURSOR]}
              </span>
              <span className="provider-works-how">{t('settings.providersWorksWithCursorHow')}</span>
            </div>
          </div>
          {/* Where the key goes, as measured on Linux runners (docs/cursor-runtime-contract.md §8.4, the
              P0c run of D4's approach A): Cursor CLI gets it, the commands its agent runs don't. */}
          {!editing && (
            <div className="provider-who">
              <b>{t('settings.providersWhoGetsKey')}</b>
              <ul>
                <li>{t('settings.providersWhoCursorCli', { engine: ENGINE_CLI_NAMES[AgentProvider.CURSOR] })}</li>
                <li>{t('settings.providersWhoCursorCheck', { engine: ENGINE_CLI_NAMES[AgentProvider.CURSOR] })}</li>
                <li>{t('settings.providersWhoCursorExclusive', { engine: ENGINE_CLI_NAMES[AgentProvider.CURSOR] })}</li>
              </ul>
            </div>
          )}
        </section>
      )}

      {harness && (
        <section className="provider-step">
          <WorksWith
            engines={engines}
            models={models.filter((m) => m.value.trim())}
            defaultModel={editing ? editing.defaultModel : presetDefault}
            usage={editing ? usage : undefined}
          />
          {/* Which processes the key reaches, measured per engine (docs/provider-engine-contract.md
              §4.6): every CLI but Harness lets the commands its agent runs read it. */}
          {!editing && (
            <div className="provider-who">
              <b>{t('settings.providersWhoGetsKey')}</b>
              <ul>
                <li>
                  {t('settings.providersWhoCliEnv', { engines: engineList(engines.filter((engine) => engine !== AgentProvider.DSH)) })}
                </li>
                <li>{t('settings.providersWhoDsh')}</li>
                <li>{t('settings.providersWhoOrbitTestBalance')}</li>
              </ul>
            </div>
          )}
        </section>
      )}

      {!signInPlan && (
      <div className="provider-adv" style={{ marginTop: 20 }}>
        <div className={`provider-adv-head${advOpen ? ' open' : ''}`} onClick={() => setAdvOpen((v) => !v)}>
          <span className="pa-chev">▸</span>
          <span>{t('settings.providersAdvanced')}</span>
          {preset && <span className="provider-adv-badge">{t(editing ? 'settings.providersFromPreset' : 'settings.providersAutoFilled')}</span>}
        </div>
        {advOpen && (
          <div className="provider-adv-body">
            <div className="provider-stack" style={{ gap: 16 }}>
              {preset && (
                <>
                  {/* Only when it isn't already a step of its own above. */}
                  {!named && (
                    <Field label={t('settings.name')}>
                      <Input value={label} onChange={(e) => setLabel(e.target.value)} />
                    </Field>
                  )}
                  <Field label={t('settings.providersEndpoint')}>
                    {/* Cursor CLI trades the key at Cursor's own API by itself: nothing here sends it
                        anywhere else, so the endpoint is only shown. */}
                    <Input
                      value={baseUrl}
                      readOnly={cursor}
                      onChange={(e) => {
                        setBaseUrl(e.target.value);
                        setProbeError(null);
                      }}
                    />
                    <div style={{ color: 'var(--text-3)', fontSize: 12, marginTop: 4 }}>
                      {preset.note ??
                        (preset.runtime === 'codex'
                          ? t('settings.providersEndpointNoteCodex', { vendor: vendor! })
                          : preset.runtime === 'kimi'
                            ? t('settings.providersEndpointNoteKimi', { vendor: vendor! })
                            : preset.runtime === 'antigravity'
                              ? t('settings.providersEndpointNoteAntigravity', { vendor: vendor! })
                              : preset.runtime === 'cursor'
                                ? t('settings.providersEndpointNoteCursor', { vendor: vendor!, engine: ENGINE_CLI_NAMES[AgentProvider.CURSOR] })
                                : preset.runtime === 'grok'
                                  ? t('settings.providersEndpointNoteGrok', { vendor: vendor!, engine: ENGINE_CLI_NAMES[AgentProvider.GROK] })
                                  : harness
                                  ? t('settings.providersEndpointNoteHarness', { vendor: vendor!, engines: engineList(engines) })
                                  : t('settings.providersEndpointNoteClaude', { vendor: vendor! }))}
                    </div>
                  </Field>
                </>
              )}
              {/* A vendor's list keeps itself current — the runner probes the installed CLI, or the
                  server refreshes the vendor catalogue — so there is nothing to fill in here, only
                  something to read. Anything typed would be a copy that stops updating the moment
                  it's saved, which is the staleness this replaced. */}
              <Field label={t('settings.providersModels')}>
                {maintained ? (
                  preset!.modelsFromRuntime ? (
                    <div style={{ color: 'var(--text-3)', fontSize: 12 }}>
                      {t('settings.providersModelsFromRuntime', {
                        cli: runtime === 'codex' ? 'Codex' : runtime === 'antigravity' ? 'Antigravity' : runtime === 'cursor' ? 'Cursor' : runtime === 'grok' ? 'Grok Build' : 'Claude Code',
                      })}
                    </div>
                  ) : (
                    <>
                      <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
                        {presetModels
                          .map((m) => (m.value === presetDefault ? t('settings.providersDefaultTag', { model: m.label || m.value }) : m.label || m.value))
                          .join(' · ')}
                      </div>
                      <div style={{ color: 'var(--text-3)', fontSize: 12, marginTop: 6 }}>
                        {harness
                          ? t('settings.providersModelsMaintainedDsh', {
                              engines: engineList(engines.filter((engine) => engine !== AgentProvider.DSH)),
                              vendor: vendor!,
                            })
                          : t('settings.providersModelsMaintained', { vendor: vendor! })}
                      </div>
                    </>
                  )
                ) : modelsOpen ? (
                  <>
                    <div className="pf-models-head">
                      <span>{t('settings.providersModelId')}</span>
                      <span>{t('settings.providersDisplayName')}</span>
                      <span>{t('settings.providersContext')}</span>
                      <span />
                    </div>
                    {models.map((m, i) => (
                      <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                        <Input
                          placeholder="e.g. claude-opus-4-8"
                          value={m.value}
                          style={{ flex: 1, minWidth: 0 }}
                          onChange={(e) =>
                            setModels(models.map((r, j) => (j === i ? { ...r, value: e.target.value } : r)))
                          }
                        />
                        <Input
                          placeholder="e.g. Claude Opus 4.8"
                          value={m.label}
                          style={{ flex: 1, minWidth: 0 }}
                          onChange={(e) =>
                            setModels(models.map((r, j) => (j === i ? { ...r, label: e.target.value } : r)))
                          }
                        />
                        <NumberInput
                          aria-label={t('settings.providersContextWindowAria')}
                          placeholder="200000"
                          value={m.contextWindow}
                          min={0}
                          style={{ width: 140, flex: 'none' }}
                          onValueChange={(v) =>
                            setModels(models.map((r, j) => (j === i ? { ...r, contextWindow: v } : r)))
                          }
                        />
                        <Button
                          variant="text"
                          icon={<DeleteOutlined />}
                          aria-label={t('common.delete')}
                          onClick={() => setModels(models.filter((_, j) => j !== i))}
                        />
                      </div>
                    ))}
                    <Button
                      variant="dashed"
                      icon={<PlusOutlined />}
                      onClick={() => setModels([...models, { value: '', label: '', contextWindow: null }])}
                      style={{ width: '100%' }}
                    >
                      {t('settings.providersAddModel')}
                    </Button>
                  </>
                ) : (
                  <div className="pf-models-sum">
                    <span className="pf-sum-list">
                      {models.length
                        ? models.map((m) => m.label || m.value).join(' · ')
                        : t('settings.providersNoModelsConfigured')}
                    </span>
                    <a onClick={() => setModelsOpen(true)}>{t('common.edit')}</a>
                  </div>
                )}
                {noOwnModels && (
                  <div className="pf-no-models" role="status">
                    ⚠ {t('settings.providersNoModelsWarning')}
                    {noModelsUsage.data && keyInUse(noModelsUsage.data) && (
                      <div className="pf-no-models-use">
                        <KeyUse use={noModelsUsage.data} separator=" and " idle="" /> {t('settings.providersNoModelsUseSuffix')}
                      </div>
                    )}
                  </div>
                )}
                {/* The way back for a row saved while editing the list was still on offer: its
                    models are its own until it rejoins the vendor's, which is now a one-way door
                    because nothing here hands the list back out again. */}
                {preset && !maintained && (
                  <div style={{ color: 'var(--text-3)', fontSize: 12, marginTop: 6 }}>
                    {t('settings.providersListYoursToMaintain')}{' '}
                    <a onClick={() => setFollows(true)}>
                      {t('settings.providersFollowCatalogueAgain', { vendor: vendor! })}
                    </a>
                  </div>
                )}
              </Field>
            </div>
          </div>
        )}
      </div>
      )}

      {/* Nobody adds a provider they want switched off, so this is an edit-time control. Off is the
          key's, not an engine's: every engine it works with stops on it. */}
      {editing && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 20 }}>
          <Switch checked={enabled} onCheckedChange={setEnabled} aria-label={t('settings.providersEnabled')} />
          <span>{t('settings.providersEnabled')}</span>
          <span style={{ color: 'var(--text-3)', fontSize: 12 }}>
            {editing.engines.length > 0
              ? t('settings.providersEnabledOffStops', { engines: engineList(editing.engines) })
              : t('settings.providersDisabledHidden')}
          </span>
        </div>
      )}

      {saveError && (
        <div className="provider-save-error" role="alert">
          <b>{t(editing ? 'settings.providersSaveFailed' : 'settings.providersConnectFailed')}</b> {saveError}
        </div>
      )}

      {testFailed && (
        // One panel, one button (board ①): the agent is the way forward; saving without it is a link.
        <div className="provider-test-failed" role="alert">
          <b>{t('settings.providersTestFailed')}</b>
          <div className="provider-test-failed-error">{probeError}</div>
          {plan && !onPlan && <div className="provider-test-failed-hint">{t('settings.providersPlanKeyTypeHint', { plan: plan.label })}</div>}
          <div className="provider-test-failed-actions">
            <Button variant="primary" loading={saveMut.isPending && saveMut.variables?.fix} onClick={() => saveMut.mutate({ fix: true })}>
              {t('settings.providersFixWithAgent')}
            </Button>
            <button type="button" className="provider-test-failed-save" disabled={saveMut.isPending} onClick={() => saveMut.mutate()}>
              {t('settings.providersSaveAnyway')}
            </button>
          </div>
          <div className="provider-test-failed-help">{t('settings.providersFixWithAgentHelp')}</div>
        </div>
      )}

      <div className="provider-actions">
        <span className="provider-actions-start">
          {editing && (
            <Button danger onClick={deleteKey}>
              {t('settings.providersDeleteKey')}
            </Button>
          )}
          <span style={{ color: 'var(--error)', fontSize: 12, lineHeight: 1.4 }}>
            {probing ? (
              <span style={{ color: 'var(--text-3)' }}>{t('settings.providersTestingConnection')}</span>
            ) : keyAccepted ? (
              <>
                <b style={{ color: 'var(--success)' }}>✓ {t('settings.providersKeyAccepted')}</b>{' '}
                <span style={{ color: 'var(--text-3)' }}>{probeError}</span>
              </>
            ) : (
              !testFailed && probeError
            )}
            {/* A plan's key is refused on the pay-as-you-go endpoint with the same 401 as a wrong one. */}
            {!probing && probeError && !probeRegion && !testFailed && plan && !onPlan && (
              <span style={{ color: 'var(--text-3)' }}> · {t('settings.providersPlanKeyTypeHint', { plan: plan.label })}</span>
            )}
          </span>
        </span>
        <span className="prov-actions" style={{ gap: 8 }}>
          {probeRegion ? (
            <Button
              onClick={() => {
                setBaseUrl(probeRegion.baseUrl);
                setProbeError(null);
                setProbeRegion(null);
              }}
            >
              {t('settings.providersSwitchToRegion', { region: probeRegion.label })}
            </Button>
          ) : null}
          <Button onClick={() => navigate(editing ? vendorPage : '/settings/providers')}>{t('common.cancel')}</Button>
          {offKey && !signInPlan && (
            <Button variant="primary" loading={probing} disabled={saveMut.isPending} onClick={() => void testAndEnable()}>
              {t('settings.providersTestAndEnable')}
            </Button>
          )}
          {!signInPlan && (
            <Button
              variant={offKey ? undefined : 'primary'}
              disabled={!canSave}
              loading={probing || saveMut.isPending}
              // The key has been checked already: saving it needs no second probe.
              onClick={() => canSave && (keyAccepted ? saveMut.mutate() : void save())}
            >
              {t(keyAccepted ? 'settings.providersSaveKey' : editing ? 'common.save' : 'settings.providersConnect')}
            </Button>
          )}
        </span>
      </div>
      {confirmHolder}
    </div>
  );
}

// One numbered step of the guided form: a heading (with an optional right-aligned link) over its
// control. Editing an existing provider isn't a walkthrough, so it drops the numbers.
function Step({
  num,
  title,
  link,
  hideNum,
  children,
}: {
  num: number;
  title: ReactNode;
  link?: ReactNode;
  hideNum?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="provider-step">
      <div className="ps-head">
        {!hideNum && <span className="ps-num">{num}</span>}
        <span className="ps-title">{title}</span>
        {link && <span className="ps-link">{link}</span>}
      </div>
      {children}
    </section>
  );
}

// One labelled form row: a small label above its control.
function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div style={{ fontSize: 13, marginBottom: 4 }}>{label}</div>
      {children}
    </div>
  );
}
