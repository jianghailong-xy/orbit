# Drive chat runs on Orbit Cloud, in /home/orbit/Drive

**Status:** owner agreed 2026-12-01 to every recommendation below. Revision 2 folds in the review by Claude Fable 5.2
(SubAgent run 3579ciJhPByK5fcJW3sHi, verdict "sound with changes"). Revision 3 records the owner's rulings O1 and O2
(2026-12-01): no Cloud, no Drive chat; the chat works in the drive itself. Revision 4 folds in Fable's second review
(run 3579puK9y67kpfm4MiBQT) and the owner's ask for startup guidance that keeps temporary files out of the drive
(Appendix A).
Part of project "Drive chat" (board `docs/mocks/drive-chat/01-board.html`). Replaces owner decision Q3 A of that
project ("remember the last Drive-chat workspace, Orbit Cloud the first time").

## Problem

A new Drive chat asks "Choose where Drive chats run" and lists every workspace on every machine. The server's default
(`DriveChatService.defaultWorkspace`, `src/apiserver/src/drive/drive-chat.ts:183`) is the last Drive chat's workspace,
else the managed runner's `defaultWorkspace`. Since migration 0930 (`docs/managed-runner-no-default-workspace.md`) the
managed runner makes no default workspace and nothing writes that column, so for most accounts both are empty and the
picker shows. The choice is not a real one: only an Orbit Cloud runner mounts the drive, at `/home/orbit/Drive`
(`src/runner-go/local_file.go:33`); elsewhere the agent works through the `drive_*` tools alone.

Also found: the shipped guidance (`driveChatGuidance(true)`, `src/shared/src/driveChat.ts:62`) tells the agent the
drive is at `~/Files`, a stale link the runner deletes (`local_file.go:36`). Fixed in S7.

## Rule

1. Every **new** Drive chat runs on the owner's Orbit Cloud runner, in a hidden system workspace whose `workDir` is
   `/home/orbit/Drive`, the mounted drive (owner O2). No picker and no memory of a last workspace.
2. The system workspace is one per owner, made by the server on the first Drive chat. It is hidden from every
   workspace/agent listing and picker, takes no session except a Drive chat, and cannot be edited, reordered or deleted
   through the API. Its sessions still show in the session list tagged "From Drive" and open normally.
3. **When the Cloud runner cannot take the chat**, the panel says why instead of falling back to another machine, and
   `POST /api/drive/chats` answers 409 with a code per state:
   - `DRIVE_CHAT_CLOUD_OFF`: managed runners are switched off on this server (`managed-runner-gate.ts`): "Drive chat
     is not available on this server", no button (owner O1, 2026-12-01).
   - `DRIVE_CHAT_CLOUD_UNAVAILABLE`: not eligible, account disabled, the mapping deleted (`ensure` will not
     recreate it, `managed-runner.service.ts:222`), or the gate on with no usable runtime (`managed: false`,
     `managed-runner-demand.ts:80`): "Drive chat needs Orbit Cloud, which is not available for this account", no
     button.
   - `DRIVE_CHAT_CLOUD_FAILED`: exactly `managed && !comingBack` (`managed-runner-demand.ts:58-65`): FAILED with no
     next try, fencing, or being deleted, refused as session resume is (`managedRunnerFailedRefusal`,
     `sessions.service.ts:12203`), with the runner's state. Waiting for capacity and FAILED with a retry scheduled
     come back by themselves and queue under Rule 4.
   - `MODEL_UNAVAILABLE` (existing, `managed-runner-supply.ts:197`): no signed-in engine and no key; the panel links to
     adding one.
   - Not yet provisioned (rare: the mapping is made at sign-in): "Set up Orbit Cloud" opens the existing setup.
4. **Asleep or waking:** the chat is created and its first message queues and wakes the runner, as today.
5. **Existing chats** keep their workspaces and keep working.
6. The Wiki chat is unchanged.

## Server

S1. Schema: `Workspace.systemPurpose String?`, CHECK `system_purpose IS NULL OR (system_purpose = 'DRIVE_CHAT' AND
    runner_id IS NOT NULL)`, and a partial unique index on `(owner_id, system_purpose) WHERE system_purpose IS NOT NULL
    AND deleted_at IS NULL`. Prisma cannot express it, so it lives in the migration with a schema comment (precedent
    `schema.prisma:1965`). Migration numbered after a collision scan of main, `project/*` and pushed `orbit/*`.
    No new foreign key: the row cascades from its runner and the
    account purge deletes by owner (`account-purge.ts:236`).
