/**
 * The topics and categories Orbit's own wiki space holds: what the articles' old seeding wrote into a space with no
 * topic, before space isolation (D2a, D3a) removed it and migration 2208 gave each row its category's title. No product
 * code writes these any more; the specs build "a space that has topics" from them, the shape Orbit's space has in
 * production, to hold that such a space keeps every row, category and path pattern (contract `articles.derivation`).
 */

/** The six categories the seeded rows are filed under, with the titles migration 2208 gave them, in the old order. */
export const ORBIT_SPACE_CATEGORIES = [
  { key: 'platform', title: 'Platform core' },
  { key: 'runner', title: 'Runner & engines' },
  { key: 'clients', title: 'Clients & UI' },
  { key: 'data', title: 'Data & backend' },
  { key: 'engineering', title: 'Engineering workflow' },
  { key: 'collaboration', title: 'Collaboration' },
] as const;

/** One topic as Orbit's space holds it. */
export interface OrbitSpaceTopic {
  slug: string;
  title: string;
  category: (typeof ORBIT_SPACE_CATEGORIES)[number]['key'];
  description: string;
  pathPrefixes: readonly string[];
}

/** The 22 topics, in the old directory's order, with the path patterns that file an entry under each. */
export const ORBIT_SPACE_TOPICS: readonly OrbitSpaceTopic[] = [
  {
    slug: 'sessions',
    title: 'Sessions',
    category: 'platform',
    description: 'Sessions: lifecycle, messages, turns, steer and interrupt, delivery, attachments, session merge and commit.',
    pathPrefixes: [
      'src/apiserver/src/sessions/',
      'src/apiserver/src/attachments/',
      'src/apiserver/src/link-previews/',
      'src/apiserver/src/session-tags/',
      'docs/session-',
    ],
  },
  {
    slug: 'tasks',
    title: 'Tasks & dispatch',
    category: 'platform',
    description: 'Tasks and task lists: completion criteria, acceptance, dependencies, dispatch, retries, evidence.',
    pathPrefixes: [
      'src/apiserver/src/tasks/',
      'src/apiserver/src/task-lists/',
      'docs/task-',
    ],
  },
  {
    slug: 'projects',
    title: 'Projects & landing',
    category: 'platform',
    description: 'Projects and coordinators: the integration line, landing and promotion to main, blockers, open items, the outcome reconciler.',
    pathPrefixes: [
      'src/apiserver/src/projects/',
      'src/apiserver/src/outcome-reconciler/',
      'src/apiserver/src/deadlock/',
      'scripts/outcome-reconciler',
      'scripts/project-',
      'docs/project-',
    ],
  },
  {
    slug: 'watches-wakeups',
    title: 'Watches & wakeups',
    category: 'platform',
    description: 'Watches, scheduled wakeups, awaits and the notifications they send to sessions.',
    pathPrefixes: [
      'src/apiserver/src/watches/',
      'contracts/watch',
      'docs/watch-',
    ],
  },
  {
    slug: 'wiki',
    title: 'Wiki',
    category: 'platform',
    description: 'The Orbit wiki itself: its contract, entries, review, maintenance and articles.',
    pathPrefixes: [
      'src/apiserver/src/wiki/',
      'src/apiserver/src/runner-api/runner-wiki',
      'src/runner-go/wiki',
      'src/web/src/pages/Wiki',
      'src/web/src/components/Wiki',
      'src/web/src/lib/wiki',
      'src/macos/OrbitKit/Sources/OrbitKit/Models/Wiki',
      'src/macos/OrbitKit/Sources/OrbitKit/App/Wiki',
      'src/macos/OrbitKit/Tests/OrbitKitTests/Wiki',
      'src/macos/OrbitApp/Sources/OrbitApp/Wiki',
      'src/macos/OrbitApp/Sources/OrbitApp/Views/Wiki',
      'contracts/wiki',
      'docs/wiki',
      'docs/mocks/wiki',
      'scripts/wiki-',
    ],
  },
  {
    slug: 'runner',
    title: 'Runner',
    category: 'runner',
    description: 'The Go runner daemon: claim and lease, background jobs, self-update, process management, and the runner door.',
    pathPrefixes: [
      'src/runner-go/',
      'src/apiserver/src/runner-api/',
      'src/apiserver/src/runners/',
    ],
  },
  {
    slug: 'engines-providers',
    title: 'Engines & model providers',
    category: 'runner',
    description: 'Coding engines and model providers: Claude Code, Codex, Kimi, OpenCode, vLLM, models, effort, quotas and rate limits.',
    pathPrefixes: [
      'src/apiserver/src/providers/',
      'src/apiserver/src/agents/',
      'src/runner-go/claude',
      'src/runner-go/codex',
      'src/runner-go/kimi',
      'src/runner-go/opencode',
      'src/runner-go/provider',
      'src/runner-go/model',
      'src/runner-go/effort',
      'src/runner-go/deepseek',
      'src/runner-go/engine',
      'src/runner-go/planusage',
    ],
  },
  {
    slug: 'agent-tooling',
    title: 'Agent tools & environment',
    category: 'runner',
    description: 'How agents work here: Bash tool quirks, MCP tools and the orbit CLI, subagents, context and the agents\' memory.',
    pathPrefixes: [
      'src/runner-go/mcp',
      'src/runner-go/agent_instructions',
      'src/runner-go/cli_',
      'src/runner-go/agent_cli',
      'src/runner-go/notify_cli',
      'src/runner-go/project_cli',
      'src/runner-go/session_cli',
      'src/runner-go/task_cli',
      'src/runner-go/token_cli',
      'src/runner-go/watch_cli',
    ],
  },
  {
    slug: 'web-client',
    title: 'Web client',
    category: 'clients',
    description: 'The web client: React, antd, vitest, layout.',
    pathPrefixes: [
      'src/web/',
    ],
  },
  {
    slug: 'apple-clients',
    title: 'iOS & macOS clients',
    category: 'clients',
    description: 'The iOS and macOS clients and OrbitKit: SwiftUI, Xcode, TestFlight builds.',
    pathPrefixes: [
      'src/macos/',
      'src/ios/',
      'OrbitKit/',
      'OrbitApp/',
      '*.swift',
    ],
  },
  {
    slug: 'realtime-push',
    title: 'Realtime streams & push',
    category: 'clients',
    description: 'Realtime streams, server-sent events and push notifications.',
    pathPrefixes: [
      'src/apiserver/src/realtime/',
      'src/apiserver/src/push/',
      'src/apiserver/src/events/',
      'docs/realtime-',
    ],
  },
  {
    slug: 'ui-design',
    title: 'UI design',
    category: 'clients',
    description: 'UI and UX design: mockups, screenshots, layout rules, the copy in the UI.',
    pathPrefixes: [
      'docs/mocks/',
      'docs/ux/',
    ],
  },
  {
    slug: 'database',
    title: 'Database & Prisma',
    category: 'data',
    description: 'PostgreSQL and Prisma: schema, migrations, queries, performance, locks, backups, the write inventory.',
    pathPrefixes: [
      'src/apiserver/prisma/',
      'prisma/',
      'src/apiserver/src/prisma/',
      'src/apiserver/src/common/db-write-inventory',
      'src/apiserver/src/common/transaction-retry',
      'src/apiserver/src/common/lock-order',
      'docs/postgres-',
      'docs/db-write-audit',
      'scripts/pg-',
      'scripts/sync-db-trigger-inventory',
      '*.sql',
      '*.prisma',
    ],
  },
  {
    slug: 'auth-workspaces',
    title: 'Accounts & workspaces',
    category: 'data',
    description: 'Auth, users, accounts, workspaces, share links and permissions.',
    pathPrefixes: [
      'src/apiserver/src/auth/',
      'src/apiserver/src/users/',
      'src/apiserver/src/share-links/',
      'src/apiserver/src/workspaces/',
      'docs/share-links-',
    ],
  },
  {
    slug: 'shared-contracts',
    title: 'Shared package & contracts',
    category: 'data',
    description: 'The shared package and the contracts: codecs, ids, protocol definitions.',
    pathPrefixes: [
      'src/shared/',
      'contracts/',
      'src/apiserver/src/common/public-id',
    ],
  },
  {
    slug: 'security',
    title: 'Security & secrets',
    category: 'data',
    description: 'Secrets, keys, redaction and the handling of credentials.',
    pathPrefixes: [
      'src/apiserver/src/common/secret',
      'docs/dependency-security',
    ],
  },
  {
    slug: 'git-worktrees',
    title: 'Git & worktrees',
    category: 'engineering',
    description: 'Git and worktrees: branches, merges, rebases, cherry-picks, stash, worktree overlays and node_modules.',
    pathPrefixes: [
      'src/runner-go/worktree',
      'src/runner-go/git',
      'src/runner-go/merge',
      'src/runner-go/integrate',
      'src/runner-go/repohealth',
      'scripts/worktree-overlay',
    ],
  },
  {
    slug: 'testing',
    title: 'Testing',
    category: 'engineering',
    description: 'Tests: pg specs, node:test, vitest, go test, fixtures, flakes and acceptance scripts.',
    pathPrefixes: [
      'scripts/run-pg-spec',
      'scripts/acceptance/',
      'scripts/pg-matrix-',
      'scripts/executable-acceptance-',
      'src/apiserver/src/test-support/',
      'test/',
      '*_test.go',
      '*.spec.ts',
      '*.test.ts',
      '*.test.tsx',
    ],
  },
  {
    slug: 'ci-release',
    title: 'CI & releases',
    category: 'engineering',
    description: 'CI and releases: GitHub Actions, tags, versions, signing, notarization, TestFlight.',
    pathPrefixes: [
      '.github/',
      'scripts/ci/',
      'scripts/build-binaries',
      'scripts/runner-release',
      '.claude/skills/release/',
      'src/runner-go/selfupdate',
      'package.json',
      'package-lock.json',
    ],
  },
  {
    slug: 'deploy-ops',
    title: 'Deployment & operations',
    category: 'engineering',
    description: 'Deployment and the host: docker compose, upgrade, gateway, disk, memory, systemd, logs.',
    pathPrefixes: [
      'docker-compose',
      'gateway/',
      '.claude/skills/upgrade/',
      'scripts/image-boot',
      'docs/self-hosting',
      'src/runner-go/hostd',
      '*Dockerfile',
    ],
  },
  {
    slug: 'observability',
    title: 'Observability',
    category: 'engineering',
    description: 'Metrics, logs, dashboards and diagnosing production incidents.',
    pathPrefixes: [
      'src/apiserver/src/metrics/',
      'src/apiserver/src/health/',
    ],
  },
  {
    slug: 'workflow-owner',
    title: 'Working with the owner',
    category: 'collaboration',
    description: 'How the owner wants work done: communication, language, confirmations, scope, reporting.',
    pathPrefixes: [
      'docs/human-only-authority',
      'CLAUDE.md',
      'AGENTS.md',
    ],
  },
];

/** The rows `ORBIT_SPACE_TOPICS` are in a space: what a spec inserts to stand for Orbit's space. */
export function orbitSpaceTopicRows(ownerId: string, spaceId: string): Array<{
  ownerId: string;
  spaceId: string;
  slug: string;
  title: string;
  description: string;
  category: string;
  categoryTitle: string;
  pathPrefixes: string[];
}> {
  return ORBIT_SPACE_TOPICS.map((topic) => ({
    ownerId,
    spaceId,
    slug: topic.slug,
    title: topic.title,
    description: topic.description,
    category: topic.category,
    categoryTitle: ORBIT_SPACE_CATEGORIES.find((c) => c.key === topic.category)!.title,
    pathPrefixes: [...topic.pathPrefixes],
  }));
}
