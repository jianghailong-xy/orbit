import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

/**
 * The owner's Drive-chat workspace is hidden from every owner-facing read (docs/drive-chat-runs-on-cloud.md S6,
 * workspaces/visible-workspace.ts). This census keeps it so: every read of the workspace table in the tree is found —
 *
 *   - READ: a Prisma list or count on workspace or workspaceMachine, including the directories a runner serves;
 *   - RAW: a `$queryRaw` statement that reads FROM or JOINs `workspace`;
 *   - RELATION: a `workspaces:` relation select or count, a runner's or an owner's workspaces;
 *
 * — and each either filters the hidden workspace out (VISIBLE_WORKSPACE, visibleWorkspaceSql, or `systemPurpose` /
 * `system_purpose` in the read itself) or is in ALLOWED below with the reason it may see it: a runner-facing read (the
 * runner runs its sessions there), a read by ids that are never the hidden workspace's, a redaction that has to see
 * every row, a lock. A new read fails this file until it does one or the other, and an allowance nothing needs any more
 * fails it too. The reads the plan names as owner-facing are pinned in OWNER_FACING as filtered.
 *
 * Syntactic, as db-write-inventory.spec.ts is: the same text a reviewer reads, keyed by `file#method` and kind.
 */

const SRC = path.resolve(__dirname, '../../src');

type Kind = 'READ' | 'RAW' | 'RELATION';

