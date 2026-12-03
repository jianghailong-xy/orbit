# Sandboxes: reading the caller's worktree without hand copies — plan

**Status:** draft v2 for the owner (2026-12-04), after a review by Fable 5.2 (verdict on v1: rework; its findings are
folded in below and listed in §9). Not decided. Section numbers like §8 refer to `docs/sandbox-design.md` on
`project/orbit-cloud-sandboxes-v1-3571fkZ2`; code citations are at that ref.

## 0. Goal and the recommendation

The owner wants a sandbox to read the worktree of the session that started it directly, instead of seeding once
and `cp`-ing later changes by hand. Today (S3) there is `seed: checkout` at create and `orbit sandbox cp` both ways,
and **no shared mount**.

Two ways to get there, in this order:

1. **Stage A — sync (build first).** `orbit sandbox sync <id>` and `sandbox_sync`, plus an **auto-sync** option that
   brings `/work` up to date before each `orbit sandbox exec` and `bg_run {sandbox}` from the session. It reuses the
   seed's change list and `tar-in`, adds no kernel surface and no privileged path, and keeps builds at local volume
   speed with a working `.git`. It meets most of the goal: the sandbox always sees the worktree as it was when the
   command started. S3 is unchanged.
2. **Stage B — a live read-only FUSE mount (only if earned).** Two spikes run beside stage A. The mount is built only
   if both pass and the owner, having used sync, still wants sub-second liveness. Then it needs owner decision S22
   (§5), and findings 1–3 of the review are preconditions.

## 1. Stage A: sync

- **What moves:** the same set as the seed's second step (`src/runner-go/sandbox_seed.go:28-34`, `:389-393`): tracked
  changes and untracked files that are not ignored, and deletions, now **relative to what the sandbox last got**,
  not to `HEAD`. If `HEAD` moved since the seed or the last sync, the new commits go first as an incremental bundle
  (`git bundle create … <last-synced-sha>..HEAD`) fetched in `/work`, then a checkout of the new `HEAD`, then the
  working-tree delta. If `/work`'s `HEAD` is no longer the sha Orbit last wrote there (the agent committed or checked
  out inside the sandbox), sync refuses with that reason and suggests `cp` or `--force`, which resets `/work` to the
  runner's state.
- **Record of the last sync:** a file in the sandbox, `/work/.git/orbit-synced` (sha and a digest per path sent),
  read back with `tar-out` at the start of the next sync. Nothing on the runner has to survive a restart, and any
  session of the account (S9) can sync.
- **Auto-sync:** `sandbox_create … autoSync: true` (default off), or `orbit sandbox exec --sync`. Recorded on the row
  for the session it runs for, and only that session's runner syncs. It runs before the command starts and is
  skipped (with a line on stderr) when nothing changed. A failed sync fails the exec with exit 255 and the reason,
  never runs on stale code silently.
- **Caps:** the seed's 2 GiB per transfer; sparse-excluded paths, submodules and nested repositories left out as the
  seed leaves them (`:339-354`, `:415`).
- **Exposure:** the same as the seed, at moments the agent chose (an explicit sync, or each command with auto-sync
  on). The tool description says auto-sync copies whatever new unignored file appears, at every command.

## 2. Stage B spikes (parallel with stage A, decide whether B happens)

**B1a — latency on .3 (S).** No new code in the sandbox: a ping-pong program run by `orbit sandbox exec` in a v1
sandbox, echoing small frames over stdin and stdout through the real relay, from a Cloud session and from a
registered Mac. Report median and p95 per round trip, and across an apiserver restart. This is the floor for every
FUSE operation.

