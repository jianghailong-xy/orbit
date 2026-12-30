import { SidePanel, type PanelWidth } from './ui/SidePanel';
import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react';
import { CheckOutlined, CloseOutlined, CopyOutlined, DownOutlined, DeleteOutlined, GlobalOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SessionNotifyOverride, SessionSettings, SessionSettingsPatch } from '@orbit/shared';
import {
  getSessionMoveTargets,
  getShareLink,
  moveSessionMachine,
  patchSessionSettings,
  putShareLink,
  restartSession,
  turnOffShareLink,
  type ApiError,
  type SessionDetail,
} from '../api';
import { copyText } from '../lib/clipboard';
import { decodeId } from '../lib/idCodec';
import { meQuery, sessionQuery } from '../lib/queries';
import type { SessionTagRef } from '../lib/sessionGrouping';
import { publicLinkUrl } from '../lib/shareLinks';
import { useToast } from '../lib/toast';
import { AUTO_COMPACT_SIZES, AUTO_COMPACT_VARIABLE } from './AutoCompactSelect';
import { shareLinkQueryKey } from './ShareModal';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Drawer } from './ui/Drawer';
import { Input } from './ui/Input';
import { Menu } from './ui/Menu';
import { Select } from './ui/Select';
import { Switch } from './ui/Switch';
import { Tooltip } from './ui/Tooltip';
import './SessionSettingsDrawer.css';

/** The session-env key rule the server enforces (PATCH /sessions/:id/settings). */
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="ss-row">
      <div className="ss-row-text">
        <div className="ss-row-label">{label}</div>
        {hint && <div className="ss-row-hint">{hint}</div>}
      </div>
      <div className="ss-row-control">{children}</div>
    </div>
  );
}

function MachineDot({ online }: { online?: boolean }) {
  return online === undefined ? null : <span className="ss-machine-dot" data-online={online} aria-hidden />;
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="ss-section" aria-label={title}>
      <div className="ss-section-head">
        <span className="ss-section-title">{title}</span>
        {note && <span className="ss-section-note">{note}</span>}
      </div>
      <div className="ss-card">{children}</div>
    </section>
  );
}

/** 1.82M, 108K, 950. */
export function compactCount(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return `${n}`;
}

const createdLabel = (iso: string): string =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

/** The last 12 characters, as the board shows an id. */
const tail = (id: string): string => (id.length > 12 ? `…${id.slice(-12)}` : id);

/** One session variable: its value saves when the field is left or Enter is pressed. */
function OwnVariable({ name, value, onSave, onRemove }: {
  name: string; value: string; onSave: (value: string) => void; onRemove: () => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value) onSave(draft);
  };
  return (
    <div className="ss-env-row own">
      <span className="ss-mono">{name}</span>
      <Input
        size="small"
        className="ss-mono ss-env-input"
        aria-label={`Value of ${name}`}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') setDraft(value);
        }}
      />
      <Button size="small" variant="text" icon={<DeleteOutlined />} aria-label={`Remove ${name}`} onClick={onRemove} />
    </div>
  );
}

/** The row "+ Add variable" opens: a name and a value, saved together when Enter is pressed or focus leaves the row. */
function NewVariable({ onAdd, onCancel }: { onAdd: (name: string, value: string) => boolean; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const commit = () => {
    if (!name.trim()) return onCancel();
    if (onAdd(name.trim(), value)) onCancel();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') commit();
    if (e.key === 'Escape') onCancel();
  };
  return (
    <div
      className="ss-env-row own ss-env-new"
      onBlur={(e: FocusEvent<HTMLDivElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) commit();
      }}
    >
      <Input size="small" className="ss-mono" aria-label="Variable name" placeholder="NAME" autoFocus
        value={name} onChange={(e) => setName(e.target.value)} onKeyDown={onKeyDown} />
      <Input size="small" className="ss-mono ss-env-input" aria-label="Variable value" placeholder="value"
        value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={onKeyDown} />
      <Button size="small" variant="text" icon={<CloseOutlined />} aria-label="Cancel" onMouseDown={(e) => e.preventDefault()} onClick={onCancel} />
    </div>
  );
}

