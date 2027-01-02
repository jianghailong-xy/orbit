import { useEffect, useState, type ComponentProps, type JSX, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { api, ApiError, decideWaitingApproval, type ApprovalInfo, type SessionListItem } from '../api';
import { AccountChip, PageAccountChip } from '../components/accounts/AccountMark';
import { WAITING_PATH } from '../components/accounts/AccountSwitcher';
import { JoinRequestAnswer } from '../components/accounts/JoinRequests';
import { PushAsMeCard } from '../components/accounts/PushAsMe';
import { answersToMe } from '../components/accounts/WorkInCharge';
import { ApprovalPanel } from '../components/ApprovalPanel';
import { OwnerRequestCard } from '../components/OwnerRequestCard';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Spinner } from '../components/ui/Spinner';
import { refreshAccounts, useSwitchAccount } from '../lib/accountLinks';
import { roleAtLeast, useAccounts, useCurrentAccount, useTeam, waitingIn, type Account } from '../lib/accounts';
import { refusedUntranslated, type HeldDecision } from '../lib/approvalDecisions';
import { useLocale } from '../lib/locale';
import { ownerRequestsQuery, sessionsQuery } from '../lib/queries';
import { sessionNeedsOwner } from '../lib/sessionGrouping';
import { joinRequestsQuery, moveRequestsQuery, pushAsMeQuery, teamRefusal, useTeamPeople, waitingApprovalsQuery, waitingInQuery, type MoveRequest } from '../lib/teamAccount';
import { useToast } from '../lib/toast';

/**
 * What waits on this person in the account on screen, and which of their others hold something too (docs/mocks/
 * team-accounts ⑦). There is no list across accounts. Only for a person in more than one, who reaches it from the
 * account menu: in one account the conversations themselves say what they wait for.
 */
export function AccountWaitingPage(): JSX.Element {
  const accounts = useAccounts();
  const account = useCurrentAccount();
  if (accounts.length < 2 || !account) return <Navigate to="/" replace />;
  return <Waiting account={account} others={accounts.filter((each) => each.id !== account.id && waitingIn(each) > 0)} />;
}

function Waiting({ account, others }: { account: Account; others: Account[] }) {
  const { t } = useLocale();
  const team = useTeam();
  const worker = !team || roleAtLeast(team.role, 'MEMBER');
  const pushAsMe = useQuery({ ...pushAsMeQuery(), enabled: !!team && worker });
  const approvals = useQuery(waitingApprovalsQuery());
  const requests = useQuery(ownerRequestsQuery('open'));
  const sessions = useQuery(sessionsQuery());
  const moves = useQuery({ ...moveRequestsQuery(), enabled: !!team && roleAtLeast(team.role, 'ADMIN') });
  const joins = useQuery({ ...joinRequestsQuery(), enabled: !!team && roleAtLeast(team.role, 'ADMIN') });

  const cards = approvals.data ?? [];
  const asked = (requests.data?.requests ?? []).filter((request) => request.state === 'PENDING' && answersToMe(request));
  // A conversation whose own card is already here is not listed a second time.
  const shown = new Set([...cards.map((card) => card.sessionId), ...asked.map((request) => request.askedBySessionId)]);
  const conversations = worker ? (sessions.data ?? []).filter((session) => sessionNeedsOwner(session) && !shown.has(session.id)) : [];
  const moving = moves.data ?? [];
  const joining = joins.data ?? [];
  // A notification's address names the request it is about.
  const named = useLocation().hash.slice(1);
  const namedIsHere = joining.some((request) => `join-${request.id}` === named);
  const count = (pushAsMe.data?.ask ? 1 : 0) + cards.length + asked.length + conversations.length + moving.length + joining.length;

  const reads = [approvals, requests, sessions];
  const failed = reads.find((read) => read.isError && read.data === undefined);
  const reading = reads.some((read) => read.isPending);
  // The counts beside the other accounts, and this one's in theirs, move with what is answered here.
  useEffect(() => {
    if (!reading) void refreshAccounts().catch(() => {});
  }, [reading, count]);
  useEffect(() => {
    if (!reading && namedIsHere) document.getElementById(named)?.scrollIntoView({ block: 'center' });
  }, [reading, named, namedIsHere]);

  return (
    <div className="waiting-page">
      <h1 className="page-title">Waiting on you <PageAccountChip /></h1>
      {failed ? (
        <Alert
          type="error"
          title="Couldn’t load what waits on you"
          description={(failed.error as Error).message}
          action={<Button size="small" onClick={() => reads.forEach((read) => void read.refetch())}>Retry</Button>}
        />
      ) : reading ? <Spinner /> : count === 0 ? (
        <p className="waiting-none">Nothing here in {account.kind === 'TEAM' ? account.name : 'Personal'}</p>
      ) : null}
      <PushAsMeCard />
      {asked.map((request) => <OwnerRequestCard key={request.id} request={request} />)}
      {cards.map((approval) => (
        <WaitingApproval key={approval.id} approval={approval} session={sessions.data?.find((session) => session.id === approval.sessionId)} />
      ))}
      {team && joining.map((request) => (
        <section key={request.id} className={`waiting-card${`join-${request.id}` === named ? ' is-named' : ''}`} aria-labelledby={`join-${request.id}`}>
          <h2 id={`join-${request.id}`}>{t('settings.teamAskCard', { email: request.email, team: team.name })}</h2>
          <p>{t('settings.teamAskCardText', { name: request.name })}</p>
          <div className="waiting-card-actions"><JoinRequestAnswer request={request} /></div>
        </section>
      ))}
      {moving.map((request) => <MoveRequestCard key={request.id} request={request} />)}
      {conversations.length > 0 && (
        <section className="waiting-card" aria-labelledby="waiting-conversations">
          <h2 id="waiting-conversations">Conversations that need you</h2>
          <ul className="waiting-rows">
            {conversations.map((session) => (
              <li key={session.id}><Link to={`/sessions/${session.id}`}>{session.title || 'Untitled session'}</Link></li>
            ))}
          </ul>
        </section>
      )}
      {others.length > 0 && <Elsewhere others={others} />}
    </div>
  );
}

