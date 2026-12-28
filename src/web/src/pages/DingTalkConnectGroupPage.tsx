import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  DINGTALK_CHAT_DEFAULT_MAX_CONCURRENT,
  DINGTALK_CHAT_DEFAULT_SESSIONS_PER_DAY,
  DINGTALK_CHAT_MAX_CONCURRENT_LIMIT,
  DINGTALK_CHAT_SESSIONS_PER_DAY_LIMIT,
  PermissionMode,
  type DingTalkChatConfirm,
  type DingTalkChatPending,
  type DingTalkChatRoute,
  type DingTalkChatRoutes,
} from '@orbit/shared';
import { api } from '../api';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Checkbox } from '../components/ui/Checkbox';
import { Combobox } from '../components/ui/Combobox';
import { NumberInput } from '../components/ui/NumberInput';
import { Radio, RadioGroup } from '../components/ui/Radio';
import { Select } from '../components/ui/Select';
import { Spinner } from '../components/ui/Spinner';
import '../components/ui/Card.css';
import { SettingsHeader } from '../components/settings';
import { renderSegments, useLocale } from '../lib/locale';
import { useManagedRunnerId } from '../lib/managedRunner';
import { workspacesQuery } from '../lib/queries';
import { useToast } from '../lib/toast';
import { getFeishuGroupModes, groupConsequence, modeLabel, runnerName, type WorkspaceRow } from './FeishuConnectGroupPage';

/** `GET /integrations/dingtalk/chats`, with the ticket the page was opened with (docs/design/dingtalk-bot.md §5.1). */
export const dingtalkChatsQuery = (ticket?: string) =>
  queryOptions({
    queryKey: ['integrations', 'dingtalk', 'chats', ticket ?? null] as const,
    queryFn: () => api<DingTalkChatRoutes>(`/integrations/dingtalk/chats${ticket ? `?ticket=${encodeURIComponent(ticket)}` : ''}`),
  });

/**
 * Orbit's confirm page for connecting a DingTalk group (docs/design/dingtalk-bot.md §5.1), opened from the one-time link the
 * bot sent the owner. The owner chooses the workspace the group's sessions open in, the permission mode, who may start them
 * and the two limits, and reads what the group will see; or the one session the group follows, and who may instruct it. Confirming is an owner-channel action: only a login reaches it.
 */