/**
 * The session's name, at the top of its settings: where a session is renamed since a click on its title opens
 * this (docs/mocks/session-settings-column ④). Return saves, Esc puts the name back; leaving the field saves a
 * changed name. Return saves even an unchanged name, which takes a project-managed title out of the project's
 * hands, as the header's editor did. `focusRequest` going up (⋯ Rename…) puts focus here with the text selected
 * and the caret at its start, so a long name shows its head.
 */
function NameField({ title, onRename, focusRequest }: { title: string; onRename: (title: string) => void; focusRequest: number }) {
  const [draft, setDraft] = useState(title);
  const input = useRef<HTMLInputElement>(null);
  const reverting = useRef(false);
  useEffect(() => setDraft(title), [title]);
  useEffect(() => {
    const el = input.current;
    if (!focusRequest || !el) return;
    el.focus();
    el.setSelectionRange(0, el.value.length, 'backward');
    el.scrollLeft = 0;
  }, [focusRequest]);
  const save = (force: boolean) => {
    const next = draft.trim();
    if (!next) return setDraft(title);
    if (force || next !== title) onRename(next);
  };
  return (
    <div className="ss-row ss-row-top">
      <div className="ss-row-text">
        <label className="ss-row-label" htmlFor="ss-name">Name</label>
        <Input
          ref={input}
          id="ss-name"
          className="ss-name"
          value={draft}
          maxLength={200}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return; // the IME (pinyin) keeps its Enter
            if (e.key === 'Enter') {
              e.preventDefault();
              save(true);
              reverting.current = true;
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setDraft(title);
              reverting.current = true;
              e.currentTarget.blur();
            }
          }}
          onBlur={() => {
            if (reverting.current) {
              reverting.current = false;
              return;
            }
            save(false);
          }}
        />
      </div>
    </div>
  );
}

export interface SessionSettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  sessionId: string;
  /** The session's tags as the page shows them, the owner's tag library + Add picks from, and the ⋯ Tags
   *  toggle that writes them (same cache updates). */
  sessionTags: SessionTagRef[];
  tagLibrary: SessionTagRef[];
  onToggleTag: (tagId: string) => void;
  tagsSaving: boolean;
  /** What the session page already calls these elsewhere: the engine's product name, its runner, its account. */
  engineName: string | null;
  runnerName: string | null;
  accountLabel: string | null;
  /** The session's title and the rename it writes (the Name field). */
  title: string;
  onRename: (title: string) => void;
  /** Goes up each time something asks for the Name field to take focus (⋯ Rename…). */
  focusNameRequest?: number;
  /** `column` beside the conversation on a wide screen (docs/mocks/session-settings-column), `drawer` on a phone,
   *  where it takes the whole screen. `overlay` lays the column over the conversation's right edge when the window
   *  has no room beside it. */
  variant?: 'drawer' | 'column';
  width?: number;
  overlay?: boolean;
  resize?: PanelWidth;
}

/**
 * The session page's Settings… drawer (docs/mocks/session-settings, board r3): Session, Environment,
 * Notifications and Info. Nothing the composer offers. Every change saves at once.
 */
