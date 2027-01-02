import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { CaretDownOutlined } from '@ant-design/icons';
import type { Decider } from '@orbit/shared';
import { api } from '../../api';
import { roleAtLeast, useCurrentAccount, useSeveralAccounts, useTeam, type Account } from '../../lib/accounts';
import { useLocale } from '../../lib/locale';
import { WAITING_ON_YOU } from '../../lib/ownerRequests';
import { ownerRequestsQuery } from '../../lib/queries';
import { isMe, teamRefusal, useTeamPeople, waitingApprovalsQuery, type Visibility, type WorkAccess } from '../../lib/teamAccount';
import { sameResourceId } from '../../lib/watches';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { Menu, type MenuItem } from '../ui/Menu';
import { Select } from '../ui/Select';
import { AccountChip, PersonMark } from './AccountMark';
import { membersText } from './AccountSwitcher';
import { audienceLabel, Lock, WorkLine } from './WorkVisibility';
import './accounts.css';

/** A piece of work that has its own person and its own visibility: what a session of a task goes by is the task. */
export interface WorkRef extends WorkAccess {
  kind: 'session' | 'task' | 'project' | 'schedule';
  id: string;
  title: string;
}

/** Who sees a piece of work, or who is in charge of it, is said by nearly every read of the account. */
const refreshWork = (client: QueryClient) => client.invalidateQueries();

/** Whether this person may put somebody else in charge: the one who is, an admin of shared work, an owner of what was left behind. */
export function mayHandOver(team: Account | null, work: WorkAccess): boolean {
  if (!team || !roleAtLeast(team.role, 'MEMBER')) return false;
  return isMe(work.responsibleId)
    || (work.visibility === 'TEAM' && roleAtLeast(team.role, 'ADMIN'))
    || (!!work.handedOverToOwners && team.role === 'OWNER');
}

/** Who may share it or take it back: the person in charge, or an owner of what was left behind. No admin does it for them. */
const mayShare = (team: Account, work: WorkAccess) =>
  roleAtLeast(team.role, 'MEMBER') && (isMe(work.responsibleId) || (!!work.handedOverToOwners && team.role === 'OWNER'));

// ── what a card says about its account ──────────────────────────────────────────────────────────

/**
 * Where what a card creates goes (docs/mocks/team-accounts ⑤): the account, who will see it, who it answers to and whose
 * machine it uses. Said to a person in more than one account, on every card that creates or starts work.
 */
export function WhereLine(where: {
  /** Who sees what is created: whoever sees the conversation that creates it, which is the one around the card. */
  visibility?: Visibility;
  /** It goes into a project, which says who sees it. */
  project?: boolean;
  decider?: Decider;
}) {
  const account = useCurrentAccount();
  return useSeveralAccounts() && account ? <Where account={account} {...where} /> : null;
}

