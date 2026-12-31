import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, useNavigate } from 'react-router-dom';
import { api } from '../../api';
import { JoinLink } from '../../components/accounts/JoinLink';
import { JoinRequestAnswer } from '../../components/accounts/JoinRequests';
import { PersonMark } from '../../components/accounts/AccountMark';
import { membersText } from '../../components/accounts/AccountSwitcher';
import { DeleteTeamDialog, TEAM_PURGE_DAYS } from '../../components/accounts/DeleteTeamDialog';
import { PushAsMeTerms } from '../../components/accounts/PushAsMe';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../../components/settings';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog, type ConfirmOptions } from '../../components/ui/ConfirmDialog';
import { Input } from '../../components/ui/Input';
import { Radio, RadioGroup } from '../../components/ui/Radio';
import { Select } from '../../components/ui/Select';
import { Spinner } from '../../components/ui/Spinner';
import { refreshAccounts, useSwitchAccount } from '../../lib/accountLinks';
import { leavingTeam, roleAtLeast, ROLE_LABEL, useAccounts, useTeam, type Account, type AccountRole } from '../../lib/accounts';
import { copyText } from '../../lib/clipboard';
import { useLocale, type LocaleContextValue } from '../../lib/locale';
import { isMe, joinRequestsQuery, pushAsMeQuery, teamMembersQuery, teamRefusal, visibilityDefaultQuery, type TeamInvite, type TeamMember, type Visibility } from '../../lib/teamAccount';
import { INVITE_PATH } from '../../lib/teamSetup';
import { useToast } from '../../lib/toast';

const ROLES: AccountRole[] = ['VIEWER', 'MEMBER', 'ADMIN', 'OWNER'];
/** The roles this person may give: only an owner makes another. */
const givable = (role: AccountRole) => ROLES.filter((each) => each !== 'OWNER' || role === 'OWNER').map((value) => ({ value, label: ROLE_LABEL[value] }));
const DAY_MS = 86_400_000;

/** A page of the team's part of Settings; in a personal account there is no such part. */
function TeamPage({ children }: { children: (team: Account) => ReactNode }) {
  const team = useTeam();
  return team ? <>{children(team)}</> : <Navigate to="/settings/general" replace />;
}

export const TeamMembersPage = () => <TeamPage>{(team) => <Members team={team} />}</TeamPage>;
export const TeamVisibilityPage = () => <TeamPage>{(team) => <VisibilityOfNewWork team={team} />}</TeamPage>;
export const TeamPushPage = () => <TeamPage>{(team) => <PushingToGithub team={team} />}</TeamPage>;

