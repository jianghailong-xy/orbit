import { useQuery } from '@tanstack/react-query';
import { LockOutlined } from '@ant-design/icons';
import { roleAtLeast, useTeam } from '../../lib/accounts';
import type { ListScope } from '../../lib/listScope';
import { isMe, useTeamPeople, visibilityDefaultQuery, type Visibility, type WorkAccess } from '../../lib/teamAccount';
import { Segmented } from '../ui/Segmented';
import { Select } from '../ui/Select';
import { TEXT_TOOLTIP_DELAY_MS, Tooltip } from '../ui/Tooltip';
import { PersonMark } from './AccountMark';
import './accounts.css';

/** What the rest of the team cannot see, wherever it is listed or opened (docs/mocks/team-accounts ⑮). */
export const Lock = () => <LockOutlined className="work-lock" aria-hidden />;

/** Who a member is in a sentence: "you", their name, or that they are gone. */
const personIn = (userId: string | null | undefined, nameOf: (id: string | null | undefined) => string | null): string =>
  isMe(userId) ? 'you' : nameOf(userId) ?? 'a former member';

/**
 * The line under a piece of work in a team's list: on Mine who sees it, on Team who is in charge, and who asked for it
 * where that is somebody else. Nothing in a personal account, whose work has one person.
 */
export function WorkLine({ work, scope }: { work: WorkAccess; scope: ListScope }) {
  const team = useTeam();
  const { nameOf } = useTeamPeople();
  if (!team || !work.visibility) return null;
  const inCharge = work.handedOverToOwners ? 'the owners' : work.responsibleId ? personIn(work.responsibleId, nameOf) : 'nobody';
  const asker = work.requestedById && work.requestedById !== work.responsibleId ? personIn(work.requestedById, nameOf) : null;
  const parts: string[] = [];
  if (work.visibility === 'PRIVATE') {
    const others = [...new Set([asker, inCharge])].filter((name) => name && name !== 'you' && name !== 'nobody');
    parts.push(others.length ? `Only you and ${others.join(' and ')}` : 'Only you');
  } else if (scope === 'team') {
    parts.push(`In charge: ${inCharge}`);
    if (asker) parts.push(`asked by ${asker}`);
  } else {
    parts.push(`Shared with ${team.name}`);
    if (asker && asker !== 'you') parts.push(`asked by ${asker}`);
    if (inCharge !== 'you') parts.push(`in charge: ${inCharge}`);
  }
  return <span className="work-line">{work.visibility === 'PRIVATE' && <Lock />}{parts.join(' · ')}</span>;
}

/** The person in charge, at the end of a team's row. */
export function InCharge({ work, size = 20 }: { work: WorkAccess; size?: number }) {
  const { nameOf } = useTeamPeople();
  const name = work.handedOverToOwners ? null : nameOf(work.responsibleId);
  return name ? <span className="work-in-charge" title={`In charge: ${name}`}><PersonMark name={name} size={size} /></span> : null;
}

/** In a narrow row: the lock on what only this person sees, or who is in charge of what is somebody else's. */
export function WorkMark({ work }: { work: WorkAccess }) {
  if (work.visibility === 'TEAM') return isMe(work.responsibleId) ? null : <InCharge work={work} size={16} />;
  if (work.visibility !== 'PRIVATE') return null;
  return (
    <Tooltip content="Only you" align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
      <span className="work-private" role="img" aria-label="Only you"><Lock /></span>
    </Tooltip>
  );
}

/** Mine | Team above a list of a team's work. */
export function MineTeam({ scope, onChange, mine, team }: { scope: ListScope; onChange: (scope: ListScope) => void; mine?: number; team?: number }) {
  const label = (text: string, count?: number) => <>{text}{count !== undefined && <span className="mine-team-count">{count}</span>}</>;
  if (!useTeam()) return null;
  return (
    <Segmented<ListScope>
      aria-label="Whose work"
      className="mine-team"
      size="small"
      value={scope}
      onValueChange={onChange}
      options={[{ value: 'mine', label: label('Mine', mine) }, { value: 'team', label: label('Team', team) }]}
    />
  );
}

/** Who will see what this person starts here next, until they say otherwise: null in a personal account. */
export function useNewWorkVisibility(): Visibility | null {
  const team = useTeam();
  const chosen = useQuery({ ...visibilityDefaultQuery(), enabled: !!team && roleAtLeast(team.role, 'MEMBER') });
  return team ? chosen.data?.visibility ?? 'PRIVATE' : null;
}

export const audienceLabel = (visibility: Visibility) => (
  <span className="work-audience">{visibility === 'PRIVATE' && <Lock />}{visibility === 'PRIVATE' ? 'Only me' : 'Team'}</span>
);

/** The composer's own word for who will see the new session. */
export function AudiencePill({ value, onChange }: { value: Visibility; onChange: (value: Visibility) => void }) {
  return (
    <span className="composer-pill">
      <Select<Visibility>
        aria-label="Who sees this session"
        size="small"
        variant="borderless"
        value={value}
        matchTriggerWidth={false}
        renderValue={audienceLabel}
        onValueChange={(next) => next && onChange(next)}
        options={[{ value: 'PRIVATE', label: 'Only me' }, { value: 'TEAM', label: 'Team' }]}
      />
    </span>
  );
}