**B1b — FUSE under gVisor (M, lab only).** Same gVisor release as .3 (release-20261123.2), same run Pod shape, in the
k3s lab (the webhook on .3 admits only the released base image, design §4.1, so a prototype cannot run there). It
answers each item yes or no, with evidence:
1. `/dev/fuse` exists in the run container (the supervisor binds the container's `/dev`, `mounts.go:35`) and a
   mount works with no runtime flag change;
2. which opcodes work: `INIT`, `LOOKUP`, `GETATTR`, `OPEN`, `READ`, `READDIR`/`READDIRPLUS`, `READLINK`, `STATFS`,
   `INTERRUPT`, and `mmap` of a FUSE file (executing a binary from the mount, `git`-style mmap readers);
3. a reader blocked on an unanswered request is killable by `SIGKILL`, and a stop does not hang on it;
4. reading twice the Pod's memory limit through the mount sheds cache and does not end `OOMKilled` (§4.3);
5. a mount made after commands start is visible to them (commands chroot without a new mount namespace,
   `exec.go:91-101`);
6. **independently of stage B:** whether a command in a v1 sandbox can `unshare` a user and mount namespace under
   gVisor and mount there. If it can, gVisor's FUSE surface is already reachable today, and that is reported to the
   owner as a finding about v1, not a reason for B.

**Go / no-go for stage B:** items 1–4 pass; B1a's median round trip from a Cloud session is under 10 ms and p95
under 50 ms; and a stated workload on a prototype in the lab (open and read 100 named files; `grep -r` over one
package of this repository, with the file list taken from `/work` at a pinned commit) finishes within 5× its time on
the volume. A pass goes to the owner as a question, with stage A's experience beside it; a fail closes stage B.

## 3. Stage B design (only after a pass)

### 3.1 Shape

```
session on its runner
  └─ sandbox_mount {id} / orbit sandbox mount <id>
       runner job service: worktree file server (read-only, allowlist), per-mount secret
         ⇅ exec WebSocket, op=mount (Orbit frames, §8)
       apiserver ─▶ pods/exec: /.orbit/init ctl mount   (this ctl process holds CAP_SYS_ADMIN)
       ctl mount: chroot into rootfs, check /mnt/worktree is an empty real directory, open /dev/fuse, mount(2) it
                  read-only, nosuid, nodev; hand the fd to a FUSE daemon child; relay its frames to stdin/stdout
       FUSE daemon (child, not PID 1) ◀─ commands read /mnt/worktree
```

### 3.2 Who may mount, and where (review findings 1, 2)

- **A mount is made only by the `ctl` process `pods/exec` started**, never on a request over the control socket. The
  socket is abstract (`@orbit-sandbox-init`, `serve.go:28`) and checks no peer, so any command can dial it; it gains
  no mount operation. Commands cannot mount: `CAP_SYS_ADMIN` is dropped from them (`exec.go:103-121`).
- **The target is fixed** at `/mnt/worktree` in v1. The mount helper chroots into `rootfs` first, keeping the
  capability, so a link anywhere in the path resolves inside the sandbox's own root and can never land the mount
  over `/.orbit`. It refuses a target that is not an empty real directory (by `lstat`, after the chroot).
- **Reattach is authenticated.** The runner holds a 32-byte secret per mount, sent in the first frame of `mount` and
  of every `mount-attach`; the daemon compares it in constant time. A stream that fails it is closed. Since only
  `pods/exec` from the apiserver can start `ctl`, this binds the runner end; the secret binds the reattach.

### 3.3 Protocol (one task fixes it before the others start)

- Orbit's own frames inside the exec stream; each frame at most 256 KiB, so a read is at most 192 KiB
  (`maxFrame`, `protocol.go:37`, `sandbox-exec-protocol.ts:60`).
- Operations: `lookup` (returns attributes, so a cold open is one round trip), `getattr`, `opendir` (returns the
  whole directory as a snapshot, in chunks; offsets are then served by the daemon, never by the runner), `read`,
  `readlink`, `statfs`. All read-only.
- **Every attribute carries a generation** (file id, size, mtime ns, ctime ns). `read` names the generation it was
  opened with; a mismatch answers `ESTALE`. Page cache is kept only while the generation matches.
- **Attach epoch.** Each `mount-attach` gets an increasing epoch; the daemon takes the newest stream and drops replies
  from older ones.
- **Resend.** Requests are idempotent given the generation, so the daemon resends what has no answer after a
  reattach. An interrupted request (`FUSE_INTERRUPT`, or its reader killed) is answered `EINTR` at once by the daemon.
- **Node ids** are the daemon's: it keeps node → path and generation. A runner that restarts (self-update, crash)
  comes back with no state; on attach the daemon re-sends `lookup` for each live node by path and answers `ESTALE`
  for one that is gone or changed generation.

### 3.4 The runner's file server (findings 5, 6, 8)

- **Lives in the runner's job service**, beside the seed, so it outlives a CLI process and is reattached after a
  runner restart.
- **Allowlist, exact match.** The visible set is the entries of `git ls-files -co --exclude-standard -z` that `lstat`
  as a regular file or symlink, plus their parent directories. Gitlinks, nested repositories, sparse-excluded paths
  and `.git` are left out. Every `lookup` is answered from this list by exact byte match before the filesystem is
  touched, which closes case folding, NTFS streams, 8.3 names, trailing dots and spaces, DOS device names and Unicode
  normalisation. Every operation re-checks that its node is still listed.
- **Opening** uses Go's `os.Root` (Go 1.26, `src/runner-go/go.mod:3`), race-safe beneath the worktree on all three
  OSes, followed by an `lstat` type check. Symlinks are returned as links, never followed.
- **No checkout, no mount.** A directory outside git is refused, as the seed refuses (§7.1). The owner's own shell
  (S17) cannot mount in v1: an agent can drop its session header and arrive on that path (§7.1), which would make
  the mount a read channel to any directory it can read.
- **Bounds:** 16 outstanding requests; 200 operations per second; 20 MB/s; 20 GiB per run, counted by the apiserver
  relay (the runner's own count is not trusted for a cap). The list is refreshed on a miss or `opendir` at most every
  5 s, with a negative cache for names that missed. The daemon holds at most 16 × 192 KiB of data, inside the Pod's
  memory.
- **What the mount is not:** it serves working-tree bytes, not what the seed sends (`HEAD`'s blobs through git's
  filters), so on Windows a file may differ by line endings and an LFS pointer shows as its smudged content. There is
  no `.git` on it: `git status` and `git diff` run on the runner, not on the mount.

### 3.5 Lifetime, idle and records (finding 4)

- At most one mount per (sandbox, session) and two per sandbox. It counts as an attached client toward the 8 of §8
  while its stream is attached, leaving six for `exec`, `cp` and `bg_run`.
- It ends at `sandbox_unmount`, the run's stop, the session's end (the apiserver ends the exec even if the runner is
  gone), or 10 minutes without its runner, the same constant as commands (`defaultUnattachedLimit`,
  `commands.go:29`). A wake does not restore it.
- **Idle:** the supervisor's `status` (read by the sweep, `sandbox-sweep.ts:184`) lists mounts separately, and
  neither the mount's `ctl` process nor the daemon counts in `commandsRunning` (today `len(s.running)`,
  `serve.go:415`). Commands that read the mount count as commands.
- **Records:** `ManagedSandboxExec` rows of kind `MOUNT`. The settle pass (`sandbox-exec-records.ts:198-203`) takes
  mounts from `status` and does not mark a held mount `LOST` across a deploy.
- **Old base image:** a sandbox whose run Pod predates `ctl mount` refuses with "stop and wake this sandbox to use
  mounts".

## 4. Security (finding 7)

- The two locks are untouched: no Pod, webhook or egress change, if B1b item 1 passes with no runtime flag. If gVisor
  needs a flag for FUSE, that is a change to .3's runtime configuration and goes to the owner first.
- **A mount is not a seed made continuous.** A seed is one act at a moment the agent chose. With a mount, any
  unignored file that appears later (a credentials file, an editor's dump) is readable by untrusted code at once, and
  by S9 any session of the account that can exec into the sandbox can read the mounting session's worktree. The
  owner's decision (§5) says so in its own words.
- The runner treats every request as hostile (bounds above, allowlist, closed operation set; a malformed frame ends
  the mount).
- What the sandbox reaches that it does not today is gVisor's FUSE implementation; B1b item 6 says whether it already
  does.

## 5. The owner decision stage B would need

| | Question | Proposed |
| --- | --- | --- |
| S22 | Getting code in (amends S3's "No shared mount") | As S3, plus a read-only live mount of the calling session's worktree, riding the exec connection and ending with the run. It shows tracked and unignored untracked files as they are on the runner. Any new unignored file is readable at once, by untrusted code in the sandbox and by every session of the account that can use the sandbox. A writable mount, and a mount of any directory from the owner's shell, stay ruled out. |

Stage A needs no new decision: `sync` is `cp` done for the agent.

## 6. Tasks

| | Task | Depends on | Size | Proves (from its own work) |
| --- | --- | --- | --- | --- |
| A1 | **Sync:** `orbit sandbox sync`, `sandbox_sync`, auto-sync on `exec`/`bg_run`, the `orbit-synced` record, refusal when `/work` moved, `--force`; tool text, guide and design §7 | — | M | Specs and a lab run: a changed, a new and a deleted file arrive; a new commit arrives as history; a moved `/work` is refused; auto-sync runs before a command and is skipped when nothing changed |
| B1a | **Latency spike on .3** with a ping-pong over the existing relay | — | S | Median and p95 per round trip from a Cloud session and a Mac, and across an apiserver restart |
| B1b | **FUSE-under-gVisor spike in the lab**, items 1–6 of §2 | — | M | Yes/no per item with evidence; the workload timing |
| — | *Owner question: go on to stage B?* (with A1 in use, and B1a/B1b's numbers) | A1, B1a, B1b | — | — |
| B2 | **Protocol:** frames, operations, generation, epoch, secret, `status` shape, as a spec both sides test against | owner yes | M | Protocol tests |
| B3 | **Supervisor:** `ctl mount` (chrooted mount, fixed target, fd hand-off), the daemon child, resend, `EINTR`, `ESTALE`, mounts in `status` and out of `commandsRunning`; a hostile-command test in a real gVisor Pod in the lab (dial the socket, swap the target for a link, attach without the secret) | B2 | L | Unit tests and the lab test |
| B4 | **apiserver:** `mount`/`mount-attach` ops, `MOUNT` rows and settle, the caps and byte count, ending a mount at session end and stop, the old-supervisor refusal | B2 | L | pg specs |
| B5 | **runner-go (Linux, macOS):** the file server in the job service (allowlist, `os.Root`, bounds), reattach after a runner restart, tools and CLI, the Plan gate | B2 | L | Unit tests plus CI on Linux and macOS for every escape case |
| B6 | **runner-go on Windows**, the same proofs | B5, the Windows runner project | M | CI on Windows |
| B7 | **Base image release and docs** (design S22, §2, §7, §8, §11; runbook; guide; catalog) | B3–B5 | S | — |
| B8 | **Acceptance** in the lab and on .3 | B3–B5, B7 (B6 for Windows) | L | The criterion below |

## 7. Acceptance criteria

- **Stage A:** "A session brings a sandbox's `/work` up to date with its worktree by `sync` or auto-sync: changed,
  new and deleted files and new commits arrive; nothing ignored or sparse-excluded moves; a `/work` changed inside the
  sandbox is refused unless forced; with auto-sync on, a command never starts on an older copy than the worktree at
  its start."
- **Stage B (if it happens):** "From a Cloud session and a registered Mac (and Windows once B6 lands), a read-only
  mount shows exactly the allowlisted set of §3.4 and nothing else; every write is refused; no link is followed on the
  runner; a file set read across an apiserver deploy, with one file changed on the runner mid-read, checksums to
  either the old or the new content of each file, never a mix; the mount ends with the run and the session; it does
  not keep the sandbox from idling; a command dialling the control socket can neither mount nor attach."

Where they live is the owner's call. Recommended: a follow-up project, "Sandboxes v1.1", so v1 can close; it can also
take the terminal and the other clients S11 left for v1.1.

## 8. Open questions

1. Auto-sync default: off (proposed) or on for sandboxes created with `seed: checkout`?
2. Should sync also send ignored paths on request (`--include-ignored`, never `.git`), for generated files an agent
   wants to inspect?

## 9. Review record (Fable 5.2, on v1 of this plan)

Verdict: rework. Accepted and folded in: control-socket mount and target-link blockers (§3.2); interrupts, node ids,
generations, readdir snapshots and attach epochs (§3.3); idle and settle at the right layer (§3.5); "exactly what
the seed copies" corrected (§3.4); allowlist and `os.Root` instead of walkers, no fallback outside git, no owner-shell
mount (§3.4); exposure stated in S22 (§4, §5); runner DoS bounds and frame size (§3.4); spike items and an achievable
bar (§2); task split with a protocol task, a Windows task and the missing tasks (§6); sync first (§0). Checked in the
code by the coordinator: `serve.go:28` (abstract socket, no peer check), `mounts.go` (start mounts safe only because
nothing runs yet), `serve.go:415` (`commandsRunning` counts every tracked child), `sandbox-exec-records.ts:198-203`
(an unheld row with no command id goes `LOST`), `go.mod` Go 1.26, `sandbox_cli.go:574` (15 s backoff cap).