/** Who is in the team and who was asked. An owner or admin changes it; for everybody else it is a list. */
function Members({ team }: { team: Account }) {
  const { t } = useLocale();
  const navigate = useNavigate();
  const client = useQueryClient();
  const message = useToast();
  const people = useQuery(teamMembersQuery());
  const own = useAccounts().find((account) => account.kind === 'PERSONAL');
  const switchTo = useSwitchAccount();
  const manages = roleAtLeast(team.role, 'ADMIN');
  const joining = useQuery({ ...joinRequestsQuery(), enabled: manages }).data ?? [];
  const [asking, setAsking] = useState<ConfirmOptions | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [link, setLink] = useState<{ email: string; url: string } | null>(null);
  const changed = async () => {
    await Promise.all([client.invalidateQueries({ queryKey: teamMembersQuery().queryKey }), refreshAccounts().catch(() => {})]);
  };
  const act = useMutation({
    mutationFn: (request: { method: string; path: string; body?: unknown }) => api(request.path, request),
    onSuccess: changed,
    onError: (error) => message.error("Couldn't change the team", teamRefusal(error)),
  });
  const again = useMutation({
    mutationFn: ({ email, role }: TeamInvite) => api<{ emailQueued: boolean; link: string }>('/account/invites', { method: 'POST', body: { email, role } }),
    onSuccess: (made, { email }) => {
      setLink(made.emailQueued ? null : { email, url: made.link });
      if (made.emailQueued) message.success(t('settings.teamInviteSentAgain'), email);
      void changed();
    },
    onError: (error) => message.error(t('settings.teamInviteAgainFailed'), teamRefusal(error)),
  });
  const owners = (people.data?.members ?? []).filter((member) => member.role === 'OWNER').length;

  const leave = () => setAsking({
    title: `Leave ${team.name}?`,
    description: 'What you shared stays with the team, and your private work there passes to its owners. You can come back only if you are invited again.',
    confirmText: 'Leave team',
    danger: true,
    // Home reads the accounts again, without this one.
    onConfirm: () => leavingTeam(async () => {
      await api('/account/leave', { method: 'POST' }).catch((error: unknown) => { throw new Error(teamRefusal(error)); });
      if (own) switchTo(own);
    }),
  });
  const remove = (member: TeamMember) => setAsking({
    title: `Remove ${member.name || member.email}?`,
    description: `They lose access to ${team.name} at once. What they shared stays, and their private work here passes to the owners.`,
    confirmText: 'Remove',
    danger: true,
    onConfirm: () => api(`/account/members/${member.userId}`, { method: 'DELETE' }).then(changed, (error: unknown) => { throw new Error(teamRefusal(error)); }),
  });

  return (
    <>
      <SettingsHeader
        title="Members"
        description={`${team.name} · ${membersText(team.memberCount)}`}
        action={manages && <Button variant="primary" onClick={() => navigate(INVITE_PATH)}>{t('settings.teamInviteAction')}</Button>}
      />
      {manages && <TeamName team={team} />}
      {manages && (
        <SettingsCard>
          <SettingsRow title={t('settings.teamLink')} description={<>{t('settings.teamLinkText')}<JoinLink manage /></>} />
        </SettingsCard>
      )}
      {joining.length > 0 && (
        <SettingsSection title={t('settings.teamAskSection')}>
          <SettingsCard>
            {joining.map((request) => (
              <SettingsRow key={request.id} title={request.email} description={request.name} control={<JoinRequestAnswer request={request} />} />
            ))}
          </SettingsCard>
        </SettingsSection>
      )}
      {link && (
        <SettingsCard>
          <SettingsRow
            title="Send this link yourself"
            description={`Orbit couldn't email ${link.email}, so nobody has it yet. It is shown only once, works for that address, and lasts 7 days.`}
            control={
              <Button
                variant="primary"
                onClick={() => void copyText(link.url).then((ok) => (ok ? message.success('Invitation link copied') : message.error("Couldn't copy the link")))}
              >
                Copy link
              </Button>
            }
          />
        </SettingsCard>
      )}
      <SettingsSection title="In the team">
        <SettingsCard>
          {people.isPending && <Spinner aria-busy="true" />}
          {people.isError && <SettingsRow title="Couldn't load the members" description={people.error.message} control={<Button onClick={() => void people.refetch()}>Try again</Button>} />}
          {people.data?.members.map((member) => {
            const me = isMe(member.userId);
            // Only an owner touches an owner, and the last one stays.
            const changeable = manages && (member.role !== 'OWNER' || (team.role === 'OWNER' && owners > 1));
            return (
              <SettingsRow
                key={member.userId}
                title={<span className="team-person"><PersonMark name={member.name || member.email} size={24} />{member.name || member.email}</span>}
                description={me ? 'You' : member.email}
                control={
                  <span className="team-person-controls">
                    {changeable ? (
                      <Select<AccountRole>
                        aria-label={`Role of ${member.name || member.email}`}
                        size="small"
                        value={member.role}
                        disabled={act.isPending}
                        options={givable(team.role)}
                        onValueChange={(role) => { if (role && role !== member.role) act.mutate({ method: 'PATCH', path: `/account/members/${member.userId}`, body: { role } }); }}
                      />
                    ) : <span className="team-role">{ROLE_LABEL[member.role]}</span>}
                    {me ? (
                      <Button size="small" disabled={member.role === 'OWNER' && owners < 2} onClick={leave}>Leave…</Button>
                    ) : changeable && <Button size="small" onClick={() => remove(member)}>Remove…</Button>}
                  </span>
                }
              />
            );
          })}
        </SettingsCard>
      </SettingsSection>
      {(people.data?.invites.length ?? 0) > 0 && (
        <SettingsSection title="Invited">
          <SettingsCard>
            {people.data!.invites.map((invite) => {
              const expired = Date.parse(invite.expiresAt) <= Date.now();
              return (
                <SettingsRow
                  key={invite.id}
                  title={invite.email}
                  description={`${ROLE_LABEL[invite.role]} · ${expiresIn(invite, t)}`}
                  control={manages && (invite.role !== 'OWNER' || team.role === 'OWNER') && (
                    <span className="team-person-controls">
                      <Button size="small" disabled={act.isPending || again.isPending} loading={again.isPending && again.variables.id === invite.id} onClick={() => again.mutate(invite)}>{t('settings.teamInviteAgain')}</Button>
                      {!expired && <Button size="small" disabled={act.isPending || again.isPending} onClick={() => act.mutate({ method: 'DELETE', path: `/account/invites/${invite.id}` })}>Withdraw</Button>}
                    </span>
                  )}
                />
              );
            })}
          </SettingsCard>
        </SettingsSection>
      )}
      {team.role === 'OWNER' && (
        <SettingsSection title="Delete team">
          <SettingsCard>
            <SettingsRow
              title={`Delete ${team.name}`}
              description={`Every member loses access at once, and everything the team owns is erased within ${TEAM_PURGE_DAYS} days.`}
              control={<Button danger onClick={() => setDeleting(true)}>Delete team…</Button>}
            />
          </SettingsCard>
        </SettingsSection>
      )}
      {deleting && (
        <DeleteTeamDialog team={team} members={people.data?.members.length ?? team.memberCount} onClose={() => setDeleting(false)} />
      )}
      {asking && <ConfirmDialog open {...asking} onClose={() => setAsking(null)} />}
    </>
  );
}