function Where({ account, visibility, project = false, decider }: { account: Account; visibility?: Visibility; project?: boolean; decider?: Decider }) {
  const { nameOf } = useTeamPeople();
  const around = useContext(AnswererCtx).work?.visibility;
  const team = account.kind === 'TEAM' ? account : null;
  const sees = team ? visibility ?? around : 'PRIVATE';
  const seen = project && team ? 'Seen by whoever sees the project'
    : sees === 'TEAM' ? `Everyone in ${account.name} sees it`
      : sees === 'PRIVATE' ? 'Only you see it' : null;
  const answers = !team || !decider || decider.you ? 'you' : decider.admins ? 'an admin' : nameOf(decider.userId) ?? 'nobody yet';
  return (
    <p className="card-where">
      <AccountChip account={account} />
      <span>{sees === 'PRIVATE' && !project && <Lock />}{[seen, `answers to ${answers}`, `runs on ${team ? `${team.name}'s` : 'your'} runner`].filter(Boolean).join(' · ')}</span>
    </p>
  );
}

/** The cards about a piece of work, which its person answers (apiserver sessions/card-deciders.ts). Any other card but an
 *  admin's is the engine's, and answered by the member whose turn it is. */
const WORK_CARDS = new Set([
  'orbit_task_create', 'orbit_task_batch', 'orbit_project_create', 'orbit_dag_change', 'orbit_blocker_resolve',
  'orbit_integration_skip_merge_check', 'orbit_project_update_integration',
]);
export const answersByTurn = (toolName: string | null | undefined): boolean => !WORK_CARDS.has(toolName ?? '');

/** A card this person may answer: every one in a personal account, and in a team those that wait for them. */
export const answersToMe = (card: { decider?: Decider | null }): boolean => !card.decider || card.decider.you;

/**
 * Whose answer a card waits for when it is not this person's (⑰). Its buttons are off, for an admin as for anybody else:
 * an admin puts somebody else in charge, who then decides in their own name.
 */
export function AnswersTo({ decider, work, byTurn = false, onHandedOver }: {
  decider: Decider;
  /** What it is about, for the link that puts somebody else in charge. */
  work?: WorkRef | null;
  /** It is answered by whose turn is running, which being in charge does not change. */
  byTurn?: boolean;
  onHandedOver?: () => void;
}) {
  const team = useTeam();
  const { nameOf } = useTeamPeople();
  const [handing, setHanding] = useState(false);
  if (decider.you) return null;
  const name = nameOf(decider.userId);
  const said = decider.admins
    ? 'Answers to an admin. This changes what the whole team shares.'
    : !decider.userId
      ? 'Nobody is in charge of this any more.'
      : byTurn
        ? `Answers to ${name ?? 'a former member'}, whose turn is running.`
        : `Answers to ${name ?? 'a former member'}. Only the person in charge decides.`;
  return (
    <div className="card-answers-to">
      <p>{name && <PersonMark name={name} size={20} />}<span>{said}</span></p>
      {work && !byTurn && !decider.admins && mayHandOver(team, work) && (
        <button type="button" className="card-hand-over" onClick={() => setHanding(true)}>Put someone else in charge…</button>
      )}
      {handing && work && <HandOverDialog work={work} current={decider.userId} onClose={() => setHanding(false)} onDone={onHandedOver} />}
    </div>
  );
}

interface CardAnswerer {
  /** Absent in a personal account, where every card is this person's. */
  decider?: Decider | null;
  work?: WorkRef | null;
}
const AnswererCtx = createContext<CardAnswerer>({});

/** Who answers the cards drawn in here. A card with a decider of its own says so in place of the page around it. */
export function AnsweredBy({ decider, work, children }: CardAnswerer & { children: ReactNode }) {
  const around = useContext(AnswererCtx).work;
  const value = useMemo(() => ({ decider, work: work ?? around }), [decider, work, around]);
  return <AnswererCtx.Provider value={value}>{children}</AnswererCtx.Provider>;
}

/** The person in charge of a piece of work decides what is asked about it: an owner, when its person has left. */
export function useDeciderOf(work: WorkAccess | null | undefined): Decider | undefined {
  const team = useTeam();
  if (!team || !work?.visibility) return undefined;
  const { responsibleId, handedOverToOwners } = work;
  return handedOverToOwners
    ? { userId: null, admins: false, you: team.role === 'OWNER' }
    : { userId: responsibleId ?? null, admins: false, you: isMe(responsibleId) };
}

/** Whether this person may press what the person in charge decides (`assertInCharge` on the server). */
export function useMayDecide(work: WorkAccess | null | undefined): boolean {
  const decider = useDeciderOf(work);
  return !decider || decider.you;
}

/** Whom a task's confirmation waits for, where that is not the reader. Null where it is, and in a personal account. */
export function useConfirmationWaitsOn(work: WorkAccess | null | undefined): string | null {
  const { t } = useLocale();
  const { nameOf } = useTeamPeople();
  const decider = useDeciderOf(work);
  if (!decider || decider.you) return null;
  if (!decider.userId) return t('projects.taskWaitingOnOwners');
  const name = nameOf(decider.userId);
  return name ? t('projects.taskWaitingOnPerson', { name }) : t('projects.taskWaitingOnFormerMember');
}

/** On a team's row of a task that waits to be confirmed: that it needs the reader, or whom it waits for. */
export function ConfirmationWaits({ work }: { work: WorkAccess }) {
  const { t } = useLocale();
  const another = useConfirmationWaitsOn(work);
  return work.visibility ? <span className="work-waits">{another ?? t('projects.taskNeedsYourConfirmation')}</span> : null;
}

/** Whether the card being drawn waits for somebody else. */
export const useAnswersToAnother = (): boolean => !answersToMe(useContext(AnswererCtx));

/** What a card says it waits on: the reader, unless it answers to somebody else. */
export function useWaitingOn(): string {
  const { decider } = useContext(AnswererCtx);
  const { nameOf } = useTeamPeople();
  const { t } = useLocale();
  if (!decider || decider.you) return t('sessions.ownerRequestWaitingOnYou') || WAITING_ON_YOU;
  return `Waiting on ${decider.admins ? 'an admin' : nameOf(decider.userId) ?? 'nobody yet'}`;
}

/** The same, where the card itself reads nothing. */
export const WaitingOn = () => <>{useWaitingOn()}</>;

/**
 * Who the cards of somebody else's conversation wait for, said on its row: null when one is the reader's to answer. Not
 * always the one in charge of the conversation: a card about the team's own machines or settings waits for an admin.
 */
export function useRowWaitsOn(session: { id: string; responsibleId?: string | null }, asks: boolean): string | null {
  const { nameOf } = useTeamPeople();
  const of = (id: string | null | undefined) => !!id && sameResourceId(id, session.id);
  const mine = useQuery({ ...ownerRequestsQuery('open'), enabled: asks });
  const team = useQuery({ ...ownerRequestsQuery('open', 'team'), enabled: asks });
  const approvals = useQuery({ ...waitingApprovalsQuery(), enabled: asks });
  const requests = [...(mine.data?.requests ?? []), ...(team.data?.requests ?? [])].filter((one) => of(one.askedBySessionId));
  if (approvals.data?.some((one) => of(one.sessionId)) || requests.some((one) => one.decider?.you)) return null;
  // Whose it is is not known yet: no name, rather than a wrong one.
  if (mine.isPending || team.isPending || approvals.isPending) return 'Waiting for an answer';
  const decider = requests.find((one) => one.decider)?.decider;
  return decider?.admins ? 'Waiting on an admin' : `Waiting on ${nameOf(decider?.userId ?? session.responsibleId) ?? 'another member'}`;
}

/** A card's buttons: the reader's to press, or off under whose answer the card waits for. */
export function CardAnswer({ children }: { children: ReactNode }) {
  const { decider, work } = useContext(AnswererCtx);
  if (!decider || decider.you) return <>{children}</>;
  return (
    <>
      <AnswersTo decider={decider} work={work} />
      <fieldset disabled className="card-not-mine">{children}</fieldset>
    </>
  );
}

/** Choose who decides from now on. It is recorded, and what waits for an answer waits for them. */
export function HandOverDialog({ work, current = work.responsibleId ?? null, onClose, onDone }: { work: WorkRef; current?: string | null; onClose: () => void; onDone?: () => void }) {
  const client = useQueryClient();
  const { members, nameOf } = useTeamPeople();
  const [next, setNext] = useState<string | null>(null);
  const choices = members.filter((member) => member.role !== 'VIEWER' && member.userId !== current);
  const save = useMutation({
    mutationFn: () => api(`/account/work/${work.kind}/${encodeURIComponent(work.id)}/responsible`, { method: 'PATCH', body: { userId: next } }),
    onSuccess: async () => {
      onClose();
      await refreshWork(client);
      onDone?.();
    },
  });
  const was = nameOf(current);
  return (
    <Dialog
      open
      width={440}
      title="Put someone else in charge"
      busy={save.isPending}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!next} loading={save.isPending} onClick={() => save.mutate()}>Put in charge</Button>
        </>
      }
    >
      <p className="account-dialog-lead">
        {work.title ? `"${work.title}" ` : 'This work '}answers to {isMe(current) ? 'you' : was ?? 'nobody'} now. Whoever you choose decides from here on, in their own name.
      </p>
      <Field id="in-charge" label="In charge" errors={save.isError ? [teamRefusal(save.error)] : []}>
        {(control) => (
          <Select
            {...control}
            value={next}
            placeholder="Choose a member"
            onValueChange={(userId) => { setNext(userId); save.reset(); }}
            options={choices.map((member) => ({ value: member.userId, label: isMe(member.userId) ? `${member.name || member.email} (you)` : member.name || member.email }))}
          />
        )}
      </Field>
    </Dialog>
  );
}

