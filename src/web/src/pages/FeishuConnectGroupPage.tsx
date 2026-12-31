import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  FEISHU_CHAT_DEFAULT_MAX_CONCURRENT,
  FEISHU_CHAT_DEFAULT_SESSIONS_PER_DAY,
  FEISHU_CHAT_MAX_CONCURRENT_LIMIT,
  FEISHU_CHAT_SESSIONS_PER_DAY_LIMIT,
  PermissionMode,
  type FeishuChatConfirm,
  type FeishuChatRoute,
  type FeishuChatRoutes,
} from '@orbit/shared';
import { api } from '../api';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Checkbox } from '../components/ui/Checkbox';
import { NumberInput } from '../components/ui/NumberInput';
import { Radio, RadioGroup } from '../components/ui/Radio';
import { Select } from '../components/ui/Select';
import { Spinner } from '../components/ui/Spinner';
import '../components/ui/Card.css';
import { SettingsHeader } from '../components/settings';
import { englishTranslator, renderSegments, useLocale, type Translator } from '../lib/locale';
import { workspacesQuery } from '../lib/queries';
import { useToast } from '../lib/toast';
import { machineName } from '../lib/machineSetup';
import { useManagedRunnerId } from '../lib/managedRunner';

type TranslateFn = Translator['t'];
const pickT = (t?: TranslateFn): TranslateFn => (typeof t === 'function' ? t : englishTranslator.t);

/** `GET /integrations/feishu/chats`, with the ticket the page was opened with (docs/feishu-bot-design.md §8.1). */
export const feishuChatsQuery = (ticket?: string) =>
  queryOptions({
    queryKey: ['integrations', 'feishu', 'chats', ticket ?? null] as const,
    queryFn: () => api<FeishuChatRoutes>(`/integrations/feishu/chats${ticket ? `?ticket=${encodeURIComponent(ticket)}` : ''}`),
  });

const FEISHU_GROUP_MODE_KEYS = [
  { value: PermissionMode.DEFAULT, labelKey: 'settings.feishuGroupModeDefault', hintKey: 'settings.feishuGroupModeDefaultHint' },
  { value: PermissionMode.PLAN, labelKey: 'settings.feishuGroupModePlan', hintKey: 'settings.feishuGroupModePlanHint' },
  { value: PermissionMode.ACCEPT_EDITS, labelKey: 'settings.feishuGroupModeAcceptEdits', hintKey: 'settings.feishuGroupModeAcceptEditsHint' },
  { value: PermissionMode.AUTO, labelKey: 'settings.feishuGroupModeAuto', hintKey: 'settings.feishuGroupModeAutoHint' },
  { value: PermissionMode.DONT_ASK, labelKey: 'settings.feishuGroupModeDontAsk', hintKey: 'settings.feishuGroupModeDontAskHint' },
  { value: PermissionMode.BYPASS, labelKey: 'settings.feishuGroupModeBypass', hintKey: 'settings.feishuGroupModeBypassHint' },
] as const;

export const getFeishuGroupModes = (t?: TranslateFn) => {
  const tr = pickT(t);
  return FEISHU_GROUP_MODE_KEYS.map((m) => ({ value: m.value, label: tr(m.labelKey), hint: tr(m.hintKey) }));
};

/** Each permission mode, as the composer names it, and what it lets a group's sessions do without asking you. */
export const FEISHU_GROUP_MODES: ReadonlyArray<{ value: PermissionMode; label: string; hint: string }> = getFeishuGroupModes();

export const modeLabel = (mode: string, t?: TranslateFn) => {
  const tr = pickT(t);
  const found = FEISHU_GROUP_MODE_KEYS.find((m) => m.value === mode);
  return found ? tr(found.labelKey) : mode;
};

/** §8.1: what connecting the group lets people do, in the words the design asks for. */
export const groupConsequence = (runner: string, mode: string, t?: TranslateFn) =>
  pickT(t)('settings.feishuGroupConsequence', { runner, mode: modeLabel(mode, t) });