function expiresIn(invite: TeamInvite, t: LocaleContextValue['t']): string {
  const days = Math.ceil((Date.parse(invite.expiresAt) - Date.now()) / DAY_MS);
  return days <= 0 ? t('settings.teamInviteExpired', { count: -days }) : days === 1 ? 'expires within a day' : `expires in ${days} days`;
}

function TeamName({ team }: { team: Account }) {
  const message = useToast();
  const [name, setName] = useState(team.name);
  const rename = useMutation({
    mutationFn: async () => {
      await api('/account', { method: 'PATCH', body: { name: name.trim() } });
      await refreshAccounts();
    },
    onSuccess: () => message.success('Team renamed'),
    onError: (error) => message.error("Couldn't rename the team", teamRefusal(error)),
  });
  const ready = name.trim() !== '' && name.trim() !== team.name;
  return (
    <SettingsCard>
      <SettingsRow
        title="Team name"
        description="The team's colour comes from its name."
        control={
          <form className="team-form" onSubmit={(event) => { event.preventDefault(); if (ready) rename.mutate(); }}>
            <Input aria-label="Team name" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
            <Button type="submit" disabled={!ready} loading={rename.isPending}>Rename</Button>
          </form>
        }
      />
    </SettingsCard>
  );
}

/** Two choices, one of them this person's: a card each, with what it means under it. */
function ChoiceCards<Value extends string>({ label, value, disabled, options, onChange }: {
  label: string;
  value: Value;
  disabled?: boolean;
  options: Array<{ value: Value; title: string; description: ReactNode }>;
  onChange: (value: Value) => void;
}) {
  return (
    <RadioGroup<Value> className="team-choices" aria-label={label} value={value} disabled={disabled} onValueChange={onChange}>
      {options.map((option) => (
        <Radio key={option.value} value={option.value} className="team-choice">
          <span className="team-choice-title">{option.title}</span>
          <span className="team-choice-description">{option.description}</span>
        </Radio>
      ))}
    </RadioGroup>
  );
}