/** An approval by its own id. The conversation it was asked in is a link only where this person sees it. */
function WaitingApproval({ approval, session }: { approval: ApprovalInfo; session?: SessionListItem }) {
  const client = useQueryClient();
  const message = useToast();
  const navigate = useNavigate();
  const { nameOf } = useTeamPeople();
  const [held, setHeld] = useState<HeldDecision>();
  const [sent, setSent] = useState(false);
  const reread = () => client.invalidateQueries({ queryKey: waitingApprovalsQuery().queryKey });
  const decide: ComponentProps<typeof ApprovalPanel>['onDecide'] = async (id, behavior, answers, said, rememberRules, startAfterCreate, sendAsWritten) => {
    setSent(true);
    const decision = { behavior, answers, message: said, rememberRules, startAfterCreate };
    try {
      await decideWaitingApproval(id, { ...decision, ...(sendAsWritten ? { sendAsWritten } : {}) });
    } catch (error) {
      if (refusedUntranslated(error)) setHeld(decision);
      else message.error('Couldn’t send your answer', error instanceof ApiError ? teamRefusal(error) : (error as Error).message);
    }
    // Answered, or somebody else's by now: either way it is no longer in the list. Still here, it can be pressed again.
    await reread();
    setSent(false);
  };
  if (sent) return null;
  // Talking about it takes the conversation it is in, where the card is too.
  const talk = approval.sessionTitle != null ? () => navigate(`/sessions/${approval.sessionId}`) : undefined;
  const asker = nameOf(approval.requestedById);
  // Who sees the conversation sees what its card creates, which the card says as it does there.
  const work = session?.visibility
    ? { kind: 'session' as const, id: session.id, title: session.title ?? '', visibility: session.visibility, responsibleId: session.responsibleId }
    : null;
  return (
    <div className="waiting-approval">
      <p className="waiting-from">
        {approval.sessionTitle != null
          ? <>In <Link to={`/sessions/${approval.sessionId}`}>{approval.sessionTitle || 'Untitled session'}</Link></>
          : `Asked in a private conversation${asker ? ` of ${asker}’s` : ''}`}
      </p>
      <ApprovalPanel approval={approval} work={work} onDecide={decide} untranslated={held} rememberable={false} onChatAbout={talk} onDecline={talk} talkable={!!talk} />
    </div>
  );
}

/** Taking a task out of the team: an admin sees who asks and not what is in it (board ⑥, note 9). */
function MoveRequestCard({ request }: { request: MoveRequest }) {
  const team = useTeam();
  const client = useQueryClient();
  const { nameOf } = useTeamPeople();
  const decide = useMutation({
    mutationFn: (answer: 'approve' | 'decline') => api(`/account/move-requests/${encodeURIComponent(request.id)}/${answer}`, { method: 'POST' }),
    onSuccess: () => client.invalidateQueries({ queryKey: moveRequestsQuery().queryKey }),
  });
  if (!team) return null;
  return (
    <section className="waiting-card" aria-labelledby={`move-${request.id}`}>
      <h2 id={`move-${request.id}`}>{nameOf(request.requestedById) ?? 'A former member'} asks to move a {request.kind} out of {team.name}</h2>
      <p>It would leave the team for their own account. What is in it is not shown here.</p>
      {decide.isError && <p className="team-error" role="alert">{teamRefusal(decide.error)}</p>}
      <div className="waiting-card-actions">
        <Button disabled={decide.isPending} onClick={() => decide.mutate('decline')}>Decline</Button>
        <Button variant="primary" disabled={decide.isPending} onClick={() => decide.mutate('approve')}>Approve</Button>
      </div>
    </section>
  );
}

const ROWS_SHOWN = 3;

function Elsewhere({ others }: { others: Account[] }) {
  const total = others.reduce((sum, account) => sum + waitingIn(account), 0);
  return (
    <section className="waiting-card" aria-labelledby="waiting-elsewhere">
      <h2 id="waiting-elsewhere">{total} waiting in other accounts:</h2>
      {others.map((account) => <ElsewhereRows key={account.id} account={account} />)}
    </section>
  );
}

/** One other account: what waits there by name, and the way in. It is answered there, not here. */
function ElsewhereRows({ account }: { account: Account }) {
  const switchTo = useSwitchAccount();
  const titles = (useQuery(waitingInQuery(account)).data ?? []).slice(0, ROWS_SHOWN);
  const more = waitingIn(account) - titles.length;
  const row = (key: string, content: ReactNode) => <li key={key}><AccountChip account={account} />{content}</li>;
  return (
    <div className="waiting-elsewhere">
      <ul className="waiting-rows">
        {titles.map((session) => row(session.id, <span className="waiting-title">{session.title || 'Untitled session'}</span>))}
        {more > 0 && row('more', <span className="waiting-title">{titles.length > 0 ? `${more} more` : `${more} waiting`}</span>)}
      </ul>
      <Button variant="primary" onClick={() => switchTo(account, WAITING_PATH)}>Open in {account.kind === 'TEAM' ? account.name : 'Personal'}</Button>
    </div>
  );
}
