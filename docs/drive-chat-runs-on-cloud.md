# Drive chat runs on Orbit Cloud, in /home/orbit

**Status:** owner agreed 2026-12-01 to every recommendation below. Revision 2 folds in the review by Claude Fable 5.2
(SubAgent run 3579ciJhPByK5fcJW3sHi, verdict "sound with changes"). Two points wait on the owner (marked **Owner**).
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
   `/home/orbit` (**Owner**, see Open points). No picker and no memory of a last workspace.
2. The system workspace is one per owner, made by the server on the first Drive chat. It is hidden from every
   workspace/agent listing and picker, takes no session except a Drive chat, and cannot be edited, reordered or deleted
   through the API. Its sessions still show in the session list tagged "From Drive" and open normally.
3. **When the Cloud runner cannot take the chat**, the panel says why instead of falling back to another machine, and
   `POST /api/drive/chats` answers 409 with a code per state:
   - `DRIVE_CHAT_CLOUD_OFF`: managed runners are switched off on this server (`managed-runner-gate.ts`) (**Owner**).
   - `DRIVE_CHAT_CLOUD_UNAVAILABLE`: not eligible, account disabled, or the mapping is deleted (`ensure` will not
     recreate it, `managed-runner.service.ts:222`): "Drive chat needs Orbit Cloud, which is not available for this
     account", no button.
   - `DRIVE_CHAT_CLOUD_FAILED`: FAILED, fencing or waiting for capacity, refused as session resume is
     (`managedRunnerFailedRefusal`, `sessions.service.ts:12203`), with the runner's state.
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
    `schema.prisma:1965`). Migration numbered after a collision scan of main, `project/*` and pushed `orbit/*`;
    registered in the db-write-inventory judgment ledger. No new foreign key: the row cascades from its runner and the
    account purge deletes by owner (`account-purge.ts:236`).
S2. `DriveChatService.cloudWorkspace(ownerId)`: read the managed mapping and map its state to Rule 3; then find the
    owner's `DRIVE_CHAT` workspace, or `prisma.workspace.create` it outside any transaction (`name` "Drive",
    `runnerId` the managed runner's runner, `workDir` `/home/orbit`, `autoCreateWorkDir`, `enableWorktree` and
    `autoInitGit` false), catching P2002 and re-reading. A row left by a create that then fails is harmless: it is the
    row the next chat uses. The managed runner's runner row is unique and never deleted, so there is no "runner
    replaced" case.
S3. `create` **accepts and ignores** `workspaceId`: every shipped client sends it on every create
    (`WikiChatPanel.tsx:1021`, Android `DriveChat.kt:200`, `WikiChatModel.swift:643`). Drop `defaultWorkspace`,
    `LAST_CHAT`, the `chooseWorkspace` 400 and its copy.
S4. `GET /api/drive/chats` never writes. `workspace` is the system workspace's view when it exists, else null;
    a new `cloud: { state, runner, online, runnerId, reason? }` always says whether a chat can start and why not;
    the view carries what the composer needs from a workspace row (`runnerId`, provider/model/effort seed, see C1).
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
S7. Guidance: `driveChatGuidance(true)` says `~/Drive`, not `~/Files`. It is always `true` for new chats; the `false`
    branch stays for old chats on other machines.
S8. First-session guard: `assertManagedFirstSessionRuntime` counts any conversation on the runner
    (`managed-runner-supply.ts:226`); add `opened_by = 'PERSON'`, as the provider seed does
    (`workspace-provider.ts:139`), so a Drive chat does not use up the owner's first-session check.
S9. Specs:
    - Census spec over Prisma reads, `$queryRaw` over `workspace` and `workspaces:` relation selects, with the runtime
      allowlist.
    - A pg spec for: the first chat makes the workspace; a second chat and a racing pair reuse it; each Rule 3 state;
      an asleep runner gets a queued chat; listings, `agent_list` and the name-taken read do not see it; every door in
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
    Swift and Kotlin) and reads S4's view. The shared panel keeps its picker for the Wiki chat. Each client gets a test
    of the composer and of the session page opened from the session list, on a hidden workspace.
C2. Draw the C0 frames from `cloud.state`.
C3. After the change: one image per client showing web, before and after, plus what still differs.

## Order and tasks

1. Server, S1–S9 (one task). Verify: new specs and the census green, apiserver build.
2. C0 board, then the owner's OK.
3. C1–C3 on web, then macOS/iOS, then Android: three tasks, each depending on 1 and 2.

## Open points (owner)

- **O1. Servers with Orbit Cloud switched off (self-hosted).** Today Drive chat works there through the `drive_*` tools
  on any machine. Under Rule 1 it would stop. Recommendation: when the gate is off, keep today's behaviour (the
  owner's workspaces, the drive through tools) and apply this plan only where Orbit Cloud exists.
- **O2. `/home/orbit` as the working directory.** It works, because worktrees are off and the directory always
  exists. But a home is not a file root for the runner (`src/runner-go/file_tools.go:536-576`), so "put ~/proj/out.pdf
  in Drive" is refused. It also puts the runner's config, every repository and the engines' credentials inside the
  directory that edit-allowing modes treat as fair game. Recommendation: `/home/orbit/drive-chat`, a folder made by
  the existing `newFolder` path. `~/Drive` stays reachable at `../Drive` and as `~/Drive`.