export function SessionSettingsDrawer({
  open, onClose, sessionId, sessionTags, tagLibrary, onToggleTag, tagsSaving, engineName, runnerName, accountLabel,
  title, onRename, focusNameRequest = 0, variant = 'drawer', width, resize, overlay = false,
}: SessionSettingsDrawerProps) {
  const message = useToast();
  const qc = useQueryClient();
  const detailKey = sessionQuery(sessionId).queryKey;
  const session = useQuery({ ...sessionQuery(sessionId), enabled: open }).data as SessionDetail | undefined;

  const targets = useQuery({
    queryKey: ['session', sessionId, 'move-targets'],
    meta: { entities: ['project', 'session'] },
    queryFn: () => getSessionMoveTargets(sessionId),
    enabled: open,
    staleTime: 0,
  }).data;
  const machines = targets?.machines ?? [];
  const currentMachine = machines.find((machine) => machine.current);
  const machineName = currentMachine?.runnerName ?? runnerName ?? '—';
  const [destination, setDestination] = useState<{ sessionId: string; machineId: string } | null>(null);
  const chosen = destination?.sessionId === sessionId && !targets?.machineReason
    ? machines.find((m) => m.machineId === destination.machineId && m.available && !m.current)
    : null;
  const machineButton = useRef<HTMLButtonElement>(null);
  const moveButton = useRef<HTMLButtonElement>(null);
  const moveMut = useMutation({
    mutationFn: ({ id, machineId }: { id: string; machineId: string; name: string; from: string }) =>
      moveSessionMachine(id, machineId),
    onSuccess: async (_result, { id }) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: sessionQuery(id).queryKey, exact: true }),
        qc.invalidateQueries({ queryKey: ['session', id, 'move-targets'], exact: true }),
        qc.invalidateQueries({ queryKey: ['sessions'] }),
      ]);
    },
    onError: (error: Error, { id }) => {
      // The new machine is still checking out. The session itself says how that ends.
      if ((error as ApiError).code === 'MACHINE_SWITCH_RUNNING') message.info(error.message);
      else message.error(error.message);
      void qc.invalidateQueries({ queryKey: ['session', id, 'move-targets'], exact: true });
    },
  });
  const move = moveMut.variables?.id === sessionId ? moveMut.variables : undefined;
  const moving = !!move && moveMut.isPending;
  const moved = !!move && moveMut.isSuccess && currentMachine?.machineId === move.machineId;
  const prefs = useQuery({ ...meQuery(), enabled: open }).data?.preferences;
  const shareKey = shareLinkQueryKey('SESSION', sessionId);
  const shareQ = useQuery({ queryKey: shareKey, queryFn: () => getShareLink('SESSION', sessionId), enabled: open });
  const [adding, setAdding] = useState(false);
  // The variables changed in this sitting, so the restart note can name them.
  const [changedKeys, setChangedKeys] = useState<string[]>([]);
  const [restartQueued, setRestartQueued] = useState(false);

  const settings = session?.settings;
  const pending = settings?.envPendingRestart === true;
  useEffect(() => {
    if (!pending) setRestartQueued(false);
  }, [pending]);
  useEffect(() => {
    if (!open) {
      setDestination(null);
      setAdding(false);
      setChangedKeys([]);
    }
  }, [open]);

  const settingsMut = useMutation({
    mutationFn: (patch: SessionSettingsPatch) => patchSessionSettings(sessionId, patch),
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: detailKey, exact: true });
      const previous = qc.getQueryData<SessionDetail>(detailKey);
      qc.setQueryData<SessionDetail>(detailKey, (old) =>
        old?.settings
          ? { ...old, settings: { ...old.settings, ...patch, env: patch.env === undefined ? old.settings.env : (patch.env ?? {}) } as SessionSettings }
          : old,
      );
      return { previous };
    },
    onSuccess: (next) => qc.setQueryData<SessionDetail>(detailKey, (old) => (old ? { ...old, settings: next } : old)),
    onError: (e: Error, _patch, context) => {
      if (context?.previous) qc.setQueryData(detailKey, context.previous);
      message.error("Couldn't save the setting", e.message);
    },
  });

  const restartMut = useMutation({
    mutationFn: () => restartSession(sessionId),
    onSuccess: (r) => {
      setRestartQueued(true);
      setChangedKeys([]);
      message.success(r.afterTurn ? 'The engine restarts when this turn ends' : 'Restarting the engine');
      void qc.invalidateQueries({ queryKey: detailKey, exact: true });
    },
    onError: (e: Error) => {
      message.error("Couldn't restart the engine", e.message);
      void qc.invalidateQueries({ queryKey: detailKey, exact: true });
    },
  });

  const refreshShared = () => {
    void qc.invalidateQueries({ queryKey: ['share-links'], exact: true });
    void qc.invalidateQueries({ queryKey: ['session'] });
    void qc.invalidateQueries({ queryKey: ['sessions'] });
  };
  const shareOnMut = useMutation({
    mutationFn: () => putShareLink('SESSION', sessionId, {}),
    onSuccess: (link) => {
      qc.setQueryData(shareKey, (old: Awaited<ReturnType<typeof getShareLink>> | undefined) => ({ ...old, link }));
      refreshShared();
    },
    onError: (e: Error) => message.error("Couldn't turn on the link", e.message),
  });
  const shareOffMut = useMutation({
    mutationFn: () => turnOffShareLink('SESSION', sessionId),
    onSuccess: () => {
      qc.setQueryData(shareKey, (old: Awaited<ReturnType<typeof getShareLink>> | undefined) => ({ ...old, link: null }));
      refreshShared();
    },
    onError: (e: Error) => message.error("Couldn't turn off the link", e.message),
  });
  const link = shareQ.data?.link && shareQ.data.link.state !== 'ENDED' ? shareQ.data.link : null;
  const shareBusy = shareOnMut.isPending || shareOffMut.isPending;
  // The switch shows where it is going while the write is out.
  const live = shareOnMut.isPending ? true : shareOffMut.isPending ? false : !!link;

  const copy = (text: string, done: string) => {
    void copyText(text).then((ok) => (ok ? message.success(done) : message.error("Couldn't copy")));
  };

  const env = settings?.env ?? {};
  const workspaceEnv = settings?.workspaceEnv ?? {};
  const writeEnv = (next: Record<string, string>, touched: string[]) => {
    setChangedKeys((keys) => [...keys.filter((k) => !touched.includes(k)), ...touched]);
    settingsMut.mutate({ env: next });
  };
  const addVariable = (name: string, value: string): boolean => {
    if (!ENV_KEY.test(name) || name.toUpperCase().startsWith('ORBIT_')) {
      message.error('Use letters, digits and _ for the name, not starting with a digit or ORBIT_');
      return false;
    }
    writeEnv({ ...env, [name]: value }, [name]);
    return true;
  };
  const removeVariable = (name: string) => {
    const { [name]: _gone, ...rest } = env;
    writeEnv(rest, [name]);
  };
  const compactAt = env[AUTO_COMPACT_VARIABLE]?.trim() || 'default';
  const compactOptions = AUTO_COMPACT_SIZES.some((o) => o.value === compactAt)
    ? AUTO_COMPACT_SIZES
    : [...AUTO_COMPACT_SIZES, { value: compactAt, label: `${compactAt} tokens` }];
  const setCompactAt = (size: string) => {
    const { [AUTO_COMPACT_VARIABLE]: _old, ...rest } = env;
    writeEnv(size === 'default' ? rest : { ...rest, [AUTO_COMPACT_VARIABLE]: size }, [AUTO_COMPACT_VARIABLE]);
  };
  const ownRows = Object.entries(env).filter(([k]) => k !== AUTO_COMPACT_VARIABLE);
  // A session variable wins over the workspace's of the same name, so that one is not shown twice.
  const inheritedRows = Object.entries(workspaceEnv).filter(([k]) => !(k in env));

  const turnRunning = (session?.runStatus ?? session?.status) === 'RUNNING';
  const pendingWhat =
    changedKeys.length === 1
      ? `${changedKeys[0] === AUTO_COMPACT_VARIABLE ? 'Compact at' : changedKeys[0]} is waiting for the engine to restart.`
      : 'New variables are waiting for the engine to restart.';

  const notifyOptions = (inherited: string) => [
    { value: 'inherit' as const, label: `As in Settings (${inherited})` },
    { value: 'on' as const, label: 'Notify' },
    { value: 'off' as const, label: "Don't notify" },
  ];
  const setNotify = (field: 'notifyTurnFinished' | 'notifyNeedsYou', value: SessionNotifyOverride | null) => {
    if (value) settingsMut.mutate({ [field]: value });
  };

  const addable = tagLibrary.filter((t) => !sessionTags.some((s) => s.id === t.id));

  // The runner names a session's worktree folder by its UUID.
  const workDir = session?.branch
    ? { path: `~/.orbit/worktrees/${decodeId(session.id)}`, hint: "This session's worktree" }
    : { path: currentMachine?.workDir ?? session?.workspace?.workDir ?? '—', hint: "The workspace's folder" };
  const usage = session?.usage;
  // As the board reads it: "in" is every input token, cached ones included, and cache is the part of it that was.
  const cacheTokens = usage ? usage.cacheReadTokens + usage.cacheCreationTokens : 0;
  const inTokens = usage ? usage.inputTokens + cacheTokens : 0;
  const totalTokens = usage ? inTokens + usage.outputTokens : 0;

  const body = (
      <div className="ss-body">
        <Section title="Session">
          <NameField title={title} onRename={onRename} focusRequest={focusNameRequest} />
          <div className="ss-row ss-row-top">
            <div className="ss-row-text">
              <div className="ss-row-label">Labels</div>
              <div className="ss-tags">
                {sessionTags.map((t) => (
                  <span key={t.id} className="ss-tag">
                    <span className="session-section-dot" style={{ background: t.color }} />
                    {t.name}
                    <button type="button" className="ss-tag-remove" aria-label={`Remove ${t.name}`} disabled={tagsSaving}
                      onClick={() => onToggleTag(t.id)}>
                      <CloseOutlined className="ss-tag-x" />
                    </button>
                  </span>
                ))}
                <Menu
                  side="bottom"
                  align="start"
                  disabled={addable.length === 0 || tagsSaving}
                  items={addable.map((t) => ({
                    key: t.id,
                    label: (
                      <span className="scope-tag-label">
                        <span className="session-section-dot" style={{ background: t.color }} />
                        {t.name}
                      </span>
                    ),
                    textValue: t.name,
                    onSelect: () => onToggleTag(t.id),
                  }))}
                  trigger={<button type="button" className="ss-tag ss-tag-add" disabled={addable.length === 0 || tagsSaving}><PlusOutlined /> Add</button>}
                />
              </div>
            </div>
          </div>
          <Row
            label="Public link"
            hint={live ? <span className="ss-live"><GlobalOutlined /> Live · anyone with the link can read it</span> : 'Off · only you can open this session'}
          >
            <Switch
              aria-label="Public link"
              checked={live}
              loading={shareQ.isLoading}
              disabled={shareBusy}
              onCheckedChange={(on) => (on ? shareOnMut.mutate() : shareOffMut.mutate())}
            />
          </Row>
          {link && !shareOffMut.isPending && (
            <div className="ss-link">
              <span className="ss-mono ss-link-url">{publicLinkUrl(link.token).replace(/^https?:\/\//, '')}</span>
              <Button size="small" icon={<CopyOutlined />} onClick={() => copy(publicLinkUrl(link.token), 'Link copied')}>Copy</Button>
            </div>
          )}
        </Section>

        <Section title="Environment" note="Applies when the engine next starts">
          <Row label="Machine" hint={
            moving ? `Moving to ${move.name}…`
              : moved ? `Moved from ${move.from} just now`
              : machines.length === 1 ? 'The only machine in this workspace' : 'Where this session runs'
          }>
            {moving ? <Button size="small" disabled loading>Moving…</Button> : machines.length > 1 ? (
              <Menu
                align="end"
                popupClassName="ss-machine-menu"
                header={<>
                  {session?.workspace?.name && <div className="ss-section-title">Machines in {session.workspace.name}</div>}
                  {targets?.machineReason && <div className="ss-row-hint">{targets.machineReason}</div>}
                </>}
                items={machines.map((machine) => ({
                  key: machine.machineId,
                  textValue: machine.runnerName,
                  disabled: machine.current || !machine.available || !!targets?.machineReason,
                  checked: machine.current ? true : undefined,
                  label: (
                    <span className="ss-machine-option">
                      <MachineDot online={machine.runnerOnline} />
                      <span className="ss-machine-option-text">
                        <span>{machine.runnerName}</span>
                        <small>{machine.runnerOnline ? 'Online' : 'Offline'}{machine.current && (turnRunning ? ' · this session · running' : ' · this session')}</small>
                        {!machine.current && !targets?.machineReason && machine.reason && <small>{machine.reason}</small>}
                      </span>
                      {machine.current && <CheckOutlined aria-hidden />}
                    </span>
                  ),
                  onSelect: () => setDestination({ sessionId, machineId: machine.machineId }),
                }))}
                trigger={<Button ref={machineButton} className="ss-machine-value" size="small" aria-label={`Machine: ${machineName}`}>
                  <MachineDot online={currentMachine?.runnerOnline} />
                  {machineName} <DownOutlined aria-hidden />
                </Button>}
              />
            ) : <span className="ss-value ss-machine-value"><MachineDot online={currentMachine?.runnerOnline} />{machineName}</span>}
          </Row>
          <Dialog open={open && !!chosen} onClose={() => setDestination(null)}
            title={`Move to ${chosen?.runnerName}?`} width={480}
            closable={false} closeOnOutsideClick={false} initialFocus={moveButton} returnFocus={machineButton}
            description={<div className="ss-machine-confirm">
              <p>The conversation and the code on branch <span className="ss-mono">{targets?.branch ?? session?.branch}</span> go with it. {machineName} pushes the branch and {chosen?.runnerName} checks it out.</p>
              {session?.engine === 'claude' && currentMachine?.runnerId !== chosen?.runnerId &&
                <p>Earlier parts of the conversation are summarized for the agent.</p>}
              <p>The next reply starts without the engine's cache, so it uses more tokens.</p>
            </div>}
            footer={<>
              <Button onClick={() => setDestination(null)}>Cancel</Button>
              <Button ref={moveButton} variant="primary" onClick={() => {
                if (!chosen) return;
                setDestination(null);
                moveMut.mutate({ id: sessionId, machineId: chosen.machineId, name: chosen.runnerName, from: machineName });
              }}>Move</Button>
            </>}
          />
          <Row label="Working directory" hint={workDir.hint}>
            <Tooltip content={workDir.path} truncatedOnly mono align="end">
              <span className="ss-mono ss-value ss-path">{workDir.path}</span>
            </Tooltip>
          </Row>
          <Row label="Compact at" hint="Claude Code summarizes the conversation near this size">
            <Select
              className="ss-select"
              aria-label="Compact at"
              value={compactAt}
              disabled={!settings}
              onValueChange={(v) => v && v !== compactAt && setCompactAt(v)}
              options={compactOptions}
            />
          </Row>
          <div className="ss-env">
            <div className="ss-env-head">Variables</div>
            {inheritedRows.map(([k, v]) => (
              <div key={k} className="ss-env-row inherited">
                <span className="ss-mono">{k}</span>
                <Tooltip content={v} truncatedOnly mono>
                  <span className="ss-mono ss-env-val">{v}</span>
                </Tooltip>
                <span className="ss-env-from">Workspace</span>
              </div>
            ))}
            {ownRows.map(([k, v]) => (
              <OwnVariable key={k} name={k} value={v}
                onSave={(next) => writeEnv({ ...env, [k]: next }, [k])}
                onRemove={() => removeVariable(k)} />
            ))}
            {adding && <NewVariable onAdd={addVariable} onCancel={() => setAdding(false)} />}
            {!adding && (
              <Button size="small" variant="text" icon={<PlusOutlined />} className="ss-env-add" disabled={!settings}
                onClick={() => setAdding(true)}>Add variable</Button>
            )}
          </div>
          {pending && (
            <div className="ss-restart" role="status">
              <div className="ss-restart-text">
                <b>{pendingWhat}</b>
                <span>
                  {turnRunning
                    ? 'A turn is running. Orbit restarts the engine with the new variables when it ends. The conversation is kept.'
                    : 'Restart starts the engine again with the new variables. The conversation is kept.'}
                </span>
              </div>
              <Button size="small" variant="primary" icon={<ReloadOutlined />}
                loading={restartMut.isPending} disabled={restartQueued}
                onClick={() => restartMut.mutate()}>
                {turnRunning ? 'Restart after this turn' : 'Restart'}
              </Button>
            </div>
          )}
        </Section>

        <Section title="Notifications" note="iOS and Android">
          <Row label="When the session finishes">
            <Select className="ss-select" aria-label="When the session finishes" disabled={!settings}
              value={settings?.notifyTurnFinished ?? 'inherit'}
              onValueChange={(v) => setNotify('notifyTurnFinished', v)}
              options={notifyOptions(prefs?.notifySessionFinished === false ? "Don't notify" : 'Notify')} />
          </Row>
          <Row label="When it needs you" hint="Approvals and questions">
            {/* No account switch exists for this one: following Settings means it notifies. */}
            <Select className="ss-select" aria-label="When it needs you" disabled={!settings}
              value={settings?.notifyNeedsYou ?? 'inherit'}
              onValueChange={(v) => setNotify('notifyNeedsYou', v)}
              options={notifyOptions('Notify')} />
          </Row>
          <Row label="Mute this session" hint="No notifications at all, until you turn this off">
            <Switch aria-label="Mute this session" checked={settings?.muted ?? false} disabled={!settings}
              onCheckedChange={(muted) => settingsMut.mutate({ muted })} />
          </Row>
        </Section>

        <Section title="Info">
          <dl className="ss-info">
            <dt>Engine</dt>
            <dd>{[engineName ?? session?.engine ?? '—', session?.engineVersion].filter(Boolean).join(' ')}</dd>
            <dt>Account</dt><dd>{accountLabel ?? '—'}</dd>
            <dt>Branch</dt><dd className="ss-mono">{session?.branch ?? '—'}</dd>
            <dt>Created</dt><dd>{session?.createdAt ? createdLabel(session.createdAt) : '—'}</dd>
            <dt>Tokens</dt>
            <dd>
              {usage ? compactCount(totalTokens) : '—'}
              {usage && (
                <span className="ss-sub">
                  in {compactCount(inTokens)} · out {compactCount(usage.outputTokens)} · cache {compactCount(cacheTokens)}
                </span>
              )}
            </dd>
            <dt>Cost</dt>
            <dd>
              {usage ? `$${usage.costUsd.toFixed(2)}` : '—'}
              {usage && <span className="ss-sub">{usage.numTurns === 1 ? '1 turn' : `${usage.numTurns} turns`}</span>}
            </dd>
            <dt>Session ID</dt>
            <dd className="ss-mono ss-copy">
              <Tooltip content={session?.id ?? sessionId} mono align="end">
                <button type="button" className="ss-copy-btn" aria-label="Copy session ID"
                  onClick={() => copy(session?.id ?? sessionId, 'Session ID copied')}>
                  {tail(session?.id ?? sessionId)} <CopyOutlined />
                </button>
              </Tooltip>
            </dd>
            <dt>Engine session</dt>
            <dd className="ss-mono ss-copy">
              {session?.runtimeSessionId ? (
                <Tooltip content={session.runtimeSessionId} mono align="end">
                  <button type="button" className="ss-copy-btn" aria-label="Copy engine session ID"
                    onClick={() => copy(session.runtimeSessionId!, 'Engine session ID copied')}>
                    {tail(session.runtimeSessionId)} <CopyOutlined />
                  </button>
                </Tooltip>
              ) : '—'}
            </dd>
          </dl>
        </Section>
      </div>
  );

  if (variant === 'column') {
    if (!open) return null;
    return (
      <SidePanel mode={overlay ? 'over' : 'docked'} resize={resize} onClose={onClose} className={`session-col ss-column${overlay ? ' ss-column-over' : ''}`}
        width={width} label="Session settings">
        <div className="ss-column-head">
          <span className="ss-column-title">Session settings</span>
          <Button size="small" variant="text" icon={<CloseOutlined />} aria-label="Close session settings" onClick={onClose} />
        </div>
        <div className="ss-column-body autohide-scrollbar">{body}</div>
      </SidePanel>
    );
  }
  return (
    <Drawer open={open} onClose={onClose} title="Session settings" width={440} className="ss-drawer">
      {body}
    </Drawer>
  );
}