// ── who sees a piece of work, and changing it ───────────────────────────────────────────────────

/**
 * Beside a title (⑯): the lock or Team, which the person in charge changes here, and who is in charge where that is
 * somebody else. Nothing in a personal account.
 */
export function WorkAccessMenu({ work, includes, more = [] }: { work: WorkRef; includes?: ReactNode; more?: MenuItem[] }) {
  const team = useTeam();
  const [asking, setAsking] = useState<'share' | 'private' | 'hand-over' | null>(null);
  if (!team || !work.visibility) return null;
  const items: MenuItem[] = [];
  if (mayShare(team, work)) {
    items.push(work.visibility === 'PRIVATE'
      ? { key: 'share', label: `Share with ${team.name}…`, onSelect: () => setAsking('share') }
      : { key: 'private', label: 'Make private…', onSelect: () => setAsking('private') });
  }
  if (mayHandOver(team, work)) items.push({ key: 'hand-over', label: 'Put someone else in charge…', onSelect: () => setAsking('hand-over') });
  items.push(...more);
  const said = isMe(work.responsibleId) && (work.visibility === 'TEAM' || isMe(work.requestedById))
    ? audienceLabel(work.visibility)
    : <WorkLine work={work} scope="team" />;
  return (
    <>
      {items.length === 0 ? <span className="work-access">{said}</span> : (
        <Menu
          align="start"
          items={items}
          trigger={<button type="button" className="work-access" aria-label="Who sees this, and who is in charge">{said}<CaretDownOutlined aria-hidden /></button>}
        />
      )}
      {(asking === 'share' || asking === 'private') && (
        <VisibilityDialog work={work} team={team} to={asking === 'share' ? 'TEAM' : 'PRIVATE'} includes={includes} onClose={() => setAsking(null)} />
      )}
      {asking === 'hand-over' && <HandOverDialog work={work} onClose={() => setAsking(null)} />}
    </>
  );
}