S2. `DriveChatService.cloudWorkspace(ownerId)`: read the managed mapping and map its state to Rule 3; then find the
    owner's `DRIVE_CHAT` workspace, or `prisma.workspace.create` it outside any transaction (`name` "Drive",
    `runnerId` the managed runner's runner, `workDir` `/home/orbit/Drive`, `autoCreateWorkDir`, `enableWorktree`
    and `autoInitGit` false), catching P2002 and re-reading. A row left by a create that then fails is harmless: it is the
    row the next chat uses. The managed runner's runner row is unique and never deleted, so there is no "runner
    replaced" case. The new `workspace.create` write site is declared in `src/apiserver/src/common/db-write-inventory.ts`
    (`db-write-inventory.spec.ts` scans `MODEL_WRITE`).
S3. `create` **accepts and ignores** `workspaceId`: every shipped client sends it on every create
    (`WikiChatPanel.tsx:1021`, Android `DriveChat.kt:200`, `WikiChatModel.swift:643`). Drop `defaultWorkspace`,
    `LAST_CHAT`, the `chooseWorkspace` 400 and its copy.
S4. `GET /api/drive/chats` never writes. `workspace` is the system workspace's view when it exists, else null;
    a new `cloud: { state, runner, online, runnerId, reason?, seed }` is always present and says whether a chat can
    start and why not. `seed` is the provider/model/effort the composer needs (`WikiChatPanel.tsx:970-976`),
    computed from the managed runner as `lastProviderByWorkspace` does for an empty workspace
    (`workspace-provider.ts:145-151`), so the very first chat has it too. `workspace` needs only `id` and `name`.
    Shipped clients, when Cloud cannot take the chat, see `workspace: null`, show their old picker, send the pick and
    get the 409 with the server's words. Accepted, and covered in S9.
    `workspaceFrom` stays as `'ORBIT_CLOUD'` for one release for older clients, then goes.
S5. One door for sessions: `SessionsService.create` refuses a workspace with `systemPurpose` unless the session is a
    Drive chat. The same refusal at task assignee, schedules (`schedules.service.ts:1406`), Feishu
    (`feishu-app.service.ts:257`, `feishu-direct.service.ts:221/341/409`), project coordinator, PAT confinement
    (`pat.service.ts:368`) and `session_move`.