/** A read that sees the hidden workspace, and why it may. Keyed `file#method KIND`, with how many such reads it holds. */
const ALLOWED: Readonly<Record<string, { sites: number; why: string }>> = {
  // The runner's own reads of the workspaces it serves: it runs its Drive chats in the hidden one.
  'runner-api/runner-api.controller.ts#me READ': { sites: 1, why: 'runner-facing: the agents a runner is told it serves, the Drive-chat workspace among them' },
  'runner-api/runner-api.controller.ts#reclaim READ': { sites: 1, why: 'runner-facing: older reclaimable sessions use only the active pair on the calling runner, including Drive chats' },
  'runner-api/runner-api.controller.ts#announceRepoHealth READ': { sites: 1, why: 'by the ids a runner reported a checkout of: only whose account to tell' },
  'runner-api/runner-api.controller.ts#reconcileHeartbeat READ': { sites: 1, why: 'runner-facing: the agent directories a runner probes; it skips the drive itself (S7d)' },
  'github/github-workspace.service.ts#cloneRequestsFor READ': { sites: 1, why: 'runner-facing: clones a runner owes; the Drive-chat workspace is no GitHub clone' },
  'github/github-workspace.service.ts#applyCloneReports READ': { sites: 1, why: 'runner-facing: a runner reporting on its own clones' },
  'github/github-workspace.service.ts#applyCloneReports RAW': { sites: 1, why: "locks the runner owner's workspace by id before updating this runner's active GitHub checkout" },
  'github/github-workspace.service.ts#retryClone RAW': { sites: 1, why: "locks the caller's workspace by id before selecting its failed active GitHub checkout; a Drive-chat workspace has no such checkout" },
  'workspaces/workspace-machine.ts#reconcileMachineFromWorkspace READ': { sites: 1, why: 'mirror maintenance by locked machine ids, including the machine that runs Drive chats' },
  'workspaces/workspace-machines.service.ts#reorderMachines READ': { sites: 1, why: 'reads back active machines only for the visible workspace locked by mutate' },
  'sessions/session-machine-start.ts#resolveWorkspaceMachineStart READ': { sites: 1, why: 'selects attachments of one owned workspace already resolved for the session, including its Drive-chat workspace' },
  'workspaces/workspace-machine.ts#reconcileMachineFromWorkspace RAW': { sites: 1, why: 'by id, for a writer that already scoped the workspace: brings its machine row to its own legacy columns, the Drive-chat workspace\'s included (its machine row mirrors it like any other)' },
  'runner-api/integration-job-relay.ts#claimOne RAW': { sites: 1, why: 'runner-facing: a runner claiming its integration jobs, joined to their workspace' },
  'runner-api/integration-job-relay.ts#silentClaimsOf RAW': { sites: 1, why: 'runner-facing: a runner\'s own claims, joined to their workspace' },
  'runner-api/link-heartbeat.ts#readLinkReconcilePending RAW': { sites: 1, why: 'runner-facing: what a runner link must reconcile for its own workspaces' },
  'runners/claude-account-swap.ts#swapClaudeAccountRecords RAW': { sites: 1, why: 'runner-facing: a runner\'s account swap over its own sessions and workspaces' },
  'wiki-worker/wiki-repo-ops.ts#claimOne RAW': { sites: 1, why: 'runner-facing: a runner claiming wiki repository operations of its workspaces' },
  'conditions/conditions.service.ts#probesFor RAW': { sites: 1, why: 'runner-facing: the condition probes a runner runs for its workspaces' },
  'conditions/conditions.service.ts#intake RAW': { sites: 1, why: 'runner-facing: what a runner read for a condition of a workspace it serves' },
  // Reads by ids that are never the hidden workspace's (no task, schedule or token can name it: S5), or of a session's
  // own workspace, which a Drive chat's is.
  'auth/pat.service.ts#list READ': { sites: 1, why: 'the names of the workspaces a token is confined to, by id; a token is never confined to it (S5)' },
  'schedules/schedule-views.ts#workspaceNames READ': { sites: 1, why: 'the names of schedules\' workspaces, by id; no schedule names it (S5)' },
  'schedules/schedule-views.ts#workspaceRunnerNames READ': { sites: 1, why: 'the runner names of schedules\' workspaces, by id; no schedule names it (S5)' },
  'share-links/public-task.ts#readPublicTask READ': { sites: 1, why: 'the names of a shared task\'s agents, by id; no task is assigned to it (S5)' },
  'task-lists/task-lists.service.ts#resolveTaskCreators READ': { sites: 1, why: 'who made a task, by id: a Drive chat that filed one is named as its maker' },
  'tasks/tasks.service.ts#previewCreateMany READ': { sites: 1, why: 'the names of a batch\'s assignees, by id; the assignee door refuses the hidden one (S5)' },
  'tasks/tasks.service.ts#resolveCommentAuthors READ': { sites: 1, why: 'who wrote a comment, by id: a Drive chat that commented is named' },
  'tasks/tasks.service.ts#quotaGate READ': { sites: 1, why: 'dispatch reading its tasks\' assignee workspaces\' env and accounts, by id; never the hidden one' },
  'tasks/tasks.service.ts#signedOutGate READ': { sites: 1, why: 'dispatch reading its tasks\' assignee workspaces\' env and accounts, by id; never the hidden one' },
  'tasks/tasks.service.ts#lockPlanExecutionIdentity RAW': { sites: 1, why: 'a lock of a plan\'s named assignee rows, by id; the assignee door refuses the hidden one' },
  'tasks/tasks.service.ts#deliverOneMention RAW': { sites: 1, why: 'a mention\'s target workspace, already resolved with the hidden one left out (resolveMentionedWorkspaces)' },
  'projects/landing-hold.ts#movesLast24Hours RAW': { sites: 1, why: 'the workspace of a session merge that has a receipt, compared with the repository a landing asks to hold; the hidden one has no repository and nothing merges from it' },
  'projects/landing-hold-line.ts#writeUnderWay RAW': { sites: 1, why: 'the workspace of a merge or push already under way, compared with the repository a landing holds; the hidden one has no repository and nothing merges from it' },
  'projects/landing-hold-line.ts#lineOf RAW': { sites: 1, why: 'the workspace of a session merge that waits, compared with the repository a landing holds; the hidden one has no repository and nothing merges from it' },
  'projects/landing-hold-line.ts#mergesOutOfLine RAW': { sites: 1, why: 'the workspace of a session merge that waits, for its repository; the hidden one has no repository and nothing merges from it' },
  'projects/landing-hold-line.ts#unclaimedMergesInto RAW': { sites: 1, why: 'the workspace of a session merge no runner has claimed, compared with the repository a landing holds; the hidden one has no repository and nothing merges from it' },
  'projects/project-integration-line.ts#readMainBranchMemory RAW': { sites: 1, why: 'a project\'s integration joined to its coordinator\'s workspace, which the coordinator doors keep from being the hidden one' },
  'projects/project-integration-line.ts#folderNotGit RAW': { sites: 1, why: 'a project\'s coordinator workspace by id, which the coordinator doors keep from being the hidden one' },
  'projects/project-integration-line.ts#readBranchCandidates RAW': { sites: 1, why: 'a project\'s integration joined to its tasks\' workspaces, never the hidden one (S5)' },
  'projects/project-integration-line.ts#coordinationRepository RAW': { sites: 1, why: 'a project\'s coordinator workspace by id, which the coordinator doors keep from being the hidden one' },
  'workspaces/workspace-provider.ts#lastProviderByWorkspace RAW': { sites: 1, why: 'the seed of the workspaces a caller named, by id: the Drive chat\'s own seed reads the hidden one' },
  'runners/attention-fix.ts#mostRecentWorkspaces READ': { sites: 1, why: 'by the ids the filtered query above it picked' },
  'managed-runners/managed-runner-work.ts#cloudWorkspaceIds RAW': { sites: 1, why: 'which of the given workspaces wake a managed runner, by id: a Drive chat\'s does' },
  'wiki/wiki-plan-waiting.ts#maintenanceRunnersOnline READ': { sites: 1, why: 'the runners of the workspaces wiki settings name, by id; wiki settings are no owner listing' },
  // A session's own workspace, read with the session: a Drive chat's is the hidden one, and its rows show "From Drive".
  'sessions/sessions.service.ts#writeChat RAW': { sites: 1, why: 'a chat\'s workspace re-read under its lock as the chat is written: a Drive chat\'s is the hidden one' },
  'sessions/sessions.service.ts#searchRows RAW': { sites: 1, why: 'a session row joined to its own workspace: a Drive chat\'s row shows in the session list' },
  'sessions/sessions.service.ts#openListProbe RAW': { sites: 1, why: 'a list row\'s freshness token hashes its own workspace; nothing is listed from it, and leaving it out would resend every Drive chat\'s row' },
  'workspaces/workspaces.service.ts#remove RAW': { sites: 1, why: 'the row re-read under its lock after `editable` already refused the hidden one as absent' },
  // Locks, counts and redaction.
  'runners/added-runners.service.ts#takeRunnersBack READ': { sites: 1, why: "the team's machines on the runners taken back, by runner, to lock their workspaces: every one that has a machine there" },
  'runners/added-runners.service.ts#takeRunnersBack RAW': { sites: 1, why: 'locks those workspaces by id before their machines go; not an owner-facing listing' },
  'runners/runner-deletion.ts#deleteRunnerWithWorkspaces RAW': { sites: 1, why: 'locks every affected workspace for runner removal, not an owner-facing listing' },
  'feishu/feishu-open-limits.ts#reserveOpenSlot RAW': { sites: 1, why: 'a Feishu open-access slot locked by the workspace the door already resolved without the hidden one' },
  'providers/provider-engine-migration.ts#lockUnit RAW': { sites: 1, why: 'a migration\'s lock over every row it may rewrite, hidden ones included' },
  'providers/provider-engine-migration.ts#aliasReferenceLines RAW': { sites: 1, why: 'a migration report over every row, hidden ones included' },
  'github/github-app-config.service.ts#settings READ': { sites: 1, why: 'an administrator\'s count of GitHub-cloned workspaces; the hidden one is none' },
  'github/pull-request-door.service.ts#sweepUntrackedBranches READ': { sites: 1, why: 'the GitHub repositories whose leftover landing branches the server deletes, a deleted workspace\'s among them; the hidden one has none' },
  'github/github-webhook.ts#knows READ': { sites: 1, why: 'whether a GitHub delivery names a known repository; the hidden one has none' },
};