function VisibilityOfNewWork({ team }: { team: Account }) {
  const client = useQueryClient();
  const message = useToast();
  const query = visibilityDefaultQuery();
  const current = useQuery(query);
  const me = useQuery(teamMembersQuery()).data?.members.find((member) => isMe(member.userId));
  const save = useMutation({
    mutationFn: (visibility: Visibility) => api(`/account/members/${me!.userId}/visibility-default`, { method: 'PATCH', body: { visibility } }),
    onSuccess: (_answer, visibility) => client.setQueryData(query.queryKey, { visibility }),
    onError: (error) => message.error("Couldn't change this", teamRefusal(error)),
  });
  const viewer = !roleAtLeast(team.role, 'MEMBER');
  return (
    <>
      <SettingsHeader title="Visibility of new work" description={`Who can see what you create in ${team.name}.`} />
      {current.data ? (
        <ChoiceCards<Visibility>
          label="Visibility of new work"
          value={save.isPending ? save.variables : current.data.visibility}
          disabled={viewer || !me || save.isPending}
          onChange={(visibility) => save.mutate(visibility)}
          options={[
            { value: 'PRIVATE', title: 'Only me', description: 'You, and whoever you put in charge. Share any item later.' },
            { value: 'TEAM', title: 'Team', description: `All ${membersText(team.memberCount)} see what you create from now on.` },
          ]}
        />
      ) : <Waiting query={current} />}
      <p className="team-note">{viewer ? 'A viewer creates nothing, so there is nothing to choose.' : `Your own choice in ${team.name}. It changes nothing that already exists.`}</p>
    </>
  );
}

function PushingToGithub({ team }: { team: Account }) {
  const client = useQueryClient();
  const message = useToast();
  const query = pushAsMeQuery();
  const current = useQuery(query);
  const save = useMutation({
    mutationFn: (answer: 'ALLOWED' | 'REFUSED') => api('/account/push-as-me', { method: 'PUT', body: { answer } }),
    onSuccess: () => client.invalidateQueries({ queryKey: query.queryKey }),
    onError: (error) => message.error("Couldn't change this", teamRefusal(error)),
  });
  const viewer = !roleAtLeast(team.role, 'MEMBER');
  if (viewer) {
    return (
      <>
        <SettingsHeader title="Pushing to GitHub" />
        <p className="team-note">Nothing a viewer does lands, so there is nothing to choose.</p>
      </>
    );
  }
  return (
    <>
      <SettingsHeader title="Pushing to GitHub" description={`When work you answer for lands in ${team.name}.`} />
      {current.data ? (
        <ChoiceCards<'ALLOWED' | 'REFUSED'>
          label="Pushing to GitHub"
          value={save.isPending ? save.variables : (current.data.answer ?? 'REFUSED')}
          disabled={save.isPending}
          onChange={(answer) => save.mutate(answer)}
          options={[
            { value: 'REFUSED', title: 'Through a pull request', description: "Nothing of yours goes to the team's machine." },
            { value: 'ALLOWED', title: 'Push under my name', description: <PushAsMeTerms team={team.name} /> },
          ]}
        />
      ) : <Waiting query={current} />}
      <p className="team-note">Your own choice in {team.name}. Nobody else can make it for you.</p>
    </>
  );
}

function Waiting({ query }: { query: { isError: boolean; error: Error | null; refetch: () => unknown } }) {
  if (!query.isError) return <Spinner aria-busy="true" />;
  return <SettingsCard><SettingsRow title="Couldn't load this" description={query.error?.message} control={<Button onClick={() => void query.refetch()}>Try again</Button>} /></SettingsCard>;
}