S6. Hidden from listings: one helper `VISIBLE_WORKSPACE = { deletedAt: null, systemPurpose: null }` for every
    owner-facing read: the 39 `workspace.findMany`/`count` sites, raw SQL over `workspace` (`sessions.service.ts:4993`,
    `:4025`, `conditions.service.ts:539`, `wiki-dossier.ts:436`, `attention-fix.ts:161`), relation reads
    (`runner-runners.controller.ts:66`, `runner-delete-approval.ts:88`, `reference-expansion.ts:428`) and the
    name-taken read (`sessions.service.ts:2405`, so an owner's own "Drive" folder is not renamed "Drive 2"). Runner-facing
    reads (`runner-api.controller.ts:1989`, `:2998`) are allowlisted and keep seeing it. Write doors refuse it as
    absent: PATCH/DELETE, `agent_update`/`agent_delete`, reorder (`workspaces.service.ts:270`), permission-rule routes
    (`:583`, `:596`), the runner's workspace approval door and restore.
S7. Startup guidance (owner ask, 2026-12-01): the agent is told at start where it is and what not to do there, so it
    writes no temporary files in `/home/orbit/Drive`. `driveChatGuidance(true)` becomes the text in Appendix A. It
    goes with the chat's first message, as today, and the server's digest (`drive-chat-notes.ts:51-57`) re-sends it
    to every open chat on its next message once the text changes. The `false` branch stays for old chats on other
    machines. `~/Files` is corrected to `~/Drive` everywhere it is still written: `drive-chat-notes.ts:31` and `:78`,
    and design §5.8, §5.9 and §7.2. Spec: the text reaches a new chat's first turn and an open chat's next turn.
S7a. Runner, Drive not mounted. Today a missing workDir is created (`setupCheckout`, `worktree.go:849-855`), so:
    with no link the chat runs in a plain local `/home/orbit/Drive`; with a dangling link the engine fails on chdir;
    with the mount point present but FUSE gone it runs in the empty directory underneath. Change: for a claim whose
    workDir resolves to `driveMountPath`, require `driveMounted()` (mountinfo, `local_file.go:88`) before
    `setupCheckout`, never mkdir it, and fail the turn with "Drive is not mounted on Orbit Cloud right now". Runner
    tests: no link, dangling link, unmounted mount point, `ENOTCONN`.
S7b. Runner, remount. A process whose cwd is inside the mount keeps the dead mount after a daemon or plugin restart
    and gets `ENOTCONN` (design §7.2). Long-lived engines and background jobs start with `cmd.Dir = execDir`
    (`claude_spawn.go:255`, `codex_appserver.go:1369`, `kimi_acp.go:608`, `background.go:691`). Change: the runner
    records the mount's identity (mountinfo mount id) when it starts a Drive chat's engine; at the next turn, if it
    changed, it ends the engine and resumes the conversation in a fresh one. A turn in flight during a remount fails
    with the S7a message. For Cursor, bind the mount's parent, not the mount (`cursor_sandbox.go:41-53`). Tests: the
    design's row 56 with the cwd inside the drive, per engine.
S7c. Runner, no project config from the drive. Engines load project settings and instructions from their cwd, so a
    `.claude/settings.json`, `.mcp.json`, `CLAUDE.md`, `AGENTS.md` or `.cursor/rules` at the Drive's top level
    (uploaded, synced, or written by another session) would become hooks, allow-rules, MCP servers or instructions
    for every Drive chat. Change: a Drive-chat session flag the runner reads; Claude launches with
    `--setting-sources user` (user settings stay, project and local go; next to the check-only switch at
    `claude_spawn.go:137-140`), and each other engine with its own equivalent, checked per engine (Codex project docs,
    Cursor rules, Kimi, OpenCode). An engine with no way to ignore its cwd's config is not offered for Drive chats:
    create answers 409 `DRIVE_CHAT_ENGINE_UNSUPPORTED` and the composer leaves it out. Tests: a hook file and an
    instructions file at the Drive root neither run nor load, per engine.
S7d. Runner, probes. The heartbeat probe runs `git rev-parse` and `statfs` on the workDir (`agent_dir_probe.go:136-171`).
    Over the drive it would report a top-level `.git` as the workspace's repository and the Drive quota as free disk,
    so a full quota would hold every new Drive chat as `disk_below_floor` (`runner-disk-gate.ts:22-32`). A hung mount
    could also stall the probe, which is single-flight for the whole runner (`agent_dir_probe.go:12-14`). Change: the
    runner skips the git and statfs probes for a workDir on the drive; the server ignores `isGit`/`repoUrl`/free-bytes
    reports and skips the disk gate for a `systemPurpose` workspace, which also covers runners not yet updated. Spec
    and runner test.
S8. First-session guard: `assertManagedFirstSessionRuntime` counts any conversation on the runner
    (`managed-runner-supply.ts:226`); add `opened_by = 'PERSON'`, as the provider seed does
    (`workspace-provider.ts:139`), so a Drive chat does not use up the owner's first-session check.
S9. Specs:
    - Census spec over Prisma reads, `$queryRaw` over `workspace` and `workspaces:` relation selects, with the runtime
      allowlist.
    - A pg spec for: the first chat makes the workspace; a second chat and a racing pair reuse it; each Rule 3 state;
      an asleep runner and a runner waiting for capacity get a queued chat; a shipped client's pick when Cloud cannot
      take the chat gets the 409; listings, `agent_list` and the name-taken read do not see it; every door in
      S5 refuses it; old chats on other workspaces still open; a body with `workspaceId` still lands on Cloud.
    - `drive-chat.pg.spec.ts` and `drive-chat-mount.pg.spec.ts` reseed through a managed mapping instead of naming a
      workspace.
    - Error codes are added wherever `DRIVE_CHAT_WORKSPACE_REQUIRED` is listed now.

## Clients (web, macOS/iOS, Android)

C0. Board first, `docs/mocks/drive-chat/02-runs-on-cloud.html/.png`: before shots of today's picker on all three
    clients, and frames for:
    (a) an empty chat with a read-only "Runs on Orbit Cloud" line (`DRIVE_CHAT_COPY.runsIn`);
    (b) one frame per Rule 3 state;
    (c) Cloud asleep, with the first message sending.
    The owner OKs the board before any view code.
C1. Remove the Drive chat's picker, the `choices` plumbing and `chooseWorkspace` (`driveChat.ts:28`,
    `DriveChatLogic.swift:19`, `DriveChat.kt:176`, `DriveChatHost.tsx`) and their parity tests. The composer stops
    reading the workspace row from `GET /workspaces` for a Drive chat (`WikiChatPanel.tsx:970-976`; same check in
    Swift and Kotlin) and reads S4's `cloud.seed`. The Swift and Kotlin decoders and fixtures take the new `cloud`
    field. The shared panel keeps its picker for the Wiki chat. Each client gets a test
    of the composer and of the session page opened from the session list, on a hidden workspace.