export interface WorkspaceRow {
  id: string;
  name: string;
  enabled?: boolean;
  deletedAt?: string | null;
  runnerId?: string | null;
  runner?: { id?: string; name?: string | null; displayName?: string | null } | null;
}
/** Its machine as the app names it (Orbit Cloud for the managed runner, machineName). */
export const runnerName = (w: WorkspaceRow | undefined, managedRunnerId: string | null, t?: TranslateFn) =>
  (w?.runner
    ? machineName({ ...w.runner, id: w.runner.id ?? w.runnerId ?? undefined, name: w.runner.name ?? undefined }, managedRunnerId)
    : '') || pickT(t)('settings.feishuItsRunner');

/**
 * Orbit's confirm page for connecting a Feishu group (docs/feishu-bot-design.md §8.1, §8.3), opened from the bot's
 * `Connect this group to Orbit` card with its one-time ticket. The owner chooses the workspace the group's sessions open
 * in, the permission mode they run with — and the page says what that means — who in the group may start them, and the
 * two limits. A group that follows one session (§8.5) keeps it, and only who may instruct it is chosen. Confirming is an owner-channel action: only a login reaches it.
 */
export function FeishuConnectGroupPage() {
  const { t } = useLocale();
  const [params] = useSearchParams();
  const ticket = params.get('ticket') ?? '';
  const chats = useQuery({ ...feishuChatsQuery(ticket), enabled: ticket !== '' });
  const workspaces = useQuery(workspacesQuery());

  if (!ticket || chats.isError || (chats.isSuccess && !chats.data.pending)) {
    return (
      <div className="settings-page feishu-page">
        <SettingsHeader title={t('settings.feishuConnectGroupTitle')} />
        <Alert
          type="warning"
          title={t('settings.feishuConnectLinkExpiredTitle')}
          description={chats.isError ? chats.error.message : t('settings.feishuConnectLinkExpiredDesc')}
        />
        <p>
          <Link to="/settings/integrations/feishu">{t('settings.feishuBackToFeishuSettings')}</Link>
        </p>
      </div>
    );
  }
  if (chats.isPending || workspaces.isPending) {
    return (
      <div className="settings-page feishu-page">
        <Spinner />
      </div>
    );
  }
  const live = ((workspaces.data ?? []) as WorkspaceRow[]).filter((w) => !w.deletedAt && w.enabled !== false);
  return <ConnectForm ticket={ticket} pending={chats.data.pending!} workspaces={live} />;
}