/** The owner-facing reads the plan names (S6): each must filter the hidden workspace out. */
const OWNER_FACING: readonly string[] = [
  // Listings and pickers: GET /workspaces (and agent_list, which reads it), the Move panel, the import picker, the
  // wiki's workspace lists, Feishu's workspace card, the runner list's counts, a runner's delete card.
  'workspaces/workspaces.service.ts#list READ',
  'workspaces/workspaces.service.ts#reorder READ',
  'sessions/sessions.service.ts#moveTargets READ',
  'sessions/sessions.service.ts#importSession READ',
  'wiki/wiki-workspaces.ts#wikiChatChoices READ',
  'wiki/wiki-workspaces.ts#wikiSpaceWorkspaces READ',
  'wiki/wiki-workspaces.ts#wikiWorkspacesOfSpaces READ',
  'feishu/feishu-direct.service.ts#offerWorkspaces READ',
  'runner-api/runner-runners.controller.ts#listRunners RELATION',
  'runner-api/runner-delete-approval.ts#runnerToDelete READ',
  'tasks/reference-expansion.ts#describeMachine RELATION',
  'github/github-connection.service.ts#view READ',
  // The name-taken read, so the owner's own "Drive" folder is not made "Drive 2".
  'sessions/sessions.service.ts#createInNewWorkspace READ',
  // Lookups by a name or id an agent or the owner typed: @-names, delegate's workspace, a mention.
  'sessions/sessions.service.ts#resolveWorkspaceByName READ',
  'runner-api/subagent-remote.ts#chooseSubagentWorkspace READ',
  'tasks/tasks.service.ts#resolveMentionedWorkspaces READ',
  // The doors that store a workspace (S5): token confinement, schedules, Feishu, task assignees, a move.
  'auth/pat.service.ts#ownedWorkspaces READ',
  'schedules/schedules.service.ts#ownsWorkspace READ',
  'feishu/feishu-app.service.ts#saveAccess READ',
  'tasks/tasks.service.ts#assertPlanPreflight READ',
  'tasks/tasks.service.ts#assertPlanAuthorityUnchanged READ',
  'sessions/sessions.service.ts#lockMoveRows RAW',
  // The coordinator doors (S5) and the raw reads the plan names.
  'projects/projects.service.ts#lockLiveAgent RAW',
  'projects/projects.service.ts#rebindCoordinator RAW',
  'runners/attention-fix.ts#mostRecentWorkspaces RAW',
  'wiki/wiki-dossier.ts#ownerEnvLiterals RAW',
  // The claim: a Drive chat only to a runner declaring drive-chat-cwd/v1 (S7e).
  'queue/queue.service.ts#trySessionClaim RAW',
];