export function DingTalkConnectGroupPage() {
  const { t } = useLocale();
  const [params] = useSearchParams();
  const ticket = params.get('ticket') ?? '';
  const chats = useQuery({ ...dingtalkChatsQuery(ticket), enabled: ticket !== '' });
  const workspaces = useQuery(workspacesQuery());

  if (!ticket || chats.isError || (chats.isSuccess && !chats.data.pending)) {
    return (
      <div className="settings-page feishu-page">
        <SettingsHeader title={t('settings.dingtalkConnectGroupTitle')} />
        <Alert
          type="warning"
          title={chats.isError ? t('settings.feishuLoadGroupsFailed') : t('settings.feishuConnectLinkExpiredTitle')}
          description={chats.isError ? chats.error.message : t('settings.dingtalkConnectLinkExpiredDesc')}
        />
        <p>
          <Link to="/settings/integrations/dingtalk">{t('settings.dingtalkBackToSettings')}</Link>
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

function ConnectForm({ ticket, pending, workspaces }: { ticket: string; pending: DingTalkChatPending; workspaces: WorkspaceRow[] }) {
  const { t, segments } = useLocale();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const message = useToast();
  const managedRunnerId = useManagedRunnerId();
  const [workspaceId, setWorkspaceId] = useState<string | null>(workspaces.length === 1 ? workspaces[0].id : null);
  const [purpose, setPurpose] = useState<'start' | 'follow'>('start');
  const [sessionId, setSessionId] = useState<string | null>(null);
  // Auto by default, as for a Feishu group.
  const [mode, setMode] = useState<PermissionMode>(PermissionMode.AUTO);
  const [who, setWho] = useState<'everyone' | 'listed'>('everyone');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [maxConcurrent, setMaxConcurrent] = useState<number | null>(DINGTALK_CHAT_DEFAULT_MAX_CONCURRENT);
  const [perDay, setPerDay] = useState<number | null>(DINGTALK_CHAT_DEFAULT_SESSIONS_PER_DAY);
  const ids = { purpose: useId(), session: useId(), workspace: useId(), mode: useId(), who: useId(), concurrent: useId(), perDay: useId() };
  const choose = (staffId: string, on: boolean) =>
    setChosen((was) => {
      const next = new Set(was);
      if (on) next.add(staffId);
      else next.delete(staffId);
      return next;
    });

  const follows = purpose === 'follow';
  // A session already under way is instructed by its owner alone unless they say otherwise.
  const choosePurpose = (next: 'start' | 'follow') => {
    setPurpose(next);
    setWho(next === 'follow' ? 'listed' : 'everyone');
  };
  const session = pending.sessions.find((one) => one.id === sessionId);
  const workspace = workspaces.find((w) => w.id === (follows ? session?.workspaceId : workspaceId));
  const runsIn = follows ? session?.permissionMode ?? PermissionMode.DEFAULT : mode;
  // In the list's order, and only people still offered.
  const staffIds = pending.people.map((person) => person.staffId).filter((id) => chosen.has(id));
  const confirm = useMutation({
    mutationFn: (body: DingTalkChatConfirm) => api<DingTalkChatRoute>('/integrations/dingtalk/chats/confirm', { method: 'POST', body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['integrations', 'dingtalk', 'chats'] });
      message.success(
        t('settings.feishuGroupConnectedToast'),
        follows
          ? t('settings.dingtalkGroupFollowsDetail', { group: pending.chatName ?? t('settings.feishuTheGroup'), session: session!.title })
          : t('settings.feishuGroupConnectedDetail', {
            group: pending.chatName ?? t('settings.feishuTheGroup'),
            workspace: workspace?.name ?? t('settings.feishuTheWorkspace'),
          }),
      );
      navigate('/settings/integrations/dingtalk');
    },
  });
  const choices = follows
    ? session && { sessionId: session.id }
    : workspaceId !== null && maxConcurrent !== null && perDay !== null
      ? { workspaceId, permissionMode: mode, maxConcurrentSessions: maxConcurrent, sessionsPerDay: perDay }
      : undefined;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!choices || confirm.isPending) return;
    confirm.mutate({
      ticket,
      ...choices,
      allowedStaffIds: who === 'everyone' ? null : staffIds,
    });
  };

  return (
    <div className="settings-page feishu-page">
      <SettingsHeader
        title={t('settings.dingtalkConnectGroupTitle')}
        description={
          <>
            {renderSegments(
              segments(follows ? 'settings.dingtalkFollowGroupDesc' : 'settings.feishuConnectGroupDesc', { group: pending.chatName ?? t('settings.feishuThisGroup') }),
              [(children) => <strong>{children}</strong>],
            )}
            {pending.connected && t('settings.feishuConnectGroupAlreadyConnected')}
          </>
        }
      />
      <form className="orbit-card feishu-card" onSubmit={submit} aria-label={t('settings.feishuConnectThisGroupAria')}>
        <div className="orbit-card-body feishu-fields">
          <div className="admin-signin-field">
            <div className="admin-signin-label" id={ids.purpose}>
              {t('settings.dingtalkGroupPurpose')}
            </div>
            <RadioGroup<'start' | 'follow'> aria-labelledby={ids.purpose} className="feishu-modes" value={purpose} onValueChange={choosePurpose}>
              <Radio value="start">
                <span className="admin-signin-choice">{t('settings.dingtalkGroupStarts')}</span>
                <span className="admin-signin-hint">{t('settings.dingtalkGroupStartsHint')}</span>
              </Radio>
              <Radio value="follow">
                <span className="admin-signin-choice">{t('settings.dingtalkGroupFollows')}</span>
                <span className="admin-signin-hint">{t('settings.dingtalkGroupFollowsHint')}</span>
              </Radio>
            </RadioGroup>
          </div>

          {follows ? <div className="admin-signin-field">
            <label className="admin-signin-label" id={ids.session}>
              {t('settings.dingtalkFollowSession')}
            </label>
            <Combobox
              aria-labelledby={ids.session}
              value={sessionId}
              placeholder={t('settings.dingtalkChooseSession')}
              options={pending.sessions.map((one) => {
                const place = workspaces.find((w) => w.id === one.workspaceId)?.name;
                return { value: one.id, label: place ? `${one.title} · ${place}` : one.title };
              })}
              onValueChange={setSessionId}
            />
            <div className="admin-signin-hint">{t('settings.dingtalkFollowSessionHint')}</div>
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
            <div className="admin-signin-hint">{t('settings.feishuConnectGroupWorkspaceHint')}</div>
          </div>}

          {(!follows || session) && <div className="admin-signin-field">
            {!follows && <><div className="admin-signin-label" id={ids.mode}>
              {t('settings.feishuPermissionModeLabel')}
            </div>
            <RadioGroup<PermissionMode> aria-labelledby={ids.mode} className="feishu-modes" value={mode} onValueChange={setMode}>
              {getFeishuGroupModes(t).map((m) => (
                <Radio key={m.value} value={m.value}>
                  <span className="admin-signin-choice">{m.label}</span>
                  <span className="admin-signin-hint">{m.hint}</span>
                </Radio>
              ))}
            </RadioGroup></>}
            <Alert
              type={runsIn === PermissionMode.BYPASS || runsIn === PermissionMode.AUTO ? 'warning' : 'info'}
              title={follows && who === 'listed' && staffIds.length === 0
                ? t('settings.dingtalkOnlyYouConsequence', { runner: runnerName(workspace, managedRunnerId, t), mode: modeLabel(runsIn, t) })
                : groupConsequence(runnerName(workspace, managedRunnerId, t), runsIn, t)}
              description={t('settings.dingtalkConnectGroupConsequenceDesc')}
              className="feishu-consequence"
            />
          </div>}

          <div className="admin-signin-field">
            <div className="admin-signin-label" id={ids.who}>
              {t(follows ? 'settings.dingtalkWhoCanInstruct' : 'settings.feishuWhoCanStartSessions')}
            </div>
            <RadioGroup<'everyone' | 'listed'> aria-labelledby={ids.who} value={who} onValueChange={setWho}>
              <Radio value="everyone">
                <span className="admin-signin-choice">{t('settings.dingtalkEveryoneInGroup')}</span>
              </Radio>
              <Radio value="listed">
                <span className="admin-signin-choice">{t('settings.feishuOnlyThesePeople')}</span>
              </Radio>
            </RadioGroup>
            {who === 'listed' && pending.people.length > 0 && (
              <div className="feishu-members" role="group" aria-label={t('settings.feishuAllowedSendersAria')}>
                {pending.people.map((person) => (
                  <Checkbox key={person.staffId} checked={chosen.has(person.staffId)} onCheckedChange={(on) => choose(person.staffId, on)}>
                    {person.name ?? person.staffId}
                  </Checkbox>
                ))}
              </div>
            )}
            {who === 'listed' && <div className="admin-signin-hint">{t(follows ? 'settings.dingtalkFollowPeopleHint' : 'settings.dingtalkPeopleHint')}</div>}
            <div className="admin-signin-hint">{t(follows ? 'settings.dingtalkAlwaysInstructYourself' : 'settings.feishuAlwaysStartYourself')}</div>
          </div>

          {!follows && <div className="feishu-limits">
            <div className="admin-signin-field">
              <label className="admin-signin-label" htmlFor={ids.concurrent}>
                {t('settings.feishuSessionsAtSameTime')}
              </label>
              <NumberInput id={ids.concurrent} value={maxConcurrent} min={1} max={DINGTALK_CHAT_MAX_CONCURRENT_LIMIT} step={1} precision={0} onValueChange={setMaxConcurrent} />
            </div>
            <div className="admin-signin-field">
              <label className="admin-signin-label" htmlFor={ids.perDay}>
                {t('settings.feishuNewSessionsPerDay')}
              </label>
              <NumberInput id={ids.perDay} value={perDay} min={1} max={DINGTALK_CHAT_SESSIONS_PER_DAY_LIMIT} step={1} precision={0} onValueChange={setPerDay} />
            </div>
          </div>}

          <Alert type="info" title={t('settings.dingtalkGroupReadsTitle')} description={t(follows ? 'settings.dingtalkFollowReadsDesc' : 'settings.dingtalkGroupReadsDesc')} />

          {confirm.isError && <Alert type="error" title={t('settings.feishuConnectGroupFailed')} description={confirm.error.message} />}
          <div className="feishu-actions">
            <Button onClick={() => navigate('/settings/integrations/dingtalk')} disabled={confirm.isPending}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" type="submit" disabled={!choices} loading={confirm.isPending}>
              {t('settings.feishuConnectGroupAction')}
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}
