import { SidePanel, type PanelWidth } from './ui/SidePanel';
import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react';
import { CheckOutlined, CloseOutlined, CopyOutlined, DownOutlined, DeleteOutlined, GlobalOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatUiDate, type SessionNotifyOverride, type SessionSettings, type SessionSettingsPatch, type UiLanguage } from '@orbit/shared';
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
import { useLocale, renderSegments } from '../lib/locale';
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

const createdLabel = (iso: string, locale: UiLanguage): string =>
  formatUiDate(new Date(iso), locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

/** The last 12 characters, as the board shows an id. */
const tail = (id: string): string => (id.length > 12 ? `…${id.slice(-12)}` : id);

/** One session variable: its value saves when the field is left or Enter is pressed. */
function OwnVariable({ name, value, onSave, onRemove }: {
  name: string; value: string; onSave: (value: string) => void; onRemove: () => void;
}) {
  const { t } = useLocale();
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
        aria-label={t('sessions.consoleSettingsValueOf', { name })}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') setDraft(value);
        }}
      />
      <Button size="small" variant="text" icon={<DeleteOutlined />} aria-label={t('sessions.composerRemoveNamed', { name })} onClick={onRemove} />
    </div>
  );
}

/** The row "+ Add variable" opens: a name and a value, saved together when Enter is pressed or focus leaves the row. */
function NewVariable({ onAdd, onCancel }: { onAdd: (name: string, value: string) => boolean; onCancel: () => void }) {
  const { t } = useLocale();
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
      <Input size="small" className="ss-mono" aria-label={t('sessions.consoleSettingsVariableName')} placeholder="NAME" autoFocus
        value={name} onChange={(e) => setName(e.target.value)} onKeyDown={onKeyDown} />
      <Input size="small" className="ss-mono ss-env-input" aria-label={t('sessions.consoleSettingsVariableValue')} placeholder={t('sessions.consoleSettingsValuePlaceholder')}
        value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={onKeyDown} />
      <Button size="small" variant="text" icon={<CloseOutlined />} aria-label={t('common.cancel')} onMouseDown={(e) => e.preventDefault()} onClick={onCancel} />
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
  const { t } = useLocale();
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
        <label className="ss-row-label" htmlFor="ss-name">{t('settings.name')}</label>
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
  const { t, resolved, segments } = useLocale();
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
      message.error(t('sessions.approvalSettingsSaveFailed'), e.message);
    },
  });

  const restartMut = useMutation({
    mutationFn: () => restartSession(sessionId),
    onSuccess: (r) => {
      setRestartQueued(true);
      setChangedKeys([]);
      message.success(t(r.afterTurn ? 'sessions.consoleSettingsRestartQueued' : 'sessions.consoleSettingsRestarting'));
      void qc.invalidateQueries({ queryKey: detailKey, exact: true });
    },
    onError: (e: Error) => {
      message.error(t('sessions.consoleSettingsRestartFailed'), e.message);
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
    onError: (e: Error) => message.error(t('settings.shareTurnOnFailed'), e.message),
  });
  const shareOffMut = useMutation({
    mutationFn: () => turnOffShareLink('SESSION', sessionId),
    onSuccess: () => {
      qc.setQueryData(shareKey, (old: Awaited<ReturnType<typeof getShareLink>> | undefined) => ({ ...old, link: null }));
      refreshShared();
    },
    onError: (e: Error) => message.error(t('sessions.consoleSettingsLinkOffFailed'), e.message),
  });
  const link = shareQ.data?.link && shareQ.data.link.state !== 'ENDED' ? shareQ.data.link : null;
  const shareBusy = shareOnMut.isPending || shareOffMut.isPending;
  // The switch shows where it is going while the write is out.
  const live = shareOnMut.isPending ? true : shareOffMut.isPending ? false : !!link;

  const copy = (text: string, done: string) => {
    void copyText(text).then((ok) => (ok ? message.success(done) : message.error(t('sessions.consoleSettingsCopyFailed'))));
  };

  const env = settings?.env ?? {};
  const workspaceEnv = settings?.workspaceEnv ?? {};
  const writeEnv = (next: Record<string, string>, touched: string[]) => {
    setChangedKeys((keys) => [...keys.filter((k) => !touched.includes(k)), ...touched]);
    settingsMut.mutate({ env: next });
  };
  const addVariable = (name: string, value: string): boolean => {
    if (!ENV_KEY.test(name) || name.toUpperCase().startsWith('ORBIT_')) {
      message.error(t('sessions.consoleSettingsBadName'));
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
  const compactOptions = AUTO_COMPACT_SIZES.map(({ value }) => ({
    value,
    label: value === 'default'
      ? t('sessions.pickerEffortDefault')
      : t('sessions.consoleSettingsTokenCount', { count: value.replace(/000$/, 'K') }),
  }));
  // A size typed under Variables is shown as it is.
  if (!compactOptions.some((o) => o.value === compactAt)) {
    compactOptions.push({ value: compactAt, label: t('sessions.consoleSettingsTokenCount', { count: compactAt }) });
  }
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
      ? t('sessions.consoleSettingsWaiting', {
          name: changedKeys[0] === AUTO_COMPACT_VARIABLE ? t('sessions.consoleSettingsCompactAt') : changedKeys[0],
        })
      : t('sessions.consoleSettingsWaitingNew');

  const notifyOptions = (inherited: string) => [
    { value: 'inherit' as const, label: t('sessions.consoleSettingsInherit', { value: inherited }) },
    { value: 'on' as const, label: t('sessions.consoleSettingsNotify') },
    { value: 'off' as const, label: t('sessions.consoleSettingsDontNotify') },
  ];
  const setNotify = (field: 'notifyTurnFinished' | 'notifyNeedsYou', value: SessionNotifyOverride | null) => {
    if (value) settingsMut.mutate({ [field]: value });
  };

  const addable = tagLibrary.filter((tag) => !sessionTags.some((s) => s.id === tag.id));

  // The runner names a session's worktree folder by its UUID.
  const folderMachine = currentMachine?.runnerName ?? runnerName;
  const workDir = session?.branch
    ? {
        path: `~/.orbit/worktrees/${decodeId(session.id)}`,
        hint: folderMachine ? t('sessions.consoleSettingsWorktreeOn', { runner: folderMachine }) : t('sessions.consoleSettingsWorktree'),
      }
    : {
        path: currentMachine?.workDir ?? session?.workspace?.workDir ?? '—',
        hint: folderMachine ? t('sessions.consoleSettingsFolderOn', { runner: folderMachine }) : t('sessions.consoleSettingsFolder'),
      };
  const usage = session?.usage;
  // As the board reads it: "in" is every input token, cached ones included, and cache is the part of it that was.
  const cacheTokens = usage ? usage.cacheReadTokens + usage.cacheCreationTokens : 0;
  const inTokens = usage ? usage.inputTokens + cacheTokens : 0;
  const totalTokens = usage ? inTokens + usage.outputTokens : 0;

  const body = (
      <div className="ss-body">
        <Section title={t('sessions.listSession')}>
          <NameField title={title} onRename={onRename} focusRequest={focusNameRequest} />
          <div className="ss-row ss-row-top">
            <div className="ss-row-text">
              <div className="ss-row-label">{t('sessions.consoleSettingsLabels')}</div>
              <div className="ss-tags">
                {sessionTags.map((tag) => (
                  <span key={tag.id} className="ss-tag">
                    <span className="session-section-dot" style={{ background: tag.color }} />
                    {tag.name}
                    <button type="button" className="ss-tag-remove" aria-label={t('sessions.composerRemoveNamed', { name: tag.name })} disabled={tagsSaving}
                      onClick={() => onToggleTag(tag.id)}>
                      <CloseOutlined className="ss-tag-x" />
                    </button>
                  </span>
                ))}
                <Menu
                  side="bottom"
                  align="start"
                  disabled={addable.length === 0 || tagsSaving}
                  items={addable.map((tag) => ({
                    key: tag.id,
                    label: (
                      <span className="scope-tag-label">
                        <span className="session-section-dot" style={{ background: tag.color }} />
                        {tag.name}
                      </span>
                    ),
                    textValue: tag.name,
                    onSelect: () => onToggleTag(tag.id),
                  }))}
                  trigger={<button type="button" className="ss-tag ss-tag-add" disabled={addable.length === 0 || tagsSaving}><PlusOutlined /> {t('sessions.composerAdd')}</button>}
                />
              </div>
            </div>
          </div>
          <Row
            label={t('settings.sharePublicLinkInput')}
            hint={live ? <span className="ss-live"><GlobalOutlined /> {t('sessions.consoleSettingsLinkLive')}</span> : t('sessions.consoleSettingsLinkOff')}
          >
            <Switch
              aria-label={t('settings.sharePublicLinkInput')}
              checked={live}
              loading={shareQ.isLoading}
              disabled={shareBusy}
              onCheckedChange={(on) => (on ? shareOnMut.mutate() : shareOffMut.mutate())}
            />
          </Row>
          {link && !shareOffMut.isPending && (
            <div className="ss-link">
              <span className="ss-mono ss-link-url">{publicLinkUrl(link.token).replace(/^https?:\/\//, '')}</span>
              <Button size="small" icon={<CopyOutlined />} onClick={() => copy(publicLinkUrl(link.token), t('settings.sharedLinksLinkCopied'))}>{t('settings.runnerCopy')}</Button>
            </div>
          )}
        </Section>

        <Section title={t('sessions.consoleSettingsEnvironment')} note={t('sessions.consoleSettingsEnvironmentNote')}>
          <Row label={t('sessions.consoleSettingsMachine')} hint={
            moving ? t('sessions.consoleSettingsMachineMovingTo', { name: move.name })
              : moved ? t('sessions.consoleSettingsMachineMovedFrom', { name: move.from })
              : machines.length === 1 ? t('sessions.consoleSettingsMachineOnly') : t('sessions.consoleSettingsMachineWhere')
          }>
            {moving ? <Button size="small" disabled loading>{t('sessions.consoleSettingsMachineMoving')}</Button> : machines.length > 1 ? (
              <Menu
                align="end"
                popupClassName="ss-machine-menu"
                header={<>
                  {session?.workspace?.name && <div className="ss-section-title">{t('sessions.consoleSettingsMachinesIn', { workspace: session.workspace.name })}</div>}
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
                        <small>{machine.runnerOnline ? t('settings.runnerOnline') : t('settings.runnerOffline')}{machine.current && ` · ${turnRunning ? t('sessions.consoleSettingsMachineThisSessionRunning') : t('sessions.consoleSettingsMachineThisSession')}`}</small>
                        {!machine.current && !targets?.machineReason && machine.reason && <small>{machine.reason}</small>}
                      </span>
                      {machine.current && <CheckOutlined aria-hidden />}
                    </span>
                  ),
                  onSelect: () => setDestination({ sessionId, machineId: machine.machineId }),
                }))}
                trigger={<Button ref={machineButton} className="ss-machine-value" size="small" aria-label={t('sessions.consoleSettingsMachineAria', { name: machineName })}>
                  <MachineDot online={currentMachine?.runnerOnline} />
                  {machineName} <DownOutlined aria-hidden />
                </Button>}
              />
            ) : <span className="ss-value ss-machine-value"><MachineDot online={currentMachine?.runnerOnline} />{machineName}</span>}
          </Row>
          <Dialog open={open && !!chosen} onClose={() => setDestination(null)}
            title={t('sessions.consoleSettingsMoveTitle', { name: chosen?.runnerName ?? '' })} width={480}
            closable={false} closeOnOutsideClick={false} initialFocus={moveButton} returnFocus={machineButton}
            description={<div className="ss-machine-confirm">
              <p>{renderSegments(
                segments('sessions.consoleSettingsMoveDesc', {
                  branch: targets?.branch ?? session?.branch ?? '',
                  machine: machineName,
                  name: chosen?.runnerName ?? '',
                }),
                { 0: (children) => <span className="ss-mono">{children}</span> },
              )}</p>
              {session?.engine === 'claude' && currentMachine?.runnerId !== chosen?.runnerId &&
                <p>{t('sessions.consoleSettingsMoveSummarized')}</p>}
              <p>{t('sessions.consoleSettingsMoveCache')}</p>
            </div>}
            footer={<>
              <Button onClick={() => setDestination(null)}>{t('common.cancel')}</Button>
              <Button ref={moveButton} variant="primary" onClick={() => {
                if (!chosen) return;
                setDestination(null);
                moveMut.mutate({ id: sessionId, machineId: chosen.machineId, name: chosen.runnerName, from: machineName });
              }}>{t('sessions.consoleSettingsMove')}</Button>
            </>}
          />
          <Row label={t('sessions.listFormWorkDir')} hint={workDir.hint}>
            <Tooltip content={workDir.path} truncatedOnly mono align="end">
              <span className="ss-mono ss-value ss-path">{workDir.path}</span>
            </Tooltip>
          </Row>
          <Row label={t('sessions.consoleSettingsCompactAt')} hint={t('sessions.consoleSettingsCompactAtHint')}>
            <Select
              className="ss-select"
              aria-label={t('sessions.consoleSettingsCompactAt')}
              value={compactAt}
              disabled={!settings}
              onValueChange={(v) => v && v !== compactAt && setCompactAt(v)}
              options={compactOptions}
            />
          </Row>
          <div className="ss-env">
            <div className="ss-env-head">{t('sessions.consoleSettingsVariables')}</div>
            {inheritedRows.map(([k, v]) => (
              <div key={k} className="ss-env-row inherited">
                <span className="ss-mono">{k}</span>
                <Tooltip content={v} truncatedOnly mono>
                  <span className="ss-mono ss-env-val">{v}</span>
                </Tooltip>
                <span className="ss-env-from">{t('common.workspace')}</span>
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
                onClick={() => setAdding(true)}>{t('sessions.consoleSettingsAddVariable')}</Button>
            )}
          </div>
          {pending && (
            <div className="ss-restart" role="status">
              <div className="ss-restart-text">
                <b>{pendingWhat}</b>
                <span>
                  {t(turnRunning ? 'sessions.consoleSettingsRestartRunning' : 'sessions.consoleSettingsRestartNow')}
                </span>
              </div>
              <Button size="small" variant="primary" icon={<ReloadOutlined />}
                loading={restartMut.isPending} disabled={restartQueued}
                onClick={() => restartMut.mutate()}>
                {t(turnRunning ? 'sessions.consoleSettingsRestartAfter' : 'common.menuBarRestart')}
              </Button>
            </div>
          )}
        </Section>

        <Section title={t('settings.pageNotifications')} note={t('sessions.consoleSettingsNotificationsNote')}>
          <Row label={t('sessions.consoleSettingsWhenFinishes')}>
            <Select className="ss-select" aria-label={t('sessions.consoleSettingsWhenFinishes')} disabled={!settings}
              value={settings?.notifyTurnFinished ?? 'inherit'}
              onValueChange={(v) => setNotify('notifyTurnFinished', v)}
              options={notifyOptions(t(prefs?.notifySessionFinished === false ? 'sessions.consoleSettingsDontNotify' : 'sessions.consoleSettingsNotify'))} />
          </Row>
          <Row label={t('sessions.consoleSettingsWhenNeedsYou')} hint={t('sessions.consoleSettingsNeedsYouHint')}>
            {/* No account switch exists for this one: following Settings means it notifies. */}
            <Select className="ss-select" aria-label={t('sessions.consoleSettingsWhenNeedsYou')} disabled={!settings}
              value={settings?.notifyNeedsYou ?? 'inherit'}
              onValueChange={(v) => setNotify('notifyNeedsYou', v)}
              options={notifyOptions(t('sessions.consoleSettingsNotify'))} />
          </Row>
          <Row label={t('sessions.consoleSettingsMute')} hint={t('sessions.consoleSettingsMuteHint')}>
            <Switch aria-label={t('sessions.consoleSettingsMute')} checked={settings?.muted ?? false} disabled={!settings}
              onCheckedChange={(muted) => settingsMut.mutate({ muted })} />
          </Row>
        </Section>

        <Section title={t('sessions.consoleSettingsInfo')}>
          <dl className="ss-info">
            <dt>{t('sessions.listEngine')}</dt>
            <dd>{[engineName ?? session?.engine ?? '—', session?.engineVersion].filter(Boolean).join(' ')}</dd>
            <dt>{t('common.account')}</dt><dd>{accountLabel ?? '—'}</dd>
            <dt>{t('settings.machineSetupBranch')}</dt><dd className="ss-mono">{session?.branch ?? '—'}</dd>
            <dt>{t('settings.accessTokensColCreated')}</dt><dd>{session?.createdAt ? createdLabel(session.createdAt, resolved) : '—'}</dd>
            <dt>{t('sessions.consoleSettingsTokens')}</dt>
            <dd>
              {usage ? compactCount(totalTokens) : '—'}
              {usage && (
                <span className="ss-sub">
                  {t('sessions.consoleSettingsTokensDetail', {
                    input: compactCount(inTokens), output: compactCount(usage.outputTokens), cache: compactCount(cacheTokens),
                  })}
                </span>
              )}
            </dd>
            <dt>{t('settings.modelRoutingColCost')}</dt>
            <dd>
              {usage ? `$${usage.costUsd.toFixed(2)}` : '—'}
              {usage && <span className="ss-sub">{t('sessions.consoleSettingsTurns', { count: usage.numTurns })}</span>}
            </dd>
            <dt>{t('sessions.consoleSettingsSessionId')}</dt>
            <dd className="ss-mono ss-copy">
              <Tooltip content={session?.id ?? sessionId} mono align="end">
                <button type="button" className="ss-copy-btn" aria-label={t('sessions.consoleSettingsCopySessionId')}
                  onClick={() => copy(session?.id ?? sessionId, t('sessions.consoleSettingsSessionIdCopied'))}>
                  {tail(session?.id ?? sessionId)} <CopyOutlined />
                </button>
              </Tooltip>
            </dd>
            <dt>{t('sessions.consoleSettingsEngineSession')}</dt>
            <dd className="ss-mono ss-copy">
              {session?.runtimeSessionId ? (
                <Tooltip content={session.runtimeSessionId} mono align="end">
                  <button type="button" className="ss-copy-btn" aria-label={t('sessions.consoleSettingsCopyEngineSessionId')}
                    onClick={() => copy(session.runtimeSessionId!, t('sessions.consoleSettingsEngineSessionIdCopied'))}>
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
        width={width} label={t('sessions.consoleSessionSettings')}>
        <div className="ss-column-head">
          <span className="ss-column-title">{t('sessions.consoleSessionSettings')}</span>
          <Button size="small" variant="text" icon={<CloseOutlined />} aria-label={t('sessions.consoleSettingsClose')} onClick={onClose} />
        </div>
        <div className="ss-column-body autohide-scrollbar">{body}</div>
      </SidePanel>
    );
  }
  return (
    <Drawer open={open} onClose={onClose} title={t('sessions.consoleSessionSettings')} width={440} className="ss-drawer">
      {body}
    </Drawer>
  );
}