C2. Draw the C0 frames from `cloud.state`.
C3. After the change: one image per client showing web, before and after, plus what still differs.

## Order and tasks

1. Server and runner, S1–S9 with S7a–S7d (one task; the runner part ships with a runner release). Verify: new specs and the census green, the runner test for S7a,
   apiserver build, `go build`, `go vet`.
2. C0 board, then the owner's OK.
3. C1–C3 on web, then macOS/iOS, then Android: three tasks, each depending on 1 and 2.

## Owner rulings

- **O1 (2026-12-01):** where Orbit Cloud is switched off, Drive chat reads "not available on this server", no button.
  It does not fall back to the owner's own workspaces.
- **O2 (2026-12-01):** the chat works in `/home/orbit/Drive`, the mounted drive, not `/home/orbit` or a folder of its
  own. Consequences taken into the plan:
  - The cwd is a usable file root (its real path `/run/orbit-drive/drive` is no home), and the drive is already in
    every engine's grant.
  - An engine's direct edit in the cwd is a mount write. On Kubernetes it is attributed to the chat and held to its
    rules (design §5.8). On Docker it counts as the chat's only when the chat is the runner's only live session;
    otherwise it belongs to no session and escapes Undo. So the guidance keeps "change through `drive_*`" (S7).
  - The drive's top-level files could act as engine configuration: closed by S7c.
  - A mount restart breaks the engine's cwd: recovered by S7b.
  - The heartbeat probes would read the drive as a repository and its quota as disk: closed by S7d.
  - Scratch files the agent writes in the cwd would show in the owner's Drive (S7).
  - Engines that index or search their cwd do so over FUSE; a large drive makes that slower than on local disk.
    Accepted.

## Appendix A: the startup guidance (draft of `driveChatGuidance(true)`)

One line per item, sent in the `<orbit_drive_chat>` note with the chat's first message. Lines 1–5 and 9 are
today's text, unchanged. Lines 6–8 replace today's `onCloud` line.

1. You are in a Drive chat: the owner talks to you from their Orbit Drive to find, sort, rename, move and trash files,
   and to ask what files say.
2. The owner's words in this chat are their authorisation: when they ask for it, move, rename, make new folders and
   move items to Trash without asking again.
3. Never overwrite a file with a same-named one. When a move, a rename or a new file would take a name that is
   already used, stop and ask the owner instead: name both files (path, size, when each was last changed) and say
   which you recommend, keeping both under different names included.
4. Trash is invisible to you: you cannot list, read or restore what is in it. The owner restores from Trash in Drive.
5. Do not make share links: sharing is the owner's, in Drive.
6. Your working directory is /home/orbit/Drive (also ~/Drive): it is the owner's Drive itself, mounted from Orbit
   Cloud, and everything in it is the owner's. Read it with ordinary commands (ls, cat, grep, find).
7. Make every change to the drive with the drive_* tools, never with file commands or your own edit and write tools
   on ~/Drive: a new folder, a move, a rename, a move to Trash and new content for a file all go through drive_move,
   drive_put or drive_delete (drive_move and drive_put make the folders their destination needs). Only those changes
   are kept together for the owner to undo. A direct write may be refused with "File exists", "Disk quota exceeded"
   or a refusal to write inside an existing file; when it is, use the drive_* tool instead.
8. Never create temporary, scratch or intermediate files in ~/Drive, not even briefly: every file there shows in the
   owner's Drive at once and counts toward this turn's change limit. Put them in /tmp, and put any file you produce
   for the owner in the drive with drive_put.
9. Each of the owner's messages may come with the folder they have open and the items they selected: read those as
   what "here" and "these" mean.
