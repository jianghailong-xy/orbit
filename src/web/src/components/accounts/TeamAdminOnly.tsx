import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { roleAtLeast, useTeam } from '../../lib/accounts';
import { Result } from '../ui/Result';

/** The parts of Settings that are the team's own, which its owners and admins change (apiserver auth/team-role-cases.ts). */
const TEAMS_OWN = /^\/settings\/(machines|providers|workspaces|secrets|integrations\/(feishu|dingtalk)\/connect-group)(\/|$)/;

/** A machine's page and the setting up of one's own Cloud Machine: every member signs in there for themselves and runs
 *  their own machine, so the page itself closes what is an admin's (MachineSettingsPage). */
const MEMBERS_TOO = /^\/settings\/machines\/(?!new\/?$)[^/]+\/?$/;

/**
 * A page of the team's machines, keys or workspaces, for somebody who may read it and not change it: what it says stays
 * in sight, under who can change it, and nothing on it can be pressed.
 */
export function TeamAdminOnly({ children }: { children: ReactNode }) {
  const team = useTeam();
  const { pathname } = useLocation();
  if (!team || roleAtLeast(team.role, 'ADMIN') || !TEAMS_OWN.test(pathname)) return <>{children}</>;
  if (roleAtLeast(team.role, 'MEMBER') && MEMBERS_TOO.test(pathname)) return <>{children}</>;
  return (
    <>
      <p className="team-admin-only">Only an owner or admin of {team.name} can change this.</p>
      <div inert>{children}</div>
    </>
  );
}

/** Connecting a team's first machine, for the owners and admins who may; anybody else reads whom to ask, not steps that end in a refusal. */
export function TeamMachineSetup({ children }: { children: ReactNode }) {
  const team = useTeam();
  if (!team || roleAtLeast(team.role, 'ADMIN')) return <>{children}</>;
  return (
    <Result
      status="info"
      title={`An owner or admin connects ${team.name}'s machines`}
      subTitle="Sessions run on them, so ask one of them if there is none yet. The team's tasks and projects are open to you now."
      extra={<Link to="/tasks">Open tasks</Link>}
    />
  );
}
