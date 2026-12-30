import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { roleAtLeast, useTeam } from '../../lib/accounts';
import { pushAsMeQuery, teamRefusal } from '../../lib/teamAccount';
import { Button } from '../ui/Button';

/** What allowing it hands over, the same words wherever it is chosen. */
export const PushAsMeTerms = ({ team }: { team: string }) => (
  <>For each push, a short-lived GitHub token of yours goes to the team’s machine. It can reach every repository Orbit’s GitHub App lets you reach, which may include repositories outside {team}.</>
);

/**
 * May this team push to GitHub under my name (board 7 ㉖): asked in the team it is about, once, and only while an answer
 * would change something. Until it is answered nothing waits for it: landings open pull requests.
 */
export function PushAsMeCard() {
  const team = useTeam();
  const client = useQueryClient();
  const asked = useQuery({ ...pushAsMeQuery(), enabled: !!team && roleAtLeast(team.role, 'MEMBER') });
  const answer = useMutation({
    mutationFn: (value: 'ALLOWED' | 'REFUSED') => api('/account/push-as-me', { method: 'PUT', body: { answer: value } }),
    onSuccess: () => client.invalidateQueries({ queryKey: pushAsMeQuery().queryKey }),
  });
  if (!team || !asked.data?.ask) return null;
  return (
    <section className="waiting-card" aria-labelledby="push-as-me">
      <h2 id="push-as-me">Let {team.name} push to GitHub under your name?</h2>
      <p>When work you answer for lands, Orbit would push it to GitHub as you.</p>
      <ul>
        <li>For each push, a short-lived GitHub token of yours goes to the team’s machine.</li>
        <li>That token can reach every repository Orbit’s GitHub App lets you reach, which may include repositories outside {team.name}.</li>
        <li>If you don’t allow it, your work still lands, through a pull request.</li>
      </ul>
      <p>You can change this in Settings → {team.name} → Pushing to GitHub.</p>
      {answer.isError && <p className="team-error" role="alert">{teamRefusal(answer.error)}</p>}
      <div className="waiting-card-actions">
        <Button disabled={answer.isPending} onClick={() => answer.mutate('REFUSED')}>Don’t allow</Button>
        <Button variant="primary" disabled={answer.isPending} onClick={() => answer.mutate('ALLOWED')}>Allow</Button>
      </div>
    </section>
  );
}
