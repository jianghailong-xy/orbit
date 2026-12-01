# Drive chat runs on Orbit Cloud, in /home/orbit

**Status:** owner agreed 2026-12-01 to every recommendation below; plan under review before any code.
Part of project "Drive chat" (board `docs/mocks/drive-chat/01-board.html`). Replaces owner decision Q3 A of that
project ("remember the last Drive-chat workspace, Orbit Cloud the first time").

## Problem

A new Drive chat asks "Choose where Drive chats run" and lists every workspace on every machine. The server's default
(`DriveChatService.defaultWorkspace`, `src/apiserver/src/drive/drive-chat.ts:183`) is the last Drive chat's workspace,
else the managed runner's `defaultWorkspace`. Since migration 0930 (`docs/managed-runner-no-default-workspace.md`) the
managed runner makes no default workspace and nothing writes that column, so for most accounts both are empty and the
picker shows. The choice is also not a real one: only an Orbit Cloud runner mounts the drive at `~/Files`; elsewhere
the agent works through the `drive_*` tools alone.

## Rule

1. Every **new** Drive chat runs on the owner's Orbit Cloud runner, in a workspace whose `workDir` is `/home/orbit`
   (the image's home, `MANAGED_RUNNER_HOME`; the drive is at `/home/orbit/Files`). No picker, no memory of a last
   workspace, no `workspaceId` from the client.
2. That workspace is a **system workspace**, one per owner, found or made by the server on the first Drive chat.
   It is hidden from every workspace/agent listing and picker, and cannot be renamed, edited or deleted through the
   API. Its sessions still show in the session list, tagged "From Drive".
3. **No Cloud runner** (never provisioned, or `desiredState = DELETED`): no fallback to another machine. The chat
   panel reads "Drive chat runs on Orbit Cloud" with a **Set up Orbit Cloud** button that opens the existing Orbit
   Cloud setup. `POST /api/drive/chats` answers 409 `DRIVE_CHAT_NEEDS_CLOUD`.
4. **Cloud runner asleep or waking:** the chat is created and its first message queues and wakes the runner, as for
   any Orbit Cloud session today.
5. **Existing chats** keep their workspaces and keep working; history opens them as now.
6. The Wiki chat is unchanged.

## Server

S1. Schema: `Workspace.systemPurpose String?` (`'DRIVE_CHAT'` or null), with a partial unique index on
    `(owner_id, system_purpose) WHERE system_purpose IS NOT NULL AND deleted_at IS NULL`, so racing first chats make
    one row. New migration numbered after a scan of main, `project/*` and pushed `orbit/*` for collisions.
S2. `DriveChatService.cloudWorkspace(ownerId)`: read the live managed runner (else throw `DRIVE_CHAT_NEEDS_CLOUD`),
    then find the owner's `DRIVE_CHAT` system workspace on that runner, or create it (`name` "Drive", `runnerId` the
    managed runner's runner, `workDir` `/home/orbit`) with `ON CONFLICT DO NOTHING` + re-read. If the owner's system
    workspace points at another runner (a runner replaced), soft-delete it and make a new one.
S3. `create`: drop `workspaceId` (a request that still sends one gets 400 "Drive chats run on Orbit Cloud"; older
    clients send it only after a pick, which the new server never asks for). Drop `defaultWorkspace`, `LAST_CHAT`,
    the `chooseWorkspace` 400 and its copy.
S4. `GET /api/drive/chats`: `workspace` becomes the Cloud workspace's view (or null with `needsCloud: true`) and
    `workspaceFrom` is always `'ORBIT_CLOUD'` (kept one release for older clients, then removed).
S5. Hidden everywhere: one helper `VISIBLE_WORKSPACE = { deletedAt: null, systemPurpose: null }` used by every
    owner-facing workspace listing (22 files call `workspace.findMany`/`count` today), the agents list, MCP
    `agent_list`, and pickers. Write paths (`agent_update`, `agent_delete`, workspace PATCH/DELETE) refuse a system
    workspace with 404, as if absent. Runtime lookups by id (claim, dispatch, session reads) are unchanged.
S6. Census spec: a test that fails when a new owner-facing `workspace.findMany` does not use the helper (same style as
    the existing censuses), plus a pg spec: first chat makes the workspace; a second and a racing pair reuse it;
    no Cloud runner → 409; asleep runner → created and queued; listings and `agent_list` do not show it; old chats on
    other workspaces still open; a request with `workspaceId` → 400.
S7. The guidance `driveChatGuidance(onCloud)` is now always `true` for new chats; the `false` branch stays for old
    chats on other machines.

## Clients (web, macOS/iOS, Android)

C0. Board first: `docs/mocks/drive-chat/02-runs-on-cloud.html/.png` with before shots of today's picker on all three
    clients and frames for (a) empty chat, read-only "Runs on Orbit Cloud" line; (b) no Cloud runner, notice + Set up
    Orbit Cloud; (c) Cloud asleep, first message sending. Owner OKs the board before any view code.
C1. Remove the Drive chat's workspace picker and choices plumbing (web `DriveChatHost.tsx` `choices`;
    Swift `DriveChatLogic.swift`; Kotlin `DriveChat.kt` `CHOOSE_WORKSPACE`) and the copy `chooseWorkspace` in
    `src/shared/src/driveChat.ts` and its parity tests. The shared Wiki chat panel keeps its picker for the Wiki chat.
C2. Draw frames (a)–(c) from `needsCloud` / `workspace.online`.
C3. After: one image per client, web | before | after, plus what still differs.

## Order and tasks

1. S1–S7 (server, one task). Verify: new pg spec + census spec green; apiserver build.
2. C0 board → owner OK.
3. C1–C3 web; then macOS/iOS; then Android (three tasks, each depending on 1 and 2).

## Risks

- A workspace listing missed by S5 shows "Drive" to the owner: the census spec is the guard.
- Hiding a workspace that holds sessions: the session list must still open them; covered in S6.
- `/home/orbit` as `workDir` puts the agent's cwd over the owner's whole Cloud home (repos too). Accepted: the Drive
  mount lives there and the agent is told to change the drive only through `drive_*` tools.