const NOUN: Record<WorkRef['kind'], string> = { session: 'session', task: 'task', project: 'project', schedule: 'scheduled task' };
/** What goes with it, since everything under a piece of work is seen by whoever sees that. */
const UNDER: Record<WorkRef['kind'], string> = {
  session: 'every message in it',
  task: 'its sessions and comments',
  project: 'its tasks and their sessions',
  schedule: 'every run of it',
};

/** The share card: it shows what is already there to more people, so it names what and to whom before anything changes. */
export function VisibilityDialog({ work, team, to, includes, onClose }: { work: WorkRef; team: Account; to: Visibility; includes?: ReactNode; onClose: () => void }) {
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: () => api(`/account/work/${work.kind}/${encodeURIComponent(work.id)}/visibility`, { method: 'PATCH', body: { visibility: to } }),
    onSuccess: async () => {
      onClose();
      await refreshWork(client);
    },
  });
  const sharing = to === 'TEAM';
  const chip = <AccountChip account={team} />;
  const own = <span className="work-audience"><Lock />Only you</span>;
  return (
    <Dialog
      open
      width={460}
      title={sharing ? `Share with ${team.name}` : 'Make private'}
      busy={save.isPending}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{sharing ? 'Keep private' : 'Keep shared'}</Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>{sharing ? 'Share' : 'Make private'}</Button>
        </>
      }
    >
      <p className="share-what">{includes ?? <>This {NOUN[work.kind]}, “{work.title}”</>}</p>
      <p className="card-where">
        {sharing ? own : chip}<span aria-label="to">→</span>{sharing ? chip : own}
        <span>{sharing ? `${membersText(team.memberCount)} will see ${UNDER[work.kind]}` : `The rest of ${team.name} stops seeing it`}</span>
      </p>
      <p className="share-note">
        {sharing ? 'You stay in charge. You can make it private again.' : 'You stay in charge. What members have already read, they have read.'}
      </p>
      {save.isError && <p className="team-error" role="alert">{teamRefusal(save.error)}</p>}
    </Dialog>
  );
}
