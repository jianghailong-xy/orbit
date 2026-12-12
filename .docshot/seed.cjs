// seed.cjs <prisma-client.js> — one runner, one workspace and one finished worktree session for DOCSHOT_EMAIL: a branch
// with three commits, three changed files and their patches, as a runner would have reported them.
const { randomUUID } = require('node:crypto');
const { prismaClientFor } = require(process.argv[2]);
const login = (n) => [
  '@@ -36,9 +36,14 @@ export function LoginPage() {',
  '   const params = useSearchParams();',
  '   const navigate = useNavigate();',
  '   useEffect(() => {',
  '     if (!user) return;',
  "-    navigate('/');",
  "+    const next = params.get('next') ?? '/';",
  '+    // Only a path on this site: an absolute URL would leave Orbit.',
  "+    navigate(safeNext(next), { replace: true });",
  '   }, [user, params, navigate]);',
  ' ',
  '   return (',
  '     <AuthLayout title="Sign in">',
].join('\n');
const redirect = [
  '@@ -0,0 +1,9 @@',
  "+/** A next= value that stays on this site, else the home page. */",
  '+export function safeNext(next: string): string {',
  "+  if (!next.startsWith('/') || next.startsWith('//')) return '/';",
  '+  try {',
  "+    return new URL(next, 'https://orbit.invalid').pathname;",
  '+  } catch {',
  "+    return '/';",
  '+  }',
  '+}',
].join('\n');
const test = [
  '@@ -12,6 +12,16 @@ describe(\'LoginPage\', () => {',
  "   it('signs in', async () => {",
  '     await signIn();',
  '   });',
  '+',
  "+  it('returns to the page that asked', async () => {",
  "+    await signIn({ next: '/projects/abc' });",
  "+    expect(location.pathname).toBe('/projects/abc');",
  '+  });',
  '+',
  "+  it('never leaves the site', async () => {",
  "+    await signIn({ next: 'https://evil.example' });",
  "+    expect(location.pathname).toBe('/');",
  '+  });',
  ' });',
].join('\n');
(async () => {
  const db = prismaClientFor(process.env.DATABASE_URL);
  const owner = await db.user.findFirstOrThrow({ where: { email: process.env.DOCSHOT_EMAIL } });
  const ownerId = owner.id;
  const runnerId = randomUUID(), workspaceId = randomUUID(), sessionId = randomUUID();
  await db.runner.create({ data: { id: runnerId, ownerId, name: 'mac-mini', tokenHash: randomUUID(), status: 'ONLINE' } });
  await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: 'Orbit', workDir: '/repo' } });
  const now = Date.now();
  const at = (min) => new Date(now - min * 60e3);
  const files = [
    { path: 'src/web/src/auth/LoginPage.tsx', additions: 3, deletions: 1, status: 'M' },
    { path: 'src/web/src/auth/redirect.ts', additions: 9, deletions: 0, status: 'A' },
    { path: 'src/web/src/auth/LoginPage.test.tsx', additions: 10, deletions: 0, status: 'M' },
  ];
  const commits = [
    { sha: 'a41c9e2f0b7d4c1e9a8b7c6d5e4f3a2b1c0d9e8f', subject: 'Redirect after sign-in to the page that asked',
      body: 'The login page always went home. It now follows next= when that is a path on this site.',
      committedAt: at(4).toISOString(), files: [files[0], files[1]].map(({ status, ...f }) => f) },
    { sha: '77d01b3e2c1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b', subject: 'Test the redirect after sign-in',
      committedAt: at(21).toISOString(), files: [files[2]].map(({ status, ...f }) => f) },
    { sha: '0c9f5aa1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7', subject: 'Keep next= through the OAuth round trip',
      committedAt: at(64).toISOString(), files: [{ path: 'src/web/src/auth/LoginPage.tsx', additions: 1, deletions: 0 }] },
  ];
  await db.session.create({ data: {
    id: sessionId, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId,
    title: 'Fix login redirect', prompt: 'Fix login redirect', turnState: null,
    finishedAt: at(3), createdAt: at(70), lastTurnAt: at(3), listedAt: at(3),
    branch: 'orbit/fix-login-redirect-3fa2', baseSha: 'f00dbabe00000000000000000000000000000000',
    isolationStatus: 'worktree', worktreeDirty: false, changedFiles: files, branchCommits: commits,
  } });
  await db.sessionDiff.create({ data: { sessionId, patches: [
    { path: files[0].path, patch: login() }, { path: files[1].path, patch: redirect }, { path: files[2].path, patch: test },
  ] } });
  console.log('seeded', ownerId, workspaceId, sessionId);
  await db.$disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
