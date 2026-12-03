# Sandboxes: a live read-only view of the caller's worktree (FUSE mount) — plan

**Status:** draft for review (2026-12-04). Not decided. It would replace part of owner decision **S3** ("`seed:
checkout` at create, and `orbit sandbox cp` both ways. **No shared mount.**") with a new decision, S22 below.
Everything else in `docs/sandbox-design.md` (on `project/orbit-cloud-sandboxes-v1-3571fkZ2`) stands; section numbers
below are that document's.

## 0. What the owner asked for, and what this plan proposes

The owner wants a FUSE mode, so a sandbox can read the worktree of the session that started it directly, instead of
seeding a copy once and `cp`-ing later changes by hand.

Proposed: **`sandbox_mount`**, a read-only, live view of the calling session's worktree inside a running sandbox, at
`/mnt/worktree` by default. It lasts while the session's runner holds it, survives an apiserver deploy, and ends with
the run (a stop or the session's end). The seeded `/work` copy stays the place to build and run test suites; the
mount is for seeing the current state of the worktree without a copy.

Gate: nothing below phase 1 is built until the spike (§6, F1) shows gVisor's FUSE works in the run Pod on .3 and gives
the measured round-trip cost.

## 1. Why the obvious shapes do not work

- **The sandbox cannot dial the worktree.** S6 and the NetworkPolicy (§4.4) refuse every private address, the runners
  and Orbit itself. That policy is one of the two locks between a hostile image and Ceph (§11); it gets no exception.
  So no NFS, 9P over TCP, or sshfs to the runner.
- **The only channel into a sandbox is `pods/exec`**, relayed by the apiserver over the exec WebSocket (§8):
  runner → gateway → apiserver → Kubernetes API → kubelet → gVisor → supervisor. A mount must ride it, as `cp` and the
  seed do.
- **The image cannot be trusted to carry a FUSE client.** The run Pod's image is `orbit-sandbox-base` (`scratch` plus
  `orbit-sandbox-init`); the user's image is only a filesystem on the PVC (§4.3). An `sshfs` in the image would be
  image code holding the mount. So the FUSE daemon is part of `orbit-sandbox-init` (static Go), run by PID 1.
- **Only PID 1 can mount.** The run container has `CAP_SYS_ADMIN` inside gVisor (S16), and the supervisor drops it
  from every command it runs (`src/sandbox-init/ctl.go`). The agent's own commands therefore cannot mount anything,
  and should not be able to. Mounting becomes a supervisor operation.

## 2. Shape

```
session on its runner (managed, or registered: Linux, macOS, Windows)
  └─ sandbox_mount {id} / orbit sandbox mount <id>
       runner-go: worktree file server (read-only, confined to the worktree root)
         ⇅ exec WebSocket, op=mount  (Orbit frames, §8)
       apiserver ─▶ pods/exec: /.orbit/init ctl mount --at /mnt/worktree --id <mountId>
         ⇅ stdin/stdout of that exec
       supervisor (PID 1): /dev/fuse in gVisor's kernel, mounted read-only on rootfs/mnt/worktree
         ◀─ any command in the sandbox reads /mnt/worktree/...
```

### 2.1 Wire protocol (supervisor ⇄ runner)

Orbit's own small request/response protocol, not FUSE's raw wire format and not SFTP, so the runner side can be
written once for three OSes and the operation set stays closed:

- requests: `lookup(parent, name)`, `getattr(node)`, `readdir(node, cookie)`, `read(node, offset, size)`,
  `readlink(node)`, `statfs`; each with a request id; at most 16 outstanding per mount;
- replies: the attributes (mode, size, mtime, a stable inode from the path), data, or an errno;
- **every operation is read-only and idempotent**, which §2.3 relies on;
- nothing the sandbox sends can name a path: it names nodes the runner handed out, and a name within one directory.

### 2.2 The runner's file server

- **Root:** the session's worktree, resolved once at mount time. Not configurable by the agent in v1; the owner's
  own shell (S17, no session) names a directory explicitly.
- **Never follows a link.** Lookups use `lstat` semantics. A symlink is returned as a symlink (its target text is
  data; the sandbox's own kernel resolves it inside the sandbox). On Linux lookups go through `openat2` with
  `RESOLVE_BENEATH|RESOLVE_NO_SYMLINKS`; on macOS and Windows by walking from a held root handle, refusing reparse
  points and `..`.
- **What is visible is what `seed: checkout` would copy** (§7.1): tracked files and untracked files that are not
  ignored. The set comes from `git ls-files -co --exclude-standard -z`, taken at mount time and refreshed at most every
  5 s on a lookup miss or a `readdir`. So `node_modules`, build output and an ignored `.env` are not served, and
  neither is `.git` (a worktree's `.git` is a pointer file that would dangle, §7.1). A directory outside git falls back
  to "everything under the root, no special files".
- **Special files** (devices, FIFOs, sockets) are not served. Windows names that cannot exist on Linux are skipped.
- **Caps:** bytes served per mount (default 20 GiB per run), outstanding requests (16), a read size of at most 1 MiB.
  A capped mount answers `EIO` and records why.

### 2.3 Losing the connection

The exec WebSocket closes on every apiserver deploy (1012) and on a lost Kubernetes stream (1011) (§8, T13).

- The supervisor keeps the mount and **holds** requests that have no answer. The runner reattaches with
  `op=mount-attach&id=<mountId>` with the same 1 s → 15 s backoff as `exec`, for up to 10 minutes.
- Because every request is idempotent, the supervisor simply **resends every unanswered request** on reattach. No
  offsets, no replay log.
- After 10 minutes without a runner the supervisor answers held and new requests `EIO` and unmounts lazily. A process
  in the sandbox reading the mount sees a stall during a deploy, then either its data or `EIO`, never wrong data.

### 2.4 Lifetime and accounting

- **One mount per (sandbox, session)**, at most 2 per sandbox. It takes one of the 8 exec slots (§8) while attached.
- It ends at `sandbox_unmount`, the sandbox's stop (any reason; processes and mounts do not survive a stop, §6),
  the session's end, or 10 minutes without its runner. **A wake does not restore it.**
- **Idle (S12):** an attached mount is not an attached client. Otherwise a forgotten mount would keep a sandbox up to
  its TTL. Commands reading the mount count as commands, as now.
- **Records:** a `ManagedSandboxExec` row of kind `MOUNT` with the session, start, end and end reason, and bytes served.
  No path or byte of content is recorded.
- **Kernel caching:** entry and attribute timeout 1 s, page cache kept while mtime and size are unchanged. So the view
  lags the worktree by at most about 1 s plus the 5 s list refresh for new files.

## 3. Owner decision this needs

| | Question | Proposed |
| --- | --- | --- |
| S22 | Getting code in (replaces S3's "No shared mount") | `seed: checkout` and `orbit sandbox cp` as before, **plus a read-only live mount of the calling session's worktree** that rides the exec connection, shows what a seed would copy, and ends with the run. A writable mount stays ruled out: it would let root in an untrusted sandbox write into the user's real machine (for example a `.git/hooks` script on their Mac). |

## 4. Security

- **Direction.** Data still moves only from runner to sandbox, and only on the sandbox's request for a node it was
  given. The sandbox cannot write, cannot name an arbitrary path, and cannot reach anything but the worktree's
  visible set. This is the same exposure as `seed: checkout`, made continuous for the life of the mount.
- **Untrusted requester.** The runner treats every request as hostile: bounded sizes, counts and rates, no link
  following, node ids that are random and per mount, and a closed operation set. A malformed frame ends the mount.
- **gVisor and the NetworkPolicy are untouched.** FUSE is served by gVisor's own kernel; the Pod shape, the webhook
  (§4.1) and egress stay as they are. If the spike finds gVisor needs a runtime flag for FUSE, that is a change to the
  `gvisor` runtime configuration on .3 and goes to the owner first (project instructions: nothing weakens the two locks
  without the owner). FUSE in gVisor is gVisor kernel surface the sandbox can now reach; that is the residual risk and
  the spike records gVisor's own stated support level for it.
- **The tool description warns** as the seed's does: whatever the worktree shows (an untracked, unignored secret
  included) is readable in the sandbox for as long as the mount lasts.

## 5. Performance: what to expect, and how it is judged

Every cold `lookup`/`getattr` is one round trip over the whole exec chain. T1b measured `pods/exec` throughput on .3
(15–39 MB/s into gVisor), not latency; the spike measures latency. Expected: a few ms from a Cloud session on .3,
tens of ms from a registered machine over the internet. A cold `tsc` or `go build` makes tens of thousands of such
calls, so builds on the mount will be much slower than on `/work`. The guidance says so: **build and test in `/work`;
read the mount; to bring `/work` up to date, use `orbit sandbox sync`** (F6, optional).

Go / no-go after the spike: build F2–F5 only if, on .3 from a Cloud session, median `getattr` round trip is under 20 ms
and `git ls-files | xargs cat > /dev/null` over this repository on the mount finishes within 10× its time on `/work`.
Otherwise stop, report, and propose `sync` alone.

## 6. Tasks

Each lands on the project line like the v1 tasks; evidence rules as in the project instructions.

| | Task | Depends on | Size | Proves |
| --- | --- | --- | --- | --- |
| F1 | **Spike.** In the lab first, then in `orbit-cloud-sandboxes` on .3 with the owner's OK: does `/dev/fuse` work in a run Pod under gVisor release-20261123.2 with no runtime change; a prototype `ctl mount` (go-fuse) fed over a real exec relay from a Cloud session and from a registered Mac; median and p95 latency per op; the §5 read benchmark; behaviour across an apiserver restart. Written into this plan as measured. | — | L | §5's numbers and the go/no-go. |
| F2 | **Supervisor:** `ctl mount` / `mount-attach` / `unmount`, the FUSE daemon in `orbit-sandbox-init`, held-and-resent requests, `EIO` after 10 minutes, read-only `nosuid,nodev` mount. Unit tests with a fake runner. | F1 | L | Reattach resend, `EIO` timeout, no write op reachable. |
| F3 | **apiserver:** protocol ops `mount` and `mount-attach` in `sandbox-exec-protocol.ts`, `MOUNT` exec rows (migration), the per-sandbox and per-session caps, idle exclusion, stop and session-end ending the mount, records. pg specs. | F1 | L | Caps, idle, ends, records; another account 404. |
| F4 | **runner-go:** the file server (Linux `openat2`, macOS and Windows walkers), the `ls-files` visible set, caps, reattach client, `sandbox_mount` / `sandbox_unmount` tools and `orbit sandbox mount` / `unmount`, Plan-mode gate as for `sandbox_create`. Unit tests per OS for every escape: `..`, absolute names, symlink out, symlink loop, hard link to outside, a path swapped for a link between lookups, devices, ignored files, `.git`. | F1 | L | No escape on any OS. |
| F5 | **Docs and guidance:** `docs/sandbox-design.md` (S22, §2, §7, §8, §11), the operator runbook, the agent guide's sandbox topic, tool descriptions and the generated catalog. | F2–F4 | S | — |
| F6 | *(optional, recommended either way)* **`orbit sandbox sync <id>`**: send to `/work` only what changed since the last seed or sync, using the seed's change list. | — | M | A changed, a new and a deleted file arrive; nothing else moves. |
| F7 | **Acceptance** in the lab and on .3: mount from a Cloud session, a Mac and a Windows machine; a test reading the mount through an apiserver deploy; hostile probes from inside the sandbox against the runner's server; caps; idle; stop and session end. | F2–F5 | L | The criterion below. |

## 7. Acceptance criterion (new, if it joins this project)

"A session's read-only worktree mount works on .3 from a Cloud session, a registered Mac and a registered Windows
machine: it shows exactly what `seed: checkout` would copy and nothing outside it, refuses every write, follows no link
out of the worktree on the runner, survives an apiserver deploy without wrong data, ends with the run and the session,
does not keep a sandbox from going idle, and meets §5's latency bar; or the spike's numbers show it does not and the
owner chose `sync` instead."

Where it lives is the owner's call: this project (v1 is otherwise nearly done, and adding a criterion would hold its
DONE until F7), or a follow-up project "Sandboxes v1.1" that also takes the terminal and other clients S11 left for
v1.1. Recommended: a follow-up project, so v1 can close.

## 8. Open questions for review

1. Is gVisor's FUSE support on by default in release-20261123.2, and how complete is it (readdirplus, `FOPEN_KEEP_CACHE`,
   interrupts)? F1 answers it.
2. Serving only the seed's visible set hides `node_modules` and build output, which is what keeps reads cheap, but an
   agent that wanted to inspect generated files will not see them. Is a `--all` flag (still no `.git`, no special
   files) worth it in the first version?
3. Should the owner's own shell (S17) be able to mount an arbitrary local directory, or only sessions their worktree?
4. Is 10 minutes the right hold for a lost runner, given a laptop that sleeps (§8 already kills commands after 10
   minutes without a client)?