const PRISMA_READ = /\b(?:this\.prisma|prisma|tx|db|client|reader|this\.db)\.workspace(?:Machine)?\.(findMany|count)\(/g;
const RELATION = /\bworkspaces:\s*\{/g;
const RAW_OVER_WORKSPACE = /\b(?:FROM|JOIN)\s+"?workspace"?(?![A-Za-z0-9_"])/i;
const FILTERED = /VISIBLE_WORKSPACE|visibleWorkspaceSql\(|systemPurpose|system_purpose/;

const METHOD =
  /^ {2}(?:private |protected |public |static |readonly |abstract )*(?:async )?(?:\*)?([A-Za-z0-9_$]+)\s*[(<]/;
const FUNCTION =
  /^export (?:async )?function ([A-Za-z0-9_$]+)|^(?:async )?function ([A-Za-z0-9_$]+)|^export const ([A-Za-z0-9_$]+)\s*[=:]|^const ([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?\(/;
const NOT_A_METHOD = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'constructor', 'do', 'else', 'try']);

function sources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'test-support') sources(full, found);
    } else if (
      entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') && !entry.name.endsWith('.d.ts')
      && !entry.name.endsWith('.it.ts') && !entry.name.endsWith('.e2e.ts')
    ) {
      found.push(full);
    }
  }
  return found;
}

/** Comments blanked without moving a line: prose that names a read is no read. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((line) => (/^\s*(\/\/|\*)/.test(line) ? '' : line.replace(/(^|[^:])\/\/.*$/, '$1')))
    .join('\n');
}

/** The text from `open` (an opening bracket's index) to its match. */
function balanced(code: string, open: number): string {
  const pairs: Record<string, string> = { '(': ')', '{': '}', '[': ']' };
  const stack: string[] = [];
  let quote: string | null = null;
  for (let at = open; at < code.length; at += 1) {
    const ch = code[at];
    if (quote) {
      if (ch === '\\') at += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') quote = ch;
    else if (pairs[ch]) stack.push(pairs[ch]);
    else if (ch === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return code.slice(open, at + 1);
    }
  }
  return code.slice(open);
}

/** The template a `$queryRaw` on this offset opens, to its closing backtick, without its SQL comments. */
function rawStatement(code: string, from: number): string | null {
  const opening = /\$queryRaw(?:Unsafe)?\s*(?:<[^`()]*?>)?\s*(?:\(\s*(?:Prisma\.sql\s*)?)?`/y;
  opening.lastIndex = from;
  const tag = opening.exec(code);
  if (!tag) return null;
  let depth = 0;
  for (let at = tag.index + tag[0].length; at < code.length; at += 1) {
    if (code[at] === '{' && (depth > 0 || code[at - 1] === '$')) depth += 1;
    else if (code[at] === '}' && depth > 0) depth -= 1;
    else if (code[at] === '`' && depth === 0) return code.slice(from, at + 1).replace(/--[^\n]*/g, '');
  }
  return null;
}

interface Site {
  key: string;
  filtered: boolean;
}

/** Every read of the workspace table in the tree, keyed `file#method KIND`, with whether it filters the hidden one. */
function scan(): Site[] {
  const sites: Site[] = [];
  for (const file of sources(SRC).sort()) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    const raw = readFileSync(file, 'utf8');
    const code = withoutComments(raw);
    const lines = code.split('\n');
    const rawLines = raw.split('\n');
    // The method each line belongs to, and where its body starts: a `{ where }` names a variable the body defines.
    const methodAt: string[] = [];
    const bodyAt: number[] = [];
    let method = '(module)';
    let declaredAt = 0;
    let offset = 0;
    const lineStart: number[] = [];
    lines.forEach((line, index) => {
      lineStart.push(offset);
      offset += line.length + 1;
      const asMethod = METHOD.exec(rawLines[index]);
      if (asMethod && !NOT_A_METHOD.has(asMethod[1])) {
        method = asMethod[1];
        declaredAt = lineStart[index];
      } else {
        const asFunction = FUNCTION.exec(rawLines[index]);
        if (asFunction) {
          method = asFunction[1] ?? asFunction[2] ?? asFunction[3] ?? asFunction[4];
          declaredAt = lineStart[index];
        }
      }
      methodAt.push(method);
      bodyAt.push(declaredAt);
    });
    const lineOf = (at: number): number => {
      let lo = 0;
      let hi = lineStart.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStart[mid] <= at) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    };
    const record = (at: number, kind: Kind, text: string) => {
      const line = lineOf(at);
      let filtered = FILTERED.test(text);
      // `{ where }` or `where,` names a variable: the method's own definition of it decides.
      if (!filtered && /\bwhere\b\s*[,}]/.test(text)) {
        const body = code.slice(bodyAt[line], at);
        const definition = /\bconst where\s*=\s*\{[^;]*\}/.exec(body);
        filtered = !!definition && FILTERED.test(definition[0]);
      }
      sites.push({ key: `${rel}#${methodAt[line]} ${kind}`, filtered });
    };
    for (const hit of code.matchAll(PRISMA_READ)) {
      record(hit.index, 'READ', balanced(code, hit.index + hit[0].length - 1));
    }
    for (const hit of code.matchAll(RELATION)) {
      record(hit.index, 'RELATION', balanced(code, hit.index + hit[0].length - 1));
    }
    for (const hit of code.matchAll(/\$queryRaw/g)) {
      const statement = rawStatement(code, hit.index);
      if (statement && RAW_OVER_WORKSPACE.test(statement)) record(hit.index, 'RAW', statement);
    }
  }
  return sites;
}

const SITES = scan();

test('every read of the workspace table filters out the Drive-chat workspace, or is allowed to see it for a reason', () => {
  const unfiltered = new Map<string, number>();
  for (const site of SITES) {
    if (!site.filtered) unfiltered.set(site.key, (unfiltered.get(site.key) ?? 0) + 1);
  }
  const missing = [...unfiltered].filter(([key, n]) => ALLOWED[key]?.sites !== n).map(([key, n]) => `${key} (${n})`);
  assert.deepEqual(missing, [],
    'a read of workspace that neither filters the hidden Drive-chat workspace (VISIBLE_WORKSPACE, visibleWorkspaceSql, '
    + 'systemPurpose) nor is in ALLOWED with that many sites and a reason');
  const stale = Object.keys(ALLOWED).filter((key) => !unfiltered.has(key));
  assert.deepEqual(stale, [], 'an allowance no unfiltered read needs any more: take it out');
  for (const [key, allowed] of Object.entries(ALLOWED)) {
    assert.ok(allowed.why.trim().length > 20, `${key}: say why it may see the hidden workspace`);
  }
});

test('the owner-facing reads the plan names filter the Drive-chat workspace out, and none is allowed to see it', () => {
  const byKey = new Map<string, Site[]>();
  for (const site of SITES) byKey.set(site.key, [...(byKey.get(site.key) ?? []), site]);
  for (const key of OWNER_FACING) {
    const found = byKey.get(key) ?? [];
    assert.ok(found.length > 0, `${key}: no such read any more; the census has lost it`);
    assert.ok(found.every((site) => site.filtered), `${key}: an owner-facing read sees the hidden workspace`);
    assert.equal(ALLOWED[key], undefined, `${key} is owner-facing and may not be allowed`);
  }
});

test('the runner-facing reads keep seeing it: the runner runs its Drive chats there', () => {
  // runner-api.controller.ts's agents a runner serves and the directories it probes (the plan's :1989 and :2998).
  for (const key of ['runner-api/runner-api.controller.ts#me READ', 'runner-api/runner-api.controller.ts#reconcileHeartbeat READ']) {
    assert.ok(ALLOWED[key], `${key} is allowed to see the Drive-chat workspace`);
    assert.match(ALLOWED[key].why, /^runner-facing/, key);
    assert.ok(SITES.some((site) => site.key === key && !site.filtered), `${key} still sees it`);
  }
});