function ConnectForm({
  ticket, pending, workspaces,
}: { ticket: string; pending: NonNullable<FeishuChatRoutes['pending']>; workspaces: WorkspaceRow[] }) {
  const { t, segments } = useLocale();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const message = useToast();
  const managedRunnerId = useManagedRunnerId();
  const [workspaceId, setWorkspaceId] = useState<string | null>(workspaces.length === 1 ? workspaces[0].id : null);
  // Auto by default (the owner, 2026-11-18). A model that cannot run Auto still opens the session:
  // dispatch narrows it to Default (normalizeBuiltinPermissionMode), as for any Auto session.
  const [mode, setMode] = useState<PermissionMode>(PermissionMode.AUTO);
  const { follows } = pending;
  // A session already under way is instructed by its owner alone unless they say otherwise.
  const [who, setWho] = useState<'everyone' | 'listed'>(follows ? 'listed' : 'everyone');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [maxConcurrent, setMaxConcurrent] = useState<number | null>(FEISHU_CHAT_DEFAULT_MAX_CONCURRENT);
  const [perDay, setPerDay] = useState<number | null>(FEISHU_CHAT_DEFAULT_SESSIONS_PER_DAY);
  const ids = { workspace: useId(), mode: useId(), who: useId(), concurrent: useId(), perDay: useId() };
  const members = pending.members;
  const modes = getFeishuGroupModes(t);
  const choose = (openId: string, on: boolean) =>
    setChosen((was) => {
      const next = new Set(was);
      if (on) next.add(openId);
      else next.delete(openId);
      return next;
    });

  const workspace = workspaces.find((w) => w.id === (follows ? follows.workspaceId : workspaceId));
  const runsIn = follows ? follows.permissionMode : mode;
  // In the group's order, and only people still offered.
  const openIds = (members ?? []).map((m) => m.openId).filter((id) => chosen.has(id));
  const confirm = useMutation({
    mutationFn: (body: FeishuChatConfirm) => api<FeishuChatRoute>('/integrations/feishu/chats/confirm', { method: 'POST', body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['integrations', 'feishu', 'chats'] });
      message.success(
        t(follows ? 'settings.feishuFollowGroupSavedToast' : 'settings.feishuGroupConnectedToast'),
        follows
          ? t('settings.dingtalkGroupFollowsDetail', {
            group: pending.chatName ?? t('settings.feishuTheGroup'),
            session: follows.session.title ?? t('settings.dingtalkSessionGone'),
          })
          : t('settings.feishuGroupConnectedDetail', {
            group: pending.chatName ?? t('settings.feishuTheGroup'),
            workspace: workspace?.name ?? t('settings.feishuTheWorkspace'),
          }),
      );
      navigate('/settings/integrations/feishu');
    },
  });
  // An empty list is everyone, so nobody but the owner is a list of the owner.
  const ready = follows !== null
    || (workspaceId !== null && maxConcurrent !== null && perDay !== null && (who === 'everyone' || openIds.length > 0));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || confirm.isPending) return;
    if (follows) {
      confirm.mutate({ ticket, allowedOpenIds: who === 'everyone' ? [] : [pending.askedBy, ...openIds] });
      return;
    }
    confirm.mutate({
      ticket,
      workspaceId: workspaceId!,
      permissionMode: mode,
      allowedOpenIds: who === 'everyone' ? [] : openIds,
      maxConcurrentSessions: maxConcurrent!,
      sessionsPerDay: perDay!,
    });
  };

  return (
    <div className="settings-page feishu-page">
      <SettingsHeader
        title={t(follows ? 'settings.feishuFollowGroupTitle' : 'settings.feishuConnectGroupTitle')}
        description={
          <>
            {renderSegments(
              segments(follows ? 'settings.feishuFollowGroupDesc' : 'settings.feishuConnectGroupDesc', { group: pending.chatName ?? t('settings.feishuThisGroup') }),
              [(children) => <strong>{children}</strong>],
            )}
            {pending.connected && !follows && t('settings.feishuConnectGroupAlreadyConnected')}
          </>
        }
      />
      <form className="orbit-card feishu-card" onSubmit={submit} aria-label={t(follows ? 'settings.feishuFollowGroupTitle' : 'settings.feishuConnectThisGroupAria')}>
        <div className="orbit-card-body feishu-fields">
          {follows ? <div className="admin-signin-field">
            <div className="admin-signin-label">{t('settings.dingtalkFollowSession')}</div>
            <div className="admin-signin-hint">{follows.session.title ?? t('settings.dingtalkSessionGone')}</div>
          </div> : <div className="admin-signin-field">
            <label className="admin-signin-label" id={ids.workspace}>
              {t('settings.feishuWorkspaceLabel')}
            </label>
            <Select
              aria-labelledby={ids.workspace}
              value={workspaceId}
              placeholder={t('settings.feishuChooseWorkspace')}
              options={workspaces.map((w) => ({ value: w.id, label: `${w.name} · ${runnerName(w, managedRunnerId, t)}` }))}
              onValueChange={setWorkspaceId}
            />
            <div className="admin-signin-hint">
              {t('settings.feishuConnectGroupWorkspaceHint')}
            </div>
          </div>}

          <div className="admin-signin-field">
            {!follows && <><div className="admin-signin-label" id={ids.mode}>
              {t('settings.feishuPermissionModeLabel')}
            </div>
            <RadioGroup<PermissionMode> aria-labelledby={ids.mode} className="feishu-modes" value={mode} onValueChange={setMode}>
              {modes.map((m) => (
                <Radio key={m.value} value={m.value}>
                  <span className="admin-signin-choice">{m.label}</span>
                  <span className="admin-signin-hint">{m.hint}</span>
                </Radio>
              ))}
            </RadioGroup></>}
            <Alert
              type={runsIn === PermissionMode.BYPASS || runsIn === PermissionMode.AUTO ? 'warning' : 'info'}
              title={follows && who === 'listed' && openIds.length === 0
                ? t('settings.dingtalkOnlyYouConsequence', { runner: runnerName(workspace, managedRunnerId, t), mode: modeLabel(runsIn, t) })
                : groupConsequence(runnerName(workspace, managedRunnerId, t), runsIn, t)}
              description={t('settings.feishuConnectGroupConsequenceDesc')}
              className="feishu-consequence"
            />
          </div>

          <div className="admin-signin-field">
            <div className="admin-signin-label" id={ids.who}>
              {t(follows ? 'settings.dingtalkWhoCanInstruct' : 'settings.feishuWhoCanStartSessions')}
            </div>
            <RadioGroup<'everyone' | 'listed'> aria-labelledby={ids.who} value={who} onValueChange={setWho}>
              <Radio value="everyone">
                <span className="admin-signin-choice">{t('settings.feishuEveryoneInGroup')}</span>
              </Radio>
              <Radio value="listed" disabled={members === null}>
                <span className="admin-signin-choice">{t('settings.feishuOnlyThesePeople')}</span>
              </Radio>
            </RadioGroup>
            {who === 'listed' && members && members.length > 0 && (
              <div className="feishu-members" role="group" aria-label={t('settings.feishuAllowedSendersAria')}>
                {members.map((m) => (
                  <Checkbox key={m.openId} checked={chosen.has(m.openId)} onCheckedChange={(on) => choose(m.openId, on)}>
                    {m.name ?? t('settings.feishuUnnamedMember')}
                  </Checkbox>
                ))}
              </div>
            )}
            {who === 'listed' && members && members.length === 0 && (
              <div className="admin-signin-hint">{t('settings.feishuNobodyElseInGroup')}</div>
            )}
            {members === null && (
              <div className="admin-signin-warning" role="alert">
                {t('settings.feishuMembersUnreadableWarning')}
              </div>
            )}
            <div className="admin-signin-hint">{t(follows ? 'settings.dingtalkAlwaysInstructYourself' : 'settings.feishuAlwaysStartYourself')}</div>
          </div>

          {!follows && <div className="feishu-limits">
            <div className="admin-signin-field">
              <label className="admin-signin-label" htmlFor={ids.concurrent}>
                {t('settings.feishuSessionsAtSameTime')}
              </label>
              <NumberInput id={ids.concurrent} value={maxConcurrent} min={1} max={FEISHU_CHAT_MAX_CONCURRENT_LIMIT} step={1} precision={0} onValueChange={setMaxConcurrent} />
            </div>
            <div className="admin-signin-field">
              <label className="admin-signin-label" htmlFor={ids.perDay}>
                {t('settings.feishuNewSessionsPerDay')}
              </label>
              <NumberInput id={ids.perDay} value={perDay} min={1} max={FEISHU_CHAT_SESSIONS_PER_DAY_LIMIT} step={1} precision={0} onValueChange={setPerDay} />
            </div>
          </div>}

          {confirm.isError && <Alert type="error" title={t(follows ? 'settings.feishuFollowGroupFailed' : 'settings.feishuConnectGroupFailed')} description={confirm.error.message} />}
          <div className="feishu-actions">
            <Button onClick={() => navigate('/settings/integrations/feishu')} disabled={confirm.isPending}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" type="submit" disabled={!ready} loading={confirm.isPending}>
              {t(follows ? 'common.save' : 'settings.feishuConnectGroupAction')}
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}
