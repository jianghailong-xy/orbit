import type { ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { roleAtLeast, useTeam } from '../../lib/accounts';

/** The parts of Settings that are the team's own, which its owners and admins change (apiserver auth/team-role-cases.ts). */
const TEAMS_OWN = /^\/settings\/(machines|providers|workspaces)(\/|$)/;

/**
 * A page of the team's machines, keys or workspaces, for somebody who may read it and not change it: what it says stays
 * in sight, under who can change it, and nothing on it can be pressed.
 */
export function TeamAdminOnly({ children }: { children: ReactNode }) {
  const team = useTeam();
  const { pathname } = useLocation();
  if (!team || roleAtLeast(team.role, 'ADMIN') || !TEAMS_OWN.test(pathname)) return <>{children}</>;
  return (
    <>
      <p className="team-admin-only">Only an owner or admin of {team.name} can change this.</p>
      <div inert>{children}</div>
    </>
  );
}
