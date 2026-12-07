/**
 * The workspaces and machines a typed `@` finds (board docs/mocks/at-workspace-machine): by name, from
 * the lists the console already holds, a few of each above the sessions.
 */

/** As much of a `/workspaces` row as the menu reads. */
export interface MentionWorkspace {
  id: string;
  name: string;
  runnerId?: string | null;
  workDir?: string | null;
}

/** As much of a `/runners` row as the menu reads. */
export interface MentionRunner {
  id: string;
  name: string;
  displayName?: string | null;
  hostname?: string | null;
  online?: boolean;
  capabilities?: string[];
  activeSessions?: number;
  maxConcurrent?: number;
  lastHeartbeatAt?: string | null;
}

/** How many of each kind one menu shows: you have a dozen at most, and a name that matches is the one. */
export const MENTION_INFRA_MAX = 3;

/** A machine as every list names it. */
export function runnerTitle(runner: MentionRunner): string {
  return runner.displayName || runner.name;
}

/** The words a machine's OS capability is shown as. */
export const OS_LABEL: Readonly<Record<string, string>> = { darwin: 'macOS', linux: 'Linux', windows: 'Windows' };

/**
 * The workspaces and machines whose name holds `query`, case-insensitively: names that start with it
 * first, then alphabetically, at most MENTION_INFRA_MAX of each. A machine also matches on its hostname.
 */
export function infraMentions<W extends MentionWorkspace, R extends MentionRunner>(
  query: string,
  workspaces: readonly W[],
  runners: readonly R[],
): { workspaces: W[]; machines: R[] } {
  const q = query.trim().toLowerCase();
  if (!q) return { workspaces: [], machines: [] };
  const rank = <T>(items: readonly T[], names: (item: T) => Array<string | null | undefined>, title: (item: T) => string) =>
    items
      .map((item) => {
        const hay = names(item).filter((n): n is string => !!n).map((n) => n.toLowerCase());
        return { item, hit: hay.some((n) => n.includes(q)), prefix: hay.some((n) => n.startsWith(q)) };
      })
      .filter((m) => m.hit)
      .sort((a, b) => Number(b.prefix) - Number(a.prefix) || title(a.item).localeCompare(title(b.item)))
      .slice(0, MENTION_INFRA_MAX)
      .map((m) => m.item);
  return {
    workspaces: rank(workspaces, (w) => [w.name], (w) => w.name),
    machines: rank(runners, (r) => [r.displayName, r.name, r.hostname], runnerTitle),
  };
}

/** One row of the `@` menu, and what picking it records. */
export type MentionPick<Hit = unknown> =
  | { kind: 'workspace'; id: string; title: string; workspace: MentionWorkspace }
  | { kind: 'machine'; id: string; title: string; runner: MentionRunner }
  | { kind: 'session'; id: string; title: string; hit: Hit };
