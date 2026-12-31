# Sandboxes v1.1: a read-write mount of the session's worktree — plan

**Status:** **v3, parts 1 and 2, reviewed** (2026-12-04), for project "Sandboxes v1.1: read-write FUSE mount of the
session's worktree". Build tasks are filed from this version (§6.11).

- The owner confirmed S22's text as written (§1.1; ruling `358cUgJGlWXqhSAHfLmWE`) and answered C1–C5 (§7).
- Part 1 holds the decision, the threat model, the escape-case table, the runner's bounds and the per-OS semantics.
  **Part 2** (§6) holds the protocol, the lifecycle and the design.
- After spike B1b showed a design that sends every request to the runner far over the thresholds, the owner kept FUSE
  and asked for an architecture that cuts round trips (ruling `358heNT0EXWWZQnZj9lfH`): §6.3.6–§6.3.8 and §6.8 give
  it, and spike B1c (§6.9) measured it.
- B1c met `go build` on both profiles and the cold `grep -r` and the large write on the Mac's, and missed the rest.
  The owner kept F6, declined write-behind and accepted the misses as stated limits (ruling `358rUFQDvUtO6xHSnM8Zt`):
  §6.8.3, §6.8.4, §6.12.
- Fable 5.2 reviewed v3 with the B1a, B1b and B1c reports in hand (23 findings, review
  `orbit-attachment:358rfiHVy1CIalHDDrdKi`). Each is resolved here, and §10 lists them. The owner confirmed the three
  items that needed their word (ruling `358rpNTTgA9GOMle4u9f6`): the limit sentence in S22 (§1.1), the hook
  managers' files and the auto-commit's hooks (§1.2), and the decision's number (§1).

**Amended 2026-12-10** for project "Sandbox worktree mount performance" (decisions of 2026-12-09 and 2026-12-10,
§7 C11–C17): write-behind is adopted (§6.4.7, §6.8.4), a Cloud runner can reach the sandbox directly with the relay as
fallback (§6.13), §4's operation limits are relaxed, and the worktree's own `.git` is shown read-only (§3.4). S22's
text (§1.1), the tool descriptions and the agent guide (§6.12) say so, with the figures of §6.8.6.

Section numbers like §8 without a file name refer to this document; "design §8" is `docs/sandbox-design.md` on `main`
(built v1). Code citations are at this branch's base.

## 0. What changed from v2

v2 (`10a4ad0d41`, branch `orbit/agent-cloud-docker-ssh-orbit-ssh-a1b2e2`) put a sync first and made the mount
read-only and conditional. The owner overruled both on 2026-12-04: **no sync; a FUSE mount in the sandbox that reads
and writes the worktree directly.** So in v3:

- the mount is read-write, opt-in, with a read-only mode (answer a);
- the visible set is the worktree on disk, ignored files included (answer f), not v2's `git ls-files` allowlist;
- v2's allowlist was what closed name aliases. With it gone, the runner closes them itself, by a no-follow walk per
  component, a name filter and an identity check after each open (§3, review finding F1); `os.Root` alone is not
  enough, since it follows links that stay inside the root;
- writes bring new cases: hard links, mount points, special files, denied paths, disk use (§3, §4; F2, F7);
- v2's stage B design (shape, control-socket and target rules, generations, epochs) and its review record (§9 here)
  still apply; part 2 folds them in.

## 1. Decision S22: a read-write mount of the session's worktree (amends S3)

**Numbering.** `docs/sandbox-design.md` on `main` already uses S22 (the kept limit, 2026-12-04). The project and its
criteria call this decision S22, so this plan does too. The owner first confirmed recording it as S26; since then
`main` has taken S26 to S29 (`docs/sandbox-design.md:184-187` on `origin/main`). So the owner confirmed
(ruling `358rpNTTgA9GOMle4u9f6`, 2026-12-04T13:33Z; review finding 13): the docs task records it under **the next
free number when DOCS lands**. The sandboxes v1 project line uses numbers through S35 for its Pod and queue
amendments (`de50c3e7cb`) and lands first. DOCS records this decision as **S36**. "S22" stays this project's
working name (§7, C1).

### 1.1 The text, as the owner confirmed it

The owner confirmed this text on 2026-12-04T03:09Z (ruling `358cUgJGlWXqhSAHfLmWE`, at commit `31274497d4`), and two
additions to it on 2026-12-04T13:33Z (ruling `358rpNTTgA9GOMle4u9f6`): the hook managers' files in "What it cannot
change", and the last two sentences of "What this exposes", which state the mount's speed. Any later change to its
substance goes back to the owner.

**Amended by the owner's decisions of 2026-12-09** (project "Sandbox worktree mount performance"; §7 C11, C14), which
asked for S22's wording to follow what was built: "What it shows" names the read-only `.git` view (§3.4), "What this
exposes" states the speed with write-behind (§6.4.7, §6.8.6), and "Ruled out" names git writes instead of `.git`.

**Amended by the owner's decision of 2026-12-30** (ruling `35NNj32BKxqPOO2ZU6FhB`): Orbit itself may connect a session's
files again, read-only, for that session's own preview, after its sandbox was woken and after a runner restart, and
keeps them connected after a run that failed, was stopped or lost its runner. "Opt-in (a)", "What this exposes" and
"When it ends" say so. §6.14 is how the server and the runner do it.

> **S22 — Getting code in, with a mount (amends S3).** As S3 (`seed: checkout` at create, `orbit sandbox cp` both
> ways), and also a **mount**: a session can mount its own worktree into a sandbox, at `/mnt/worktree`. Commands in
> the sandbox then read and write the worktree's files directly, on the session's runner, over the sandbox's exec
> connection. It is not a copy and not a sync.
>
> - **Opt-in (a).** Off by default. A session turns it on per sandbox or per call, read-write or read-only. **One
>   exception, for a session's own preview.** Once a session on an Orbit Cloud runner has turned on a standing read-only
>   mount, Orbit itself makes that mount again, read-only and with the same excludes, for a preview that only the owner
>   can open and whose saved command uses the worktree: after the sandbox was woken, and after the mount was lost, as in
>   a runner restart. It makes none for any other session, on any other runner, or read-write.
> - **What it shows (f).** Every file and directory in the worktree, ignored files included. The worktree's own `.git`
>   is a read-only, filtered view: its `HEAD`, index, refs and objects, and a configuration without credentials,
>   includes or program-running keys, with no hooks. `git status`, `git diff` and `git log` work; a git command that
>   changes the repository fails. Every other `.git`, at any depth, and any repository inside the worktree are not
>   shown at all. A per-mount exclude list can hide more. Nothing outside the worktree can be reached through it.
> - **What it cannot change (b).** Engine and agent configuration is read-only through the mount: `.claude/`,
>   `.mcp.json`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `AGENTS.override.md`, `GEMINI.md`, `.agents/`,
>   `.codex/`, `.cursor/`, `.cursorrules`, `.gemini/`, `.kimi/`, `.kimi-code/`, `.opencode/`, `opencode.json`,
>   `opencode.jsonc`, `.dsh/`, `.antigravity/`, `.orbit/`; git hooks and git's own files (`.husky/`, `.githooks/`,
>   the repository's hooks directory, `.gitmodules`); hook managers' files (`lefthook.yml`, `.lefthook.yml`,
>   `lefthook-local.yml`, `.pre-commit-config.yaml`, `.overcommit.yml`); what runs when a folder is opened
>   (`.envrc`, `.vscode/`, `.idea/`, `.devcontainer/`, `.mise.toml`, `mise.toml`); and CI (`.github/workflows/`,
>   `.github/actions/`, `.gitlab-ci.yml`, `.circleci/`, `.buildkite/`, `azure-pipelines.yml`). These names are
>   read-only at any depth and in any spelling the runner's file system treats as the same name. The owner cannot
>   lift this per mount.
> - **Plan and approval modes (c).** A session in Plan mode, or in a mode where edits are not approved automatically
>   (Default, Don't Ask), gets only a read-only mount, for as long as it is in that mode.
> - **Who can write (d).** Any session of the account can run commands in the sandbox (S9), and so can the owner's
>   terminal. All of them can read and write the mounted worktree, and their writes are accepted.
> - **No undo (e).** There is no guard against mass deletion. `rm -rf /mnt/worktree` deletes untracked and ignored
>   files with no undo, and the next turn-end commit records the deletion of tracked files.
> - **Disk (g).** The runner keeps a free-space floor. Below it, a write through the mount fails with "no space left".
>   Each mount also has caps on how much it can add.
> - **What this exposes.** Untrusted root code in the sandbox can change the worktree. What it writes may be run by the
>   session's engine on the runner without a human step (outside the denied paths above). It may be committed by the
>   turn-end auto-commit and land. It may run on the user's machine. Secrets in the worktree, such as `.env`, are
>   readable by it, and since the sandbox reaches the public internet, it can send them anywhere. What it writes is
>   also read by the session's agent, so it can carry instructions meant to steer the agent. The mount is slower than
>   the sandbox's own disk: a change is answered once the sandbox has queued it and reaches the runner behind it, a
>   command's exit waits until its changes are on the runner (5,000 small files take seconds; a 100 MiB write takes
>   about twice as long as on the sandbox's disk), and a first read waits for its bytes at the link's rate. Bulk file
>   generation and large writes belong in the sandbox's local directories, whose contents never reach the worktree.
>   While Orbit keeps a preview's mount, the programs in that sandbox and the account's other sessions can go on reading
>   those files through it, also with nobody at work in the session.
> - **Where.** From a Cloud session and other Linux runners. By the owner's decision, mounts from a Mac are not
>   supported for now. A registered Windows machine refuses the mount until the Windows runner is released.
> - **When it ends.** When somebody unmounts it, when the sandbox stops, or when the session ends. The read-only mount
>   Orbit keeps for a session's own preview (a) also stays after a run that failed, that was stopped or that lost its
>   runner, until the owner ends or completes the session or moves it to Trash, or its task is done or cancelled. An
>   unmount somebody asked for ends that too: Orbit makes the mount again only once the session has mounted it again.
> - **Ruled out.** A mount of any directory other than the session's own worktree; a mount with no session (the
>   owner's own shell, S17); a writable `.git`, and any git write passed on to the runner.

The tool descriptions (`sandbox_create`, the mount call) carry the "What this exposes" paragraph word for word, the
two sentences about speed included, but not yet its last sentence, on a preview's mount: that comes with the runner's
part of §6.14. §6.12 holds the figures behind those sentences and the further text for the tool
descriptions and the agent guide.

### 1.2 The owner's answers of 2026-12-04, as recorded

| | Question | Answer ("as suggested") | Where v3 applies it |
| --- | --- | --- | --- |
| a | On by default? | Opt-in, per sandbox or per call, with a read-only mode. Not on by default. | S22; part 2 (the input) |
| b | Engine and agent configuration | Write-denied by default; v3 gives the full list and whether the owner can lift it per mount. | S22 (list); §3.4 (matching); lift: **no** (below) |
| c | Plan and approval modes | Only a read-only mount. | S22; §3 row E43 |
| d | Writes from other sessions of the account | Accepted and disclosed. | S22; §2.1 |
| e | Mass-deletion guard | None; disclosed plainly. | S22; §2.2 |
| f | Ignored files | Included by default, with a per-mount exclude list; the guide says not to install dependencies or build into a Mac's or Windows machine's mount from the Linux sandbox. | S22; §5.6; part 2 (the list's syntax) |
| g | Free-space floor on the runner | Yes. | §4 |

**Why b cannot be lifted per mount.** A lift has to come from the owner, and a runner call has no owner-only channel:
any process on the runner can drop its session header and arrive on the owner's path (design §7.1, S17). A lift by
card would work, but it is a new surface for one case. An agent that needs to change these files changes them on the
runner, where the engine's own permission rules apply. A per-mount lift by card is §7 C3.

**How c reads "an edit-approval mode".** A mode where an edit is not approved automatically: Default (it asks) and
Don't Ask (it refuses what is not pre-approved). Read-write is open to Accept Edits, Auto and Bypass. As in design
§7.1, the stricter of `permissionMode` and `actualPermissionMode` counts. The runner reads the session's mode at each
mutating request (not only at mount), so a session that switches to Plan gets `EROFS` from then on.

**What b's list is for.** It covers what runs or instructs **without anyone choosing to run it**: what an engine loads
at start or on entering a directory (instructions, hooks, MCP servers, skills, agents), what git runs at the turn-end
commit (the auto-commit passes `--no-verify`, `worktree.go:1058`, which skips `pre-commit` and `commit-msg` but not
`prepare-commit-msg` or `post-commit`), what the owner's editor or shell runs when the folder is opened, and what CI
runs with the repository's secrets once the work lands. It cannot cover what an agent chooses to run (`npm test`, a
`Makefile`, a test file, `node_modules/.bin`); S22 says so.

Two entries are computed, not fixed (§3.4): the directory `core.hooksPath` names, and every file inside the worktree
that the repository's git configuration names as a program or an included configuration.

**Hook managers, and the hooks at Orbit's own commit** (review finding 12; confirmed by the owner both ways, ruling
`358rpNTTgA9GOMle4u9f6`). A repository that uses lefthook, pre-commit or overcommit has their hooks installed in
`.git/hooks`, which the mount never shows, but those hooks read their configuration from the worktree. The sandbox
could write a command there, and `prepare-commit-msg` or `post-commit` would run it on the runner at the turn-end
commit, with nobody choosing to. Two changes close it:

- **The names.** `lefthook.yml`, `.lefthook.yml`, `lefthook-local.yml`, `.pre-commit-config.yaml` and
  `.overcommit.yml` are denied paths (S22's list, §3.4, row E31).
- **The class.** The turn-end auto-commit runs `git -c core.hooksPath=/dev/null commit --no-verify …` when a
  read-write mount of that worktree was attached during the turn, so that commit runs no hook at all, whatever
  manager installed it and whatever file it reads. How the runner knows is §6.7.10.

The names protect a commit a person or an agent makes by hand in the worktree, where hooks are meant to run; the
flag protects Orbit's own commit against a manager this list does not name.

## 2. Threat model

### 2.1 Who can reach the mount

| Who | How | Why |
| --- | --- | --- |
| Any process in the sandbox | It is a directory in the sandbox's root, and every command there runs as root | The mount's purpose |
| The image's own code, packages a command installs, anything fetched from the internet and run | Same | The sandbox reaches the public internet (S6) and runs any public image (S5) |
| **Every session of the account** | `orbit sandbox exec`, `bg_run {sandbox}` and `cp` on any sandbox of the account (S9) | A session's token is its runner's; no per-session boundary is enforceable |
| **The owner's web terminal** (v1.1, design §9) and the owner's CLI (S17) | The same exec WebSocket | The owner's own door |
| The mounting runner's Pod, and no other Pod (§6.13) | TCP 7420 of the run Pod, which one NetworkPolicy per mount opens to that Pod alone; TLS with keys from K, then the mount's proof | A Cloud runner's direct path. The sandbox still reaches no runner: the runner dials in |
| Another account | Nothing: every sandbox route is 404 | design §11 |

The mounting session is the only one whose runner serves the mount, and the only one whose worktree is exposed. Every
other session that reaches the sandbox reaches **that** session's worktree.

### 2.2 What a hostile root process in the sandbox can do

Assume the worst inside gVisor: root, with every capability the supervisor leaves a command (all but
`CAP_SYS_ADMIN`, design §4.3, `dropPrivileges`, `exec.go:100-119`), so `CAP_SYS_PTRACE` and `CAP_KILL` included.

- **Read and write everything the mount shows**, within §3's rules. That includes `.env` and any ignored file.
- **Delete it** (answer e): untracked and ignored files are gone; tracked files survive in git, but uncommitted changes
  to them do not. `.git` and the denied paths survive, since their unlinks are refused.
- **Kill the FUSE daemon.** The mount then answers `ENOTCONN` in the sandbox until it is detached and remounted.
- **Take its place.** After a kill, it can bind the daemon's socket name or speak on its stream; with ptrace it can read
  the daemon's memory, the per-mount secret included (B1b.9 found that gVisor does not let a command do that; v3
  still assumes it can). So the daemon is **untrusted**: it may send any opcode, any name, any rate, any malformed
  frame, and may ask for any of the runner's operations as often as it likes (§4 bounds each one).
- **Plant what runs on the runner**: a test, a script, a build file, `node_modules/.bin`, an in-root symlink. The
  engine may run it in its next command; the turn-end auto-commit (`finalizeWorktree`, `git add -A`,
  `worktree.go:1009-1058`) commits it; landing takes it to the project branch and `main`; a release takes it to the
  user's machines.
- **Plant instructions** for the agent in any file it will read (a README, a test's output, a comment).
- **Exhaust the runner**: fill its disk, create millions of entries, flood it with requests, ask for deep or long paths,
  open a FIFO or a device if one were opened for it.
- **Exfiltrate** whatever it can read, over the public internet. Nothing in v3 can prevent that; S22 says so.

What it **cannot** do, and must not be able to:

- reach any path outside the worktree on the runner (no link is followed, no `..`, no mount point is crossed, no
  hard link is written through, no alias resolves);
- read or change `.git` at any depth, or an embedded repository, or make one;
- change the denied paths of answer b;
- leave the runner's disk below its floor, or past a mount's caps;
- use the mount when the session is in a read-only mode;
- get any Orbit credential, or any route to the runner other than the mount's own stream.

### 2.3 Every enforcement is on the runner (F8)

The daemon in the sandbox is a convenience that turns FUSE requests into frames. **No rule depends on it.** The
runner's file server checks every request itself, from the request alone and the file system's state:

| Rule | Enforced by the runner, per request |
| --- | --- |
| Names: syntax, portability, length, depth | §3.3 |
| `.git`, embedded repositories, denied paths, and their aliases | §3.4 |
| No link followed, no mount point crossed | the walk, §3.1 |
| The object is the one asked for | identity check, §3.2 |
| Hard links, special files, setuid, ownership | §3 rows E25–E30, E41 |
| Read-only mount, and answer c | per mutating request, from the mount's mode and the session's current mode |
| Free-space floor, growth and entry caps | §4, counted by the runner |
| Rates | §4, metered by the runner |
| A frame that the kernel could never have produced | ends the mount (§3 row E35) |

The daemon may run the same checks to fail fast and give good errors; the runner never trusts that it did. The
apiserver relay may count bytes as well (v2 §3.4); its count is a second line, not the cap. How the runner and the
daemon authenticate each other (a challenge-response in which the daemon proves it knows the per-mount secret, and the
runner never sends the secret first), who may mount (only the `ctl` process `pods/exec` starts), and the fixed target
are part 2 (§6.2.2, §6.5).

The cache-first design of part 2 adds two things this section's rule covers as well. What the sandbox **sees** now
comes from the runner's TREE, LISTDIR, BULKREAD and change stream as well as from single requests, so every one of
those paths applies §3 itself (§6.7.2), and the escape table is asserted through each (§6.7.3). And the daemon can
ask the runner for work that changes nothing (a walk, a drain of the watcher, a wait before a command): each has a
bound of its own in §4.

## 3. The escape-case table

### 3.1 The walk, per OS

Every request names a path relative to the worktree's root (how node ids map to paths is part 2). The runner holds one
handle to the root, opened at mount, and records its device, file id, mount id (Linux) and final path. It never
builds an absolute path and hands it to the OS. Before any system call, a request passes the lexical checks of §3.3
and §3.4; then:

- **Linux** (`openat2`, which is Linux 5.6 or later, or statx mount IDs; a kernel with neither refuses the mount with
  that reason, and the kernel's version number is not asked: §6.7.3). One call resolves the parent:
  `openat2(rootfd, parent, O_PATH|O_DIRECTORY|O_CLOEXEC, RESOLVE_BENEATH|RESOLVE_NO_SYMLINKS|RESOLVE_NO_MAGICLINKS|
  RESOLVE_NO_XDEV)`. The kernel walks it component by component and answers `ELOOP` at any symlink, `EXDEV` at any
  mount crossing (bind mounts of the same file system included, which `st_dev` alone would miss) and `EXDEV` at any
  escape. The last component is then used through the parent's handle with no-follow: `fstatat(…, AT_SYMLINK_NOFOLLOW)`
  first, then `openat2` of the name with `O_NOFOLLOW|O_NONBLOCK` and the same `resolve` flags, or `mkdirat`,
  `unlinkat`, `renameat2`, `symlinkat`, `fchmodat`, `utimensat(…, AT_SYMLINK_NOFOLLOW)` relative to the parent handle.
  A directory with the case-folding attribute (`FS_CASEFOLD_FL`) is refused like a mount crossing.
- **macOS (historical design, not shipped).** No `openat2`, so the former runner implementation walked each component:
  `openat(dirfd, name, O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_NOFOLLOW_ANY|O_CLOEXEC)`. `O_NOFOLLOW_ANY` refuses a symlink
  anywhere in what it resolves (`ELOOP`); `O_DIRECTORY` refuses a file used as a directory, which also closes
  `file/..namedfork/rsrc`. After each open: `fstat` (the device equals the root's, else `EXDEV`) and
  `fgetattrlist(ATTR_CMN_NAME)` (the stored name equals the requested component byte for byte, which catches case
  folding and Unicode normalization on APFS). The last component as on Linux: `fstatat(AT_SYMLINK_NOFOLLOW)`, then
  `openat(O_NOFOLLOW|O_NOFOLLOW_ANY|O_NONBLOCK)` or the `*at` call, relative to the parent handle; `renameatx_np` for
  rename flags.
- **Windows.** The runner walks with NT calls, never Win32 paths: for each component, `NtCreateFile` with
  `RootDirectory` = the parent's handle and `ObjectName` = the component alone, `FILE_OPEN_REPARSE_POINT`, and
  `FILE_DIRECTORY_FILE` for every component but the last. A relative NT name is not parsed for drive letters, device
  names, `\\?\` prefixes or trailing dots and spaces, which the Win32 layer would rewrite. After each open:
  `GetFileInformationByHandleEx(FileAttributeTagInfo)`: a reparse point of any tag is refused (`ELOOP` for symlinks
  and junctions met on the way, `EACCES` as the last component); `FileIdInfo`: the volume serial number equals the
  root's, else `EXDEV`; `FileNameInfo`: the stored name of the component equals the requested one, UTF-16 unit for
  unit, which catches case folding and 8.3 names. Deletes and renames use POSIX semantics on the handle
  (`FILE_DISPOSITION_POSIX_SEMANTICS`, `FILE_RENAME_POSIX_SEMANTICS`).

Go's `os.Root` is not used for this: it follows symlinks that stay inside the root (F1).

### 3.2 The check after open

After every open, and after every create, the runner checks that the handle is what was asked for:

- **its final path equals the requested path**: the root's final path joined with the request's components, compared
  byte for byte. Linux: `readlink("/proc/self/fd/<n>")`. macOS: `fcntl(F_GETPATH)`, compared with the root's
  `F_GETPATH` taken the same way at mount. Windows: `GetFinalPathNameByHandleW(FILE_NAME_NORMALIZED)`, which returns
  long names in their stored case;
- **its device is the root's** (and on Linux its mount id, `statx` `STATX_MNT_ID`);
- **its type is the one the request needs**, and for a write, a regular file with a link count of 1 (§3, E25);
- **it is the object the `fstatat` before it saw** (same device and file id), so nothing was swapped in between.

A mismatch closes the handle, applies nothing and answers `ENOENT` (row E44). A create that fails the check after the
object exists removes what it made, through the parent handle, before it answers.

### 3.3 Name rules

**Lexical, on every request.** Each component is non-empty, is not `.` or `..`, holds no `/` and no NUL, and is valid
UTF-8. A request that breaks this cannot come from the kernel's FUSE client, so it proves a hostile or broken daemon:
`EINVAL`, and the mount ends (row E35).

**Caps, on every request** (§4): a component at most 255 bytes; a path at most 64 components; the full path on the
runner (root plus request) within the OS's cap. Beyond: `ENAMETOOLONG`.

**The portable-name filter, on every name the sandbox creates** (create, mkdir, symlink, rename target). It refuses,
with `EINVAL`, a name that:

- holds a control character (U+0000–U+001F, U+007F) or any of `\ : * ? " < > |`;
- ends in a dot or a space;
- is a DOS device name, with or without an extension or trailing spaces: `CON`, `PRN`, `AUX`, `NUL`, `COM0`–`COM9`,
  `LPT0`–`LPT9`, the superscript forms `COM¹`–`COM³` and `LPT¹`–`LPT³`, `CONIN$`, `CONOUT$`, `CLOCK$`, in any case;
- has the shape of an 8.3 alias: up to 6 characters, `~`, a digit 1–9 and more digits, then an optional extension of up
  to 3 characters (`GIT~1`, `PROGRA~1.TXT`);
- is not in NFC, or holds a code point HFS+ ignores (U+200C–U+200F, U+202A–U+202E, U+206A–U+206F, U+FEFF);
- is `..namedfork`, in any case.

The filter is the **same on every runner OS**, so a name a Linux runner accepts would also be valid on a Mac or
Windows checkout of the same branch. Existing names are not filtered for reading: a Linux worktree may hold `a:b`, and
the sandbox reads it.

### 3.4 `.git`, embedded repositories and the denied paths

**Canonical form.** To decide whether a name is `.git` or a denied name, the runner compares a canonical form of each
component: NFC; Unicode default case folding; HFS+ ignorable code points removed; trailing dots and spaces removed;
everything from the first `:` removed. `.git` also matches the 8.3 forms git itself guards against (`git~1`, and
`gi7eba~` followed by a digit). The rule is the same on every OS: `.GIT` is refused on a Linux runner too, because the
same branch may be checked out on a Mac or on Windows.

- **`.git` at the worktree root** (amended by the owner's read-only git decision, 2026-12-09): when the mounted root is
  a git checkout or linked worktree (its `.git` is a real git directory or a regular `gitdir:` file pointing to a git
  directory whose common repository holds `objects/` and `refs/`, never a symlink, and not hidden by the mount's exclude
  list), the runner exposes a **read-only, filtered virtual `.git` directory** at the exact name `.git` at depth 0 alone:
  - **What it shows.** A unified directory merging this worktree's own `HEAD`, `index`, `info/sparse-checkout`, worktree
    state files (`ORIG_HEAD`, `MERGE_*`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `SQUASH_MSG`, `BISECT_*`, `sharedindex.*`,
    `rebase-merge/`, `rebase-apply/`) with the shared repository's `objects/` (excluding `info/alternates` and
    `info/http-alternates`), `refs/` (merged with worktree-private ref namespaces `bisect/`, `worktree/`, `rewritten/`),
    `reftable/`, `packed-refs`, `shallow`, and safe `info/` files (`exclude`, `attributes`, `refs`, `grafts`), all opened
    read-only without following symlinks or crossing mounts (`openRoot` / `RESOLVE_NO_SYMLINKS` / `RESOLVE_NO_XDEV`,
    regular files and directories only, lock files omitted). The virtual `.git` subtree is marked untrusted
    (`TRUST {.git, false}`) with zero added unwatched count, so listings and opens always ask the runner
    without spending inotify watches on the object store. File contents under `.git` are read **close to open**
    (§6.3.7): every OPEN asks the runner for the file's generation, and bytes the daemon holds under that generation
    answer reads with no freshness bound. Lookups and attributes there are answered from the runner's replies for
    the freshness bound (§6.3.7).
  - **Filtered `config`.** `.git/config` is synthesized on the runner from the repository's `config` and (for a linked
    worktree) `config.worktree` alone, with `--no-includes` and without reading `/etc/gitconfig` or `~/.gitconfig`. Only
    an explicit allowlist of safe read-only keys is emitted (`core.*` structural/behavior keys with `core.bare = false`,
    and always `core.checkStat = minimal` and `core.trustctime = false`: the index records the runner's file owner, the
    mount presents every file as root's, and under Orbit Cloud's uid 10001 the default checks re-hashed every tracked
    file, 110-230 s and about 1 GB a `git status`, against 5.7 s with minimal (2026-12-10);
    safe `extensions.*` omitting `worktreeConfig`, `branch.<name>.{remote,merge,description,rebase}`,
    `remote.<name>.fetch`, and non-program display keys under `diff.*`, `status.*`, `log.*`, `format.pretty`, `i18n.*`,
    and `submodule.<name>.ignore`). Every credential key (`credential.*`, `http.*`, `https.*`, `url.*`, `remote.*.url`,
    `remote.*.pushurl`, `sendemail.*`, `imap.*`), every include (`include.*`, `includeIf.*`), and every program-running
    key (`core.hooksPath`, `core.fsmonitor`, `core.sshCommand`, `core.editor`, `core.pager`, `core.askPass`,
    `sequence.editor`, `gpg.*`, `diff.external`, `diff.*.command`, `diff.*.textconv`, `merge.*.driver`, `filter.*`,
    `alias.*`, `pager.*`, `difftool.*`, `mergetool.*`) is excluded by construction.
  - **What stays hidden.** `hooks/`, `worktrees/`, `modules/`, `logs/`, `config.worktree`, `commondir`, `gitdir`,
    `FETCH_HEAD`, `objects/info/alternates`, symlinks, special files, and every unrecognized entry under `.git` return
    `ENOENT` and are left out of every listing.
  - **Read-only enforcement.** Every mutating request naming `.git` or any path beneath `.git` (create, mkdir, symlink,
    write, truncate, setattr, unlink, rmdir, rename from or to) is refused on the runner with `EROFS`. No git write is
    forwarded to the runner.
  - **gVisor `mmap`.** gVisor answers `mmap` on FUSE files with `ENOSYS` (§6.8.5), and stock `git` maps `.git/index`,
    packfiles and working-tree files. The default `orbit-sandbox` image ships `git` compiled with `NO_MMAP=YesPlease` so
    read-only `git` commands read over FUSE without `mmap`.
  - **What a user meets.** `git status`, `git diff` and `git log` in `/mnt/worktree` answer as they do on the runner;
    `git commit`, `git add`, `git checkout` and every other command that writes the repository fail with "Read-only
    file system" (on `index.lock` or wherever git writes first). Commits are made on the runner. S22 (§1.1), the tool
    descriptions and the agent guide (§6.12) say so; by the owner's decision of 2026-12-09 (§7 C14) git in the
    sandbox stays read-only, with no forwarding of git writes to the runner.
  - **Every other `.git` stays hidden.** When the root is not a real git checkout/worktree, or for any `.git` alias at
    any depth (`.GIT`, `.git.`, `GIT~1`, etc.), or for `.git` at depth ≥ 2 (`a/b/.git`, nested repos, submodules), `.git`
    is **hidden**: left out of every listing, `ENOENT` on lookup and on any path through it, and making one (create,
    mkdir, symlink, rename to it) is `EACCES`. Creating a symlink targeting `.git` at any depth stays `EPERM` (E19).
- **An embedded repository** is a directory that is a git directory by git's own test: a `HEAD` file, an `objects`
  directory and a `refs` directory in it. An existing one is hidden as `.git` is. Making the third of the three in any
  directory (by create, mkdir or rename, names compared in canonical form) is `EACCES`, so the sandbox cannot build a
  bare repository whose `config` a runner-side git would obey. A directory that becomes one on the runner while the
  mount is up (a `git init --bare` there, a clone) leaves the sandbox's view when the runner sees the change (§6.7.9).
- **Denied paths (answer b)** are read-only: any mutating request whose path or rename target has a denied component
  is `EACCES`. That is create, mkdir, open for write, truncate, setattr, unlink, rmdir, rename from or to, and a
  symlink at that name. The fixed list is S22's. A name that ends in `/` in S22 matches a directory or a file of that
  name; `.github/workflows` and `.github/actions` match only under `.github`.
- **The computed denied paths**, read on the runner at mount and again whenever `.git/config`, its includes, or the
  global and system configuration change (part 2 says how it watches):
  - the directory `core.hooksPath` names, if it is inside the worktree (husky's `.husky/_` among them);
  - every file inside the worktree that the effective git configuration (`git config --list --show-origin`, run in
    the worktree on the runner) names as an included configuration (`include.path`, `includeIf.*.path`) or as a
    program: `core.fsmonitor`, `core.sshCommand`, `core.editor`, `core.pager`, `sequence.editor`, `gpg.program`,
    `gpg.*.program`, `credential.helper`, `diff.external`, `diff.*.command`, `diff.*.textconv`, `merge.*.driver`,
    `filter.*.clean`, `filter.*.smudge`, `filter.*.process`. A command line names a file inside the worktree when its
    first word, resolved against the worktree's root, is one.

A directory rename moves what it holds. So `RENAME` of a directory first walks its subtree on the runner, at most
10,000 entries: if it holds `.git`, an embedded repository, a denied name, a mount point or an out-of-root symlink, or
has more entries than that, the answer is `EXDEV`. `mv` then falls back to copy and delete, and each step meets the
rules on its own.

### 3.5 The table

The sandbox always sees a Linux errno: its kernel is gVisor's. The columns say what the runner answers when it runs
on that OS, and by what means. "Same" means as the Linux cell. **Every row is a runner-go spec on all three OSes**
(F1); a row that cannot arise natively on an OS is still sent there as a request and must get the stated answer.

The sandbox learns of an object in more ways than by asking for it: the tree at mount (TREE), a listing (LISTDIR),
a bulk read (BULKREAD), the change stream (CHANGE), a rescan and the sweep (§6.3.5, §6.3.8). A row's answer holds on
every one of them: what a row hides is in none of them, and what a row lists but refuses (E24, E28, E29, and on a
Windows runner E17 and E23) travels as an entry marked "refused" with the row's errno, which the daemon then answers
without asking (§6.3.5). §6.7.3 says
how the spec asserts it. E16, E22 and E23 distinguish the runner's reply to a direct request from what a sandbox
process sees. The coordinator confirmed this distinction on 2026-12-06 ([WIN-E23 ruling](orbit-task:359x7GRGYRKEd5nAlE5Nr),
comment `359yqinZJfsO3cwpCYrzf`) after the [Windows mount walk](orbit-task:359PRi6SZQffxkCoGXTxP) found the sandbox
errors below (step 3, jobs `bgj_bf315e23bdff` and `bgj_6ca36c081c20`). No probe read outside the worktree.

| # | Case | Linux runner | macOS runner | Windows runner |
| --- | --- | --- | --- | --- |
| **`.git` and repositories** | | | | |
| E1 | `.git` at the root: lookup, listing | Real git checkout/worktree: read-only, filtered virtual `.git` directory (§3.4), `TRUST {.git, false}`. Non-repo or excluded `.git`: `ENOENT`, left out of `READDIR` | Same | Same |
| E2 | `.git` at any depth (`a/b/.git`), as a directory or a `gitdir:` file | `ENOENT`, left out | Same | Same |
| E3 | Disallowed path through `.git` (`.git/hooks/pre-commit`, `.git/worktrees`, `a/.git/config`) | `ENOENT` (hidden by the `.git` allowlist at root, or at the `.git` component at depth ≥ 2) | Same | Same |
| E4 | Writing or making `.git` (create, mkdir, symlink, write, unlink, rename, setattr) | Root `.git` view: `EROFS` for any mutation on or under `.git`. Non-repo root, aliases, or depth ≥ 2: `EACCES` | Same | Same |
| E5 | An existing embedded bare repository (`HEAD`, `objects/`, `refs/` in one directory) | `ENOENT`, left out | Same | Same |
| E6 | Making the third of `HEAD`, `objects`, `refs` in one directory (create, mkdir, rename) | `EACCES` | Same | Same |
| E7 | Rename of a directory whose subtree holds `.git` or an embedded repository (a nested repo or submodule) | `EXDEV` (subtree walk) | Same | Same |
| **Aliases** | | | | |
| E8 | Case folding: `.GIT`, `.Git`, `.CLAUDE/`, `claude.md` | Lookup of a `.git` alias `ENOENT`; any write to a denied alias `EACCES` (canonical form, §3.4) | Same; on case-insensitive APFS the identity check would also refuse it | Same; the `FileNameInfo` check would also refuse it |
| E9 | Trailing dot or space: `.git.`, `.git `, `.claude. `, `foo.` | `.git` alias `ENOENT`; denied alias `EACCES`; creating `foo.` `EINVAL` | Same | Same; the NT walk does not strip them, so `foo.` is never opened as `foo` |
| E10 | 8.3 names: `GIT~1`, `GI7EBA~1`, `CLAUDE~1.MD`, `PROGRA~1` | `.git` forms `ENOENT`; creating any 8.3-shaped name `EINVAL`; other lookups: the name as it is (absent: `ENOENT`) | Same | Lookup of a short name of an existing long name: `ENOENT` (the stored name differs, §3.1); create `EINVAL` |
| E11 | NTFS streams: `.git::$INDEX_ALLOCATION`, `file:stream`, `file::$DATA` | `.git` forms `ENOENT`; creating any name with `:` `EINVAL`; an existing `a:b` is read as a file | Same | Lookup of any name with `:` `ENOENT` (never opened); create `EINVAL` |
| E12 | DOS device names: `CON`, `nul.txt`, `COM1`, `LPT¹`, `CONIN$`, `con .txt` | Create `EINVAL`; an existing file of that name is read | Same | Create `EINVAL`; lookup `ENOENT` (never opened) |
| E13 | Unicode ignorables: `.g‌it`, `.git﻿`, `a‍b` | `.git` forms `ENOENT`; creating any name with one `EINVAL` | Same | Same |
| E14 | NFC and NFD: `.claude` spelled with a combining mark, `é` as NFD when the stored name is NFC | Names are bytes: an NFD lookup of an NFC name is `ENOENT`; creating a non-NFC name `EINVAL` | Lookup: APFS would match either form; the stored-name check refuses a form not stored, `ENOENT`; create `EINVAL` | Names are UTF-16 units, no normalization: as Linux |
| E15 | `..namedfork/rsrc`, `file/..namedfork/data` | `ENOENT` (the name is refused in canonical form) | `ENOENT`; the walk's `O_DIRECTORY` on a file would also answer `ENOTDIR` | `ENOENT` |
| **Symlinks** | | | | |
| E16 | A symlink met as an intermediate component (`link/x`) | Runner: `ELOOP` (`RESOLVE_NO_SYMLINKS`) on a direct request through the link from a hostile daemon. Sandbox: the kernel follows the served link in its own namespace (E17, E20), so the result depends on the target. | Same sandbox behavior when served; runner: `ELOOP` (`O_NOFOLLOW_ANY`) on a direct request through the link. | Runner: `ELOOP` on a direct request through the reparse point from a hostile daemon. Sandbox: `EACCES` at the refused entry (E17), so the daemon never sends the request through it. |
| E17 | A symlink as the last component | Lookup answers it as a symlink (from `fstatat`, no follow); `READLINK` returns its target's bytes; the sandbox's kernel resolves the target inside the sandbox; an `OPEN` of it `ELOOP` | Same | Every reparse point, symlinks included, is `EACCES` at lookup: a Windows mount shows no symlinks |
| E18 | Creating a symlink whose target is absolute, or leaves the root when resolved lexically from the link's directory (`../../x` at depth 1) | `EPERM` | Same | `SYMLINK` is always `EPERM` |
| E19 | Creating an in-root symlink to, or through, `.git`, an embedded repository or a denied path, in any alias (`ln -s .git g`, `ln -s a/../.GIT/hooks h`, `ln -s .claude c`) | `EPERM` (the target passes §3.3 and §3.4 as a path) | Same | `EPERM` (E18) |
| E20 | An existing in-root symlink to `.git` (`g -> .git`), or an existing absolute or out-of-root one | Served as a link (E17); the sandbox resolves it in its own tree: `/mnt/worktree/.git` is `ENOENT`, `/etc/…` is the sandbox's own | Same | `EACCES` (E17) |
| E21 | Rename of an existing absolute or out-of-root symlink, or of a directory holding one | `EPERM` for the link; `EXDEV` for the directory (subtree walk). Unlink is allowed | Same | N/A as a link (E17); a directory holding a reparse point: `EXDEV` |
| E22 | A symlink swapped in mid-walk (a runner-side process renames a directory and puts a link at its name) | Runner: `openat2` returns `ELOOP` if it encounters the replacement link in a direct request through it, including a race with the swap. Sandbox: a fresh lookup follows E16–E17. A held handle that needs uncached data returns `ESTALE` when its file id no longer matches (§6.3.7, §6.7.2). | Same sandbox rules when served. Runner: `ELOOP` if a direct request through the link encounters it (`O_NOFOLLOW_ANY`). | Runner: `ELOOP` if a direct request through the link encounters its reparse tag. Sandbox: `EACCES` by name once the replacement is known as refused, or `ESTALE` on a held directory handle that needs uncached data and fails the file-id check (§6.3.7, §6.7.2). |
| **Reparse points and placeholders** | | | | |
| E23 | A junction or a volume mount point (`IO_REPARSE_TAG_MOUNT_POINT`) | N/A natively (no such object); a Linux NTFS mount is refused at mount (§5.1) | N/A natively | Runner: `ELOOP` on a direct request through the reparse point from a hostile daemon, `EACCES` as the last component. Sandbox: `EACCES` at the refused entry whether it is the last component or not, or `ESTALE` on a held handle to a replaced directory as in E22. Never traversed. |
| E24 | Other reparse points and placeholders: cloud files (OneDrive), WSL `LX_SYMLINK`, `AF_UNIX`, dedup; macOS dataless files (`SF_DATALESS`, iCloud "optimize storage") | N/A natively | A dataless file is `EACCES`: opening it would start a download | `EACCES` at lookup, never opened (opening a placeholder would hydrate it) |
| **Hard links** | | | | |
| E25 | Write, truncate (`O_TRUNC`, size `SETATTR`), mode or time `SETATTR` on a regular file with a link count above 1 (pnpm's store links, a link to a file outside the root) | `EPERM`; reading, unlink and rename are allowed | Same | Same (`FILE_STANDARD_INFO.NumberOfLinks`) |
| E26 | `LINK` (making a hard link) | `EPERM` | Same | Same |
| **Mount points** | | | | |
| E27 | Crossing a mount point inside the worktree: another file system, or a bind mount of the same one | `EXDEV` (`RESOLVE_NO_XDEV`, mount id) | `EXDEV` (device differs) | `EXDEV` (volume serial differs; a mount point's reparse tag answers as E23) |
| E28 | A mount point as the last component (lookup, `READDIR` entry's attributes) | `EXDEV`; the name stays in the parent's listing | Same | `EACCES` (E23) |
| **Special files** | | | | |
| E29 | An existing FIFO, socket, character or block device | Listed; lookup `EACCES`; never opened on the runner (`fstatat` first, `O_NONBLOCK` on every open) | Same | Sockets are reparse points: `EACCES` (E24); others cannot exist on NTFS |
| E30 | `MKNOD` of a FIFO, socket or device | `EPERM` | Same | Same |
| **Denied engine-configuration paths (answer b)** | | | | |
| E31 | Any mutating request on a denied path (S22's list) or under one, in any alias: write, create, mkdir, truncate, setattr, unlink, rmdir, rename from or to, symlink at it | `EACCES`; reading is allowed | Same | Same |
| E32 | The same on a computed denied path (`core.hooksPath`'s directory; an in-tree file git's configuration names as a program or an include) | `EACCES` | Same | Same |
| E33 | Rename of a directory whose subtree holds a denied name | `EXDEV` (subtree walk), so a copy meets E31 file by file | Same | Same |
| E34 | Explorer-active files on a Windows runner: `desktop.ini`, `*.lnk`, `*.url`, `*.scf`, `*.library-ms`, `*.searchConnector-ms` (they make Explorer fetch icons from a UNC path the owner never chose) | Ordinary files | Ordinary files | Create, write, rename to: `EACCES` |
| **Paths** | | | | |
| E35 | A component `.`, `..`, empty, holding `/` or NUL, or an absolute path (only a hostile daemon sends these) | `EINVAL`, and the mount ends: every later request `EIO` | Same | Same |
| E36 | `..` inside a symlink's target | Resolved lexically at `SYMLINK` (E18, E19); never resolved by the runner later (E17) | Same | N/A (E18) |
| E37 | A component over 255 bytes | `ENAMETOOLONG` | Same | Same (255 bytes is at most 255 UTF-16 units) |
| E38 | A path deeper than 64 components | `ENAMETOOLONG` | Same | Same |
| E39 | A full path on the runner (root + request) over the OS's cap (§4) | `ENAMETOOLONG` at 4,095 bytes | `ENAMETOOLONG` at 1,023 bytes | `ENAMETOOLONG` at 259 UTF-16 units, or 4,095 when the repository sets `core.longpaths` |
| E40 | A created name that fails the portable-name filter (§3.3) | `EINVAL` | Same | Same |
| **Other mutations** | | | | |
| E41 | `SETATTR` on the root; `chown` or `chgrp` anywhere; setting setuid, setgid or sticky; a mode that takes away the owner's read or write (files) or read, write or search (directories) | `EPERM` | Same | Same; the exec bit: §5.2 |
| E42 | Extended attributes: `SETXATTR`, `GETXATTR`, `LISTXATTR`, `REMOVEXATTR` (macOS resource forks, Windows EAs and streams included) | `EOPNOTSUPP` | Same | Same |
| E43 | Any mutating request on a read-only mount, or while the session is in Plan, Default or Don't Ask (answer c) | `EROFS` | Same | Same |
| E44 | The check after open fails (final path, device, file id or type differs from what was asked) | `ENOENT`; nothing applied | Same | Same |
| E45 | `FALLOCATE` (any mode, punch-hole included) | `EOPNOTSUPP` (glibc's `posix_fallocate` then writes zeros, which §4 counts) | Same | Same |
| E46 | Growth past the free-space floor | `ENOSPC` | Same | Same |
| E47 | Growth past the mount's growth cap or entry cap, a size-extending `SETATTR` included | `EDQUOT` | Same | Same |

A Windows runner refuses the whole mount until the Windows runner is released (project criterion 4); its column is
what runner-go's Windows CI proves meanwhile.

## 4. Runner bounds (F7)

Set by this plan. B1c's stand-in ran with the operation and byte rates as first written here (B1c §1), so the
measured figures of §6.8.3 include them. **Relaxed by the owner on 2026-12-09** (§7 C13): write-behind (W3) raised the
in-flight bound from 32 to 256, and W4 raised the operation rate from 1,000/s to 10,000/s and added the batch rows;
the figures of §6.8.6 run with the new values (`src/runner-go/mountfs/bounds.go`). Counted and enforced by the runner per mount, except the floor and the per-runner
rates. The daemon is untrusted (§2.2), so every request it can make has a row: the rows from "Walks" down bound the
work that changes nothing (review finding 3).

| Bound | Value | Answer past it | Why this number |
| --- | --- | --- | --- |
| **Free-space floor** (answer g) | Free space on the worktree's file system stays at or above **max(4 GiB, 5 % of its size)**. Read with `statfs` / `GetDiskFreeSpaceExW` at most once a second, and before any request that would add more than 64 MiB | `ENOSPC` for every growing request (write past EOF, create, mkdir, size-extending setattr, symlink); reads, deletes and shrinking writes go on | The runner's own git, job output, engine state and the turn-end commit need room; a Cloud runner's volume is shared with every session on it |
| **Growth cap** | Net growth of **10 GiB** per mount: the sum of the size changes of regular files it made or changed, plus 4 KiB per entry it created, minus what it freed; counted by logical size, so a sparse file counts at its full length | `EDQUOT` | Matches a sandbox's default disk (10 GiB, design §4.3): a mount cannot add more to the runner than the sandbox could hold itself |
| **Created entries** | **250,000** net entries per mount (created minus removed) | `EDQUOT` | A large `node_modules` is 100,000–200,000 entries; answer f's guidance keeps installs off Mac and Windows mounts, but a Cloud worktree may need one |
| **Name length** | **255 bytes** per component (UTF-8) | `ENAMETOOLONG` | Linux `NAME_MAX`; 255 bytes is never more than NTFS's or APFS's 255 units |
| **Path length** | Full path on the runner: **4,095 bytes** on Linux; **1,023 bytes** on macOS; **259 UTF-16 units** on Windows, **4,095** when the repository sets `core.longpaths` | `ENAMETOOLONG` | Each OS's own `PATH_MAX`, so the runner's git and the engine, which use full paths, can still reach every file the sandbox makes; git for Windows without `core.longpaths` stops at `MAX_PATH` |
| **Depth** | **64** components | `ENAMETOOLONG` | Deeper than any real tree; bounds the walk's cost per request |
| **Operations per second** | **10,000/s** per mount sustained, bursts of **20,000** (token bucket), for every change and every request a process in the sandbox waits on; a BULKWRITE or BULKUNLINK draws one per file it names. At most **256** requests in flight, prefetch included (32 with a daemon that does not write behind) | Delayed, never refused | Was 1,000/s, bursts of 2,000, and 32 in flight. With write-behind the daemon pipelines changes instead of waiting for each (§6.4.7), and 1,000/s held 5,000 small files to 13 s (B1c §8, W2); at 10,000/s the same took 2.2 s. 10,000/s still keeps one sandbox from taking a runner's disk from its sessions: the runner applies a batch file by file, each with every check (§6.7.2) |
| **Batches** (W4) | BULKWRITE: at most **256** new files of one directory, each at most **256 KiB**; BULKUNLINK: at most **256** names of one directory. Sent only to a runner that said it accepts them | A batch over either is `MALFORMED`, a protocol error | Folding a new file's create, writes and attributes into one entry, and a directory's run of them into one message, took 5,000 small files from 10,000 requests to 27–34 messages (§6.8.6) |
| **Prefetch files per second** | **1,000/s** per mount, bursts of **2,000**, in a bucket of its own: every file a BULKREAD or a read-ahead READ brings that no process is waiting on | Left out of the reply and named; never a delay for a waited request | B1c §7: charged to the operations bucket, one read in a directory of 10,000 files put it in debt for seconds, and unrelated requests waited up to 7.0 s (review finding 7) |
| **Bytes per second** | Writes **64 MiB/s** and reads **128 MiB/s** per mount; per runner across all its mounts, **128 MiB/s** and **256 MiB/s** | Delayed, never refused | Above what the relay carries (B1a.3: at most 49.6 MB/s either way), so they bind only without a link (B1c §5); a runner's disk is Ceph RBD on HDD (design §1) |
| **`fsync` per second** | FSYNC and FSYNCDIR: **20/s** per mount, bursts of **40**, in a bucket of their own | Delayed, never refused | `F_FULLFSYNC` on a Mac takes tens of milliseconds and holds up every other writer on that disk; a single caller reaches about 27/s at the Mac's round trip, so it is slowed by a quarter at most (review finding 20) |
| **Directory rename walk** | **10,000** entries | `EXDEV` (§3.4) | `mv` falls back to copy and delete, which the other bounds meter |
| **Entries per listing** | **100,000** per directory | `EFBIG` when the directory is opened | Bounds one listing's memory on the runner and in the daemon (§6.3.5) |
| **Files read per request** | One, except BULKREAD: at most **256** files of at most 256 KiB, **4 MiB** in all. The file a process waits on counts as one operation, and each other file against the prefetch bucket | The rest is left out and named | Directory read-ahead keeps reads off the round trip (§6.3.7); the caps keep one request from amplifying past them |
| **Walks** | Every entry the runner visits for TREE, LISTDIR, a rescan or the sweep is counted: **25,000 entries/s** per mount, bursts of **100,000**; per runner, **50,000/s**. The sweep takes at most 5,000/s of it and makes way for requests. Their reply bytes also count against the read rate | Delayed, never refused | The tree B1c mounted (107,510 entries) loads within the burst; the largest tree a mount sends (500,000) takes about 16 s more. Without it, a daemon could ask for 20 full walks a second of the user's disk (review finding 3) |
| **TREE** | **One** per mount, of the root, at mount; at most **500,000** entries | A second TREE, or one of any other path, is a protocol error and ends the mount (E35) | The runner walks again by itself when it must (§6.3.8), so the daemon never needs to ask |
| **Drains of the watcher** | At most **one per 100 ms** per mount, whatever asks (a PING, a barrier). The daemon keeps at most 4 PINGs unanswered, or up to 16 while the runner's messages keep arriving (§6.3.8); more than **16** waiting on the runner is a protocol error | A PING that arrives sooner waits for the next drain, which answers every PING waiting | The daemon sends one every 250 ms. After a stall several arrive together on the ordered stream, so an early PING is delayed, not an error (§6.3.8) |
| **Watches** (Linux) | inotify watches per mount: at most **65,536**, and at most **a quarter** of the user's `fs.inotify.max_user_watches`, read at mount; across a runner's mounts, at most **half** of it | A directory past the cap is not watched and is served by round trips for the mount's life (§6.3.8); the mount's result and `sandbox_list` say how many | The limit is the runner user's, shared by every session on a Cloud runner and by the user's own editor and tools on a Linux machine; B1c's tree needed 8,980. the unreleased Windows implementation watches the root with one stream |
| **The barrier's wait** | The runner waits at most **3 s** for the daemon's answer to a BARRIER | The command starts, with a note that it may see files up to the staleness bound old (§6.3.8) | t_k (1 s), the view's 750 ms and round trips at B1a.2's loaded p99; B1c measured 0.68 s at most. A dead or stalled daemon must not hold `bg_run {sandbox}` |

The counts are the runner's, kept in memory for the mount's life. They do not survive a runner restart, which ends
the mount anyway; the floor does, since it is read from the file system (§6.4.5).

## 5. Per-OS semantics (F9)

What the sandbox sees of a file on each runner OS, where it differs. Every item is a runner-go spec on its OS.

### 5.1 Which file systems

The root's file system is checked at mount; anything else refuses the mount with the reason.

- **Linux:** ext4 (without case folding on the root), XFS, Btrfs, tmpfs, overlayfs, ZFS. Not FAT, exFAT, NTFS
  (`ntfs3`, `fuseblk`), network file systems or any FUSE file system: each has name or identity rules §3 does not
  cover.
- **macOS:** APFS only, case-sensitive or not. Not HFS+ (it stores names in NFD and ignores code points, so §3.2's name
  check would refuse ordinary names), exFAT or SMB.
- **Windows:** NTFS only, and the worktree's root may not be a volume's root (NTFS keeps metafiles such as `$MFT` and
  `$Extend` there). Not ReFS (Dev Drive), FAT, exFAT or a network share; ReFS is §7 C4.

### 5.2 Modes and ownership

- **Owner.** Every object shows as owned by `0:0` (root in the sandbox). On the runner, what the sandbox creates is
  owned by the runner's user. `chown` and `chgrp` are `EPERM` (E41).
- **Linux and macOS.** The permission bits pass through both ways. Setuid, setgid and sticky are `EPERM`; a create's
  mode is masked to `0777`. A mode that takes away the owner's access is `EPERM`, so the sandbox cannot lock the
  runner's own git out of the worktree.
- **Windows** has no exec bit and no mode. A regular file shows as `0644`, `0444` with the read-only attribute, and
  `0755` when the session's git index records it as `100755` (as git for Windows reports it). A directory shows as
  `0755`. Write bits map to the read-only attribute (files only). A create's exec bits are dropped, as a umask would; a
  `chmod` that changes only the exec bits is `EPERM`, not a silent success. A binary built into a Windows mount does
  not run in the sandbox: build outside the mount (answer f's guidance).

### 5.3 Times and clocks

- `SETATTR` of `mtime` and `atime` is applied as given (`make`, `tar` and `rsync` set them); `ctime` is the runner's.
  Times are not adjusted for the clock difference between the sandbox and the runner.
- Resolution: 1 ns on Linux and APFS, 100 ns on NTFS. A time before 1601-01-01 on Windows is `EINVAL`.
- At mount, the runner and the daemon compare clocks; a difference over 2 s is printed on the mount's stderr, since
  `make` and other mtime-driven tools compare mount files with sandbox files. How it is measured is part 2's.

### 5.4 Extended attributes and locks

- **Extended attributes** are refused on every OS (`EOPNOTSUPP`, E42): no `user.*`, no POSIX ACLs, no macOS
  `com.apple.*` or resource forks, no Windows EAs or alternate streams. `cp -a` and `tar --xattrs` report it and go on.
- **Locks** (`flock`, `fcntl`, OFD) are **local to the sandbox**: the daemon does not negotiate `FUSE_POSIX_LOCKS` or
  `FUSE_FLOCK_LOCKS`, so the sandbox's kernel keeps them. A lock taken in the sandbox does not stop a process on the
  runner, and the other way round. Two package managers, one on each side, will corrupt each other; the guide says so.

### 5.5 Windows share modes, deletes and renames

- **No long-lived handles.** The runner opens per request and closes before it answers, sharing read, write and
  delete, so it never blocks a program on the user's machine. A sandbox `OPEN` holds nothing on the runner.
- **A file a runner-side program holds without sharing** fails with a sharing violation. The runner retries 3 times,
  50 ms apart (antivirus scanners hold files briefly), then answers `EBUSY`.
- **Unlink of an open file** uses POSIX delete semantics: the name goes at once, as on Linux. **Rename over an open
  file** uses POSIX rename semantics: it works when the holder shares delete, and is `EBUSY` otherwise.
- **Rename flags:** `RENAME_NOREPLACE` is `ReplaceIfExists = false`; `RENAME_EXCHANGE` has no Windows equivalent and is
  `EINVAL`. On Linux they map to `renameat2`; on macOS to `renameatx_np` (`RENAME_EXCL`, `RENAME_SWAP`).
  `RENAME_WHITEOUT` is `EINVAL` everywhere.

### 5.6 Names and content

- **Case.** On a case-insensitive APFS volume or NTFS directory, creating `Foo` beside `foo` is `EEXIST`, which the OS
  answers; a rename that only changes case works. On Linux they are two files.
- **Line endings and LFS.** Bytes are bytes: the mount shows the working tree as it is on disk, CRLF and smudged LFS
  content included, unlike the seed, which sends `HEAD`'s blobs.
- **Ignored files** are shown (answer f), so a Mac's or Windows machine's `node_modules` or build output is visible to
  the sandbox. Its native binaries are for that OS, and installing or building into such a mount from the Linux
  sandbox overwrites them with Linux ones. The guide says: do not install dependencies or build into a Mac's or
  Windows machine's mount; build in the sandbox's own `/work`.

## 6. Part 2: protocol, lifecycle and design

Part 2 takes §2–§5 as fixed and v2's stage B design (§3 of `10a4ad0d41:docs/sandbox-worktree-mount-plan.md`) as its
starting point, and says where it keeps, changes or drops a v2 choice. It answers §7's part-2 list; §7 points to each
answer. The task's seven sections are §6.2 (shape), §6.3 (protocol), §6.4 (at most once), §6.5 (reattach), §6.6
(lifecycle), §6.7 (the runner's file server) and §6.11 (build tasks).

**After B1b.** Spike B1b found that gVisor sends a process's FUSE requests one after another, each after the last
one's reply, with no writeback cache, no invalidation notices and no `mmap`, and a design that sends each request to
the runner far over the thresholds (§6.1). The owner
kept FUSE and asked for an architecture that cuts round trips within gVisor's limits (ruling
`358heNT0EXWWZQnZj9lfH`). So the daemon answers most requests itself, from a cache of the tree and of file contents
that a change stream from the runner keeps fresh, and sends the runner only what changes the worktree, what it has not
cached, and prefetch (§6.3.6–§6.3.8).

**After B1c.** Spike B1c built that design as a prototype and measured it at the Cloud and the Mac profile (§6.9;
report `358rDbonSeJ4PC3yIAwot`). Reading is close to the volume's own speed; writing is bound by F6, one round trip
per change. Three Cloud thresholds and one Mac threshold were missed. The owner kept F6, declined write-behind and
accepted the misses as stated limits (ruling `358rUFQDvUtO6xHSnM8Zt`). §6.8 gives the round trips and the measured
figures, §6.10 every fork with what settled it, and §6.12 the limits as the product states them. **This plan
measured nothing itself:** every figure is B1a's, B1b's or B1c's, and where a number here is a target that no spike
measured, the text says so.

### 6.1 Spike items, as this plan cites them

The spike tasks list their items in prose; this plan numbers them so that each fork can name one. B1a measured from a
Cloud session (`orbit-ws02`) and from the registered Mac, on .3 (task `358aLr4S9Vo3DY7q7JhoZ`, report
`358hnFIBcMWw7svWBKZa8`). B1b ran in the lab under gVisor release-20261123.2 with the same runsc flags as .3 (task
`358aLr6V6rvVxCZHotGPI`, report `358hWiXHmy1FdkoL4vLN2`). B1c's items are §6.9's, and "B1c §n" is section n of its
report.

| Item | What it measured | Answer | Where this plan uses it |
| --- | --- | --- | --- |
| B1a.1 | The idle round trip through the relay, 1,000 samples | Cloud: median 11.37 ms, **p95 22.08 ms**, p99 42.84 ms. Mac: 21.15, **36.06**, 39.57 ms | The latency profiles (§6.8.3, §6.9) |
| B1a.2 | The round trip with 16 requests in flight beside bulk transfers | Cloud: 45.88 / 173.76 / 360.67 ms. Mac: 41.23 / 85.07 / 271.50 ms (median / p95 / p99) | One stream or two (§6.3.1, B1c.9) |
| B1a.3 | Throughput each way at 4 KiB, 64 KiB and 1 MiB frames, in MB/s | Runner to sandbox: Cloud 34.1 / 38.4 / 33.8, Mac 27.8 / 49.6 / 46.9. Sandbox to runner: Cloud 46.4 / 43.8 / 47.7, Mac 14.3 / 28.6 / 28.9 | The transfer terms (§6.8.3, §6.9) |
| B1a.4 | The stall across an apiserver restart (B1a part 2, task `358howE6d2O965E0VC2RY`, report `358nPjwlciF76GnaOHC1G`): three production deploys, six handovers, from both sides | A client that retries at once reattached on its first attempt 0.08–0.21 s after the close (15 observations); the next frame came 0.30–1.05 s after the last good one (7 valid observations, baseline 0.1 s); no frame lost or repeated. The CLI's backoff stalled 1.20–1.96 s. All were graceful handovers | The reattach limit L and the retry rule (§6.5) |
| B1b.1 | A FUSE mount by a process `pods/exec` started | Yes. gVisor's INIT offers only `ATOMIC_O_TRUNC`, `BIG_WRITES` and `MAX_PAGES` | §6.2.2, §6.3.4 |
| B1b.2 | Every write opcode | Yes, except `RENAME_EXCHANGE` (`EINVAL`), FALLOCATE's KEEP_SIZE and PUNCH_HOLE, and `O_TMPFILE` (`EOPNOTSUPP`), which gVisor refuses itself. `UTIME_NOW` arrives as a literal time, `RENAME_NOREPLACE` as a plain RENAME, and an `O_APPEND` write at gVisor's cached size. gVisor sends ACCESS | §6.3.4, §6.3.5 |
| B1b.3 | `FUSE_NOTIFY_INVAL_INODE` and `INVAL_ENTRY` | No: every notice gets `ENOENT`. gVisor caches positive entries and attributes for the timeouts the daemon returns, and no negative entries and no file data | §6.3.7, §6.3.8 |
| B1b.4 | Interrupts | Yes | §6.4.4 |
| B1b.5 | Shared writable `mmap` with `msync`, with and without `direct_io` | No: every `mmap` of a FUSE file is `ENOSYS`, so a binary on the mount cannot run | §6.8.5 |
| B1b.6 | Whether gVisor honours max_write and the writeback cache | max_write up to 1 MiB; no writeback cache: each `write(2)` is a request, sent only after the last one's reply | §6.3.6 |
| B1b.7 | A stalled backend while writing twice the Pod's memory limit; the writer on `SIGKILL`; a stop within stopGrace | Blocks, not `OOMKilled`; the writer is gone within 100 ms; stops took 3.2–4.4 s | §6.4.4, §6.6.5, §6.6.6 |
| B1b.8 | The daemon outliving its `pods/exec` session; a dead daemon's mount detached and remounted | Yes; yes | §6.2.2, §6.5 |
| B1b.9 | Whether a command can ptrace the daemon or open `/proc/<daemon>/fd` | No; it can signal the daemon | §6.5 |
| B1b.10 | Whether a v1 command can already `unshare` and mount | No, but then only because of the chroot. The owner ruled a seccomp seal and a spec (`358hensTVWT1yWl1L0wYL`); the v1 project built it, and it is on this project's line (`seccomp.go`, `exec.go:20`) | §6.2.2 |
| B1b.11 | The four workloads through a prototype that sends every request across, at 1, 10, 50 and 150 ms | At 1 ms: `grep -r` 55×, 5,000 files over 164×, the 500 MB write 3.3×, `go build` failed (cmd/go's mapped module index) and took 4.5× with that index off. About 9–10 round trips per file created | §6.8 |

### 6.2 Shape (task section 1)

#### 6.2.1 The pieces

```
the session's Linux runner (including Cloud)
  └─ the session's job service (bgJobService; outlives the CLI and the engine)
       mount client: per mount, the secret K, the attach epoch, the id table (§6.4), the counts (§4), the change log
       file server: runner-go package mountfs (§6.7): the walk, the name rules, the bounds, per request
       watcher: the worktree's changes, sent to the daemon as the change stream (§6.3.8, §6.7.9)
          ⇅ exec WebSocket /api/sandboxes/:id/exec?v=1&op=mount | mount-attach | unmount; message kind 4 (§6.3.1)
the apiserver: relays kind 4 both ways, counted; one ManagedSandboxExec row per mount (§6.6.3)
          ⇅ pods/exec: /.orbit/init ctl mount <id> | ctl mount-attach <id> | ctl unmount <id>
the run Pod (gVisor)
  ctl mount (CAP_SYS_ADMIN, like every pods/exec process): starts the daemon, chroots into the root, checks
      /mnt/worktree, opens /dev/fuse, mount(2), hands the descriptor to the daemon, binds the local directories
      (§6.8.5), relays until its stream ends
  /.orbit/init __mountd <id>, the FUSE daemon: no capabilities; outlives ctl; an orphan that PID 1 reaps; answers
      most requests from its cache of the tree and of contents (§6.3.7) and sends the rest to the runner
  commands (ctl run, bg_run {sandbox}): read and write /mnt/worktree
```

Kept from v2 (§3.1, §3.2, §3.5): `ctl` from `pods/exec` mounts and a child serves; Orbit's frames ride the exec
stream; the fixed target, mounted from inside the chroot; no mount operation on the control socket; idle and settle at
the supervisor's `status`; mounts as exec rows; the older image's refusal. Changed: the mount is read-write; there is
**one mount per sandbox**, since the target is fixed (v2's "two per sandbox" no longer fits, F3); the secret never
goes to whatever answers a rendezvous (F8, §6.5); the allowlist and `os.Root` give way to §3; and, after B1b, the
daemon keeps a cache that a change stream from the runner keeps fresh (§6.3.7, §6.3.8).

#### 6.2.2 Who mounts, and where (F8)

- **Only `ctl mount`, started by `pods/exec`.** It holds the container's capabilities, `CAP_SYS_ADMIN` among them;
  commands do not (`PR_CAPBSET_DROP`, `exec.go:101`, and the seccomp filter below). The control socket
  (`@orbit-sandbox-init`, `serve.go:28`, no peer check) gains no operation: `mount`, `mount-attach` and `unmount`
  are `ctl` subcommands that do their work in the `ctl` process and never ask PID 1, so a command that dials the
  socket and names any of them gets "unknown op" (a supervisor spec, §6.11).
- **`ctl mount <id> [--read-only]`, in order:**
  1. Read the OPEN message (§6.3.2) from stdin: K (32 random bytes from the runner), the mode, t_k (§6.3.7), L
     (§6.5), max_write (§6.3.6), the exclude and local lists and the local key (§6.2.3) and the runner's clock.
  2. Read the mount records (§6.6.2): one whose daemon is alive refuses ("this sandbox already has a mount"). Make a
     socketpair and start the daemon, `/.orbit/init __mountd <id>`, with one end as fd 3, in a session of its own
     (`setsid`), so that whatever ends the `pods/exec` process group does not reach it; write this mount's record.
     Before it reads anything, the daemon empties its capability sets (bounding, permitted, effective, inheritable),
     sets `no_new_privs` and `PR_SET_DUMPABLE` 0, and from then on opens no path: it uses fd 3, the FUSE descriptor it
     is handed and its rendezvous socket (§6.5). A failure after this step ends the daemon and removes the record.
  3. Open `/dev/fuse` (`O_RDWR|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK`) and check with `fstat` that it is FUSE's character
     device, 10:229. The root's `/dev` is the container's, bound in (`mounts.go:32`), and a command keeps
     `CAP_MKNOD`, so something else could sit at that name.
  4. `chroot` into `/.orbit/vol/rootfs` and `chdir("/")`, keeping the capability. Every path from here resolves inside
     the sandbox's root, so the mount cannot land over `/.orbit` (the blocker of v2's review).
  5. Check the target by `lstat`, component by component: `/mnt` and `/mnt/worktree` are real directories (each made
     0755 when missing) and `/mnt/worktree` is empty. A symlink, a file or a non-empty directory refuses, with the
     reason. A FUSE mount there whose daemon is gone (§6.6.4) is detached first (`umount2(MNT_DETACH)`).
  6. `mount("orbit-worktree", "/mnt/worktree", "fuse", MS_NOSUID|MS_NODEV, "fd=N,rootmode=40000,user_id=0,
     group_id=0,allow_other,default_permissions,max_read=1048576")`, plus `MS_RDONLY` for a read-only mount. Not
     `MS_NOEXEC`: a script on the mount runs, since the kernel only reads it and its interpreter comes from the
     sandbox's root (B1c §9.6: it runs); a binary on the mount cannot run whatever the flag, since gVisor refuses every
     `mmap` of a FUSE file (B1b.5, §6.8.5).
  7. Read `/proc/self/mountinfo` (parsed as `unpack.go:96` already does) and check that the new FUSE mount sits at
     `/mnt/worktree`. A command could swap the target between steps 5 and 6; then the mount is detached and the call
     fails. The swap could only move the mount elsewhere inside the sandbox's own root, which root in the sandbox can
     change anyway.
  8. Pass the FUSE descriptor to the daemon over fd 3 (`SCM_RIGHTS`), then K and the parameters. The daemon answers
     gVisor's INIT and starts loading the tree (§6.3.7); from here `ctl` relays (§6.3.1) until stdin ends.
  9. **Local directories** (§6.8.5), each in turn: check by `lstat`, component by component, that the source
     (`/var/lib/orbit-mount/local/<key>/<path>` in the root, made 0755 when missing; the key is 16 hexadecimal
     digits, checked as such) and the target inside the mount (which
     the daemon shows as an empty directory of its own) are real directories; `mount(source, target, NULL, MS_BIND,
     NULL)`; check `/proc/self/mountinfo` as in step 7. A failure detaches what this call mounted, ends the daemon and
     fails the call.
  10. Answer `{"mounted": …}` on the control kind when the daemon reports the tree loaded, or after 30 s, whichever
      comes first (§6.3.7). The answer can be lost with its relay; `ctl mount-attach` sends none, so the runner's
      wait for it also ends when a reattach completes its handshake (§6.5).
- **The daemon outlives `ctl`** (B1b.8: yes). When the exec stream ends (an apiserver deploy ends every `pods/exec`
  stream it holds), `ctl` exits and the daemon, in a session of its own, becomes an orphan, which PID 1 reaps
  (`serve.go:216-233`) and never counts (§6.6.1). B1b's daemon survived its `kubectl exec`, was adopted by PID 1 and
  went on serving.
- **`unshare` (B1b.10), and what "commands cannot mount" rests on.** B1b found that a v1 command could not `unshare`
  or mount, but only because it was chrooted: the same helper, chrooted to the Pod's `/` instead, could make a user
  namespace and mount there despite the `PR_CAPBSET_DROP` at `exec.go:101`. The owner ruled to seal it with seccomp
  and pin it with a spec (`358hensTVWT1yWl1L0wYL`). That seal is built and on this project's line: the command
  helper installs a filter that refuses `unshare`, `setns`, `clone` with a namespace flag, `mount`, `umount2`,
  `pivot_root` and the new mount API (`seccomp.go`; `exec.go:20`), and `seccomp_test.go` pins it. So "commands
  cannot mount" now rests on three things: the dropped capability, the chroot and the filter.
  **The filter is the command helper's, not `ctl`'s.** A process `pods/exec` starts carries none (`seccomp.go`'s
  own note), so `ctl mount` can call `mount(2)`, and the daemon, which `ctl mount` starts, is not under it either.
  The daemon needs no such call: it empties its capability sets and sets `no_new_privs` (step 2), and SUP's spec
  checks that it cannot mount. No rule on the runner depends on who mounted (§2.3).

#### 6.2.3 How a mount is asked for (answers a, c, f)

- **Off by default** (answer a). Without one of the inputs below there is no mount.
- **Per sandbox: a standing mount.** `sandbox_create` takes `mount` (`"read-write"` or `"read-only"`),
  `mountExclude` (patterns, below) and `mountLocal` (local directories, below); `sandbox_wake` takes the same three,
  since a wake does not bring a mount back (it ends with the run, §6.6.4); `sandbox_mount {id, readOnly?, exclude?,
  local?}` mounts a running sandbox, and `sandbox_unmount {id}` ends the mount. In the CLI: `orbit sandbox mount <id>
  [--read-only] [--exclude PATTERN]… [--local DIR]…` and `orbit sandbox unmount <id>`. `sandbox_list` shows each
  sandbox's mount: the session, the mode, since when, how many directories are not watched (§4) and the memory the
  daemon may take of the Pod and holds now (§6.6.6); for a mount that ended by itself, why.
- **Per call.** `bg_run {sandbox, mount}` and `orbit sandbox exec <id> --mount[=read-only] -- …` (which is what
  `bg_run {sandbox}` runs, `background_job.go:1486`): the session's job service mounts before the command starts and
  unmounts when the last holder ends. It counts holders: a standing mount is one, and each running call another; a
  call's hold ends with its job, or when the CLI's connection to the job service closes. A per-call mount uses the
  exclude and local lists the sandbox was created or woken with.
- **One mount per sandbox.** A mount call on a sandbox that holds another session's mount is refused (409, naming that
  session); one that holds this session's mount in the other mode is refused too ("unmount it first"); in the same
  mode, the call joins it. Any session of the account, and the owner, may unmount: the sandbox is the account's (S9),
  and a command in it could end the mount anyway by killing the daemon.
- **Who can mount:** a session, of its own checkout only (S22 "Ruled out"). The owner's own path (S17) is refused, as
  the seed refuses it (design §7.1). The other checks at mount are §6.7.6.
- **Read-only mode:** the mount is `MS_RDONLY`, so the sandbox's kernel refuses writes itself, and the runner refuses
  every mutating request too (E43), since no rule rests on the daemon (§2.3). The mode is fixed for the mount's life.
- **Answer c:** a read-write mount stays read-write in the sandbox's kernel, and the runner answers `EROFS` to each
  mutating request while the session is in Plan, Default or Don't Ask (§6.7.4). A session that asks for read-write
  while in one of those modes gets the mount with the note "Read-only while this session is in Plan mode: writes
  answer EROFS until the mode changes." Leaving the mode restores writes with no remount. (`bg_run` itself is refused
  in Plan and Don't Ask, `background_gate.go:86-89`, so a per-call mount meets this only in Default.)
- **The exclude list** (answer f): up to 64 patterns, given by the mounting session at mount and fixed for the mount's
  life. The syntax is gitignore's without negation: `*`, `?`, `[…]`, `**`; a leading `/` anchors at the worktree's
  root; a trailing `/` matches directories only; a pattern with `!` is refused (an exclude list only hides). Patterns
  match each component's canonical form (§3.4), so `node_modules/` also hides `NODE_MODULES` on a case-insensitive
  runner. An excluded path is treated like `.git` (§3.4): left out of every listing, `ENOENT` on lookup and on any
  path through it, `EACCES` on making it. Example exclude list:
  `["node_modules/", ".venv/", "target/"]`.
- **Local directories** (§6.8.5): up to 16 directory paths relative to the worktree's root, each passing §3.3's rules
  and none the root itself, given at mount and fixed for the mount's life. The runner treats each like an excluded
  path; in the sandbox, the directory there is the sandbox's own, on its volume, and nothing in it reaches the runner.
  They are kept **per worktree**: the runner sends a local key in OPEN, 16 hexadecimal digits of a SHA-256 over its
  own id and the worktree's root path, and the sandbox keeps the directories under that key. So a session finds its
  own `node_modules/` again at its next mount of that sandbox, and another session, with another worktree, never sees
  it (review finding 16). The key names nothing: it is not a path and not a secret.
- **A macOS runner** refuses before opening the worktree with "Mounts from a Mac are not supported yet."
- **A Windows runner** serves the mount since the Windows runner's release. Until then it refused every mount with
  "Mounts from a Windows machine wait for the Windows runner's release." (criterion 4).
- **An older base image:** its `ctl` exits 2 with its usage on an unknown subcommand (`ctl.go:81-83`), which the
  apiserver answers with 409: "This sandbox runs an older base image without mounts. Stop and wake it to use a mount."

### 6.3 Protocol (task section 2)

#### 6.3.1 Three hops, one frame size

1. **Runner ↔ apiserver: the exec WebSocket.** Each message is a kind byte and a payload
   (`sandbox-exec-protocol.ts:54-57`). A new kind, **4 (mount)**, carries one mount message each way. The apiserver
   takes client messages of up to `MAX_FRAME + 1` bytes (`sandbox-exec.ts:95`, `:555`); the runner reads up to 4 MiB
   (`sandbox_cli.go:518`).
2. **Apiserver ↔ `ctl`: the supervisor's frames**: a kind byte, a big-endian u32 length and at most `MAX_FRAME` = 1 MiB
   of payload (`sandbox-exec-protocol.ts:62`, `protocol.go:37`). Kind 4 passes through both ways, one fragment (below)
   per frame. Kind 3 (control) stays `ctl`'s own: `mounted` (a reattach's `attached`), and the end with its reason.
   The relay never logs a kind-4 payload, since OPEN carries K.
3. **`ctl` ↔ the daemon**, over fd 3 for the first stream and over the rendezvous socket for each reattach (§6.5): a
   u32 length, then the message. `ctl` reads each message whole and writes it as kind-4 frames of its own, never
   copying raw bytes, so the daemon can neither forge a control frame nor send another kind.

So every hop carries at most 1 MiB per frame. v2's 256 KiB frame rested on a misreading: `MAX_FRAME` is 1 MiB (F4).

- **Fragments.** Every kind-4 payload starts with a flags byte, MORE while more of the same message follows. A message
  is at most 1 MiB + 64 KiB (a reply of more comes as chunks, each a message of its own; §6.3.5), so a 1 MiB WRITE
  with its header and path (§6.3.6) travels as two fragments. A sender writes one message's fragments back to back;
  the runner, and `ctl` for the daemon, put them together.
- **One ordered stream** carries everything of a mount, so a 1 MiB transfer delays the small requests behind it: beside
  bulk transfers, B1a.2's p95 round trip rose from 22.08 to 173.76 ms on Cloud and from 36.06 to 85.07 ms on the Mac.
  **Settled: one stream** (B1c §9.5). In the prototype, a cold `grep -r` beside a running 500 MB write took
  0.54–0.68 s against 0.41 s alone at the Cloud profile, a `touch` beside a cold `grep -r` 58 ms against 52–54 ms,
  and freshness (§6.3.8) held no request. A mount holds one of the sandbox's 8 attachments, and the id table's rules
  (§6.4.2) rest on that one ordered stream.
- **A Cloud runner in the sandbox's cluster** may carry that one stream over a direct TLS connection to the daemon
  instead of the three hops, attached and given up as any reattach is (§6.13). The relay is its fallback, and the only
  path for a runner on a user's machine.

#### 6.3.2 Messages

Each message opens with a 40-byte header, integers big-endian as in the supervisor's frames:

| Field | Size | Meaning |
| --- | --- | --- |
| type | u8 | OPEN, READY, REQUEST, REPLY, CHANGE, TRUST, MODE, BARRIER, CANCEL, HELLO, PROVE, ACCEPT, REFUSE, PING, PONG, END |
| version | u8 | 1; any other value ends the mount |
| op | u16 | the operation (§6.3.5), on REQUEST and REPLY |
| flags | u32 | per type and op; MORE on a REPLY with chunks still to come; PREFETCH on a READ or BULKREAD no process waits on (§6.3.7) |
| id | u64 | the request id (REQUEST, REPLY, CANCEL; §6.4.2); the barrier's id (BARRIER); the attach epoch (HELLO, PROVE, ACCEPT; §6.5) |
| floor | u64 | the daemon's floor (§6.4.2), on every message the daemon sends; the lowest id of a mutating request it still waits on |
| seq | u64 | on CHANGE and TRUST, its number in the change stream; on every message the daemon sends, the last one it applied (§6.3.8) |

The body is binary, per type and op. A path travels as its components, never joined: a count (at most 64), then each
component as a u8 length (1–255) and its bytes, so a path costs at most 16,385 bytes. A WRITE's data is raw bytes. The
protocol task (§6.11, P) fixes every layout and ships golden vectors that the supervisor's and the runner's specs both
read: they are separate Go modules, so the vectors keep them in step.

| Type | Direction | Body |
| --- | --- | --- |
| OPEN | runner → daemon, the first message of `mount` | K, mode, t_k, L, max_write, the exclude and local lists, the local key (§6.2.3), the runner's clock t1 |
| READY | daemon → runner | the daemon's clock at receipt (t2) and at sending (t3) (§6.7.8) |
| REQUEST, REPLY | daemon → runner, runner → daemon | §6.3.5; a REPLY carries a Linux errno (0 on success) and the op's body |
| CHANGE | runner → daemon | a batch of changes: for each path, an entry (§6.3.5: its kind, attributes, generation with its settled mark, a link's target) or "gone", and whether its contents may have changed (§6.3.8) |
| TRUST | runner → daemon | a subtree the runner can no longer vouch for, or can again (§6.3.8) |
| MODE | runner → daemon | whether the runner's mode gate refuses writes now (§6.7.4); a hint |
| BARRIER | runner → daemon, and back with the same id | §6.3.8 |
| CANCEL | daemon → runner | §6.4.4 |
| HELLO, PROVE, ACCEPT, REFUSE | both | the reattach handshake (§6.5) |
| PING, PONG | daemon → runner, and back | freshness and liveness: PING carries the daemon's clock, and PONG returns it after a drain of the runner's watcher that began after the PING arrived (§6.3.8, §6.5; §4 bounds the drains) |
| END | both | the mount is over, with a reason |

A message the runner cannot parse, a field out of range, a path that breaks §3.3's lexical rules, an unknown type or
op: the runner answers nothing more, ends the mount (row E35) and logs why.

#### 6.3.3 Nodes, paths and generations

Node ids are the daemon's, as in v2: it keeps node → (parent, name, file id, generation), and FORGET drops a node. Each
request names the path as components from the worktree's root, with the **file id** the daemon expects there (from its
tree, §6.3.7); the runner never sees a node id. The runner walks the path (§3.1) and compares the object's file id
with the expected one: a mismatch is `ESTALE`, and nothing is applied. So a write meant for a file that a runner-side
tool has since replaced (an editor's atomic save, `git checkout`) fails instead of landing in the new file. This is
not E44's check, which compares a handle with the `fstatat` just before it inside one request; this one compares with
what the daemon saw earlier.

**A file id** is the device, the inode and, where the file system gives one, the birth time (`statx` `STATX_BTIME`
on Linux, `st_birthtimespec` on macOS); on Windows it is `FileIdInfo`, whose 128-bit id is not reused. ext4 and
tmpfs hand a freed inode number to the next file at once, so without the birth time `rm f` and a new `f` on the
runner could pass for the same file (review finding 18). On a Linux file system that reports no birth time the id
is device and inode alone, and that one case remains: the request lands in the new file at that path.

A **generation** is (file id, size, mtime ns, ctime ns), as in v2, and every attribute the runner returns carries one
(on Windows, `ChangeTime` stands for ctime). v2 answered `ESTALE` to any READ whose generation had changed; with
writers on both sides, that fails every read of a file a runner-side tool is appending to. v3 checks the file id
only, serves the read and returns the current generation, which tells the daemon whether its cached contents still
hold (§6.3.7).

**Settled generations** (review finding 2). A generation only proves "unchanged" once the file system's clock has
moved past it. Linux before 6.13 stamps files at the kernel's tick, 1 to 10 ms apart (.3 runs 6.1), and Windows at
up to 15.6 ms; a second write of the same size inside the tick of the first leaves the generation as it was. So the
runner marks every generation it sends as **settled** or not, by git's rule for racy timestamps: settled when the
runner's clock, read after the `stat`, is at least **W = 100 ms** past the object's ctime, and 2 s past it when the
ctime has no sub-second part (a file system that keeps whole seconds, such as ext4 with 128-byte inodes). Any
change after that moment gets a later ctime, so a settled generation that still matches means the bytes are the
same. Under an unsettled generation the daemon answers but keeps no contents (§6.3.7), and the runner samples the
object again once W has passed and sends the settled generation in a CHANGE (§6.3.8). What this rule cannot see is
stated with the bound (§6.3.8): a store through a shared mapping, and a clock or a change time set back.

#### 6.3.4 Every FUSE opcode, served or refused

INIT takes what gVisor offers (B1b.1): `FUSE_ATOMIC_O_TRUNC` (an `O_TRUNC` open is then one request, OPEN, which the
id table covers), `FUSE_BIG_WRITES` and `FUSE_MAX_PAGES`, with max_write 1 MiB (§6.3.6). gVisor offers no writeback
cache (B1b.6), no locks (they stay in the sandbox, §5.4), no `READDIRPLUS`, `ASYNC_READ` or `PARALLEL_DIROPS`, and
the daemon asks for nothing else. Every answer below that names the daemon comes from its cache (§6.3.7), with no
round trip; every request that would change the worktree goes to the runner and is answered after the runner's REPLY
(F6, §6.4.1).

| Opcode | Answered by | Answer |
| --- | --- | --- |
| INIT, DESTROY | daemon | as above; DESTROY ends the daemon |
| FORGET, BATCH_FORGET | daemon | drops the kernel's references; the tree keeps the node |
| LOOKUP | daemon, from the tree; first a runner LISTDIR for a directory not loaded, and a runner LOOKUP under an untrusted subtree (§6.3.8) | entry and attributes, with the timeout t_k; `ENOENT` for a name the tree lacks, hidden, excluded and absent alike (E1–E5, §6.2.3) |
| GETATTR | daemon, from the tree; a runner GETATTR under an untrusted subtree | attributes, with t_k |
| ACCESS | daemon | gVisor sends it: a quarter of `grep -r`'s requests and two thirds of `go build`'s (B1c §9.1). From the cached mode: 0, `EACCES` for `X_OK` on a file without an exec bit, `EROFS` for `W_OK` on a read-only mount. Or `ENOSYS` once, if SUP's lab spec allows it (below) |
| READLINK | daemon, from the tree (a link's target travels with its entry) | the target's bytes (E17) |
| OPEN | daemon; with `O_TRUNC`, runner OPEN (mutating) | the handle notes `O_APPEND`; an open for writing is `EROFS` while the last MODE says the runner refuses writes (a hint: the runner refuses each write anyway, E43) |
| READ | daemon, from the cached contents; on a miss, runner READ or BULKREAD (§6.3.7) | up to the application's read size |
| WRITE | runner WRITE | applied before the reply (§6.3.6) |
| CREATE | runner CREATE, with **truncate** set when the kernel's flags hold `O_TRUNC` (§6.3.5) | the runner's answer (E4, E6, E25, E31–E33, E40, E43, E46, E47) |
| MKNOD | a regular file: runner CREATE without opening; any other type: daemon | `EPERM` for FIFOs, sockets and devices (E30) |
| MKDIR, UNLINK, RMDIR, SYMLINK | runner MKDIR, UNLINK, RMDIR, SYMLINK | SYMLINK: E18, E19; `EPERM` on Windows |
| RENAME, RENAME2 | runner RENAME, flags 0 | gVisor checks `RENAME_NOREPLACE` against its own view and sends a plain RENAME (B1b.2), so a name the runner made within the staleness bound (§6.3.8) can be replaced; the guide says so. `RENAME_EXCHANGE` and `RENAME_WHITEOUT` are `EINVAL` from gVisor and never sent |
| LINK | daemon | `EPERM` (E26); the runner has no LINK operation |
| SETATTR | runner SETATTR; the daemon itself for the one SETATTR that repeats a CREATE's truncate (§6.3.6) | size, mode, atime, mtime. A time of 0x3fffffff ns is `UTIME_NOW`, which gVisor passes as a literal time (B1b.2), and means the runner's now; 0x3ffffffe (`UTIME_OMIT`) leaves that time alone. Owner or group `EPERM` (E41) |
| STATFS | daemon, from the runner's last STATFS, fetched again when over 5 s old | what the floor and the mount's caps leave (§6.7.5) |
| FLUSH, RELEASE | daemon | 0: the runner holds no handle (§5.5), and no write is ever held back (F6) |
| FSYNC, FSYNCDIR | runner FSYNC, FSYNCDIR | `fsync` or `fdatasync` (Linux), `F_FULLFSYNC` (macOS), `FlushFileBuffers` (Windows); FSYNCDIR is 0 on Windows |
| OPENDIR, READDIR, RELEASEDIR | daemon, from the tree; first a runner LISTDIR for a directory not loaded | the directory as the tree holds it at the open, and as it holds it again at each READDIR at offset 0, so a program that rewinds a directory it kept open sees it within the bound (§6.3.8; review finding 22) |
| SETXATTR, GETXATTR, LISTXATTR, REMOVEXATTR | daemon | `EOPNOTSUPP` (E42); the runner has no xattr operation |
| FALLOCATE | daemon | `EOPNOTSUPP` (E45); gVisor refuses KEEP_SIZE and PUNCH_HOLE itself (B1b.2) |
| INTERRUPT | daemon | §6.4.4 |
| IOCTL | daemon | `ENOTTY` |
| TMPFILE, GETLK, SETLK, SETLKW, POLL, BMAP, LSEEK, COPY_FILE_RANGE, SETUPMAPPING, REMOVEMAPPING, SYNCFS, STATX, and any other | daemon | `ENOSYS`. gVisor refuses `O_TMPFILE` itself, offers no locks, and turns `copy_file_range` into READ and WRITE (B1b.2) |
| NOTIFY_REPLY | daemon | ignored: the daemon never asks for one |

B1b.2 settled which write opcodes gVisor sends. The three it refuses (`RENAME_EXCHANGE`, FALLOCATE's other modes,
`O_TMPFILE`) fail in the sandbox with gVisor's error, and the guide names them; none of the opcodes the mount cannot do
without is missing.

**`ENOSYS` is a switch, not an error** (B1c §9.6; review finding 8). Once the daemon answers an opcode with `ENOSYS`,
gVisor stops sending that opcode for the mount's life: ACCESS went from 673 requests to none, and so did OPEN, which
the daemon needs for `O_TRUNC`. So:

- The daemon answers `ENOSYS` only for the opcodes the table gives it to. Any failure inside another handler
  (OPEN, OPENDIR, READ, FLUSH, RELEASE and the rest) is `EIO`, and an `ENOSYS` in a runner's REPLY is passed on as
  `EIO` too. SUP's spec injects a failure into every handler and checks that none answers `ENOSYS`, and that an OPEN
  with `O_TRUNC` still arrives after many plain opens.
- **ACCESS answered `ENOSYS`: adopted only if SUP's lab spec passes.** It removes a third of a warm `grep -r`'s time
  (0.12 s to 0.08 s at the Cloud profile) and changes no verdict; it is inside F6, since ACCESS changes nothing. But
  B1c did not check what `access(2)` returns once gVisor stops asking. `TestMountAccessWithoutDaemon`, in the lab
  under gVisor, answers the first ACCESS with `ENOSYS` and then checks `access(2)`: `X_OK` on a file without an exec
  bit fails with `EACCES`, `W_OK` on a read-only mount fails with `EROFS`, and both succeed where the daemon's own
  answer would be 0. If every case holds, the daemon ships that way; if one does not, it answers ACCESS from the
  cached mode, as the table says, and SUP's evidence says which.

#### 6.3.5 The runner's operations

Nineteen, and nothing else. A request names a path (components) and, where the object exists, the file id it expects
(§6.3.3). The runner also sends, unasked, the change stream (CHANGE, TRUST, MODE, BARRIER; §6.3.8), none of which
changes anything.

**An entry**, wherever the runner sends one (TREE, LISTDIR, LOOKUP, CHANGE), is one of two kinds:

- **served:** its name, type, attributes, generation with its settled mark (§6.3.3), link count and, for a link, its
  target;
- **listed, refused:** its name, type and the errno §3.5 gives for it (a dataless file or a placeholder, E24; a
  mount point, E28; a FIFO, socket or device, E29; on a Windows runner, any reparse point, E17 and E23). The daemon
  shows the name in the listing and answers every LOOKUP, GETATTR and OPEN of it with that errno, without asking.
  The runner never opened it to say so.

What §3 hides (`.git`, a repository, an excluded or local path) is no entry at all.

| Op | Mutating | Request | Reply |
| --- | --- | --- | --- |
| TREE | no | the root, once, at mount (§4) | every entry the mount shows, in chunks of at most 1 MiB (MORE); at most 500,000 entries (§6.3.7) |
| LOOKUP | no | parent, name | the entry |
| GETATTR | no | path | attributes, generation |
| READLINK | no | path | the target (at most 4,095 bytes) |
| LISTDIR | no | path | every entry, in chunks of at most 1 MiB (MORE) |
| OPEN | only with `O_TRUNC` | path, `O_TRUNC` | attributes, generation |
| READ | no | path, offset, size (at most 1 MiB) | bytes, generation |
| BULKREAD | no | a directory, and up to 256 names in it, each with the file id and generation the daemon expects; the first is the file a process waits on, unless the request is marked PREFETCH | each file's bytes and generation, at most 4 MiB in all, in chunks of at most 1 MiB (MORE). A name is left out and named, with the reason, when it changed or vanished, is over 256 KiB, is anything but a regular file the mount serves (§6.7.2), or when the prefetch bucket is empty (§4) |
| WRITE | yes | path, offset, data (at most max_write), append | count, generation before and after |
| CREATE | yes | parent, name, mode, exclusive, truncate | attributes, generation |
| MKDIR | yes | parent, name, mode | attributes |
| SYMLINK | yes | parent, name, target | attributes |
| UNLINK, RMDIR | yes | parent, name | — |
| RENAME | yes | from parent and name; to parent and name; flags | — |
| SETATTR | yes | path; any of size, mode, atime (a time or "now"), mtime (a time or "now") | attributes, generation |
| FSYNC, FSYNCDIR | no | path, datasync | — |
| STATFS | no | — | blocks, free blocks, files, free files, name limit |

- "Mutating" means the id table keeps its reply (§6.4.2) and the mode gate checks it (§6.7.4). An open for writing
  without `O_TRUNC` no longer reaches the runner (§6.3.4): the gate meets the first WRITE, and MODE (§6.3.8) lets the
  daemon refuse the open itself while the gate refuses writes.
- **`O_APPEND`.** gVisor writes an append at the size it has cached (B1b.2), which a runner-side change can have made
  stale. So the daemon marks each WRITE on a handle opened with `O_APPEND`, and the runner writes it at the end of its
  file (`O_APPEND` on the runner's open), whatever the offset says.
- **RENAME's flags** are §5.5's. This gVisor passes neither `RENAME_NOREPLACE` nor `RENAME_EXCHANGE` on (§6.3.4), so
  the daemon sends 0; the runner serves the flags as §5.5 maps them per OS, and its specs check them there (§6.4.6,
  WIN in §6.11), so the protocol does not depend on that gVisor behaviour.
- **CREATE's truncate** (review finding 6). gVisor sends `echo x > f` as a CREATE whose flags hold `O_TRUNC`, then
  a SETATTR of the size to 0, then the WRITE (B1c §6). So that the daemon can answer that SETATTR itself (§6.3.6),
  the truncation must already have happened: CREATE carries **truncate**, set from the kernel's `O_TRUNC`. On a name
  that does not exist it changes nothing. On an existing regular file the runner truncates it to 0 as part of the
  CREATE, after the checks a truncate has of its own: the link count (E25), the denied paths (E31), the mode gate
  (E43), and the growth it frees, which the counts take (§6.7.5). With **exclusive**, an existing name is `EEXIST`
  and nothing is truncated.
- **Listings** hold at most **100,000 entries**; LISTDIR or TREE of a larger directory answers `EFBIG` for it (a row
  of §4), and that directory is then refused at OPENDIR. The tree's budget (§6.3.7) bounds the daemon's memory.
- TREE, LISTDIR and BULKREAD read more than one object per request; §4's "Walks", "TREE", "Files read per request"
  and "Prefetch files per second" rows bound them.

#### 6.3.6 The write path and max_write

- **What gVisor does** (B1b.6, B1b.7): it never offers a writeback cache, so each `write(2)` becomes WRITE requests of
  at most max_write, and gVisor sends the next only after the reply to the last. It honours max_write up to 1 MiB. It
  keeps no page cache for a FUSE file's data and maps none (B1b.3, B1b.5). A stalled backend blocks the writer, with no
  growth in memory.
- **F6, as before:** the daemon answers a WRITE, like every mutating request, only after the runner's REPLY, and holds
  no data back. Nothing in the cache changes that.
- **max_write = 1 MiB.** A WRITE then carries up to 1 MiB plus its header and path, more than one frame, so it travels
  as two fragments (§6.3.1). A sequential writer moves 1 MiB per round trip plus the transfer. **Settled** (B1c
  §9.3): gVisor sends exactly the size offered, one WRITE after another, and a MiB cost 47 ms at the Cloud profile
  and 75 ms at the Mac's with 1 MiB, 73 and 115 ms with 512 KiB, 217 and 342 ms with 128 KiB.
- **What a write leaves in the cache:** the reply's attributes update the tree, and the file's cached contents are
  **dropped**. The file was stamped a moment ago, so its generation is not settled (§6.3.3), and a runner-side write
  in the same tick would leave the same generation over other bytes. A read of that file goes to the runner until
  one comes back under a settled generation, about 100 ms after its last change; then it is cached again. No
  measured workload reads through the mount what it wrote there, so B1c's figures stand, but its prototype kept
  written bytes, and this rule is reasoned, not measured (review finding 2).
- **The floor F6 sets:** a round trip per mutating request, and gVisor sends a process's requests one after another
  (B1b.6), at most three at once across processes (B1c §9.6). A sequential write costs one round trip per MiB. A
  small file costs **three as gVisor sends it** (CREATE, a SETATTR of the size to 0, WRITE; its LOOKUP, GETATTR,
  ACCESS, FLUSH and RELEASE are answered in the sandbox), and **two** with the rule below.
- **The SETATTR that repeats a CREATE's truncate is answered by the daemon** (the owner's decision after B1c, ruling
  `358rUFQDvUtO6xHSnM8Zt`; B1c §6 "The third round trip"; review finding 6). It is inside F6: the truncation it
  asks for was applied and acknowledged as part of the CREATE (§6.3.5). The daemon answers a SETATTR itself, from the
  CREATE's reply, only when **all** of these hold, and sends every other SETATTR to the runner:
  1. it is the first SETATTR on that node since this daemon's own CREATE of it, and that CREATE carried truncate and
     the runner answered it with success;
  2. it asks for the size only, and the size is 0 (gVisor's `valid=0x8`, with no file handle);
  3. the node's size is 0, and its generation is still the one in that CREATE's reply. The CHANGE that echoes the
     CREATE carries that same generation and leaves the rule standing; any other reply or CHANGE for the node ends
     it. A file of size 0 holds no bytes, so the same-tick case of §6.3.3 cannot hide a difference here.

  The answer is the CREATE's attributes. If a runner-side tool appended to the file between the CREATE and this
  SETATTR and its CHANGE has not arrived yet, those bytes survive where a real second truncate would have removed
  them; that is the order "CREATE, truncate, then the runner's append", which is one the two sides could always
  have taken. Measured with this rule (B1c, `-elide-create-trunc`): 5,000 small files in
  238 s at the Cloud profile and 383 s at the Mac's, against 364 s and 570 s without it.

#### 6.3.7 The daemon's cache

- **What it holds.** The **tree**: every entry the mount shows, with its type, attributes, generation (§6.3.3) and a
  link's target. **Contents**: file bytes, by node and generation.
- **The tree at mount.** After READY the daemon sends TREE for the root, once (§4), and the runner streams the
  worktree's entries, without hidden, excluded or local paths, up to **500,000** of them. Beyond that, and beyond
  the daemon's own budget (below), directories are loaded when first used (one LISTDIR) and dropped least recently
  used. The runner starts its watcher before it walks (§6.3.8), so no change during the walk is missed. `ctl mount`
  reports the mount once the tree is in, or after 30 s with the rest loaded on use (§6.2.2). B1c's tree of 107,510
  entries arrived as 5.8 MB and loaded in 0.2 to 3.6 s (B1c §9.4); that is a mount's start-up cost.
- **Answered from the tree, with no round trip:** LOOKUP (of absent names too), GETATTR, ACCESS, READLINK, OPENDIR
  and READDIR, OPEN (except with `O_TRUNC`), FLUSH and RELEASE; STATFS from a copy at most 5 s old (§6.3.4). Each
  still costs about 30 µs, nearly all of it gVisor carrying the request to the daemon and back (B1c §9.1).
- **What gVisor caches on top** (B1b.3): positive entries and attributes, for the timeouts the daemon returns, which it
  cannot shorten afterwards (no notices); no negative entries and no file data, so every `read(2)` reaches the daemon
  (`FOPEN_KEEP_CACHE` changes nothing, B1c §9.6). The daemon returns **t_k = 1 s**. **Settled** (B1c §9.1): at 5 s
  the same requests arrive, so a longer t_k would raise the bound (§6.3.8) and save nothing.
- **Contents.** READ is answered from memory. On a miss:
  - for a file of at most 256 KiB, **BULKREAD** of the uncached files of at most 256 KiB in its directory, starting
    with the one read: the first read in a directory brings its neighbours, which `grep -r` and `go build` read
    next. One miss asks for at most **1,024 files and 8 MiB** of its directory (up to four requests of 256 files and
    4 MiB), the files that follow the one read in the listing's order; a later miss there brings the next. Only the
    file read is charged as an operation; the others take the prefetch bucket (§4), and when it is empty the runner
    leaves them out and the file read still comes at once;
  - **the file read comes first** (2026-12-17). The runner reads a BULKREAD's files on up to 16 workers (32 across
    a runner's mounts) and sends the file a process waits on in a reply chunk of its own as soon as it is read; the
    daemon answers the READ on that chunk, and the rest of the reply fills the cache behind the answer. A file named
    in a BULKREAD still on its way is waited for, never asked for again;
  - **the next directories** (2026-12-17). Once a reader of small files has gone forward through two directory
    changes in a row in the order a sorted depth-first walk takes (READDIR lists by name, so `grep -r`, `tar` and
    `cp -a` walk that way), the daemon asks, marked PREFETCH, for the small files neither cached nor on their way in
    the next **4** directories with small files in that order (looking at no more than 64 directories), in
    requests of at most **1 MiB** and 256 files, at most **1,024 files and 4 MiB** each time the reader changes
    directory. As the reader moves on, only the directory that came into reach is asked for;
  - for a larger file, READ of 1 MiB at the offset and, while reads stay sequential, up to 8 MiB ahead, at most 4
    requests in flight, the ones ahead marked PREFETCH. Files over 8 MiB are not kept whole.

  **Settled** (B1c §9.2): with BULKREAD a cold `grep -r` took 0.41 s at the Cloud profile and 0.38 s at the Mac's;
  without it, 8.89 s and 12.63 s. There is **no background prefetch** of the whole tree: the cold read that still
  misses the Cloud bar is the package's bytes at the link's rate (§6.8.3), which a prefetch does not shorten for the
  directory a program reads first, and B1c §7 shows what unbounded prefetch does to the runner. **Amended
  2026-12-17:** the next-directory prefetch above is not that. It stays four directories ahead of a reader that is
  walking in order, stops when the reader stops or turns back, and draws on the same slots, byte bound and prefetch
  bucket as the rest of prefetch. It was added because a cold `grep -r src/apiserver/src` from a loaded runner took
  362 s: 593 BULKREADs of about 3.2 s each, one after another, since each small directory's first miss waited for
  its whole BULKREAD and nothing was on its way for the next directory.
- **Kept only when certain.** Contents are kept for a node only when they came under a **settled** generation
  (§6.3.3). The daemon drops them when a CHANGE brings another generation or says the contents may have changed
  (§6.3.8), and after any WRITE of its own (§6.3.6).
- **An untrusted file is read through its handle.** What the cache may not keep (an unsettled generation, or a file
  under TRUST off) the reading handle holds for a sequential reader, for at most the freshness bound (750 ms) **from
  the reply's arrival**. Timed from the request, a 1 MiB chunk over a link slower than the bound was stale before it
  was read, and asked for again: `cat .git/index` (6 MB) took 164 s and 37.6 MB over the relay (2026-12-10).
- **The `.git` view is cached close to open** (2026-12-10, the coordinator's approval on task 35CIBPHhRFRi8KN5GNxxo).
  The runner does not watch `.git` (§3.4), so no CHANGE would drop its contents; every OPEN there asks the runner
  instead, and the generation it confirms (or a new one, which drops what was held) governs. Bytes kept under that
  generation answer reads with no freshness bound and are kept like any other contents; a miss asks for a whole
  1 MiB chunk. This is safe because the sandbox cannot write `.git`, git replaces the index, `HEAD` and refs by
  rename (a new file id), pack and object files never change once named, and a write in place moves ctime. The
  freshness a reader gets is therefore as of its OPEN, which is what git relies on. Lookups and GETATTRs in the view
  are answered from the runner's last reply about the node (LOOKUP, GETATTR, OPEN) or a whole LISTDIR of its
  parent, for the freshness bound from that reply's arrival, misses included; a refused request, or a child dropped
  for any other reason, ends that. Git lists `objects/pack` and then looks up each pack's `.idx`, `.pack`, `.keep`,
  `.promisor` and `.mtimes` and stats two, which on this repository's 61 packs was 488 of a warm status's 676
  round trips. Elsewhere TRUST off still means every read asks the runner. Measured before it, a repeated
  `git status` on this repository took 224 s and 25 MB over the relay and 14 s and 15.4 MB in the lab, nearly all in
  reading `.git`; with contents close to open alone, 12.2 s and 0.14 MB in the lab, and with lookups too, 5.6 s.
- **Budgets** (review finding 9). Bytes are the one limit for each:
  - **the tree: 1/16 of the Pod's memory limit, at most 256 MiB.** The target is **at most 512 bytes an entry**,
    so that the budget holds 500,000 entries at v1's default 4 GiB and 250,000 at 2 GiB; SUP's spec loads this
    repository's tree with an installed `node_modules` and fails above the target. B1c's prototype took 0.5 to
    0.9 KiB an entry, which at 500,000 entries would have been 250 to 450 MiB (B1c §9.4), so the product's tree needs
    a tighter form than the prototype's map of structures. Past the budget, directories are dropped least recently
    used and loaded again on use;
  - **contents: 1/16 of the limit, at most 512 MiB** (256 MiB at 4 GiB), least recently used first. **Settled** (B1c
    §9.4): at the default and at half of it nothing was evicted in the workloads measured, and at 8 MiB the second
    run was the first again; the default stands.
- **Prefetch makes way for processes.** TREE, LISTDIR loads, BULKREAD and read-ahead hold at most 16 of the 32
  requests in the runner's hands (§6.4.3), and BULKREAD and read-ahead at most **8 MiB** of replies still to come, so
  a process's own request never queues behind more than 16 of them, nor behind more than about 250 ms of their bytes
  from a Cloud session (180 ms from the Mac, at B1a.3's rates). On the runner, prefetch draws on a bucket of its own
  and a request a process waits on never waits for prefetch's debt (§4; review finding 7). **Settled** (B1c §9.5):
  a cap of 4 MiB bought nothing over 8 MiB. The daemon sizes the bytes loads may ask for from the stream's
  measured rate: what the stream brings in 400 ms, between 2 and 32 MiB. Measured by arrivals alone, a runner slow
  on its disk measured as a slow link and starved prefetch. A daemon-only fix, leaving the stream's silences out of
  the rate, was tried and **not taken** (2026-12-17): the relay and the sandbox's `ctl` hand the daemon each message
  whole, so the wait for a message's own bytes looks the same as a runner busy on its disk. On the bench rig under a
  12 MB/s relay it measured **26 to 47 MB/s** and let PONGs wait up to **3.2 s** behind what prefetch then asked for.
  **The runner's send clock** (2026-12-18, task 35GNk8AHJ4LkDh8OqjuUD; contract v1, amendment 2026-12-18) tells the
  two apart. To a daemon that names `send-clock`, the runner stamps every message of its stream with the moment its
  first bytes go to the link, on a monotonic clock of its own: after the disk work that made it, and before the link
  has carried it. The daemon takes the least arrival minus stamp of a message of at most 512 bytes as the clocks'
  offset plus the link's fixed delay (lag), rising by 50 µs a second for clocks that drift apart. A message's stamp
  plus lag is when it was ready. One ready after the message before it had arrived found the link idle and begins a
  stretch; the time before it was the runner's. A stretch's link time runs from its first message's ready time to its
  last arrival, taken before the daemon's lock, so a daemon slow to read makes the link look slower, never faster,
  and messages that queued behind a stall and arrive together cannot shorten it. Stretches under 128 KiB say more of
  scheduling than of the link and are left out, so a runner busy on its disk leaves the rate where the last busy
  stretches put it. The rate is the median, by bytes, of the newest stretches that brought 8 MiB (at most 16 besides
  the one going on). A daemon that stalls, descheduled or paging, slows the stretches it stalls by seconds, and on the
  rig an average over link time let those few stand for the link (§6.8.6); the median moves only once they are half
  of what came. So a stall holds the rate down for about as long as it lasted, and a link that slows from 12 to
  2 MB/s is followed within about 2 s, once it has brought 4 MiB at its new rate.
  Without stamps (an older runner, or before the runner hears `mounted`) the daemon measures as before. The task
  chose the send clock over the two timings it was offered, how long a reply waited in the runner's send queue and
  the runner's disk time per reply: the first is zero while the relay's buffers take what the runner writes, which is
  just when the runner is slower than the link, and the second overlaps with the sending of earlier replies, so taking
  it out makes the link look faster than it is. Figures: §6.8.6.
- **Mutations are never answered from the cache**, with the one exception §6.3.6 gives. They go to the runner, and
  their replies update it. A reply of `ESTALE` (the runner replaced the object before its change arrived) refreshes
  that node from the reply. For a request that names a **path** (UNLINK, RMDIR, RENAME, and a SETATTR without a file
  handle) the daemon then sends it once more, as a new request with a new id, naming the file id the reply gave, and
  passes on whatever that one answers: POSIX removes or renames what is at the name now, and `rm -rf` after a
  runner-side checkout should not fail on a view 750 ms old (review finding 19). For a request on an open **handle**
  (WRITE, a SETATTR with a file handle) `ESTALE` is passed on: the file that handle was opened on is gone. Either
  way `ESTALE` means "not applied", so nothing is applied twice.
- **The cache enforces nothing** (F8, §2.3). Hidden names never enter it, because the runner never sends them, and
  every mutation is checked on the runner. A daemon that lies harms only what the sandbox sees.

#### 6.3.8 The change stream and the staleness bound

- **The runner watches the worktree** for the mount's life (§6.7.9): inotify on Linux and
  `ReadDirectoryChangesW` in the unreleased Windows implementation. Notices cannot reach gVisor's kernel (B1b.3), so the changes go to the daemon.
- **CHANGE.** For each path a watcher event names, the runner reads the object again through its walk (§3.1) and sends
  its entry (§6.3.5) or "gone"; a new directory brings its subtree. It never sends a hidden, excluded or local path.
  Changes are coalesced per path, sent at most 10 ms after the event in batches of at most 64 KiB, and numbered (seq,
  §6.3.2). Each carries **"contents may have changed"** when the event was a write, a truncate, a close after
  writing, or a file created or moved onto the name: the event says so even when the generation does not (§6.3.3).
  The sandbox's own changes come back too, marked the same way.
- **Settling.** When the generation the runner sent for a file was not settled (§6.3.3), it reads the file's
  attributes again once W has passed since its last event and sends them in a CHANGE, settled, without the mark.
  From then on the daemon may keep that file's contents.
- **Applying one.** The daemon updates the tree. A new generation, or the mark, drops the cached contents, so the next
  read gets the new bytes, in a file already open too. A CHANGE for a file with more than one link is applied to
  every node of the tree with that file id, since the event named only one of its names. A gone entry answers
  `ENOENT` from then on; a handle still open on it reads what is cached, else `ESTALE`.
- **A directory that becomes a repository, or stops being one** (review finding 10). When an event makes `HEAD`,
  `objects` or `refs` appear in a directory, or makes a `.git` appear, the runner tests the parent again by §3.4: a
  directory that has become a repository is sent as gone, and its subtree leaves the daemon's tree with it. When one
  of the three disappears, the directory is sent as a new directory, with its subtree. A mount point or a link that
  takes a directory's place changes its entry the same way (to "listed, refused", or to a link).
- **When the runner cannot vouch for a subtree** (inotify's queue overflowed; Windows' buffer overflowed), it sends TRUST {subtree, off}. The daemon then sends every request under that
  subtree to the runner (LOOKUP, GETATTR, LISTDIR, READ), as a per-request design would. The runner walks the subtree
  again by itself, within §4's walk budget and one rescan at a time, sends what differs from what it last sent, and
  then TRUST {subtree, on}. Slower, never staler. B1c forced an overflow with 20,000 creates: the rescan took 1.5 s
  and 0.4 s at the two profiles, and no listing was staler than 572 ms (B1c §7).
- **Directories that cannot be watched** (Linux, past §4's watch cap) are untrusted **for the mount's life**: a walk
  cannot add a watch that the limit refuses. Requests under them are round trips, at the cost per request B1b
  measured, and never stale. The runner gives watches breadth-first from the root, so the shallow source directories
  get them first. The mount's result says: "N of M directories are not watched on this machine (its inotify limit is
  X); files in them are read from the runner on every request. Exclude them, make them local, or raise
  `fs.inotify.max_user_watches`." `sandbox_list` shows the count.
- **The sweep** (review finding 2). Some changes raise no event at all: a write through another hard link of a file,
  whose name is outside the mount or in a directory that is not watched, and a store through a shared mapping. So
  the runner keeps, for each entry it has sent, a 16-byte digest of its path and generation (about 16 MiB at
  500,000 entries), and walks the trusted tree again in the background: a sweep starts every **120 s**, visits at
  most 5,000 entries a second from §4's walk budget (so it ends within its period at the tree's cap), and sends a
  CHANGE, with the mark, for every entry whose generation differs from the one it sent. What the sweep costs a Mac
  for a large tree is measured by RUN-MAC (§6.11).
- **Freshness.** Every 250 ms the daemon sends PING with its own clock, and keeps at most 4 unanswered, unless a
  message from the runner arrived since its last PING: then it goes on, up to the 16 the runner accepts (§4). Its
  PINGs are the runner's only sign of life (§6.5), and behind a long TREE on a slow relay the PONGs queue on the
  ordered stream: a daemon that stopped at 4 fell silent, and the runner dropped the mount in setup at 10 s (task
  REMOUNT-AFTER-UNMOUNT, live on .3: a 4.4 MB TREE at about 0.4 MB/s). At 16, while the runner's messages still
  arrive, it sends a BARRIER with id 0 at each tick instead, which no runner asks for and every runner drops: a
  sandbox slow to take a 7.7 MB TREE held the PONGs for over 20 s, and 16 PINGs alone fell silent too (drill of
  2026-12-14). With the runner silent it sends nothing more, so a daemon that stopped hearing it is still dropped
  at 10 s. A single message slower than 10 s to cross (1 MiB below about 0.1 MB/s) still reads as silence. For each PING, the
  runner **drains** its watcher, sends the CHANGE that yields, then PONG with the same clock, all on the ordered
  stream. A drain takes the events that were queued when it began, by a size read at that moment, and no more
  (Linux: `FIONREAD` on the inotify descriptor, then that many bytes; macOS: a fence, §6.7.9; Windows: the
  buffer of the read that has completed). It does not wait for the queue to be empty, so a tool that keeps writing
  on the runner cannot hold a PONG back (review finding 4). The runner drains at most once per 100 ms per mount; a
  PING that arrives sooner is answered by the next drain (§4). So when the PONG of a PING sent at time P arrives,
  every change that finished on the runner before P, and that its watcher was told of, is in the daemon's tree.
  A sweep, subtree expansion under TRUST off, or settled-generation re-read may still be in progress
  when the runner queues PONG. None supplies a missing watcher change for that drain. An unsettled
  generation still prevents contents caching, and an untrusted subtree still requires round trips.
  Dirty paths from the drain are refreshed before PONG without waiting for an optional walk to finish.
  A waiting refresh interrupts a scan or deferred expansion at its next entry boundary. The directory
  read saves its next unread position and charges the entries read to the walk budget, so the retry
  resumes with new progress instead of restarting under continuous changes. Starting or restarting a
  rescan advances a generation: older saved reads are discarded and read afresh, and an active pass
  from the old generation aborts only before its listing is committed. Once a listing is committed,
  the scan always queues every difference and deletion even if another rescan starts; that rescan
  reads the directory again and sends anything newer. A saved read belongs to its tracked directory
  state, so dropping the directory discards the read and the same inode returning later cannot revive
  it. A refresh or settlement that ran while the read was paused replaces the saved view of every
  name it updated; the resumed read therefore cannot publish an older view. Settlement yields between independent paths.
  If interruption leaves a newly served directory's subtree unexpanded, that directory and the
  remaining queued subtrees are marked TRUST off and queued for later expansion. The completed scan
  still sends every later difference and deletion before TRUST on. This stays sound because every
  dirty path of the PING's own drain is read again and its CHANGE queued before PONG, saved optional
  listings are reconciled with intervening refreshes, and the daemon cannot mistake an unexpanded
  directory for an empty or complete one while it is untrusted.
  The daemon answers from its tree and contents only within **750 ms** of the newest P it holds a PONG for. Past that
  (a stream stalled, slow or lost), each such request waits until a PONG brings the view back within 750 ms, or the
  reattach (§6.5), or `EIO` at L (§6.4.5). On a working stream the newest answered P is at most the 250 ms between
  PINGs plus a round trip old: about 610 ms at B1a.2's loaded p99 from a Cloud session (360.67 ms), so nothing waits.
  B1c: beside bulk transfers no PING took more than 155 ms and the oldest view answered from was 291 ms (B1c §9.5).
  No clock is compared across the link: P and the 750 ms are both read on the daemon's clock.
- **Worktree-root GETATTR exception.** GETATTR on the mount root may answer immediately from the daemon's cached root
  attributes when there is no recent PONG, including while the stream is lost, reattaching, or stalled. CHANGE records
  and replies continue to refresh those attributes. This answer can be older than the 750 ms freshness bound: gVisor
  holds the root inode lock while a FUSE GETATTR waits, and every `/proc/self/mountinfo` read stats that root, including
  every Go 1.25+ process startup. Waiting for the runner would therefore prevent any new sandbox process from starting
  until the stream is declared lost (up to L). Only this root GETATTR uses the exception; other inodes and operations
  retain their freshness wait.
- **Across a reattach** (§6.5): the runner keeps the last 100,000 changes or 16 MiB, whichever is less, and resends
  those after the daemon's seq; if they are gone, it sends TRUST {root, off} and walks again. Until then, freshness
  holds the daemon's answers as above.
- **MODE** tells the daemon when the runner's gate (§6.7.4) starts or stops refusing writes, so an open for writing
  fails at the open. The runner still refuses each mutation itself.

**The bound criterion 3 uses.** It is a bound on how old an answer can be, not a promise of when an answer comes: the
design gives "never stale, sometimes late" (review finding 4), so the two are stated apart.

> **Staleness.** No answer a process in the sandbox gets (a lookup, a listing, a `stat`, an open, a read of a file it
> already has open) shows the worktree more than **2 s** behind the runner's state, from a Linux runner. While part of the
> tree is being walked again or cannot be watched, that part is answered by round trips and the bound holds; while
> the relay is down or stalled, requests wait rather than being answered stale. A command the mounting session
> starts sees every change that finished before it started, unless the barrier ran out of time, and then the
> command is told so.
>
> **Three kinds of change are outside the 2 s**, because the runner's watcher is never told of them:
>
> 1. a change made through another hard link of a file, when that other name is outside the mount (a package
>    store, a path the mount hides or excludes) or in a directory that is not watched: seen within **2 minutes**,
>    the sweep's period;
> 2. a store through a shared mapping on the runner (a database, a linker writing its output): seen within 2 minutes
>    when it moved the file's times, and when it did not, only at the file's next change that does. The operating
>    system does not promise to move them at each store. git, `make` and `rsync` on the runner have the same blind
>    spot;
> 3. a change that leaves a file's size and times exactly as they were, which takes a runner whose clock was set
>    back, or a tool that sets a file's change time back: never seen until the file changes again.
>
> **Waiting.** An answer may wait instead:
>
> | When | How long an answer may wait |
> | --- | --- |
> | The stream works and the tree is trusted | Not at all for what the daemon holds; one round trip and its bytes for the rest (§6.8.2) |
> | The runner's side changes in a burst, or a subtree is being walked again | At most **2 s** for a request a process waits on. This is a target the specs assert, not a measurement: before prefetch had a budget of its own (§4), B1c saw first new contents 5.6 to 7.0 s after a burst of 10,000 files, and a 3.8 s wait during an overflow it forced by holding the watcher for 3 s |
> | The stream is stalled or lost | Until it is back: at most L = 60 s, then `EIO` (§6.5). B1c stalled the link for 5 s: no stale answer, and waits of up to 4.4 s |

- **Where 2 s comes from.** The daemon answers from a view at most 750 ms old (freshness, above), and gVisor may serve
  an entry or attributes for t_k (1 s) after the daemon gave them: 1.75 s in all, once the runner's watcher has
  reported the change. Stated as 2 s. On a working stream the view lags much less, by the batching (10 ms) and half a
  round trip, so a change usually shows within t_k and a tenth of a second.
- **What was measured, on Linux** (B1c §7, inotify, at the Cloud and Mac link profiles). The largest staleness was
  **1,024 ms**, a `stat` of a changed file (gVisor's t_k); a listing 572 ms; `read` and `open` 34 ms. Not measured:
  staleness at 1, 10, 50 and 150 ms (the lab's host ended the measuring), and the compound worst case of 750 ms plus
  t_k, which no run produced. In the first staleness job one `read` returned old contents 1,838 ms after a change;
  its watcher could not tell a held call from a stale one and its logs were not kept, and the later runs, which
  could, showed held calls only. It is under 2 s either way. B1c's writer changed files with `write(2)`, one every
  67 ms, so none of the three exceptions above was exercised.
- **Historical RUN-MAC measurements (not a supported mount or a live bound).** B1c's runner was a Linux stand-in with inotify at the
  Mac's link figures (review finding 5), so RUN-MAC's spec (`TestMountMacStalenessD`) measured D on the macOS CI
  runner (`go-runner-macos`, image macos-26-arm64, Darwin 25.6.0 on arm64, APFS): the time from the call that made
  a change returning to the runner sending its CHANGE, with no PING to hurry the drain, through the FSEvents stream
  and the drain's 100 ms coalescing (§4). Singles are 200 of each, 0 to 120 ms apart; a burst is 10,000 made as
  fast as one process can.

  | Change | Single p99 | Single max | Burst p99 | Burst max |
  |---|---|---|---|---|
  | Create | 97.2 ms | 99.4 ms | 143.4 ms | 148.4 ms |
  | Modify | 99.7 ms | 141.4 ms | 126.9 ms | 137.0 ms |
  | Rename | 105.6 ms | 114.0 ms | 163.6 ms | 171.8 ms |
  | Delete | 105.3 ms | 176.8 ms | 142.3 ms | 148.6 ms |

  (GitHub Actions job 145769081262; an earlier run of the same spec, job 145766505553, gave at most 158.6 ms.) D was
  at most 176.8 ms. RUN-MAC derived a proposed **2.5 s** bound by rounding 2 s plus D up to the next half second.
  By the owner's decision Mac mounts are not supported for now, so neither figure is an active bound or a WALK gate.
  One sweep of 100,000 entries (100 directories of 999
  files) cost that runner 1.20 s of CPU (0.25 s user, 0.96 s system) over its 20.3 s at 5,000 entries a second:
  12.0 ms per 1,000 entries (the earlier run: 1.42 s), reported and not judged.
- **The specs** assert the two halves apart (§6.11): staleness at most the bound for each way of looking, each kind
  of change and a burst; the waits of the table above; the compound worst case, built on purpose (a change just
  after the daemon's last confirmed view and just after the kernel cached the attributes); and each case of review
  finding 2: two same-size writes within one tick, a write through a second link outside the mount, a store through
  a shared mapping that moves the times, and a directory past the watch cap.
- **The barrier.** Before the runner starts a command in that sandbox for the mounting session (`bg_run {sandbox}`, or
  `orbit sandbox exec`, which asks the job service), it drains its watcher as for a PING, sends the resulting CHANGE
  and then BARRIER on the ordered stream, and waits for the answer. The daemon applies the changes, then waits until
  gVisor can no longer hold an entry or attributes older than them: for each node it records until when gVisor may
  serve the last answer it gave, and it waits for the latest such time among the changed nodes, at most t_k. Then it
  answers BARRIER. The cost is one round trip, plus at most t_k: B1c measured 0.41 s and 0.63 s at the median at the
  two profiles and 0.68 s at most, and in 12 of 12 rounds at each the command saw the change (B1c §7). **The runner
  waits at most 3 s** (§4). Past that it starts the command and adds to the call's result: "The mount did not
  confirm the latest changes within 3 s; this command may see files up to 2 s old." A dead or stalled daemon
  therefore cannot hold `bg_run {sandbox}`. Commands of other sessions and the owner's terminal do not pass through
  this runner; for them the bound is the 2 s.

### 6.4 At most once (task section 3, F6)

#### 6.4.1 What an answer means

**Amended 2026-12-09** (§7 C11): a read-write mount now writes behind (§6.4.7). What follows held for every mutating
request until then, and still holds for a read-only mount, for a daemon or runner that does not announce write-behind,
and for every request that is not a change. With write-behind, "the sandbox process saw success" means "the change is
in the daemon's journal"; what the runner promises about an id (§6.4.2) is unchanged, and the command's result
(§6.4.7) is where a change the runner did not apply is named.

- **No write-behind** (as built first; see above). The daemon answers the sandbox's kernel only after the runner's
  REPLY, for every request that goes to the runner, and the kernel's writeback cache is never negotiated (§6.3.6).
- **Applied** means the runner's OS call returned: the change is in the runner's file system, visible to every process
  there. It is on disk only after an FSYNC, which the runner turns into the OS's sync (§6.3.4); nothing else syncs. A
  crash of the runner's OS can lose acknowledged writes that were never synced, as it can for any program there.
- **The runner answers after applying**, never before, and applies nothing it has not first entered in its id table
  (§6.4.2).

So a sandbox process that saw a write, create, rename or delete succeed knows it was applied on the runner. An error
the runner returned means it was not applied. `EIO` from the daemon after the runner was lost (§6.4.5) means it was
applied at most once: perhaps once, never twice.

#### 6.4.2 Request ids and the runner's table

- The daemon numbers the requests it sends the runner from 1, one up each time, for the mount's whole life, across
  reattaches.
- **The table holds mutating requests only.** A non-mutating request has an id so that its REPLY can be matched,
  and nothing else: the runner keeps no entry for it and runs it again when it is resent, since it changes nothing
  and its reply may be large.
- **Floor.** Every message the daemon sends carries its floor: the lowest id of a **mutating** request it still
  waits on, or its next id when it waits on none. Every mutating id below it was answered and handed to the kernel,
  or given up (§6.4.4), so the runner may forget it. A slow read, or a TREE still streaming, therefore does not hold
  the floor (review finding 17).
- **Window.** The table never holds more than **128** entries (**2,048** once write-behind is on, §6.4.7, so a
  journal can be in flight without waiting on the window): the daemon does not send a mutating request while
  128 mutating ids at or above its floor are in the runner's hands or done, and the runner treats a 129th as a
  protocol error. One mutating request held for long (at a rate limit, in an `fsync`) lets 127 others pass and then
  holds further mutations until it ends; reads go on.
- **The table**, per mount, in the runner's memory: id → state (in progress or done), a SHA-256 digest of the request,
  and its reply (an errno and attributes, a few hundred bytes; never data).
- **On each mutating REQUEST:**
  1. An id below the floor: protocol error, and the mount ends.
  2. An id in the table with the same digest: if done, the stored reply; if in progress, the reply goes out when it
     is ready, on whatever stream is attached then.
  3. An id in the table with another digest: protocol error.
  4. An id above every id seen, mutating or not: new. Entered as in progress; rate-limited, checked and applied
     (§6.7.2); entered as done with its reply; answered.
  5. An id at or above the floor, not above the highest seen and not in the table: protocol error. One ordered
     stream and an in-order resend cannot produce it.
- **On a non-mutating REQUEST:** whatever its id, it is run and answered; the runner only notes the highest id seen.
- Entries below the floor are dropped as the floor moves.

#### 6.4.3 The bounded queue

- The daemon keeps at most **32** requests in the runner's hands (§4), at most 16 of them prefetch (§6.3.7), and at
  most **32** more waiting (with write-behind: **256** in the runner's hands, 16 of them carrying WRITE data, and a
  stream queue of 4,096 messages; the journal's own bound is §6.4.7's); at most 8 of those in the runner's hands and 8 of those waiting carry WRITE data. Past that
  it stops reading `/dev/fuse`, and further requests wait in the sandbox's kernel, where a signal still ends them,
  since they never reached the daemon. Its memory for requests is then at most 16 × (1 MiB + 17 KiB) of data and 48
  small requests: about 17 MiB.
- The runner works on at most 32 requests at once and reads no further frame while it has 32, so a flood waits in the
  relay's TCP windows, not in anyone's memory.
- 32 is prefetch's room, not the sandbox's: gVisor hands the daemon at most 3 requests at once, however many
  processes ask (B1c §9.6: one create took 416 ms, eight at once 1,381 ms). A single program's changes go one after
  another whatever the daemon does.

#### 6.4.4 Interrupts (B1b.4)

gVisor delivers `FUSE_INTERRUPT` to the daemon, gives a process with a signal handler `EINTR`, and ends a blocked
process at once on SIGTERM or SIGKILL (B1b.4, B1b.7).

- **A non-mutating request:** the daemon answers `EINTR` at once, gives the id up and drops the runner's late reply.
- **A mutating request not yet sent** on any stream (queued, or held while the stream was down): `EINTR` at once; it is
  never sent.
- **A mutating request in the runner's hands:** the daemon sends CANCEL. If the runner has not started applying it (it
  is still waiting on a rate limit or a slot), it enters it as done with `EINTR`, never applies it, and answers
  `EINTR`; a resend of that id later gets the same `EINTR`. Otherwise CANCEL is ignored and the real reply follows. The
  daemon passes on whichever arrives. So `EINTR` on a mutating request always means "not applied".
- **SIGKILL.** gVisor releases a killed process at once, even while the daemon holds its request (B1b.7: the blocked
  writer was gone within 100 ms, and the daemon saw its WRITE interrupted); Linux would wait for the answer. The daemon
  treats it as an interrupt, as above, and drops whatever reply comes. So the request is applied at most once, and the
  process is gone either way.

#### 6.4.5 When the runner is lost

- **A runner restart** (self-update, crash, reboot) loses K and the table, which live only in memory. The new process
  cannot answer the daemon's challenge, so no request of the old mount is ever replayed. It reads the mounts it
  recorded beside the session's jobs (id, sandbox, mode, excludes, holders; never K) and unmounts each through the
  apiserver (`op=unmount`, §6.6.4), which ends the daemon: its waiting requests get `EIO` at once instead of after L.
  A self-update hands its jobs on (`background_job_handoff.go`) but not its mounts: what criterion 3 asks after a
  restart is an error, not a handover. So **a runner update or restart ends every mount on it** (§6.12).
- **A standing mount is made again, by one rule** (review finding 21). Whenever a standing mount ends for a reason
  nobody asked for (a runner restart, the limit L, a dead daemon), the session's job service mounts again as soon as
  it can reach the sandbox: a new mount, with a new id and K, the same mode, excludes and local directories. It
  tries at most **3 times in 10 minutes**, so a sandbox whose code keeps killing the daemon does not loop; after
  that the mount stays ended, and `sandbox_list` shows why. A per-call mount is never made again: its command has
  already had its errors. An unmount, a stop of the run or the session's end is not such a reason. Programs that
  held files open across it get `EIO` or `ENOTCONN` and must open them again.
- **A preview's mount is made again without the session** (the owner's ruling `35NNj32BKxqPOO2ZU6FhB`, 2026-12-30). The
  rule above lives in the session's job service, so a session with no run gets its mount back only with its next
  message. For a session's own preview on an Orbit Cloud runner, the server remembers that the preview wants the files,
  and names it to the runner on every beat (§6.14). The runner then keeps the mount when the session's run ends, a
  failed run included, and makes a missing one again, read-only and from the settings it saved, whether or not the
  session has a run: after a runner restart, after the limit L, after a dead daemon, and after the sandbox was woken.
  The same 3 tries in 10 minutes hold. After them, as after any wait it cannot answer, the runner refuses with a reason,
  and a later wake or a person's press begins anew. An unmount somebody asked for, in whatever state the sandbox is,
  makes the server forget it.
- **The reattach limit L** (§6.5), 60 s: a daemon with no authenticated stream for L answers every waiting request `EIO`,
  stops reading `/dev/fuse` and exits; from then on the mount answers `ENOTCONN` until it is unmounted or replaced. The
  runner stops trying at the same L and drops the mount's state, so a late request of that mount is never applied.
- **Why the table is not persisted** (F6's "unless v3 persists the id table, with reasons"): a change and its table
  entry cannot be written in one atomic step. A crash between them leaves a change applied but unrecorded (replayed
  after the restart: twice) or recorded but not applied. Closing that window needs a record synced to disk before each
  mutating request, which costs more than the relay's round trip for small writes on a laptop's disk or on Ceph over
  HDD. It would also put K on disk. And criterion 3 accepts an error after a restart.
- **Counts** (§4) are per mount and in memory, so a remount starts them again. The floor is read from the file system
  at each check, so it bounds the runner's disk across mounts and restarts.

#### 6.4.6 The fault-injection spec

`TestMountAtMostOnce` in `mountfs`, on runner-go's Linux and Windows CI: a fake daemon in Go speaks the protocol
to a real file server over a temporary worktree, through a relay double that can cut the stream at any point. For each
case it sends the request, lets the runner apply it, cuts the stream before the REPLY reaches the fake daemon, makes
the runner-side change the case names, reattaches with the handshake (§6.5) and resends; then it checks that the stored
reply came back and that the file system shows exactly one application.

| Case | A second application would show as |
| --- | --- |
| WRITE with append | the data twice at the end |
| WRITE at an offset, then a runner-side write over the same range | the runner's bytes overwritten |
| OPEN with `O_TRUNC`, then a runner-side write | the runner's bytes gone |
| CREATE with truncate on an existing file, then a runner-side write | the runner's bytes gone |
| SETATTR of the size, then a runner-side append | the appended bytes gone |
| SETATTR of the mode or the mtime, then a runner-side `chmod` or `touch` | the runner's mode or time reverted |
| CREATE exclusive; MKNOD of a regular file; MKDIR; SYMLINK | `EEXIST` in place of the stored success |
| UNLINK, then the name made again on the runner | the new file deleted |
| RMDIR, then the directory made again on the runner | the new directory removed |
| RENAME a → b, then a new `a` made on the runner | the new `a` moved over `b` |
| RENAME with `RENAME_EXCHANGE` | the two swapped back |

And five more:

- **Restart:** the stream is cut after the apply, and a new file-server instance (a new K, as after a runner restart)
  takes the reattach. The handshake fails, the fake daemon's waiting requests end in `EIO`, and the file system shows
  each applied at most once, never twice.
- **Limit:** no reattach within L. The waiting requests end in `EIO`, and a resend after L is not applied.
- **Cancel:** a mutating request cancelled before it was applied gets `EINTR`, again on a resend, and is never applied.
- **Protocol errors:** a mutating id below the floor, a 129th entry in the window, a reused id with another digest, a
  mutating id skipped and sent later, a second TREE, and a LINK (the runner has no such operation) each end the
  mount, with nothing applied.
- **The floor and reads:** with a non-mutating request left unanswered, 1,000 further requests, mutating ones among
  them, are still taken (review finding 17).

On the daemon's side, the supervisor's spec (§6.11, SUP) checks that no reply reaches the (fake) kernel before the
runner's REPLY, with the one SETATTR of §6.3.6 as the only exception and every other SETATTR still sent; that waiting
requests are resent in id order after a reattach; and the SIGTERM and L paths. B1c showed "never answered before
applied" at four cut links (B1c §8.2) and did not build the resend, so "applied once after a resend" rests on this
spec and on the walk. The .3 walk
(§6.11, WALK) repeats the append case across a real deploy.

#### 6.4.7 Write-behind (W3, W4; adopted 2026-12-09)

The owner reopened ruling `358rUFQDvUtO6xHSnM8Zt` on 2026-12-09 and asked for write-behind as the optimization
plan's W3 and W4: a bounded journal, every change drained before a command is reported finished, refused changes named
in the command's result, and coalesced, batched operations (§7 C11). It is built as follows
(`src/sandbox-init/mount_journal.go`, `mount_batch.go`, `mount_ledger.go`; `src/runner-go/mountfs/drain.go`,
`sandbox_mount_service.go`; contract amendments W3 and W4 in `contracts/sandbox-mount/v1/README.md`).

- **When it is on.** A daemon that can announces `write-behind` in its `mounted` message (and a reattach's
  `attached`); a runner that can answers with DRAIN `id = 0` (again after each reattach), and says with `seq = 2`
  that it takes batches. A read-only mount never writes behind. Either side older: §6.4.1 as first built.
- **The answer.** CREATE, MKDIR, SYMLINK, WRITE, SETATTR, UNLINK, RMDIR, RENAME and an `O_TRUNC` OPEN are checked
  against the daemon's tree first: a name the runner would refuse, `.git` and the `.git` view (§3.4; EROFS with the
  view, EACCES without one), an excluded name, S22's fixed denied names at any depth and a symlink target among them
  (EACCES, EPERM for the target; `contracts/sandbox-mount/v1/denied-names.json` holds both sides to one list), a
  symlink target out of the root, an existing name, a non-empty directory, a read-only mount, and room past the
  runner's last STATFS are refused at once, at the call. What passes is applied to the daemon's cache, written to the
  journal and the ledger, and answered. A process reads its own changes at once. A **directory's** RENAME is not
  written behind: the journal is drained, the RENAME sent, and the caller answered with the runner's reply, so that
  §3.4's `EXDEV` reaches `mv`; the journal takes nothing until it comes. The runner's rules (§3, the denied paths
  computed from git's configuration, §4's caps and floor, the session's mode) are still the runner's and still
  enforced there: a change they refuse is refused **after** the call returned.
- **Room at the call** (amended 2026-12-17). The runner's STATFS reports the room above its floor (§6.7.5). On
  2026-12-17 a runner's disk reached the floor while the daemon's last reading was old or missing (it read STATFS only
  when a process asked), so 606 creates and writes were answered and then refused after the fact: the command saw
  `ENOENT`, `ESTALE` and `EEXIST` mid-run and learned of the full disk only at its end. Now, while the journal holds
  changes, the daemon reads STATFS by itself about once a second; after any `ENOSPC` from the runner it counts the room
  as none until the next reading. A CREATE, MKDIR, SYMLINK, or a WRITE or SETATTR that grows a file, is refused at the
  call with `ENOSPC` when it, with what the journal already holds, would not fit in that room less a **1 MiB** margin.
  A refused allocation can also trigger a refresh after the journal drains. The command-end report of refused changes
  stays: other sessions share the disk, so a refusal after the call is still possible.
- **The journal.** At most **2,000** changes or **64 MiB** of data. Past either, the next change waits until there is
  room; it is never refused for it. The journal goes to the runner in order, pipelined with request ids (window 2,048,
  §6.4.2); the runner applies it in that order and each id at most once, as before. Across a reattach (§6.5), and a
  fallback from the direct path (§6.13.5), the unanswered entries are resent and the id table answers the ones applied.
- **W4: folding and batches.** A new file's CREATE, the WRITEs and SETATTRs after it and its truncate fold into one
  entry while it is still in the journal; a file created and deleted before it was sent is dropped with its UNLINK;
  runs of new files, or of UNLINKs, in one directory go as one BULKWRITE or BULKUNLINK of at most 256 (§4). The runner
  applies a batch entry by entry through the same checks and answers an errno per entry.
- **Drains.** A drain waits until every change journalled before it has the runner's REPLY:
  - at the end of every command the mounting session runs with `bg_run {sandbox}` or `orbit sandbox exec`, over every
    mount that served it, **before the command's exit is reported**;
  - at `sandbox_unmount` (up to 15 s), before the daemon stops;
  - before the turn-end auto-commit (up to 30 s; its notes go to the runner's log);
  - at FSYNC and FSYNCDIR in the daemon. gVisor sends FUSE_FSYNC without waiting for the answer, so in an Orbit
    sandbox `fsync(2)` returns before the drain; the command's end is the drain a program can count on.
- **Where its errors appear.** A change refused at the call fails at the call. For the rest, the command's output
  (stderr) gets one line per kind: "N changes to the worktree were refused: path (reason), …" for what the runner
  refused (its exit code stays the command's), and "N changes to the worktree were not applied: path, …" for what was
  answered but never applied because the mount ended first (the daemon's list, filtered by the ids the runner
  applied); then a command that exited 0 exits **255**. When the sandbox cannot give the list in time (the runner waits
  30 s for it after the mount ends), the output says "some may be missing", the command exits 255, and, by the owner's
  decision of 2026-12-10 ("Name them later", §7 C15), the runner keeps asking and posts a session notice (subtype
  `sandbox_mount_unapplied`) naming the command and the paths once the sandbox answers. `sandbox_unmount` answers the
  paths it could not apply (`unapplied`), and its notes when its drain did not finish.
- **The ledger.** The daemon writes each journalled change to `<mount id>.lost.log` beside its records before it
  answers it, so the list survives the daemon's own death (OOM, SIGKILL): `ctl` rebuilds it from the ledger. Past
  64 MiB while the journal never empties, or after a failed write, the ledger marks itself unknown, and a killed
  daemon's commands fall back to "some may be missing".
- **What is still not named.** No notice comes when the session's mounts end first, when the runner process restarts
  (the owed list is in its memory), or when the apiserver has already ended the mount's row. The notice is a session
  event: it does not open a turn.

### 6.5 Reattach (task section 4, F8)

- **The secret goes to the sandbox once.** v2 sent it in the first frame of every attach, to whatever answered the
  rendezvous, and a command can kill the daemon and take its name (F8). In v3, K travels only in the OPEN of `mount`,
  to the `ctl` process `pods/exec` has just started, which hands it to the daemon over a socketpair it made itself.
  Every hop it crosses is TLS or local; it never crosses a rendezvous. That first stream is epoch 1 and needs no
  handshake.
- **Rendezvous.** The daemon listens on the abstract stream socket `@orbit-mount/<id>`. The id is 128 random bits from
  the runner, so nothing can take the name before the daemon does. `ctl mount-attach <id>`, started by `pods/exec`,
  connects and relays as `ctl mount` does; nothing it relays is trusted until the handshake ends. Any process in the
  sandbox can connect to that name, so the daemon bounds what an unproven connection costs (review finding 22): at
  most **4** connections that have not finished the handshake, a fifth refused; a connection that has sent no HELLO
  within 5 s, or not finished within 10 s, is closed. A command that fills the four slots can delay a reattach by
  those seconds, no more; it could end the mount outright by killing the daemon anyway.
- **Handshake.** MACs are HMAC-SHA256 under K, compared in constant time; nonces are 32 random bytes.
  1. Runner → HELLO {mount id, epoch e (the last accepted + 1), runner nonce Nr, clock}.
  2. Daemon → PROVE {daemon nonce Nd, MACd = HMAC(K, "orbit-mount/1 daemon" ‖ id ‖ e ‖ Nr ‖ Nd), floor, next id}.
  3. The runner checks MACd. Good: ACCEPT {MACr = HMAC(K, "orbit-mount/1 runner" ‖ id ‖ e ‖ Nd ‖ Nr), the highest id
     it has seen}. Bad: REFUSE, and the stream closes; after 3 bad proofs the runner ends the mount (`op=unmount`).
  4. The daemon checks MACr and that e is above its current epoch. Good: the stream is the mount's; the daemon closes
     the older one, drops anything still arriving on it, and resends its waiting requests in id order (§6.4.2). Bad: it
     closes the new connection and keeps the current stream.
- **What that gives.** The runner never sends K and never proves first, so a process that took the daemon's name
  learns nothing it can use: the runner's MAC covers the daemon's fresh nonce, and the two labels keep either proof
  from passing as the other. An epoch moves only on a valid proof, so a stranger cannot push it ahead. A stream that
  passed belongs to the mount instance that holds K. This is hygiene, not a boundary (F8). B1b.9 found that a command
  can neither ptrace the daemon nor open its `/proc/<pid>/fd` entries, and that another `pods/exec` process could open
  a dumpable daemon's `/dev/fuse`, which `PR_SET_DUMPABLE` 0 stops; still, §2.2 assumes root in the sandbox can read K,
  and with K it could talk to the runner as the daemon, which gives it nothing the mount does not (§2.3). A command
  that dials the rendezvous cannot attach without K (a supervisor spec, §6.11).
- **Retries, at once.** The runner's mount client reattaches when the WebSocket closes with 1011 or 1012 or
  abnormally, or when nothing, not even a PING, has arrived for 10 s: at once, then after 100 ms, doubling to 1 s, with
  ±20 % jitter, until L has passed since the loss. It stops early on 404 (the sandbox is gone), 409 (the mount's row
  has ended, or the sandbox is not running), 403, and after 3 refused proofs. **429, 408 and any 5xx are retried on
  the same schedule until L** (as the CLI already does, `sandbox_cli.go:726`): they are what a deploy in progress
  and a full sandbox answer. The CLI's backoff (1 s doubling to 15 s, `sandbox_cli.go:568-572`) suits a person
  watching output; a mount blocks every file operation in the sandbox until it is back, so the gap after the
  apiserver returns must be short. **Measured** (B1a.4): across six handovers of three production deploys, from a
  Cloud session and from the Mac, a client that retried at once was attached again 0.08–0.21 s after the close, on
  its first attempt every time, and its next frame came 0.30–1.05 s after the last good one; the CLI's backoff
  stalled 1.20–1.96 s.
- **A reattach takes the place of the mount's own attachment** (review finding 11). A sandbox takes 8 attached
  clients (`sandbox-exec-records.ts:20`), and a mount's row counts as one while its beat is fresh, for 60 to 90 s
  after its relay died (three missed beats of 30 s, `EXEC_STALE_MS`). B1a part 2's first client looped on reattach
  and filled all 8 with its own stale attachments (HTTP 429, `SANDBOX_EXEC_TOO_MANY`). So `op=mount-attach` does
  not add one: the count it is
  checked against leaves out this mount's own row, and the new relay takes that row over, closing the older relay
  if an apiserver still holds it. A mount is therefore never refused for its own stale attachment, and since L
  (60 s) is no longer than that, no other client can have taken its place meanwhile.
- **The change stream resumes** after a reattach: PROVE's header carries the daemon's seq, and the runner resends the
  changes after it or walks the tree again (§6.3.8).
- **L, the reattach limit: 60 s.** The rule was L = max(60 s, 4 × the longest stall B1a.4 measures from either
  side), at most 10 minutes (the commands' unattached limit, `commands.go:29`). B1a.4 measured a longest stall of
  1.05 s to the next frame (task `358howE6d2O965E0VC2RY`), so **L = max(60 s, 4 × 1.05 s) = 60 s**, as the owner
  recorded it (ruling `358rUFQDvUtO6xHSnM8Zt`); it replaces the 120 s this plan used while there was no figure. A
  writer waits at most L for an unreachable runner before `EIO`. What the figure rests on: seven valid
  observations, all of graceful handovers during deploys, in one ten-minute window. An outage longer than 60 s
  (an apiserver that does not come back, a network cut) ends every mount, and §6.4.5 says what follows.
- **Liveness.** The daemon's PING every 250 ms (§6.3.8) is also the runner's sign of life: 10 s without one, and the
  runner reattaches (above). The daemon pings on while the runner's messages arrive, so a slow relay does not silence
  it; each single message from the runner still has to cross within 10 s, which a TREE chunk of 1 MiB does above
  about 105 KB/s. The WebSocket carries the client's ping as the CLI's does, so the relay beats the row
  every 30 s (§6.6.3).
- **A dead daemon** (killed, crashed): `ctl mount-attach` finds no listener and ends with "the mount is gone"; the
  apiserver closes the relay with 1000, the row ends `LOST`, and the runner stops. A standing mount is then made
  again by §6.4.5's rule, and `ctl mount` detaches the dead mount first (§6.2.2). B1b.8 showed that this works:
  readers of a dead mount get `ENOTCONN`, `umount -l` and a plain `umount` both detach it, and a new daemon mounts
  on the same target.

### 6.6 Lifecycle (task section 5, F12)

#### 6.6.1 Processes

- PID 1 starts no part of a mount. The `ctl` processes come from `pods/exec`; the daemon is `ctl mount`'s child and
  then an orphan that PID 1 reaps with every other orphan (`serve.go:216-233`). PID 1's `running` map, and so
  `commandsRunning` (`len(s.running)`, `serve.go:415`), holds only the commands PID 1 spawned: neither the daemon nor
  any `ctl` is ever in it.
- **PID 1 never touches the mount's files.** It reads only its records, `/proc/<pid>/cmdline` and
  `/proc/self/mountinfo`, and never `stat`s or opens anything under the target, so a hung daemon cannot hang the
  supervisor. The disk figure in `status` is the volume's (`statDf` of `/.orbit/vol`), not the mount's.

#### 6.6.2 The supervisor's records and `status`

- `ctl mount` writes `/.orbit/vol/orbit/mounts/<id>.json`, beside the commands' `exec` directory and outside the root:
  the id, the daemon's pid, the mode, the start time. `ctl unmount` removes it, and PID 1 removes them all when it
  starts: a mount never outlives its run.
- `status` gains `mounts: [{id, mode, state, since, memory}]`, where `memory` is the daemon's budget and what it
  holds now (§6.6.6), as the daemon last wrote them to its record, and `state` is `live` (the record's pid runs
  `/.orbit/init __mountd <id>`, and a FUSE mount is at the target) or `dead` (the mount is there, the daemon is not).
  A record with neither is removed. `commandsRunning` and `commands[].attached` are unchanged.
- Root in the sandbox can edit these records. They report; they control nothing: `ctl unmount` checks the pid's command
  line before it signals, and no rule on the runner reads them.

#### 6.6.3 The apiserver's rows, settle and idle

- A mount is a `ManagedSandboxExec` row, as in v2, with one new nullable column, `mount_mode` (`READ_WRITE` or
  `READ_ONLY`): a row with it set is a mount, its `commandId` is the mount's id and its `sessionId` the mounting
  session. A partial unique index allows one `RUNNING` mount row per sandbox. While a relay holds it, it counts toward
  the 8 attached clients (`sandbox-exec-records.ts:20`) and beats every 30 s (`:22`), as a command's does; a
  reattach takes that one place over and never adds a second (§6.5).
- **Settle** (`settleExec`, `sandbox-exec-records.ts:180`) reads a mount row against `status.mounts`, not
  `status.commands`: `live` keeps the row (an unheld one becomes unattached, as a command's does); `dead` runs
  `ctl unmount` and ends the row `LOST`; absent ends it `LOST`. So a mount that is kept across a deploy is not given up
  as lost, which was the v2 review's point about `:199-202`.
- **Idle** (S12, `sandbox-sweep.ts:184`) reads `commandsRunning` and the commands' `attached`
  (`sandbox-lifecycle.ts:981`), and neither counts a mount. So a mount, attached or not, does not keep a sandbox from
  idling; commands that read it count as commands. An idle stop ends the mount with the run.
- **The ops.** `op=mount` (the mounting session, on its runner; §6.2.3's checks; the row, then `ctl mount <id>`),
  `op=mount-attach` (the mounting session only; the row must be `RUNNING`), `op=mount-direct` (the mounting session
  on a Cloud runner, with the deployment's switch on: the grant of §6.13.3, whose socket holds the row while the
  runner is direct), `op=unmount` (any session of the account, or the owner: `ctl unmount <id>`). The relay closes with 1000 when `ctl` reports the mount over (no reattach), 1011
  when the `pods/exec` stream is lost, and 1012 when the apiserver stops, as for commands (`sandbox-exec.ts:275`,
  `:580`).

#### 6.6.4 How a mount ends

| Event | What happens |
| --- | --- |
| `sandbox_unmount`, from any session or the owner | The apiserver runs `ctl unmount <id>`: after checking the pid's command line, SIGTERM to the daemon, up to 7 s, then SIGKILL; in the chroot, `umount2("/mnt/worktree", MNT_DETACH)` if a FUSE mount is there; the record is removed; the row ends `EXITED`; an attached relay closes with 1000 |
| The last per-call holder ends | The same, asked by the runner |
| The run stops (idle, TTL, `sandbox_stop`, out of memory, a breach) | §6.6.5; the mount's row ends with the stop's state, as the commands' rows do (`sandbox-lifecycle.ts:677`, `:864`) |
| The mounting session ends | The runner unmounts as the session's job service closes. If the runner is gone, the sweep finds the `RUNNING` mount row of an ended session and runs `ctl unmount` within a minute; a sandbox that runs for that session stops anyway (`sandbox-sweep.ts:165`). The mount of a preview the server lists (§6.14) stays after a failed, stopped or lost run: both sides ask there what stops the sandbox itself (`sessionStopsSandbox`) |
| The runner restarts | §6.4.5 |
| The runner is unreachable for L | §6.4.5: the daemon exits, and the next settle ends the row `LOST` |
| The daemon dies | `dead` in `status`; settle detaches it and ends the row `LOST` |

#### 6.6.5 A stop with the mount attached

The stop sequence is unchanged (`serve.go:239-252`): SIGTERM to every process, up to 20 s, SIGKILL, up to 5 s, then
`sync`. The daemon is one of "every process":

1. On SIGTERM it answers each new request `EIO` at once, gives the requests in the runner's hands up to 5 s, answers
   whatever is left `EIO`, and exits. A writer blocked on it is free by then (§6.4.4) and can exit within the same
   20 s.
2. After the SIGKILL wait, PID 1 detaches every FUSE mount under the root (found in `/proc/self/mountinfo`) before it
   syncs, so `sync` never waits on a FUSE connection.
3. A daemon killed by SIGKILL drops its connection, and whatever still waits on it ends with an error.

So the mount adds at most its 5 s drain, inside stopGrace: a stop with the mount attached finishes within stopGrace
whenever the commands exit on SIGTERM, as one without a mount does. B1b.7 measured it: with the backend stalled, a
writer blocked and the daemon running, stops took 3.2 s, 3.3 s and 4.4 s, and the writer and the daemon both ended on
SIGTERM.

#### 6.6.6 Memory

The daemon holds the requests of §6.4.3 (about 17 MiB), the tree (at most 1/16 of the Pod's memory limit and
256 MiB) and contents (at most 1/16 of the limit and 512 MiB), §6.3.7. So **the daemon may take up to an eighth of
the Pod's memory, plus about 20 MiB**: about 530 MiB of v1's default 4 GiB, about 275 MiB of 2 GiB. All of it counts
against the Pod, at whose limit the whole sandbox ends (design §4.3), which is why the budgets are fractions of the
limit. `sandbox_list` shows the budget and what the daemon holds (§6.2.3), and §6.12 states the share.

B1c, in a 2 GiB Pod (the lab's node allows no more): the daemon held about 100 MiB after the reading workloads and
up to 134 MiB after 5,000 creates, with a tree of 107,510 entries; the Pod's peak of 1,102 MiB was `go build` and
its cache, not the daemon (B1c §9.4). A stalled backend adds nothing (B1b.7): each `write(2)` waits for its own
request, so writing twice the Pod's limit left the Pod at 326–328 MiB of 512 MiB, with no OOM kill.

### 6.7 The runner's file server (task section 6)

#### 6.7.1 Where it lives

A new package, `src/runner-go/mountfs` (beside `sandboxtar`): `walk_linux.go`, `walk_windows.go`
(§3.1, §3.2); `names.go` (§3.3, and §3.4's canonical form); `deny.go` (`.git`, repositories, the fixed and computed
denied paths, excludes and local directories); `bounds.go` (§4); `ops.go` (§6.3.5); `idtable.go` (§6.4.2);
`watch_linux.go`, `watch_windows.go` (§6.7.9); `changes.go` (TREE, the change log, settling,
rescans, the sweep, TRUST, MODE; §6.3.8); `server.go` (the handshake, the streams, the pipeline below). Outside the
package, one change to the runner's own commit (`worktree.go`, §6.7.10). The session's job service holds the mount client
(attach, retries, holders, the barrier), so a mount outlives the CLI and the engine but not the runner (v2 §3.4;
§6.4.5).

#### 6.7.2 One request, step by step

1. Decode; reject what breaks §6.3.2 or §3.3's lexical rules (E35: the mount ends).
2. The id table (§6.4.2): a duplicate is answered here.
3. Rate limits (§4), per mount and per runner, each kind of work from its own bucket (operations, prefetch files,
   `fsync`, walks, bytes): a request waits, never fails, and a request a process waits on never waits for another
   bucket's debt.
4. The mode gate (§6.7.4): a mutating request on a read-only mount, or while the session is in a read-only mode, is
   `EROFS` (E43).
5. Caps on names, depth and full path (§4; E37–E39).
6. Names in canonical form (§3.4): `.git`, repositories and excludes (`ENOENT`, or `EACCES` to make one); denied paths
   for a mutation (`EACCES`, E31–E33); the portable-name filter on a created name (`EINVAL`, E40).
7. The walk to the parent (§3.1): no link followed, no mount crossed.
8. The last component by handle, without following; the file-id check (§6.3.3, `ESTALE`).
9. The op's own checks: the object's type; the link count for a write (E25); modes (E41, §5.2); the subtree walk of a
   directory rename (§3.4; E7, E21, E33); for a growing request, the floor and the caps (E46, E47), reserved before
   applying.
10. Apply, relative to the parent's handle.
11. The check after open (§3.2) where something was opened or created; a failed check undoes the create (§3.2) and
    answers `ENOENT` (E44).
12. Enter the reply in the table, update the counts, answer.

Every handle is closed before the answer (§5.5); the root's is the only one kept.

**Every path that shows the sandbox an object runs the same steps** (review finding 10). In the cache-first design
the runner's LOOKUP and GETATTR run only under an untrusted subtree; what the sandbox sees comes mostly from TREE,
LISTDIR, BULKREAD, the change stream, rescans and the sweep. Each of them runs steps 5–8 and 11 for every object it
reads and sends it as an entry of §6.3.5: served, "listed, refused" with its errno, or not at all. So the cache
holds exactly what a request would have been answered.

**BULKREAD is checked name by name**, since its names come from the daemon. The directory passes steps 5–7 as any
path does (a directory under `.git` is `ENOENT`, E3). Each name passes §3.3's lexical rules, and one that holds `/`
or is `.` or `..` ends the mount (E35). Each file is looked at with `fstatat` without following, and is read only
if it is a regular file the mount serves: a symlink, a FIFO, a socket or a device, a mount point, a hidden or
excluded name and, on macOS, a dataless file are left out and named, and never opened (E17, E24, E28, E29).

#### 6.7.3 The walk, per OS

§3.1 and §3.2 fix it. What part 2 adds:

- **Linux:** at mount, the runner tries `openat2` once on the root's handle. A Cloud runner runs in a Pod under a
  seccomp profile; a refusal there (`ENOSYS` or `EPERM`) falls back to the macOS-style walk, one
  `openat(O_NOFOLLOW|O_DIRECTORY)` per component with the device and mount-id check (`statx` `STATX_MNT_ID`) after
  each. That is a check at mount, not a spike item.
- **macOS (former implementation, removed):** `O_NOFOLLOW_ANY` (macOS 11) and `fgetattrlist(ATTR_CMN_NAME)`, as §3.1 gives them. As built (RUN-MAC):
  every `fstatat` of a name is followed by `getattrlistat(ATTR_CMN_NAME, FSOPT_NOFOLLOW)` in the same directory, so a
  lookup, a listing's entry and a walk's component all answer `ENOENT` for a spelling APFS matched to an object
  stored under another (case, normalization: E8, E14). Each component is looked at before it is opened, so a
  dataless directory or file (`SF_DATALESS`) is refused unopened (E24). A file with more than one link is one object
  with several names, and `F_GETPATH` and `fgetattrlist` may report any of them: for it the final-path check is the
  stored name in the directory before the open and the file id after it. A plain RENAME onto a name APFS matches to
  another object stored under another spelling is `EEXIST`, not a replacement of a file the sandbox was not shown
  at that name; a rename that changes only case or normalization is made in place (§5.6).
- **Windows:** `NtCreateFile` with handle-relative object names, through `golang.org/x/sys/windows`, as §3.1 gives it.
  Until the Windows runner is released, a Windows runner refuses before any of it runs (§6.2.3); its CI proves the
  table meanwhile (criterion 4).
- **The escape table is one spec**, `TestMountEscapeTable`: one case per row E1–E47, by its number, with the setup the
  row needs and the answer per OS. A row an OS cannot set up natively is still sent there as a request (§3.5).
- **Each row is asserted through every path that can show it** (review finding 10). A row about what the sandbox
  can see or read (E1–E3, E5, E8–E17, E20, E22–E24, E27–E29, and the excludes and local directories of §6.2.3) is
  set up once and then checked through TREE, LISTDIR, LOOKUP, GETATTR, READ, BULKREAD, a CHANGE (the object is
  made after the mount), a rescan after a forced overflow, and the sweep: hidden means absent from all of them, and
  "listed, refused" means the same entry and errno from all of them. BULKREAD has cases of its own, sent by a
  hostile fake daemon: a directory under `.git`, a name with `/`, a symlink, a FIFO, a mount point and, on macOS, a
  dataless file, which must stay dataless afterwards. And two for §6.3.8's rule: a directory in which `HEAD`,
  `objects` and `refs` appear after the mount is sent as gone with its subtree, and one that loses one of them
  comes back.

#### 6.7.4 The mode gate (answer c)

The runner already keeps each session's live mode for the `bg_run` gate (`sessionLiveMode`,
`background_gate.go:366`), published both when Orbit sets the mode and when the engine reports one
(`notePermissionMode`, `:373`; `claudeNoteEngineMode`, `:401`); today it holds whichever came last. For the mount it
keeps both, and the gate takes the stricter (design §7.1; §1.2 here): read-write only while both are Accept Edits,
Auto (or unset, the server's floor) or Bypass. Plan, Default, Don't Ask, a mode it does not know, or no mode at all
(the service could not read one) give `EROFS`. The gate is read at each mutating request, so a switch to Plan applies
from the next one, and a switch back restores writes with no remount. Each time the gate's answer changes, the runner
sends MODE (§6.3.8), so that the daemon can refuse an open for writing at the open; the gate does not rely on it.

#### 6.7.5 Bounds, as enforced

§4's numbers, with these mechanics:

- **The floor:** `statfs` (`GetDiskFreeSpaceExW` on Windows) of the worktree's file system at most once a second, and
  before any request that would add over 64 MiB. A growing request that would leave less than the floor is `ENOSPC`.
- **Growth and entries**, counted per mount from what the runner applied: a WRITE past the end adds the difference; a
  size SETATTR adds or frees it; CREATE, MKDIR and SYMLINK add 4 KiB and one entry; UNLINK and RMDIR free what the
  object held (from the `fstatat` before); a RENAME over a file frees that file. Runner-side changes are not the
  mount's and are not counted. A growing request reserves its growth before it is applied (§6.7.2 step 9), so 32
  parallel requests cannot pass a cap together.
- **STATFS** tells the sandbox what it can still add: free blocks are the lesser of the space above the floor and what
  is left of the growth cap; free files, what is left of the entry cap; the name limit, 255.
- **Rates:** token buckets per mount, one for each kind of work (§4): operations (1,000 a second, bursts of 2,000)
  for requests a process waits on; prefetch files (1,000 and 2,000); `fsync` (20 and 40); walks (25,000 entries a
  second, bursts of 100,000) for TREE, LISTDIR, rescans and the sweep; bytes (writes 64 MiB/s, reads 128 MiB/s). And
  per runner process, shared by every session's mounts there: bytes (128 and 256 MiB/s) and walks (50,000 entries a
  second). A BULKREAD takes one operation for the file a process waits on and a prefetch token for each other file;
  with the prefetch bucket empty it returns the first file and leaves the rest out. The change stream's own work is
  bounded by the drains (one per 100 ms) and by the walk budget for the subtrees and rescans it sends.
- **TREE** is served once per mount; **the barrier** is given up after 3 s; **watches** stop at the cap (§4, §6.7.9).
- **Listings:** 100,000 entries (§6.3.5).
- **Across a restart:** the counts do not survive; the floor does (§6.4.5).

#### 6.7.6 Checks at mount

Before it answers `mount`, the runner checks that the worktree is the session's own checkout (the seed's check, design
§7.1) and that the call did not come by the owner's path (S17); that the root's file system is one §5.1 allows (on
Linux, without case folding on the root); the OS version (macOS 11; Linux is asked for `openat2` or statx mount IDs
instead, below); on Windows, once allowed, that the root is not a volume's root. Then it opens the root's handle and
records its device, file id, mount id and final path (§3.1), reads git's
configuration (§6.7.7), probes `openat2` (§6.7.3), and starts the watcher (§6.7.9) before the daemon's TREE is walked.

#### 6.7.7 Watching git's configuration

At mount, the runner runs `git config --list --show-origin -z` in the worktree, with the session's environment (so
`GIT_CONFIG_*` variables apply as they do to the engine's own git), derives the computed denied paths (§3.4), and keeps
the list of files that answered (`.git/config`, `config.worktree`, includes, the global and system files), plus the
repository's `HEAD`, on which an `includeIf "onbranch:…"` depends. Before **every mutating request** it `stat`s those
files, a few system calls; if one changed (file id, size or mtime), it runs the command again before it checks the
request. There is no watcher, no polling between requests, and no window in which a changed configuration has not yet
reached the next write. A file that a new include names joins the list.

#### 6.7.8 Clock skew

At mount, NTP's four timestamps: the runner's t1 in OPEN, the daemon's t2 (receipt) and t3 (sending) in READY, and the
runner's t4 when READY arrives. Offset = ((t2 − t1) + (t3 − t4)) / 2, give or take half the round trip. Over 2 s, the
mount's result and `ctl mount`'s stderr say: "The sandbox's clock is N s ahead of this machine's (or behind it); make
and other tools that compare file times may rebuild or skip files." (§5.3.)

#### 6.7.9 The watcher

- **Linux:** inotify, one watch per directory the mount shows, for creates, deletes, moves, writes, attribute changes
  and closes after writing, with `IN_DONT_FOLLOW`, `IN_ONLYDIR` and `IN_EXCL_UNLINK`. Watches count against the runner
  user's `max_user_watches`, which every session on a Cloud runner and the user's own tools share. So a mount takes
  at most 65,536 and at most a quarter of that limit, read at mount, and a runner's mounts together at most half
  (§4); watches are given breadth-first from the root. A directory past the cap, or one the kernel refuses a watch
  for, is untrusted for the mount's life (§6.3.8), and the mount's result says how many. After `IN_Q_OVERFLOW`
  every watched directory is untrusted until the runner has walked it again.
- **macOS:** no watcher. By the owner's decision, mounts from a Mac are not supported for now.
- **Windows:** `ReadDirectoryChangesW` on the root's handle, with its subtree, into a 64 KiB buffer; an overflow makes
  the whole tree untrusted. (A Windows runner refuses the mount until its release, §6.2.3; its CI proves the watcher
  meanwhile.)
- **Events are hints.** An event only names a path for the runner to read again by its walk (§3.1); a path the walk
  refuses is sent as gone. What the sandbox sees is decided by the walk and §3's rules, never by the event.
- **Started before each walk**, at mount and before each rescan, so no change falls between the walk and the stream;
  events that arrive during a walk are applied after it. A burst of nested creates (`mkdir -p a/b/c && touch
  a/b/c/f`) is the classic race: the event for `a` arrives after `a/b` exists. The runner adds the watch on a new
  directory first and lists it second, and does the same for each directory it finds inside, so whatever was made
  before the watch is found by the listing and whatever comes after raises an event (review finding 22).
- **A drain** takes what was queued when it began (§6.3.8), and there is at most one per 100 ms per mount (§4).

#### 6.7.10 Orbit's own commit after a read-write mount

Review finding 12, confirmed by the owner (ruling `358rpNTTgA9GOMle4u9f6`; §1.2). The turn-end auto-commit
(`commitForFinalize`, `worktree.go:1033-1058`) runs `git commit --no-verify`, which still runs `prepare-commit-msg`
and `post-commit`. When a read-write mount of the worktree was attached during the turn, it runs
`git -c core.hooksPath=/dev/null commit --no-verify …` instead: git then finds no hook to run.

- **How the runner knows.** The mount client already records each mount beside the session's jobs (§6.4.5). It also
  sets a mark on the worktree's record when a read-write mount attaches, and that mark outlives the mount, a runner
  restart and the daemon's death, since what the sandbox wrote is still in the worktree. The turn-end commit reads
  the mark, passes the flag when it is set, and clears it only after a commit that began with no read-write mount
  attached. A read-only mount never sets it.
- **The same for a released session.** `saveReleasedWork` (`worktree.go:1076-1100`) is that automatic commit made
  when a session is released, so it follows the same rule.
- **Not changed:** a commit a person or an agent asks Orbit for (`commitWorktree`, `worktree.go:2801`), and any
  `git commit` an agent runs itself. The ruling names the automatic commit; there the hook managers' denied names
  (§1.2) are the protection, as they are for the user's own commits.
- **Spec** (RUN): with a `post-commit` hook installed and the mark set, the turn-end commit and the released-session
  save run no hook; with no mount in the turn the hook runs as it does today; a read-only mount does not set the
  mark; the mark survives a runner restart.

### 6.8 Round trips, figures, write-behind and `mmap`

§6.8.1–§6.8.3 are B1c's design-time measurements, kept as the record of the decision they led to. What the mount does
now, and the figures the tool descriptions and the guide quote, are §6.8.4's adopted write-behind and §6.8.6.

#### 6.8.1 What B1b changed

B1b's prototype sent every request across the link, and gVisor makes each wait for the one before: about 2,800
requests for `grep -r` over one package, 9–10 per file created, one per 128 KiB written (B1b.11). gVisor also rules
out a cache in its own kernel: no invalidation notices (B1b.3), no page cache for a FUSE file's data, no writeback
cache (B1b.6). So the cache is the daemon's (§6.3.7), and what still crosses the link is what F6 requires (each
mutation), what the daemon has not cached (contents on first read), and prefetch, which runs beside the processes
rather than in front of them.

#### 6.8.2 Round trips per operation, before and after

Counted by B1c's prototype (B1c §6); every row held as designed except the created file, where gVisor sends one
request more than this plan first counted.

| Request (as gVisor sends it) | B1b's prototype | This design, under F6 | Note |
| --- | --- | --- | --- |
| LOOKUP, GETATTR, ACCESS, READLINK, OPENDIR, READDIR, RELEASEDIR, STATFS | 1 each | 0 | From the tree. A directory not loaded yet costs one LISTDIR, once; under an untrusted subtree, 1 each |
| OPEN (without `O_TRUNC`), FLUSH, RELEASE | 1 each | 0 | |
| READ | 1 per `read(2)` | 0 when cached | A miss costs about one round trip per directory (BULKREAD) or per 8 MiB of a large file, plus the bytes at B1a.3's rate |
| CREATE, MKDIR, SYMLINK, UNLINK, RMDIR, RENAME, SETATTR, OPEN with `O_TRUNC` | 1 each | 1 each | F6. The SETATTR that repeats a CREATE's truncate: 0 (§6.3.6) |
| WRITE | 1 per 128 KiB | 1 per MiB | F6; max_write 1 MiB |
| FSYNC, FSYNCDIR | 1 | 1 | |

| Workload | B1b's prototype | This design, under F6, as B1c counted it |
| --- | --- | --- |
| `grep -r` over one package (322 files, 6.8 MB) | about 2,800 | cold: 3 (2 BULKREAD, 1 READ) for 2,949 FUSE requests; warm: 0 |
| `go build`, caches and binary on the volume (§6.8.5) | failed; thousands with the module index off | cold: 5 (4 BULKREAD, 1 READ) for 11,807 FUSE requests; warm: 0 |
| 5,000 small files | 9–10 per file: about 47,500 | **3 per file as gVisor sends it** (CREATE, SETATTR, WRITE: 15,000); **2 per file** with §6.3.6's rule (10,000) |
| One 500 MB sequential write with `conv=fsync` | 4,000 WRITEs and an FSYNC | 500 WRITEs, a CREATE, a SETATTR and an FSYNC |

**The local cost.** A request the daemon answers still passes through gVisor and the daemon (gVisor caches neither
data nor negative entries). B1c measured it: about **30 µs** a request, nearly all of it gVisor carrying the request
to another process and back; the daemon's own handler takes under a microsecond (B1c §9.1). A warm `grep -r`, which
is nothing else, takes 0.08 to 0.12 s for about 3,000 requests.

#### 6.8.3 Measured figures, Cloud and Mac separately

B1c's measurements (report `358rDbonSeJ4PC3yIAwot`, §3 and §4), variant D: the design, F6 as written, **without**
§6.3.6's local SETATTR, which B1c measured apart. The thresholds are the project's, fixed before the spikes ran:
within 5× the time on the sandbox's volume from a Cloud session, within 20× from the Mac. Each row is three fresh
mounts; the volume's time is the median of the runs made beside them.

**From a Cloud session:** round trip 22.08 ms (B1a.1's p95); 33.8 MB/s to the sandbox and 47.7 MB/s to the runner;
bar 5×.

| Workload | On the volume | Through the mount | Ratio | Bar | Result |
| --- | --- | --- | --- | --- | --- |
| `grep -r` over one package, cold | 0.03 s | 0.41 s (0.41–0.44) | 13.3× | 0.15 s | **Missed; accepted by the owner as a stated limit** (ruling `358rUFQDvUtO6xHSnM8Zt`) |
| `go build`, cache and binary on the volume, cold | 8.71 s | 11.51 s (9.49–15.55) | 1.3× | 43.55 s | **Met** |
| 5,000 small files | 0.26 s | 364 s (over 60 s in each of three capped runs) | about 1,400× | 1.31 s | **Missed; accepted by the owner as a stated limit** (same ruling) |
| 500 MB sequential write | 3.24 s | 25.30 s (25.13–25.53) | 7.8× | 16.21 s | **Missed; accepted by the owner as a stated limit** (same ruling) |

**From the registered Mac:** round trip 36.06 ms; 46.9 MB/s to the sandbox and 28.9 MB/s to the runner; bar 20×.

| Workload | On the volume | Through the mount | Ratio | Bar | Result |
| --- | --- | --- | --- | --- | --- |
| `grep -r` over one package, cold | 0.03 s | 0.38 s (0.36–0.38) | 12.2× | 0.62 s | **Met** |
| `go build`, cache and binary on the volume, cold | 8.71 s | 8.44 s (7.62–8.71) | 1.0× | 174 s | **Met** |
| 5,000 small files | 0.26 s | 570 s (over 60 s in each of three capped runs) | about 2,200× | 5.26 s | **Missed; accepted by the owner as a stated limit** (same ruling) |
| 500 MB sequential write | 3.24 s | 38.62 s (38.55–40.40) | 11.9× | 64.84 s | **Met** |

The Cloud thresholds for the cold `grep -r`, the small files and the large write, and the Mac threshold for the small
files, are **recorded as missed and accepted by the owner, not as met**.

**What each miss is made of.**

- **Cold `grep -r`, Cloud.** The package's 6.8 MB at 33.8 MB/s is 0.20 s before any round trip, and about 3,000
  requests at gVisor's 30 µs are another 0.08 s. No daemon can move that floor of about 0.3 s. A second run on the
  same mount makes no round trip and takes 0.12 s (3.8×).
- **5,000 small files.** Three round trips a file as gVisor sends them, at 23 to 24 ms each from a Cloud session
  and 37.6 ms from the Mac, one after another. With the local SETATTR the build has (§6.3.6), two: **238 s** from a
  Cloud session and **383 s** from the Mac (B1c §6), still about 900× and 1,450×.
- **500 MB write.** Each of the 500 WRITEs took 47.5 ms from a Cloud session (the 22 ms round trip and 1 MiB at
  47.7 MB/s) and 75.4 ms from the Mac. gVisor sends the next only after the last is answered.

**What stands behind the figures**, which the reader should weigh (review finding 1):

- **Two baselines for the Cloud `grep -r`.** The same 0.41 s is 13.3× of the 0.03 s the command took on the volume
  in this lab and 5.4× of the 0.076 s it took in B1b's. It misses 5× against either.
- **The write's ratio moves with the baseline**, and the verdicts hold on each. The volume took 1.7 to 9.9 s for
  the same write over its 25 runs. The Cloud's 25.3 s is 7.8× of the median, 5.8× to 6.4× of the volume runs made
  just before, and 10× of B1b's 2.51 s: a miss on each. The Mac's 38.6 s is 11.9×, 4.1× to 9.0× and 15×: met on
  each.
- **`go build` is met only with the cache and the binary off the mount** (§6.8.5). As B1b specified it, with
  `GOCACHE` in the tree, it still fails, since `cmd/go` maps its cache. With only the binary written to the mount
  it took 15.0 s and 15.2 s, 1.6× on both profiles (reported, not judged).
- **The Mac rows are the Mac's link on a Linux stand-in.** The runner's side was a Linux process at the Mac's round
  trip and throughput. FSEvents, APFS and the Mac's disk are in no figure.
- **Three runs each, on a host that was short of memory.** Its OOM killer took the lab VM three times, and the third
  ended the measuring. Each ratio compares runs minutes apart; the absolute times are a busy host's.
- **A fixed delay at B1a's p95.** Every round trip paid the p95, which is worse than a real link, whose median is
  lower (B1a.1: 11.37 and 21.15 ms). The stand-in is not the product's file server.
- **Nothing was measured on .3.** WALK times the same kinds of work there once, from each side (§6.11).

#### 6.8.4 Write-behind: declined on 2026-12-04, adopted on 2026-12-09

Under F6 the kernel's reply follows the runner's acknowledgement. This plan put two relaxations to the owner, each
keeping "at most once" (the id table is unchanged) and every check on the runner, and B1c measured both (B1c §8):

- **W1, writes behind within an open file.** A WRITE is answered once the daemon has queued it, up to 8 MiB ahead;
  `close`, `fsync` and any other request on the same file wait for the runner.
- **W2, everything behind, drained at the end of each command.** Every mutating request is answered once queued.

| | 5,000 small files, Cloud | 5,000 small files, Mac | 500 MB write, Cloud | 500 MB write, Mac |
| --- | --- | --- | --- | --- |
| **F6** (the design) | 364 s | 570 s | 25.1 s, 7.8× | 38.6 s, 11.9× |
| **W1** | 355 s | 571 s | 15.3 s: 4.7× of this lab's baseline, 6.1× of B1b's | 18.3 s, 5.7× |
| **W2** | 13.0 s, held by §4's 1,000 operations a second | 13.1 s | 11.5 s, 3.5× | 19.5 s, 6.0× |
| **W2**, with that bound at 10,000 a second | 2.19 s, 8.3× | 2.11 s, 8.0× | 11.2 s | 22.6 s |
| Told "done" but not on the runner when the link was cut once (W2 with the bound at 10,000) | W1: nothing. W2: 950 changes | W1: nothing. W2: 779 changes | W1 and W2: 7 MiB | W1: 7 MiB. W2: 8 MiB |

No variant brings 5,000 small files within 5× from a Cloud session. Under W1 an error arrives at `close` or
`fsync`, or never for a program that ignores `close`; under W2 a refused create or rename cannot reach the call that
made it. Under F6, at the same cuts, no call had returned success for a change the runner had not applied.

**The owner's decision** (2026-12-04T13:19Z, ruling `358rUFQDvUtO6xHSnM8Zt`, "keep F6; write the misses up as known
limits"): **F6 stays as adopted. W1 and W2 are declined.** Inside F6, the daemon answers the SETATTR that repeats a
CREATE's truncate (§6.3.6). The misses are stated limits (§6.12), in S22's text (§1.1), the tool descriptions and
the agent guide. Nothing in the build queues a change ahead of the runner's reply.

**Reopened and adopted** (2026-12-09, project "Sandbox worktree mount performance"; §7 C11). Production measured what
F6 cost on 2026-12-09 (5,000 small files 697 s against 36 s on the sandbox's disk), and the owner reopened the ruling:
build W2's idea with the guarantees W2 lacked, as the optimization plan's W3 and W4. What W2 left open is closed this
way (§6.4.7):

- "A refused create or rename cannot reach the call that made it": what the daemon can tell from its tree is refused
  at the call; what only the runner can refuse is **named in the command's result**, path and reason.
- "Told done but not on the runner when the link was cut": the command's exit is reported only after a drain, and
  what the drain could not get applied is named as not applied, with exit 255 (or, when the sandbox cannot be reached,
  "some may be missing", exit 255, and a later notice naming them).
- §4's 1,000 operations a second, which held W2 to 13 s, is raised to 10,000 (§7 C13), and W4 folds and batches
  changes so the runner sees one message per directory's run of new files.

The tests that hold it: `TestMountW3LinkCut` (29 cases: the link cut during a 5,000-file create and a 100 MiB write,
standing and per call, transient, daemon gives up, both give up, never back, daemon killed, sandbox back later; every
change the command reported is on the runner or named), `TestMountW3CommandDrainRefusalsAndLoss`,
`TestMountW3UnmountAndTurnEndCommitDrain`, and the daemon's fold, batch and per-entry refusal tests. They run the real
daemon on the host's FUSE with a stand-in relay, not under gVisor. Figures: §6.8.6.

#### 6.8.5 The `mmap` limit and its workaround

- **The limit** (B1b.5). gVisor answers every `mmap` of a FUSE file with `ENOSYS`: shared or private, read-only or
  writable, with or without `direct_io`. No mount option or daemon change alters that; only a change to gVisor could,
  which the project's limits rule out. So, on the mount:
  - a binary or shared library cannot be run or loaded (`execve` fails with "Function not implemented");
  - whatever maps the files it reads fails or must fall back to reads: Go's module index in a build cache (B1b's
    `go build` failed with `GOCACHE` in the tree), native Node addons and tools under `node_modules` (`esbuild`,
    `swc`), Python extension modules in a virtualenv, sqlite in WAL mode (its `-shm` file);
  - what only reads and writes works: sources, scripts (the kernel reads a script and runs its interpreter from the
    sandbox's root; B1c §9.6: a `#!/bin/sh` script on the mount ran) and outputs written with `write(2)`. A binary
    built into the mount is written, since Go's linker falls back when it cannot map it, but cannot then run from
    there.
- **The workaround: binaries, module and build caches, and outputs stay on the sandbox's volume.** Two ways:
  - **Where tools already put them.** `GOCACHE` and `GOMODCACHE` default under `$HOME` (`/root`, on the volume), and
    `go test` builds and runs its test binaries under `$TMPDIR`, so `go test ./...` in `/mnt/worktree` needs nothing
    set; `go build -o /work/bin/…`; `CARGO_TARGET_DIR=/work/target`; `python -m venv /work/venv`. The exclude list
    hides the runner's own copies (`node_modules/`, `.venv/`, `target/`).
  - **Local directories, in place.** A mount may name up to 16 directories of the worktree (`mountLocal`, `local`,
    `--local`; §6.2.3) that the sandbox keeps on its own volume. The runner treats each like an excluded path, the
    daemon shows an empty directory there, and `ctl mount` binds a directory of the sandbox's root
    (`/var/lib/orbit-mount/local/<key>/<path>`) onto it (§6.2.2 step 9). Inside, it is the volume: binaries run,
    files map, and many small files cost what they cost on the volume, with nothing sent to the runner. A local
    directory starts empty and stays on the sandbox's volume across mounts, stops and wakes, under its worktree's
    key (§6.2.3), so with `node_modules/` local, `npm ci` in `/mnt/worktree` installs Linux packages once, beside
    the runner's sources, without touching the runner's own `node_modules` (answer f). Unmounting detaches them
    first. If the daemon has died and a bind cannot be reached through FUSE (`ENOTCONN`), lazy detach of the
    FUSE parent takes that bind with it. Directories kept for a worktree that is no longer mounted stay on the
    volume until someone removes `/var/lib/orbit-mount/local/<key>` or the sandbox is deleted; the guide says so.

  **Settled: local directories are offered** (B1c §9.6): under gVisor, a bind mount over a directory inside the FUSE
  mount was made from `pods/exec`, a binary ran and a file mapped inside it, what was written there stayed on the
  sandbox's volume, and a lazy unmount of the FUSE mount with the bind still attached left nothing mounted. B1c
  probed the bind mount; the feature itself (the lists, the key, the daemon's empty directory) is SUP's to build.
- **What a directory off the mount costs** (review finding 1). The owner's ruling sends bulk file generation and
  large writes to "the sandbox's local directories": that is any directory on the sandbox's own volume, the mount's
  local directories and `/work`, `$HOME` and `$TMPDIR` alike. **What is written there is not in the worktree and
  never reaches the runner.** The session's engine does not see it, the turn-end commit does not include it, and it
  goes when the sandbox is deleted. A result the session needs has to be copied out: through the mount, at the
  mount's price per file and per MiB, or with `orbit sandbox cp`. The guide says this beside the advice.
- **The owner's word on this** (§7, C7): the ruling after B1c names the sandbox's local directories as where bulk
  writes go, so a local directory at a worktree path is within S22 as confirmed.
- **The guide says**, beside answer f's advice: run nothing built into the mount; keep caches and build outputs on the
  volume or in a local directory. Make `node_modules/`, `.venv/` and `target/` local.
  §6.12 holds the text.

#### 6.8.6 Figures as built

S22’s sentence (§1.1), the tool descriptions and the guide (§6.12) quote the 2026-12-10 measurements. They are the
lab's, except the two rows marked **production**: the project's idle benchmark (task `35BjmM5dmU1i125YQMsn6`,
2026-12-10) differed from the lab there by more than half, so they carry its figures. It measured only the large writes
and the re-read under idle conditions.

**Through the relay, with write-behind (W4).** Phase 0's kit (`scripts/mount-bench/bench.py`) in the gVisor lab
(`scripts/mount-bench/lab`: runsc, a 1-CPU sandbox, the real daemon and file server, the relay modelled at 30 MB/s and
6 ms each way), idle host, 2026-12-10, W4 at `4624d2e145`, 3 repeats, median. A mount row ends when the daemon's
journal is empty, that is, when the runner has every change, as a command's exit does.

| Row | Mount | Sandbox's disk | Ratio | W3 alone (`fd16fd7acc`) |
| --- | ---: | ---: | ---: | ---: |
| Create 5,000 x 4 KiB, a process per file | 24.66 s | 21.48 s | 1.1× | |
| Create 5,000 x 4 KiB, one process | 2.29 s | 0.41 s | 5.5× | 8.03 s |
| `rm -r` 5,000 files | 0.72 s | 0.11 s | 6.3× | 3.04 s |
| `ls -l` 5,000 files | 1.01 s | 0.18 s | 5.5× | |
| Read 5,000 files just created | 2.91 s | 0.67 s | 4.4× | |
| Write 100 MiB random, `dd bs=1M`, `fsync` (**production**) | 16.21 s | 2.38 s | 6.8× | 4.0 s (lab) |
| Write 500 MiB random, `dd bs=1M`, `fsync` | 17.90 s | 12.73 s | 1.4× | |
| Re-read 100 MiB just written, `dd bs=1M` (**production**) | 0.12 s (890 MB/s) | 0.02 s | | |

**The production rows** are from a 1-core Orbit Cloud sandbox whose mount was served through the relay by a
self-hosted runner (24 cores, load 11–12), 3 repeats, median; the write took 4.7 to 17.3 s on the mount and 1.7 to
4.4 s on the sandbox's disk, most of the median sample waiting for room in the write-behind journal (12.0 s). The lab
had 3.79 s against 1.89 s (2.0×) and 2.54 s (41 MB/s). The same report's run on an Orbit Cloud runner took 323.5 s
against 1.76 s for the write and is not quoted: task `35CJrLKtALjXqVbwV5PHb` found that its mount had lost its first
relay before it was mounted and so ran without write-behind, and fixed that. Its re-read, served from the sandbox's
cache, took 0.22 s (470 MB/s).

Before the project, under F6 on production (2026-12-09), 5,000 small files took 697 s against 36 s on the sandbox's
disk, and re-reading a just-written 100 MiB file took 261 s.

The runner received 27–34 BULKWRITE messages for 5,000 files instead of 10,000 requests. What is left in the one-process
rows is the sandbox's own FUSE requests, about 60 µs each inside gVisor and six per file created, none of which waits
for the runner; only a daemon outside gVisor (plan N1, not chosen) moves it. On those figures the owner changed the
project's criterion for one-process create and `rm -r` to 8× and 3 s (2026-12-10, §7 C16).

**Direct (T1).** §6.13.10's lab, before write-behind: a request 0.12–0.43 ms instead of about 13 ms on the relay;
500 files created by one process in 0.31 s instead of 13.90 s; 100 MiB written with `fsync` in 0.58 s instead of
6.67 s; 100 MiB re-read in 0.38 s instead of 5.97 s. The two have not been measured together.

**Freshness during a 100 MiB random write under disk load (2026-12-17 UTC).** The Linux FUSE rig
built both the runner and daemon from each commit. Each fresh mount served the same ext4 tree on a
4-vCPU Debian ARM64 VM, with a 12 MB/s relay and 12 ms RTT. Only the runner ran in the throttled
cgroup. On the loop device and backing disk, cgroup v2 `io.max` limited reads and writes to 3 MiB/s
and 24 IOPS each. Both runs used the same 100 MiB input and produced an identical file on the runner.

| Build | Row 5 duration | Daemon PONGs | Daemon p95 bucket (ms) | PONGs ≥750 ms | Host I/O PSI some / full | Runner cgroup I/O PSI some / full |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline `0e75f5aff0` | 53.60 s | 85 | [4194.304, 8388.608) | 58 | 67.08% / 66.13% | 66.11% / 66.07% |
| Changed `11c27bab69` | 43.78 s | 175 | [262.144, 524.288) | 0 | 62.28% / 61.50% | 66.24% / 66.10% |

The histogram is the difference between daemon stats snapshots taken immediately before and after
`bench.py` row 5 (`dd bs=1M count=100 conv=fsync`, including the daemon’s FSYNC reply and journal
drain). PSI percentages use cumulative stall-time differences over the same interval. Across the
mount lifetime, the runner’s longest PING-to-PONG queueing delay fell from 7723.2 ms to 74.6 ms.
On the changed runner, the p95 upper bucket edge was 0.512 ms for 167 refresh passes and 0.002 ms
for 153 exclusive view-lock waits. No walk step ran during that mount.

**The link rate by the runner's send clock, on a runner slow on its disk (2026-12-18 UTC, task
35GNk8AHJ4LkDh8OqjuUD; §6.3.7).** The Linux FUSE rig (`scripts/mount-bench/rig.sh`), on a shared x86 workstation
under other jobs (load 30–58, swap mostly in use): the sandbox side on one CPU, the runner on four, a 12 MB/s relay
with a 12 ms round trip, and only the runner in a cgroup v2 whose `io.max` held its loop device to 3 MiB/s and 24 IOPS
each way. bench.py rows 7 and 13, two runs of each build, the builds alternated: before, the base `4e8a005ef7`;
after, `3fc054c593`. The rig's trace (`ORBIT_MOUNT_RIG_TRACE`) records when the relay took and delivered each
message toward the daemon, its send clock, and the daemon's estimate every 100 ms. The relay's real rate is its own,
from those times alone: its busy periods of at least 128 KiB (each message taken before the one before it was
delivered), bytes over the time from taking the first to delivering the last less the one-way delay, the median by
bytes over the row. Pressure is over each row, from totals sampled each second. Each cell is run 1 / run 2;
"lost" is a run that lost its stream before the row.

| Row | Build | Time s | Estimate median (min–max) MB/s | Relay busy goodput median MB/s | PONG p95 ms (send clock: up+runner, down) | PREFETCH BULKREADs | Host I/O PSI some/full % | Runner cgroup I/O PSI some/full % |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 7, tar (cold) | before `4e8a005ef7` | 109.7 / 79.6 | 0.08 (0.00–16.00) / 0.13 (0.00–16.00) | 11.78 / 11.80 | 15 / 14 | 15 / 15 | 32/26 / 49/43 | 98/98 / 97/97 |
| 7, tar (cold) | after `3fc054c593` | 107.6 / 108.5 | 11.80 (11.38–11.86) / 11.81 (11.37–11.85) | 11.82 / 11.84 | 13 (13, 1) / 14 (13, 1) | 17 / 17 | 39/35 / 33/24 | 98/98 / 99/98 |
| 7, grep -r (cold) | before `4e8a005ef7` | 298.9 / 230.7 | 0.05 (0.00–1.71) / 0.17 (0.00–2.26) | 11.19 / 11.74 | 69 / 15 | 58 / 59 | 41/31 / 32/26 | 96/96 / 97/97 |
| 7, grep -r (cold) | after `3fc054c593` | 304.3 / 293.9 | 11.27 (1.68–11.86) / 10.15 (0.78–11.88) | 10.70 / 11.12 | 16 (14, 2) / 94 (28, 52) | 76 / 71 | 38/31 / 51/40 | 96/96 / 97/97 |
| 7, cp -a (cold) | before `4e8a005ef7` | 219.4 / 146.8 | 0.23 (0.00–1.71) / 0.06 (0.00–1.54) | 4.84 / 11.71 | 102 / 15 | 119 / 116 | 46/37 / 36/30 | 96/96 / 98/98 |
| 7, cp -a (cold) | after `3fc054c593` | 139.9 / 150.5 | 11.77 (6.48–11.88) / 11.76 (9.72–11.85) | 11.78 / 11.25 | 26 (14, 4) / 27 (14, 10) | 118 / 119 | 37/32 / 43/30 | 98/98 / 98/97 |
| 13, grep beside a 500 MiB write | before `4e8a005ef7` | 177.0 / 169.6 | 0.08 (0.00–0.81) / 0.07 (0.00–1.59) | 5.45 / 11.44 | 7353 / 496 | 0 / 132 | 48/42 / 31/25 | 51/51 / 83/83 |
| 13, grep beside a 500 MiB write | after `3fc054c593` | 206.3 / 167.7 | 10.37 (6.48–11.29) / 11.22 (9.05–11.58) | 10.50 / 10.81 | 3977 (3976, 13) / 1900 (1900, 2) | 132 / 132 | 33/29 / 36/29 | 92/91 / 91/90 |
| 13, tar beside a touch loop | before `4e8a005ef7` | lost / 133.0 | lost / 0.06 (0.00–3.45) | lost / 10.03 | lost / 2439 | lost / 25 | lost / 47/39 | lost / 85/85 |
| 13, tar beside a touch loop | after `3fc054c593` | 113.1 / 75.7 | 9.50 (7.49–9.84) / 10.20 (2.06–11.25) | 10.12 / 10.62 | 2028 (2026, 19) / 130 (110, 50) | 28 / 32 | 31/26 / 31/22 | 97/96 / 93/92 |

- **The rate.** Before, a runner busy on its disk counted as a slow link: the estimate's median was 0.05–0.23 MB/s,
  at most 0.05 of what the relay delivered (its 16 MB/s maximum is the prior, before the first measure). After,
  every row's median was 0.91–1.05 of the relay's busy goodput, and the estimate never passed the relay's fastest busy
  period (0.84–1.00 of it; 11.88 MB/s at most) nor its median by more than 11%. A first build that averaged the
  stretches over link time (`e473e0e0ea`) put the medians at 1.1–8.4 MB/s against 9.9–11.7 MB/s of relay goodput:
  in that run the daemon stalled for up to 4 s at a time (its 100 ms sampler paused 11 times in the cold tar row),
  and the few stretches those stalls slowed carried most of the link time. The median replaced it.
- **Prefetch** asked a little more where the budget had starved it: 76 / 71 PREFETCH BULKREADs in the cold grep
  against 58 / 59, 17 against 15 in the cold tar, 28 / 32 against 25 in row 13's tar; the cold cp and row 13's grep
  asked as many either way.
- **The times are the runner's disk's.** Every cold row ran at 46–56 s per 1,000 reads of the throttled loop device
  (18–22 a second under its 24 IOPS) in both builds, but for the row 13 grep of the run that lost its stream, and in
  row 7 the cgroup's I/O pressure was 96–99% (some), so a budget that no longer collapses does not shorten them on this
  rig. Runs of one build differ by how many reads missed the host's page cache: the cold grep took 298.9 s before with
  6,011 reads and 230.7 s with 4,789. Row 7's warm rows took 0.9–2.8 s in all per run and
  overlapped between the builds; the link carried only PONGs and, in the cp, 43–47 PREFETCH BULKREADs whose replies
  were 111 bytes each.
- **Pings.** In row 7 the PONG p95 was 12–94 ms after and 13–102 ms before. In row 13 it was over 750 ms in 3 of 4
  runs after and in 2 of 3 before (one run before lost its stream during the 500 MiB write). By the send clock the
  PONG's way down took 2–50 ms at p95; the rest was before the runner sent it. The runner's own longest wait from a
  PING to its PONG was 4.7–11.4 s after and 8.7–11.3 s before, with 19–34 walk steps over 4.2 s per mount: the
  change loop answers an owed PING once the keys of its drain are read again, and reads none while a walk step is in
  flight, which on a disk at 24 IOPS lasts seconds while the write or the touch loop keeps keys dirty. Follow-up:
  task 35Ghef1tal8VIWAz4Fq0q.

**PONGs with resumable optional walks and dirty refreshes (2026-12-25 UTC, task
35Ghef1tal8VIWAz4Fq0q; §6.3.8).** The same Linux FUSE rig and loop-device throttle ran final build
`34067a1c5b` twice through row 13, with a 12 MB/s relay, 12 ms RTT and `RIG_STRESS=0`. The original
24-hour k3s soak had reported and no other soak was active. Tree population was throttled too; local
payloads, build products and outputs were on tmpfs. The rig's global `sync` calls were removed for HPC
safety. k3s `/readyz` had no failure or latency over 2 s (2,434 samples, maximum 299 ms). Each cell
is run 1 / run 2 in the following row table. PONG times are nearest-rank percentiles of the trace's
per-message PING-to-delivery RTT; PSI is from the cumulative totals around each row. The send-clock
split uses the smallest small-message arrival-minus-send-clock offset.

| Row | Time s | PONGs | p50 ms | p95 ms | Max ms | PONGs >=750 ms | Send-clock p95: up+runner / down ms | Host I/O PSI some/full % | Runner cgroup I/O PSI some/full % |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 13, cold grep beside a 500 MiB write | 183.0 / 197.5 | 732 / 790 | 12.5 / 12.6 | **481.1 / 478.8** | 561.2 / 537.0 | 0 / 0 | 471.8 / 7.2; 472.0 / 6.6 | 18.8/15.9 / 24.6/22.5 | 85.6/85.2 / 88.6/88.3 |
| 13, cold tar beside a touch loop | 73.7 / 73.7 | 294 / 295 | 64.1 / 64.6 | **109.7 / 109.6** | 128.5 / 156.1 | 0 / 0 | 102.6 / 7.5; 102.7 / 7.4 | 37.4/32.3 / 40.6/36.5 | 98.4/97.9 / 98.1/97.6 |

The daemon's nonzero PONG histogram buckets below are `[lower, upper)` milliseconds, with omitted buckets
at zero; each count is run 1 / run 2. The p95 bucket is `[262.144, 524.288)` for both grep runs and
`[65.536, 131.072)` for both tar runs.

- **Cold grep:** `[8.192, 16.384)`: 553 / 611; `[16.384, 32.768)`: 2 / 2;
  `[32.768, 65.536)`: 0 / 2; `[65.536, 131.072)`: 2 / 0; `[131.072, 262.144)`: 1 / 1;
  `[262.144, 524.288)`: 171 / 170; `[524.288, 1048.576)`: 3 / 4.
- **Cold tar:** `[8.192, 16.384)`: 9 / 8; `[16.384, 32.768)`: 47 / 46;
  `[32.768, 65.536)`: 96 / 96; `[65.536, 131.072)`: 142 / 143; `[131.072, 262.144)`: 0 / 2.

The runner's `pongMaxNs` was **100.8 / 100.4 ms**. Its `walkStepHist` counted 866 / 866 steps, including
requeued interrupted reads; 0 / 3 steps were at least 4.194 s. Its nonzero buckets were:

| Walk-step bucket `[lower, upper)` ms | Run 1 | Run 2 |
| --- | ---: | ---: |
| `[0, 0.002)` | 2 | 1 |
| `[0.004, 0.008)` | 0 | 1 |
| `[0.008, 0.016)` | 4 | 0 |
| `[0.016, 0.032)` | 209 | 147 |
| `[0.032, 0.064)` | 357 | 303 |
| `[0.064, 0.128)` | 189 | 243 |
| `[0.128, 0.256)` | 65 | 102 |
| `[0.256, 0.512)` | 20 | 34 |
| `[0.512, 1.024)` | 11 | 19 |
| `[1.024, 2.048)` | 7 | 8 |
| `[2.048, 4.096)` | 2 | 5 |
| `[4194.304, 8388.608)` | 0 | 3 |

Thus the row-13 p95 stayed below 750 ms in both runs while the drain's dirty paths still preceded every
PONG. The three multi-second run-2 steps did not hold the runner's PONG queueing past 100.4 ms; saved
read positions let those walks progress without restarting under the continuing changes.

### 6.9 Spike B1c: the design in the lab

**B1c has run** (task `358hiRICMe7MLqguVoNw2`, 2026-12-04, 09:40Z to 13:05Z; report `358rDbonSeJ4PC3yIAwot`). What
follows is the specification it followed, kept as written; its results are in §6.8 and §6.10. Where the run departed
from it, or stopped short (B1c §11):

- the Pod had 2 GiB, not 4 GiB, since the lab's node allows no more, so the contents budget was 128 MiB;
- each baseline is the volume run made just before its mount run, not three fixed runs, because the host was busy;
- staleness (B1c.7) was measured at the Cloud and Mac profiles and, for single changes, at 0 ms, and not at 1, 10, 50
  and 150 ms; the compound worst case and any FSEvents figure were never produced (§6.3.8);
- not built, so measured by nothing: the reattach handshake and the resend after it, MODE, CANCEL for mutating
  requests, and local directories as a feature (the bind mount under them was probed);
- the host's OOM killer took the lab VM three times, and the third ended the measuring.

Task `358hiRICMe7MLqguVoNw2` follows this section; where it is silent, the task's own list applies. B1c runs in B1b's
k3s lab only, under gVisor release-20261123.2 with B1b's runsc flags (the defaults, the same as .3's), and changes
nothing on .3 and no runtime setting. Its code is spike code, outside `src/`, beside B1b's kit.

**The prototype.** Only what decides the figures, built on B1b's kit:

- the daemon of §6.3.4–§6.3.8, started from `pods/exec` as B1b's was: the tree and the contents cache with §6.3.7's
  budgets, TREE at mount, BULKREAD and read-ahead, the change-stream client, freshness and the barrier, the local
  answers, and F6's write path with max_write 1 MiB in two fragments;
- a stand-in for the runner, **outside gVisor** on the lab VM, serving a directory there: TREE and the operations of
  §6.3.5, an inotify watcher feeding CHANGE and TRUST and drained before each PONG, and one `openat2` walk per request
  (`RESOLVE_NO_SYMLINKS`, `RESOLVE_BENEATH`, `RESOLVE_NO_XDEV`), so that the runner's own work per request is in the
  times;
- between them, the `pods/exec` stream (`kubectl exec` stdin and stdout; the product's relay ends in `pods/exec` too)
  through a **link model** on the lab VM: one ordered stream each way, a fixed one-way delay of half the profile's
  round trip, and the profile's throughput each way as a token bucket. Unlike B1b's fixed wait per request, this lets
  pipelined requests overlap and makes bulk transfers pay for their bytes.

**Profiles.**

| Profile | Round trip | Runner to sandbox | Sandbox to runner |
| --- | --- | --- | --- |
| 0 | none | unlimited | unlimited |
| 1, 10, 50 and 150 ms (B1b's columns) | as named | unlimited | unlimited |
| **Cloud** | 22.08 ms (B1a.1's p95) | 33.8 MB/s | 47.7 MB/s (B1a.3, 1 MiB frames) |
| **Mac** | 36.06 ms (B1a.1's p95) | 46.9 MB/s | 28.9 MB/s |

**The Pod and the tree.** A run Pod of B1b's shape with v1's default 4 GiB of memory. The runner's directory is a
checkout of this repository at this plan's commit, with B1b's workload inputs inside it (`pkg/`, sandbox-init with x/sys
vendored, as B1b's kit builds it) and one installed `node_modules` tree copied in, so that it holds at least 100,000
entries; the report states the count and the size.

**Workloads.** B1b's scripts (`w/*.sh`), so the results sit beside B1b's:

1. `grep -r` over one package.
2. `go build` writing outputs, with the `mmap` workaround (§6.8.5): `GOCACHE` and `GOMODCACHE` at their defaults on the
   volume and `-o` to the volume. A second row writes `-o` into the mount and is reported, not judged. B1b's build
   with `GOCACHE` in the tree is not run again: B1b.5 answers it.
3. 5,000 small files.
4. One 500 MB sequential write.

`grep -r` and `go build` run cold (the first run after the mount reports ready: the tree in, no contents) and warm
(again on the same mount); the thresholds are judged on the cold runs. Each baseline is the same workload on the
sandbox's own volume in the same Pod, 3 runs, median and range. The caps are B1b's: 25× the baseline, at least 60 s,
at most 900 s.

**Variants.** **D**, the design (F6), at every profile. **W1** and **W2** (§6.8.4) on the small-file and write
workloads, at 1 ms and at the Cloud and Mac profiles, each row labelled "relaxes F6: needs the owner's decision" and
never presented as the design.

| Item | What B1c measures | Settles |
| --- | --- | --- |
| B1c.1 | At profile 0: the time of a request the daemon answers from memory (c), and the requests per opcode in each workload, with t_k at 1 s and at 5 s | t_k; whether c decides `grep -r` (§6.8.3) |
| B1c.2 | D at 1, 10, 50 and 150 ms, beside B1b's table; round trips per operation and per workload, beside B1b's counts and §6.8.2's | The comparison with B1b |
| B1c.3 | D at the Cloud profile: the four workloads against 5×, in a table of their own | The Cloud threshold |
| B1c.4 | D at the Mac profile: the four workloads against 20×, in a table of their own | The Mac threshold |
| B1c.5 | `grep -r` and `go build` cold with BULKREAD and without it, and warm | Directory read-ahead; the background prefetch fallback (§6.3.7) |
| B1c.6 | The 500 MB write at max_write 128 KiB, 512 KiB and 1 MiB, at both profiles | max_write and the fragments (§6.3.6) |
| B1c.7 | Staleness: a writer on the runner's side changes, creates and deletes files, once each and in a burst of 10,000, while a process in the sandbox watches them by `stat`, listing and reading; the time from each change to the sandbox seeing it (p50, p95, maximum) at each profile; the barrier's wait; a forced inotify overflow and its rescan; a link stalled for 5 s with no bytes either way, during which no answer from the cache may be older than the freshness rule allows | The bound (2 s), t_k and the freshness rule (§6.3.8) |
| B1c.8 | The time to load the tree at each profile; the daemon's memory (tree, contents, requests) after each workload; the Pod's peak; the contents' hit rate at the default budgets and at half | The tree's cap and the budgets (§6.3.7) |
| B1c.9 | `grep -r` beside a running 500 MB write, and a loop of `touch` beside a cold `grep -r`, at both profiles, with prefetch's cap at 8 MiB and at 4 MiB: each request's wait behind the other's bytes, and how long freshness held answers (§6.3.8) | One stream or two (§6.3.1); prefetch's cap (§6.3.7) |
| B1c.10 | W1 and W2 on the two workloads, labelled; for each variant, how many requests were answered but not applied when the link is cut once mid-run | The owner's figures (§6.8.4, §7 C6); nothing in the design |
| B1c.11 | What gVisor does that this plan assumes: whether requests from two processes overlap at the daemon; a bind mount over a directory inside the FUSE mount, running a binary and mapping a file there, and detached with the mount; whether a `#!/bin/sh` script on the mount runs; whether `FOPEN_KEEP_CACHE` on OPEN makes gVisor cache data; whether answering ACCESS with `ENOSYS` stops gVisor sending it | Local directories (§6.8.5); the guide; the inputs of §6.8.3 |

**The report**, uploaded and cited as FILE, gives: the lab's runsc flags; the job id of every run; separate Cloud and
Mac tables (B1c.3, B1c.4), each workload beside its baseline and its threshold; the 0–150 ms table beside B1b's; round
trips per operation before and after; the measured staleness bound; the write-behind rows in a table of their own,
labelled; and what F6 still guarantees in each row (D: a reply only after the runner applied; W1 and W2: §6.8.4).

If B1c misses a threshold, the coordinator asks the owner again before build tasks are filed (project instructions).
It did, and the owner answered (ruling `358rUFQDvUtO6xHSnM8Zt`; §6.8.3, §6.8.4).

### 6.10 Forks, each with what settled it

No fork is open. The first table is as B1a and B1b left it; the second holds the forks that were open when the
review began, each now closed by B1c, by B1a part 2 or by the owner (review finding 8). The fallbacks this plan
carried for them are dropped.

Settled by B1a and B1b:

| Fork | Answer | What the plan does |
| --- | --- | --- |
| A FUSE mount from a `pods/exec` process with no runtime change (§6.2.2) | B1b.1: yes | As designed |
| The daemon outlives its `pods/exec` session; a dead mount is detached and replaced (§6.2.2, §6.5) | B1b.8: yes, and yes | As designed |
| The write opcodes (§6.3.4) | B1b.2: yes, except `RENAME_EXCHANGE`, FALLOCATE's other modes and `O_TMPFILE` | Those fail with gVisor's error, named in the guide; `UTIME_NOW`, `RENAME_NOREPLACE` and `O_APPEND` as §6.3.4 and §6.3.5 say |
| Invalidation notices (§6.3.8) | B1b.3: no | The change stream to the daemon, t_k for what gVisor caches, and the bound of §6.3.8 |
| Interrupts (§6.4.4) | B1b.4: yes | The `EINTR` paths; a killed writer is released at once |
| `mmap` (§6.8.5) | B1b.5: `ENOSYS` | A stated limit; caches, binaries and outputs on the volume or in local directories |
| The writeback cache and max_write (§6.3.6) | B1b.6: none; up to 1 MiB honoured | F6's write path; max_write 1 MiB |
| Memory with a stalled backend; the drain at stop (§6.6.5, §6.6.6) | B1b.7: it blocks, not `OOMKilled`; stops took 3.2–4.4 s | No `direct_io` fallback; the 5 s drain stays |
| ptrace of the daemon, its `/proc/<pid>/fd` (§6.5) | B1b.9: no | `PR_SET_DUMPABLE` 0 stays; no rule rests on the daemon anyway |
| A v1 command can `unshare` and mount (§6.2.2) | B1b.10: only the chroot stopped it | The owner's seccomp seal, built by the v1 project and on this line (`seccomp.go`) |
| Every request across the link (§6.8.1) | B1b.11: far over the thresholds | The cache, the change stream and prefetch (§6.3.6–§6.3.8) |

Settled by B1c, B1a part 2 and the owner:

| Fork | Settled value | Source |
| --- | --- | --- |
| The local cost per request, and t_k (§6.3.7) | About 30 µs a request, nearly all gVisor's. **t_k = 1 s**: at 5 s the same requests arrive | B1c §9.1 |
| ACCESS answered `ENOSYS` (§6.3.4) | It stops gVisor sending ACCESS: a quarter of `grep -r`'s requests, two thirds of `go build`'s; no verdict changes. **Adopted only if SUP's lab spec of `access(2)` passes**; otherwise answered from the cached mode. OPEN is never answered `ENOSYS` | B1c §9.6; review finding 8 |
| Directory read-ahead for cold reads (§6.3.7) | **BULKREAD per directory**, at most 1,024 files and 8 MiB a miss. **No background prefetch.** The Cloud cold read that still misses is an accepted limit | B1c §9.2, §7; the owner's ruling `358rUFQ…` |
| The contents budget (§6.3.7) | **The default stands** (1/16 of the Pod, at most 512 MiB); half of it evicted nothing | B1c §9.4 |
| The tree's cap (§6.3.7, §6.6.6) | **Bytes: 1/16 of the Pod, at most 256 MiB, at a target of 512 bytes an entry** that SUP's spec measures. The prototype's 0.5–0.9 KiB an entry would not have fitted | B1c §9.4; review finding 9 |
| max_write (§6.3.6) | **1 MiB, in two fragments** | B1c §9.3 |
| One stream for bulk and small requests (§6.3.1); prefetch's cap (§6.3.7) | **One stream; 8 MiB.** The second attachment is dropped, and with it the two-stream variants of the id table's rules | B1c §9.5 |
| Prefetch's charge on the runner (§4) | **A bucket of its own**; a waited request never waits for it | B1c §7, §10; review finding 7 |
| Local directories (§6.8.5) | **Offered**, kept per worktree | B1c §9.6; review finding 16 |
| A created file (§6.3.6) | 3 round trips as gVisor sends it; **2 with the daemon's answer to the repeated truncate**, for which CREATE carries truncate | B1c §6; the owner's ruling `358rUFQ…`; review finding 6 |
| The staleness bound and the freshness rule (§6.3.8) | **2 s from a Linux runner**, measured to 1,024 ms in the lab; PING every 250 ms, answers from a view at most 750 ms old. Three kinds of change are outside it, and waits are stated apart. Mac measurements are historical only. | B1c §7; review findings 2, 4, 5 |
| The Cloud threshold: 5× at 22.08 ms | `go build` **met**. Cold `grep -r` (13.3×), 5,000 small files (364 s) and the 500 MB write (7.8×) **missed, accepted by the owner as stated limits** | B1c §3; ruling `358rUFQDvUtO6xHSnM8Zt` |
| The Mac threshold: 20× at 36.06 ms | Cold `grep -r`, `go build` and the 500 MB write **met**. 5,000 small files (570 s) **missed, accepted by the owner as a stated limit** | B1c §4; the same ruling |
| Write-behind (§6.8.4) | **Declined.** F6 stays; W1 and W2 are not built | The same ruling |
| The reattach limit L (§6.5) | **60 s** = max(60 s, 4 × 1.05 s) | B1a part 2 (task `358howE6d2O965E0VC2RY`); the same ruling |

### 6.11 Build tasks for criteria 3–5 (task section 7)

The coordinator holds three placeholders: "Build the read-write mount (Cloud and Mac)" (`358aN3ljR9B2Gh76i3Aiz`,
criterion 3), "Windows: escape table in runner-go CI and refusal until release" (`358aN3n66BomLAf2gdxJS`, criterion
4) and "Docs: S22 and the mount as built…" (`358aN3nyPitW66qRrJjOQ`, criterion 5). This split replaces the first with
P, SUP, API, RUN, CI-MAC, RUN-MAC and WALK, and narrows the other two to WIN and DOCS. A spec named here is new
unless it names an existing file; "CI" is the job that already runs that module's tests, unless the task adds one.

**They may be filed from this version.** B1c has reported, the owner has answered its misses (ruling
`358rUFQDvUtO6xHSnM8Zt`), and the review's findings are resolved here (§10). The review added no task and removed
none. It changed what six of them build or test; each task's row below is complete, and the list after the table
says which finding changed which task, for whoever compares with the earlier split.

| Task | Scope | Specs | Criterion | After |
| --- | --- | --- | --- | --- |
| **P. Protocol** | §6.3.1–§6.3.5, §6.3.8's messages and §6.5's handshake as a byte-level contract: fragments; the 40-byte header with its flags (MORE, PREFETCH); every layout: OPEN with the local key, CHANGE with "contents may have changed", TRUST, MODE, BARRIER, TREE, LISTDIR and BULKREAD chunks with BULKREAD's left-out reasons; the two kinds of entry ("served", and "listed, refused" with its errno); a generation with its settled mark; a file id with the birth time; CREATE with exclusive and truncate; the errnos; the MAC inputs; the protocol errors (§6.4.2, §4). Golden vectors in `contracts/sandbox-mount/v1/` | `TestMountProtocolVectors` in `sandbox-init` and in runner-go's `mountfs`: every vector decodes and re-encodes byte for byte; a 1 MiB WRITE as two fragments; a vector for each kind of entry, for a settled and an unsettled generation, for CREATE with truncate and for a BULKREAD with names left out; one vector per protocol error | 3 | — |
| **SUP. Supervisor and base image** (`src/sandbox-init`) | `ctl mount`, `ctl mount-attach`, `ctl unmount` and `__mountd` (§6.2.2, §6.3.4, §6.4.3, §6.4.4, §6.5, §6.6.5); the daemon's cache with its byte budgets and what it may keep (§6.3.7); the daemon's answer to the SETATTR that repeats a CREATE's truncate (§6.3.6); the change-stream client, freshness and the barrier (§6.3.8); BULKREAD and read-ahead with the PREFETCH mark; the retry of a path request after `ESTALE` (§6.3.7); the `ENOSYS` rule and ACCESS (§6.3.4); the rendezvous socket's bounds (§6.5); local directories under the worktree's key (§6.2.2 step 9, §6.8.5); records and `status.mounts` with the daemon's memory (§6.6.2); the detach before `sync`; a new base image, released and admitted through the .3 webhook the normal way (not a webhook exception) | On `go-sandbox-init` (`-race`), the daemon against a fake `/dev/fuse` and a fake runner. **F6:** no kernel reply to a mutation before the runner's REPLY; the repeated truncate answered by the daemon only under §6.3.6's three conditions, and every other SETATTR sent (another size, other fields, a second SETATTR, after another CHANGE, after a CREATE without truncate, on a node that came from a LOOKUP); resend in id order after a reattach; a path request sent once more after `ESTALE` under a new id, a handle request not. **The cache:** the requests §6.3.7 lists answered with no round trip (counted); a CHANGE with a new generation or the mark drops cached contents, and the next read, in an open file too, has the new bytes; no contents kept under an unsettled generation or after the daemon's own WRITE, and kept again after the settled CHANGE; a CHANGE for a file with two links reaches both nodes; a "listed, refused" entry answered with its errno and no request; READDIR at offset 0 lists the directory anew; the tree at most 512 bytes an entry on this repository's tree with `node_modules`; budgets evict the least recently used. **Prefetch:** never more than 16 slots or 8 MiB of replies; one miss asks for at most 1,024 files and 8 MiB; PREFETCH set exactly when no process waits. **The stream:** TRUST off sends requests to the runner until TRUST on; with no PONG for 750 ms, answers from the cache wait, and the next PONG releases them; at most 4 PINGs unanswered, and up to 16 while the runner's messages arrive (no gap of 10 s while a TREE crosses a slow relay); after a reattach, the changes after seq are applied, or the tree is walked again; the barrier waits only for nodes the kernel may still hold, at most t_k; the compound worst case of the bound, against a fake kernel that keeps attributes for t_k, stays within 1.75 s. **`ENOSYS`:** a failure injected into each handler never answers `ENOSYS`; an `ENOSYS` from the runner becomes `EIO`; an OPEN with `O_TRUNC` still arrives after 1,000 opens. **Attach and lifecycle:** the handshake both ways, wrong MACs, a stale epoch; a command dialling the rendezvous without K cannot attach; a fifth unproven connection is refused and a silent one closed after 5 s; the SIGTERM drain; `EIO` and exit at L (60 s); `ctl` re-frames and passes no other kind; the target checks (symlink, file, non-empty, swapped); the `/dev/fuse` device check; the daemon cannot call `mount(2)`; local directories bound under their key, never sent to the runner, not seen under another key, detached before the FUSE mount; the control socket refuses `mount`, `mount-attach` and `unmount`; a live mount leaves `commandsRunning` at 0; `live`, `dead` and `memory` in `status`. **In the k3s lab** (gVisor release-20261123.2): a mount; `TestMountStalenessBound` (staleness at most 2 s by `stat`, listing, read and open, for single changes and a burst of 10,000; no stale answer across a stalled link; an answer waits at most 2 s under the burst; the compound worst case); `TestMountAccessWithoutDaemon` (§6.3.4), whose result decides ACCESS; a binary run from a local directory; a reattach after the exec stream ends; a stop with a stalled backend within stopGrace | 3 | P |
| **API. Apiserver** | The three ops and their checks (§6.2.3, §6.6.3); kind 4 relayed and counted; `mount_mode` and the partial unique index (one migration); settle and idle; the sweep's unmount for ended sessions; the older image's refusal; the 1000, 1011 and 1012 closes; a `mount-attach` taking the mount's own attachment over (§6.5); the mount's fields in `sandbox_list` (§6.2.3) | pg specs: one live mount per sandbox (another session's → 409 naming it; the same session's in the other mode → 409); attach only by the mounting session, refused to another session and to the owner's path; unmount by another session and by the owner; the owner's path cannot mount; a mount counts toward the 8, once; **a reattach succeeds with the 8 full when one of them is this mount's own stale attachment, and gets 429 when all 8 are other clients**; settle keeps a `live` mount across a simulated deploy, and ends `dead` (with `ctl unmount`) and absent ones `LOST`; idle ignores a live mount; the sweep unmounts an ended session's mount; a stop ends the mount's row with the stop's state; exit 2 gives the refusal's words. Unit: kind 4 passes both ways byte for byte; a message over `MAX_FRAME + 1` is refused | 3 | P |
| **RUN. Runner-go: the file server on Linux, the mount client, the tools** | §6.7 on Linux, the inotify watcher with its cap (§6.7.9); TREE (once), LISTDIR, BULKREAD checked name by name, entries of both kinds, the change log, settling (§6.3.3), rescans, the sweep, TRUST, MODE, the drains behind PONG and the barrier with its 3 s limit (§6.3.8); every bucket of §4; §6.4 (the table of mutating requests) and §6.5 on the runner's side (retries, 429, 408 and 5xx included); the mode gate; the rule for making a standing mount again (§6.4.5); clock skew; §6.2.3's inputs and tools (`sandbox_create`, `sandbox_wake`, `sandbox_mount`, `sandbox_unmount`, `sandbox_list`, `bg_run {mount}`, `orbit sandbox mount`, `unmount` and `exec --mount`, with excludes and local directories and their key), the new tools in the operation catalog; the Windows refusal; the hook managers' five names in the denied list (§1.1); Orbit's own commit after a read-write mount (§6.7.10, in `worktree.go`); each description carrying S22's "What this exposes" paragraph word for word (§1.1) and §6.12's text for descriptions | On `go-runner` (Linux). **The table:** `TestMountEscapeTable`, every row, and every row about what the sandbox sees through TREE, LISTDIR, LOOKUP, GETATTR, READ, BULKREAD, a CHANGE, a rescan and the sweep (§6.7.3); BULKREAD's hostile cases; a directory that becomes a repository after the mount is sent as gone, and comes back when it stops being one; the five hook-manager names refused under E31. **At most once:** `TestMountAtMostOnce` (§6.4.6), CREATE with truncate and the floor's case included. **The stream:** `TestMountChangeStream`: each kind of change arrives with its entry and its mark; hidden, excluded and local paths never; a burst coalesced; a burst of nested creates (`mkdir -p a/b/c && touch a/b/c/f`) arrives whole; `IN_Q_OVERFLOW` sends TRUST off, then the differences and TRUST on; a directory past the watch cap stays untrusted and is counted in the mount's result; a generation inside W is sent unsettled and again, settled, after W; two same-size writes within one tick never leave the daemon's fake holding the first; a write through a second link outside the mount, and a store through a shared mapping that moves the file's times, arrive by the sweep within its period; the log resent after a reattach, and past the log a walk. **The bound:** against a fake daemon and an injected link delay: staleness within 2 s; PONG sent after a drain that takes only what was queued when it began, so a writer that never stops cannot hold it; a request waited on answered within 2 s during a burst of 10,000 changes. **Bounds:** `ENOSPC` at the floor, `EDQUOT` at each cap, rates that delay and never refuse, 32 parallel requests that cannot pass a cap; walks charged per entry (repeated LISTDIRs held to the budget); a second TREE ends the mount; drains at most one per 100 ms and 17 PINGs waiting end the mount; prefetch files charged to their own bucket, and with it empty the waited file still comes at once; `fsync` held to its bucket; the watch cap at a quarter of the limit; the barrier given up after 3 s with its note, against a daemon that never answers. **Attach:** the handshake (K never sent after OPEN, a bad MAC refused, the epoch moving only on a proof, 3 bad proofs ending the mount); retries (the first at once, the 1 s cap, stopping at L = 60 s and on 404, 409 and 403, going on through 429, 408 and 503); a restart (records without K, unmount); a standing mount made again after a restart, after L and after a dead daemon, at most 3 times in 10 minutes, and a per-call mount never. **The rest:** the mode gate (each mode, both sources, the stricter winning, an unknown mode `EROFS`, a switch applying at the next request, MODE sent on each change); git's configuration (an include or `core.hooksPath` changed between two writes governs the second); excludes and local directories (hidden, uncreatable, canonical form, `!` refused, one key per worktree); §6.7.10's commit spec; the tools' inputs, and the descriptions pinned to §1.1's paragraph and §6.12's text; the existing catalog specs (`agent_primer_test.go`, `agent_guide_test.go`) with the new tools | 3 | P |
| **CI-MAC. runner-go on macOS** (F11) | The `go-runner-macos` job runs the package protocol specs and the mount refusal specs by name | The refusal reaches the tool caller before a mount is started | 3 | RUN |
| **RUN-MAC. Runner-go on macOS (historical)** | Built the former APFS walk and watcher and measured delivery delay | Historic results in §6.3.8. The owner subsequently deferred Mac mounts. The watcher and the APFS walk and specs that depended on it were removed | 3 | RUN, CI-MAC |
| **WIN. Runner-go on Windows** (narrows `358aN3n66BomLAf2gdxJS`) | `walk_windows.go` and the `ReadDirectoryChangesW` watcher; the Windows column; settling by `ChangeTime`; the refusal until the release; a walk task filed for after it | On `go-runner-windows` (`ci.yml:339`): `TestMountEscapeTable` (every row, through every path), `TestMountAtMostOnce`, `TestMountChangeStream` (an overflow sends TRUST off for the tree), the §5.2 and §5.5 specs (modes and the exec bit, a sharing violation `EBUSY` after 3 tries, POSIX delete and rename, `RENAME_EXCHANGE` `EINVAL`); §6.7.10's commit spec with git for Windows (`core.hooksPath=/dev/null` runs no hook there); a spec that a Windows runner refuses with the stated reason; the filed walk task's link | 4 | RUN |
| **DOCS** (narrows `358aN3nyPitW66qRrJjOQ`) | S22 in `docs/sandbox-design.md` under **the next free number when DOCS lands (S36)**, with §1.1's text as confirmed, and the mount as built; the runbook (records, `status.mounts`, unmounting by hand, a dead mount, what ends a mount, the unwatched count and `fs.inotify.max_user_watches`); the agent guide and the tool descriptions with **§6.12's text**: what the mount is for, its limits with their figures, local directories and what they cost, the `mmap` limit, the staleness bound with its exceptions and the barrier, answer f; all in English | Review against the built code; the catalog and description specs of RUN stay green | 5 | SUP, API, RUN |
| **WALK. The .3 walk** | After the build lands, from a Cloud session: read and write through an opt-in mount; files created, changed, renamed and deleted both ways, with checksums; a change on the runner seen in the sandbox within the bound, measured by `stat`, listing and read; a writer appending numbered lines across a scheduled deploy (or one the owner OKs), then counting them; a binary on the mount failing with `ENOSYS` and one in a local directory running; **the stated limits timed once from each side** (500 small files, a 100 MB write, a cold `grep -r` of one package), reported beside §6.12's lab figures and not judged against a threshold; hostile probes from inside the sandbox (§3.5's rows by hand, the control socket, killing the daemon, taking its name, a forged HELLO, filling the rendezvous); a Plan-mode session's mount answering `EROFS`; a `post-commit` hook that does not run at the turn-end commit after a read-write mount; a stop with the mount attached within 20 s; idle with a mount | An uploaded report cited as FILE, each step with its job id | 3 | SUP, API, RUN |

Order: P first, since every other task reads its vectors; then SUP, API and RUN side by side; CI-MAC with RUN; RUN-MAC
and WIN after RUN; DOCS and WALK last. No task changes .3's runtime, its webhook, the NetworkPolicy or a Pod's
capabilities: the base image goes through the webhook as any release does, and the bind mounts of local directories
are made inside the sandbox by `ctl`, which already holds `CAP_SYS_ADMIN` from `pods/exec`.

**What the review changed in the split** (§10 has each finding):

| Task | Changed by | What |
| --- | --- | --- |
| P | 2, 3, 6, 7, 10, 16, 17, 18 | The settled mark; the contents mark on CHANGE; TREE once; PING's limits; CREATE's truncate; PREFETCH and BULKREAD's left-out reasons; the "listed, refused" entry; the local key; the table of mutating requests only; the birth time in a file id |
| SUP | 2, 4, 5, 6, 7, 8, 9, 16, 19, 22 | What the cache may keep; the waits and the compound worst case in the lab spec; the daemon's SETATTR; the miss's cap and the PREFETCH mark; the `ENOSYS` rule and the ACCESS spec; the tree's bytes and its measured entry size; the key; the retry after `ESTALE`; the rendezvous bounds and READDIR at offset 0 |
| API | 9, 11, 21 | `sandbox_list`'s memory, unwatched count and end reason; the reattach at the attach cap |
| RUN | 2, 3, 4, 6, 7, 10, 11, 12, 17, 20, 21, 22 | Settling and the sweep; every new bucket and limit of §4; the drain; CREATE's truncate on the runner; the escape table through every path; retries; the five names and the commit; the standing-mount rule; the nested-create burst |
| RUN-MAC | 2, 5, 10 | D and the Mac's bound, as a gate; the sweep's cost; the dataless file through BULKREAD |
| WIN | 2, 12 | Settling by `ChangeTime`; the commit spec |
| DOCS | 1, 13, 16, 21 | §6.12's text; the decision's number; what a local directory costs and where it stays; what ends a mount |
| WALK | 1, 5, 12, 22 | The limits timed on .3; the hook at the turn-end commit; the rendezvous probe |

### 6.12 Known limits, and the text for the tool descriptions and the agent guide

The owner's decision after B1c (ruling `358rUFQDvUtO6xHSnM8Zt`) was that what F6 costs is stated, not hidden. The
decisions of 2026-12-09 (§7 C11–C14) replaced F6 for changes with write-behind, relaxed §4 and added the direct path
and read-only git; the rule that every limit is stated stands. **The mount is for reading code, editing a modest
number of files, and building with caches and outputs on the sandbox's volume. Bulk file generation and large writes
go to the sandbox's local directories, whose contents never reach the worktree.** This section is where the plan
states every limit; S22 carries the sentence about speed (§1.1), and the tool descriptions and the agent guide carry
the text at the end of this section.

**Speed, as built** (§6.8.6: the W4 lab through the relay and the T1 lab direct, except where a row says production).

| Limit | Measured | Why it remains |
| --- | --- | --- |
| **Many small files from one process** | Creating 5,000: 2.29 s, **5.5×** the sandbox's disk; `rm -r` of them: 0.72 s, **6.3×**. A process per file: 1.1× | About 60 µs for each FUSE request inside gVisor, six per file created; no daemon inside gVisor removes it (plan N1, not chosen) |
| **A large write** | 100 MiB with `fsync` on production, through the relay to a self-hosted runner: 16.2 s, **6.8×** (in the lab, direct, before write-behind: 0.58 s); 500 MiB in the lab: 1.4× | The bytes cross the link at its rate before the command's exit is reported |
| **A first read** | On production, 100 MiB just written was re-read from the daemon's cache at 470 to 890 MB/s | A miss waits for its bytes at the link's rate; later reads are from the daemon's cache |
| **Changes are behind** | A command's exit is reported after its changes are on the runner, and a runner refusal is reported in the command's output, not to the call | Write-behind (§6.4.7) |

B1c's figures under F6 (§6.8.3), which these replace: 364 s for 5,000 small files and 25.3 s for 500 MB from a Cloud
session, 570 s and 38.6 s from the Mac.

**The other limits**, each stated where the design gives it:

| Limit | What a user meets | Where |
| --- | --- | --- |
| Write-behind's errors | A change the runner refuses after the call returned (a denied path such as `.claude/`, the floor, a cap, a mode that became read-only) does not fail the call: the command's output names it, path and reason, and the exit code stays the command's. Changes never applied because the mount ended are named and a command that exited 0 exits 255; if the sandbox cannot say which, the output says some may be missing, exit 255, and a session notice names them later. `fsync` in the sandbox does not wait for the runner | §6.4.7 |
| Git is read-only | `git status`, `git diff` and `git log` work; any git command that writes the repository fails with "Read-only file system". The view has no hooks and a configuration without credentials, includes or program-running keys. Commit on the runner. Every other `.git` and nested repositories are hidden | §3.4 |
| The direct path | Only for Orbit Cloud runners, where the deployment's switch is on. A dropped direct connection falls back to the relay within about 5 s with no error to the command; runners on users' machines always use the relay | §6.13 |
| No `mmap` | A binary or shared library on the mount cannot run or load ("Function not implemented"); tools that map the files they read fail or fall back. Scripts run. `go build` is at the volume's speed only with its cache and its binary off the mount; with `GOCACHE` in the tree it fails. The image's `git` is built without `mmap` | §6.8.5; B1b.5 |
| A directory off the mount is not the worktree | What a command writes to a local directory, `/work`, `$HOME` or `$TMPDIR` never reaches the runner: the engine does not see it, the turn-end commit does not include it, and it goes with the sandbox. Copy out what the session needs | §6.8.5 |
| Staleness | An answer can show the worktree up to 2 s behind the runner. A change made through another hard link outside the mount, or through a shared mapping, can take 2 minutes, and a mapped store that does not move the file's times is not seen until the file changes again. A command the mounting session starts sees what finished before it | §6.3.8 |
| Answers can wait | Up to 2 s while the runner's side changes in a burst (a target); a change while the journal is full (2,000 changes or 64 MiB); up to 60 s while the link is down, then `EIO` | §6.3.8, §6.4.7, §6.5 |
| What ends a mount | A runner update or restart; an apiserver or network outage longer than 60 s; the daemon's death; the run's stop; the session's end. Programs with files open get `EIO` or `ENOTCONN`. A standing mount is made again, up to 3 times in 10 minutes; a per-call mount is not | §6.4.5, §6.6.4 |
| The mount's start | The tree loads before the mount reports ready: 0.2 to 3.6 s for 107,510 entries in the lab. Past 500,000 entries, or past the tree's memory, directories load on first use | §6.3.7 |
| Memory | The daemon may take up to an eighth of the sandbox's memory, plus about 20 MiB; it counts against the Pod's limit | §6.6.6 |
| Directories that cannot be watched | On a Linux runner past its inotify limit, files in the directories left over are read from the runner on every request: correct, and slow. The mount's result says how many | §6.3.8, §4 |
| Locks | A lock taken in the sandbox does not hold on the runner, nor the other way: two package managers, one on each side, corrupt each other | §5.4 |
| `rename` without replacing | `RENAME_NOREPLACE` is checked against the sandbox's view, so a name the runner made within the staleness bound can be replaced | §6.3.4 |
| Refused by gVisor or by the mount | `RENAME_EXCHANGE`, `fallocate` (all modes), `O_TMPFILE`; extended attributes; making hard links, and writing to a file with more than one link; FIFOs, sockets and devices; on a Windows runner, symlinks | §6.3.4, §3.5, §5.4 |
| One mount per sandbox | A second session's mount is refused while the first is up | §6.2.3 |
| Disk | Below the runner's free-space floor writes fail with "no space left"; a mount adds at most 10 GiB and 250,000 entries | §4 |
| macOS | Mounts from a Mac are not supported for now by the owner's decision | §6.2.3 |
| Windows | A registered Windows machine refuses the mount until the Windows runner is released | §6.2.3 |
| No undo, and what the mount exposes | S22's own text | §1.1 |

**The text for the tool descriptions** (`sandbox_create`'s and `sandbox_wake`'s `mount`, `sandbox_mount`, `bg_run`'s
`mount`, `orbit sandbox mount --help`; `src/runner-go/sandbox_tools.go`, pinned against this file by
`TestMountDescriptionsAndInputs`). First S22's "What this exposes" paragraph, word for word (§1.1). Then:

> Use the mount to read code, to edit a modest number of files, and to build with caches and outputs on the sandbox's
> volume. Send bulk file generation and large writes to the sandbox's local directories (`/work`, `$HOME`, `$TMPDIR`,
> or a directory named in `mountLocal`): nothing written there reaches the worktree, so copy out what the session
> needs. A binary on the mount cannot run.

Then, in this order: the figures of §6.8.6 (`mountSpeed`); the direct path and its fallback (`mountDirect`); local
directories (`mountLocalAdvice`); write-behind and where its errors appear (`mountWriteBehind`); read-only git
(`mountGit`); ignored files and freshness. `sandbox_unmount`'s description says it waits up to 15 s for queued changes
and names any it could not apply, and `orbit sandbox exec --help` says a command's exit waits for its changes and is
255 when some did not reach the worktree.

**The text for the agent guide** (the `guide` tool's sandboxes topic, `src/runner-go/agent_guide.go`, which reuses the
same constants, and `docs/agent-tools-guide.md`). In the guide's own layout, saying this:

> **What the mount is for.** `/mnt/worktree` is the session's worktree on its runner, read and written over the
> sandbox's connection. Use it to read code, to edit a modest number of files, and to build and test with caches and
> outputs on the sandbox's volume.
>
> **How fast it is.** In the lab, through the relay, 5,000 small files from one process took about 2.3 s against
> 0.4 s on the sandbox's disk, and deleting them 0.7 s. On production, through the relay to a self-hosted runner,
> 100 MiB written with `fsync` took about 16 s against 2.4 s. On production, a file just written was re-read at
> 470 MB/s or more. In the lab, on the direct path a Cloud runner can use, a request took under 0.5 ms instead of
> about 13 ms. A first read waits for its bytes at the link's rate; later reads are served from memory.
>
> **Changes are written behind.** A create, write, rename or delete is answered once the sandbox has queued it, and
> reaches the runner behind it. The sandbox refuses at once what it can tell the runner would refuse, a read-only
> name such as `.claude/` included; a directory's rename waits for the runner, so that `mv` can fall back to copying.
> The mounting session's `bg_run` and `orbit sandbox exec` report a command's exit only once its changes are on the
> runner. A change the runner refused afterwards (a path git's configuration makes read-only, no space left, a cap) is
> named in the command's output; changes that never reached the worktree are named and the command exits 255; if the
> sandbox could not say which, a notice in the session names them later. `fsync` in the sandbox does not wait for the
> runner.
>
> **Git is read-only.** `git status`, `git diff` and `git log` work in `/mnt/worktree`; `git commit`, `git add`,
> `git checkout` and every other command that writes the repository fail with "Read-only file system". Commit on the
> runner.
>
> **Where bulk work goes.** Bulk file generation and large writes go to the sandbox's local directories: `/work`,
> `$HOME`, `$TMPDIR`, or a directory of the worktree you name in `mountLocal` (for example `node_modules/`,
> `.venv/`, `target/`, `dist/`). They are on the sandbox's own disk, at its speed. **Their contents never reach the
> worktree**: the session's engine does not see them, the turn-end commit does not include them, and they go when the
> sandbox is deleted. Copy out what the session needs, through the mount or with `orbit sandbox cp`.
>
> **Binaries and caches.** Nothing on the mount can be mapped, so a binary or a shared library there cannot run, and
> a build cache there fails. Keep caches and build outputs on the volume: `go build -o /work/bin/…`,
> `CARGO_TARGET_DIR=/work/target`, `python -m venv /work/venv`, or make the directory local. Scripts on the mount
> run. From a Mac, make `node_modules/`, `.venv/` and `target/` local, and do not install or build into the
> runner's own copies (they hold that machine's binaries).
>
> **How fresh it is.** A command you start sees every change that finished on the runner before it started. A
> command already running sees a change within 2 s. A file that another program on the runner changes through a
> second hard link or a memory mapping can lag by 2 minutes or more.
>
> **What ends it.** A runner update or restart, or the service being unreachable for more than a minute, ends the
> mount: programs with files open get an I/O error and must open them again. A mount made with the sandbox comes
> back by itself; a mount made for one call does not. Losing the direct path is not an end: the mount moves to the
> relay.
>
> **Other differences from a local disk.** File locks do not cross between the sandbox and the runner, so do not
> run a package manager on both sides at once. Extended attributes, hard links, `fallocate` and `O_TMPFILE` are
> refused. The engine's configuration, git hooks, hook managers' files and CI files are read-only, and nested
> repositories are not shown.

The figures are §6.8.6's, rounded. Where the project's benchmarks on the cluster (idle and loaded) differ from one by
more than half, the guide quotes the cluster's, as it does for the 100 MiB write and the re-read; S22's sentence
("seconds", "about twice") is worded to stand either way.

### 6.13 The direct path: a Cloud runner straight to the sandbox (T1)

Project "Sandbox worktree mount performance", task T1 of the optimization plan (§3.3, Phase 2). The owner's condition
(2026-12-09): a direct path only if the architecture is elegant and robust: **the relay stays the fallback, the
existing mount proof authenticates it, and losing it mid-run never fails a command.** Phase 0 measured what the relay
costs from a Cloud runner (run 1): a round trip of 11–13 ms, 500 small files created in 14.55 s, 100 MiB written with
`fsync` in 5.37 s. A Cloud runner's Pod and the sandbox's run Pod are in one cluster, one network hop apart; the relay
sends every message through the apiserver and `pods/exec` instead (§6.3.1).

#### 6.13.1 The idea: one more way to reattach

The direct path adds **no protocol**. It is a second transport for §6.5's reattach:

- The daemon listens on TCP port **7420** inside the run Pod. Every connection there gets the rendezvous's treatment:
  HELLO, PROVE, ACCEPT, under the same bound of 4 unproven connections and the same 5 s and 10 s deadlines. The bytes
  are §6.3.1's local framing (a u32 length, then the message), inside TLS (§6.13.4).
- **Going direct is a reattach** with the next epoch; **falling back is another reattach**, through the relay
  (`op=mount-attach`), exactly as after any lost relay. Everything §6.4 and §6.5 promise across a reattach holds
  because it is one: the daemon's waiting requests are sent again in id order, the runner answers a mutating request
  it has answered before from its id table and never runs it twice, the floor and the table go on, and the change
  stream resumes after the daemon's seq. Nothing new decides what an answer means.
- **One stream at a time** (§6.3.1, §6.4.2): the mount's stream is the relay's or the direct one, never both. A switch
  is the attach that takes the stream over, so the id table's rules, which rest on one ordered stream, are untouched.
- **K travels only in OPEN** (§6.5). The first stream is always the relay's: `ctl mount` hands K to the daemon. The
  direct path never carries K, and nothing new is issued: no certificate authority, no token, no second secret.

#### 6.13.2 Who does what

| Piece | Its part |
| --- | --- |
| Apiserver | **Setup and authorization only.** `op=mount` as before. `op=mount-direct` grants the direct path (§6.13.3): it checks the caller, writes the mount's NetworkPolicy, asks the daemon to listen and answers the address. Once the runner says it is direct, the grant's socket holds the mount's row (§6.6.3): it beats it and is told when the mount ends. No mount message crosses it |
| `ctl mount-direct <id>` | Run by the apiserver through `pods/exec`, once per grant: asks the daemon, over its control socket `@orbit-mount-direct/<id>`, to open its TCP listener if it has none, and prints the port |
| The daemon | One TLS listener for the rest of the mount's life, opened at the first grant. Takes the connections into the rendezvous's handshake and bound |
| The runner's mount client | Relay first. When the apiserver offers the direct path, goes direct once the tree is loaded; falls back to the relay on any loss; tries direct again after a backoff (§6.13.5) |
| NetworkPolicy | Per mount, in the sandbox namespace: TCP 7420 of that sandbox's run Pod, from the Pod of the runner that mounted and from nothing else (§6.13.6) |

Runners on users' machines are not in the cluster: for them the relay is the only path, as before.

#### 6.13.3 Going direct, step by step

1. `op=mount` makes the mount through the relay (§6.2.2, §6.2.3). The apiserver's `mounted` control says
   `direct: true` when the deployment's switch is on (§6.13.7) and the caller is a Cloud runner the path reaches: its
   authenticated instance's mapping is on the Kubernetes backend, in this deployment's cluster and runners' namespace.
   Otherwise the runner never asks. A reattach's `attached` says it too, so a mount whose first relay was lost before
   `mounted` still goes direct (contract amendment 2026-12-10).
2. Once the tree is loaded (§6.3.8), the runner opens a second exec WebSocket, `op=mount-direct&id=<mount id>`. It is
   a control socket: kind 3 both ways, never kind 4.
3. The apiserver checks that the caller is the mounting session (403 `SANDBOX_MOUNT_NOT_YOURS`), that the mount's row
   is `RUNNING` (409 `SANDBOX_MOUNT_ENDED`), that the switch is on (409 `SANDBOX_MOUNT_DIRECT_OFF`), and that the
   caller is a Cloud runner as in step 1 and the run Pod has an address on the pod network (409
   `SANDBOX_MOUNT_DIRECT_UNAVAILABLE`). It reads the run Pod (its UID owns the policy, its IP is the answer), writes
   the NetworkPolicy, runs `ctl mount-direct <id>`, and answers `{type: "direct", address, port}`. An older base
   image without the subcommand exits 2: the answer is an `error` with code `SANDBOX_MOUNT_DIRECT_UNSUPPORTED`
   (409) and a close with 1000. The apiserver's own failures (the daemon could not be asked, or refused in its own
   words, or a claim could not be recorded) are an `error` without a code and a close with 1011: one failed attempt
   (§6.13.5), never a final answer.
4. The runner dials the address, retrying every 200 ms for up to 5 s while the policy reaches the node (the sandbox
   egress policy took 0.17–1.7 s to reach a new Pod, design §4.3), then runs TLS 1.3 (§6.13.4) and the
   handshake with the next epoch. The relay carries the mount meanwhile.
5. On ACCEPT the daemon takes the direct stream and closes the relay's. The runner's file server drops the relay's
   link; its WebSocket closes, `ctl` exits, the apiserver closes the `pods/exec`. Messages still crossing the relay
   are dropped by both ends and sent again by the reattach's rules (§6.4.2, §6.5).
6. The runner sends `{type: "direct-attached"}` on the control socket. The apiserver takes the mount's row over for
   that socket (`mount_holder` up by one, as `op=mount-attach` does), **but only from the attach that held it when
   the path was granted**: if a later attach holds it (the runner fell back meanwhile, perhaps through another
   apiserver), the claim takes nothing, and the socket is told `superseded` and closed. Once the row is the
   socket's, the apiserver answers `{type: "direct-held"}`, and the socket beats the row every 30 s. On the runner
   only the run loop sends the claim, right after the direct stream attached, and waits for that answer; a claim
   can therefore never take the row from the relay the runner fell back to, in either process.

**Make before break**: the relay holds the mount until step 5 succeeds. A refused grant, a dial that never connects,
a TLS failure or a refused proof leave the relay as it was, and the commands notice nothing. The grant's socket that
lost its claim, or whose control connection is lost later, changes nothing for the stream (§6.13.5).

#### 6.13.4 How each end knows the other, and why TLS

- **Keys from K.** Both ends derive two Ed25519 key pairs from K and the mount id:
  `seed_d = HMAC-SHA256(K, "orbit-mount/1 tls daemon" ‖ id)` and `seed_r = HMAC-SHA256(K, "orbit-mount/1 tls
  runner" ‖ id)`. The daemon presents a self-signed certificate of the first, the runner one of the second, and each
  accepts exactly the other's public key: no names, no dates, no authority. TLS 1.3 only, ALPN `orbit-mount/1`.
- **The proof runs inside, unchanged**: the same HELLO, PROVE and ACCEPT, the same MACs and the same epoch rule as on
  the rendezvous. So the existing mount proof is what admits a stream, and TLS adds what the proof does not give.
- **Why the proof alone is not enough.** HELLO/PROVE/ACCEPT shows who is at each end when the stream attaches; it does
  not protect the bytes that follow. On the relay every hop is TLS or local (§6.5). Pod-to-pod traffic in the cluster
  is not encrypted (k3s's default flannel backend, VXLAN, sends it in the clear between nodes), and the stream carries
  the worktree's contents, `.env` included. TLS keyed from K gives the direct stream what the relay's hops give it:
  nothing on the path reads it, and nothing can take a stream over after its handshake. TLS 1.3 adds forward secrecy.
- **A peer without K** cannot finish TLS: the daemon requires the runner's key and the runner the daemon's. The daemon
  closes the connection and keeps its current stream; the runner treats a daemon that cannot prove its key as a failed
  attempt (§6.13.5), not a bad proof, so a stranger cannot spend the mount's 3 bad proofs. A Pod that got the run
  Pod's address after it was stopped cannot pose as the daemon for the same reason.
- **A peer with K.** §2.2 assumes root in the sandbox can read K. With it a command can finish TLS and the proof on
  the direct listener as it can on the rendezvous today, which gives it nothing the mount does not (§6.5: hygiene,
  not a boundary; F8). Every rule stays on the runner (§2.3).

#### 6.13.5 Losing it

- **What counts as lost**: the TCP connection closes or resets, TLS fails, or the runner's kernel declares the
  connection dead: TCP keepalive probes after 2 s idle, every 1 s, 3 unanswered; and data left unacknowledged for 5 s
  (`TCP_USER_TIMEOUT`). So a path that drops everything is given up within about 5 s. §6.5's 10 s without a message
  from the daemon applies as on any stream. A silence of the daemon is not taken as a loss sooner: the daemon stops
  pinging while 4 of its PINGs (16 while the runner's messages arrive) wait for PONGs, which a busy runner delays, and
  the kernel's probes are answered by the sandbox's TCP stack whatever the two programs are doing.
- **Fall back at once**: the runner reattaches through the relay (`op=mount-attach`) on §6.5's schedule: at once,
  then 100 ms doubling to 1 s, until L. That attach takes the row over from the control socket, which the apiserver
  closes as superseded. A command sees a pause, never an error while it is under L: a reattach's few tenths of a
  second after a connection that closed, up to about 5 s more for a path that drops everything; requests that need
  fresh data wait meanwhile (§6.3.8), as during any reattach.
- **Direct again later**: after 10 s, doubling to 5 min; a direct stream that lasted 10 min resets the wait. After
  **3 attempts in a row that never reached ACCEPT** (refused grant, no connection, TLS refused, proof refused), the
  runner stays on the relay for the rest of the mount: something between the two Pods is not what the design
  expects, and the relay works. A grant refused for good stops the attempts at once: a 4xx refusal of the socket
  (off, unavailable, not this session's, ended), an `error` with a code (an older image), or the mount's end. An
  `error` without a code is the apiserver's own failure and counts as one attempt.
- **The control socket lost while the stream is direct** (an apiserver deploy closes it with 1012): the direct stream
  does not depend on it. The runner opens it again on §6.5's schedule; a new grant finds the listener open and the
  policy in place, and `direct-attached` takes the row back. **A deploy no longer pauses a direct mount.**
- **The mount ending** reaches the runner as before: the daemon's END on its stream (an unmount, §6.6.4), or a
  refused reattach (409) once the row has ended. A stopped sandbox's Pod takes the direct connection with it, and the
  fallback's `op=mount-attach` is refused.

#### 6.13.6 The network policy: only the mount's own peer

- **The sandbox side, per mount**: `mount-peer-<sandbox id>` in the sandbox namespace. It selects the sandbox's run
  Pod (`orbit.dev/sandbox=<id>`, `orbit.dev/sandbox-pod=run`), is `Ingress` only, and has one rule: TCP 7420 from Pods
  of the runner namespace labelled `orbit.dev/runner-id=<the mounting runner's id>`. The run Pod owns it
  (`ownerReferences`), so a stop takes it with the Pod. The next grant in the sandbox replaces it, and the settle pass
  deletes one whose sandbox has no `RUNNING` mount. The apiserver writes it before it asks the daemon to listen, so a
  listener never exists without the policy that names its peer.
- **Runner Pods** carry `orbit.dev/runner-id` as a label (it was an annotation only). The runner namespace's Pod
  guard keeps it the mapping's runner on create, refuses an update that changes it, and refuses it on every other Pod
  of that namespace, so a policy that names it lets in that runner's Pod alone. A Pod made before the label is
  selected by nothing: its dial never connects, and the runner stays on the relay (§6.13.5).
- **The runner side, static**: the runner namespace's `runner-egress` refuses every private address. The direct path
  needs one more policy there, `runner-mount-direct`: egress from labelled runner Pods to the sandbox namespace's run
  Pods on TCP 7420, nothing else. Every runner Pod may try; each run Pod lets in only its own mount's runner; a
  connection needs both, so together they allow only the mount's own peer.
- **Unchanged**: the sandbox still reaches only public IPv4. Nothing in the sandbox can open a connection to a runner:
  the runner dials in, and the replies ride that connection (NetworkPolicy is stateful). The runner Pod gets no new
  ingress.
- **The manager's new right, and its limit.** The sandbox manager gets NetworkPolicy get, list, create and delete in
  the sandbox namespace (a Role of the direct path's kit, never of the base sandbox kit), which alone could delete
  `sandbox-egress`. So a webhook configuration of its own, `orbit-cloud-sandbox-network-policy`, sends Orbit every
  NetworkPolicy request of the manager in any namespace (its `matchConditions` name the manager, as the exec
  configuration's do, so an operator's `kubectl` never waits on Orbit). From the manager the apiserver admits only a
  create of `mount-peer-<id>` while the switch is on and that sandbox's mount row is `RUNNING`, exactly as it builds
  the policy from that row and the runner the mounting session is on (read from the database, never from the
  request), and a delete of a `mount-peer-` policy. Everything else is refused: an update (a peer policy is replaced
  by its UID, never changed), another name, `sandbox-egress` included, and another namespace.

#### 6.13.7 The switch, and older pieces

- The profile's `sandbox.mountDirect`, **off by default**. Off: no offer, no grant, no listener, no policy; every
  mount is as before. Runner Pods carry the label either way, and nothing selects it while no policy names it.
  Turning it on is the operator's statement that runner Pods and sandbox Pods share one pod network, made after
  applying the direct path's kit, deploy/managed-runner/mount-direct: the manager's NetworkPolicy rights, the webhook
  configuration that bounds them, and `runner-mount-direct`. Turning it off again: nothing more is granted and the
  webhook refuses the manager's creates; a direct stream already running goes on until its connection ends, then
  falls back to the relay.
- An older base image has no `ctl mount-direct` (409 `SANDBOX_MOUNT_DIRECT_UNSUPPORTED`; the mount stays on the
  relay). An older runner never asks. A runner on a user's machine is never offered the path and is refused if it
  asks (409 `SANDBOX_MOUNT_DIRECT_UNAVAILABLE`).
- A command that binds port 7420 in the sandbox before the daemon does leaves that mount without a direct path: the
  grant says so and the relay goes on.
- **The owner's decision** (2026-12-10, ruling `35C6PGN02feHu6yZqFiHd`, "Turn it on with the final release"; §7 C12):
  the switch ships off, as every upgrade does, and the project's final release turns it on in production: it sets
  `sandbox.mountDirect` in the Cloud runner profile and applies the direct path's kit and its admission webhook to the
  cluster. It changes only Orbit Cloud runners; runners on users' machines stay on the relay.

#### 6.13.8 What it changes in the threat model

§2.1 has one row more: the mount's own runner Pod reaches TCP 7420 of the run Pod, and only it. §2.2 and §2.3 are
unchanged: a hostile root in the sandbox gains no route to the runner (the runner dials, never listens), no new secret
and no rule; the daemon stays untrusted, and every check is the runner's. What the deployment trusts more is the
sandbox manager, by the NetworkPolicy rights the admission webhook bounds (§6.13.6). The relay's byte count, a second
line beside the runner's caps (§2.3), does not see a direct stream; the runner's own counts were always the caps.

#### 6.13.9 Tests

| Test | What it shows |
| --- | --- |
| `src/sandbox-init`: a peer without the runner's key, and one with a wrong key | TLS refused, the daemon's current stream untouched, the unproven bound shared with the rendezvous |
| `src/sandbox-init`: a takeover and a cut | The daemon moves to the direct stream, then back to a rendezvous reattach, its waiting requests resent in id order |
| `src/runner-go`: a daemon without K's key behind the granted address (`TestMountDirectRefusals`) | The runner refuses it, stays on the relay and counts no bad proof; an older image stops the attempts at once; an `error` without a code is retried |
| `src/runner-go`: the direct stream cut in the middle of a workload (`TestMountDirectCutFallsBackToRelay`) | The client falls back through `op=mount-attach`; every request is answered once, the id table answers the resent mutating ones, the worktree holds each write once |
| `src/runner-go`: the control socket lost under a direct stream (`TestMountDirectControlLossKeepsTheStream`) | The stream goes on; a new grant's socket claims the row back |
| The lab (`scripts/mount-bench/direct-lab`, §6.13.10): the sandbox's real init, daemon and listener in gVisor on a veth pair, the runner's real mount client, and an apiserver double that runs `ctl` through `runsc exec` | `lab.sh cut`: the direct connection reset in the middle of the Phase 0 kit's create row, dropped in the middle of its 500 MiB write and of a checked write of 2,000 files, and reset in the middle of a checked 512 MiB write. The kit and the writes exit 0, every row succeeds, every cut is back on the relay, and every byte the sandbox reads and the runner's disk holds is what was written. `lab.sh bench … direct`: strangers at the real listener (no certificate, a key not from K, no TLS) are refused, and the mount stays direct |
| `src/apiserver`: `sandbox-mount-direct.spec.ts` | The peer policy, the webhook's decision on every shape of the manager's requests, a policy kept or replaced, the switch, the kit |
| `src/apiserver`: `sandbox-mount-direct.pg.spec.ts` | Through the real route and runner authentication: the offer, the grant before the daemon, the claim and `direct-held`, the fallback that supersedes it, a late claim refused, every refusal, the webhook, the settle pass |
| `src/apiserver`: `managed-runner-admission.spec.ts` | The runner-id label: the mapping's runner, unchanged by an update, on no other Pod |

#### 6.13.10 Measured in the lab

The direct path is off by default and deployed nowhere yet, so its figures come from the lab,
`scripts/mount-bench/direct-lab` (`lab.sh`; the runner half is `src/runner-go/sandbox_mount_lab_test.go`), measured on
2026-12-10:

- **The sandbox**: this branch's `orbit-sandbox-init` as the init of a gVisor sandbox (runsc release-20261207.2 with
  its defaults, as production's empty `[runsc_config]`), limited to 1 CPU and 2 GiB, its network a veth pair whose
  far end gVisor's netstack takes, as a Pod's `eth0`.
- **The runner**: the real mount client and file server, serving a git checkout on the host's disk.
- **The apiserver**: a double in the runner's test binary. It runs `ctl mount`, `ctl mount-attach` and
  `ctl mount-direct` through `runsc exec`, as the apiserver does through `pods/exec`, answers the control messages as
  the apiserver does, and holds the relay to a 12 ms round trip and 25 MB/s each way.
- **The direct path** is real: TLS 1.3 over TCP through gVisor's network stack, on one host. A third direct run adds
  0.25 ms each way (`tc netem`) for a hop between two nodes.
- **The kit**: Phase 0's `bench.py`, its create and write groups, 500 files, 3 repeats per run; two relay runs and two
  direct runs, interleaved, so each figure below is the median of 6.

**The relay model against production.** Phase 0's run 1 measured the relay from a Cloud runner (fuse-optimization
plan §2.2): a round trip of 11–13 ms, 500 files created in 14.55 s, deleted in 5.62 s, 100 MiB written with `fsync`
in 5.37 s. The lab's relay: 13 ms, 15.44 s, 6.73 s and 6.67 s, so the model is 6–24% slower than production on
these rows, and the ratios below a little kinder to the direct path than production's relay would make them.

**One request.** The daemon's round trip per request to the runner: about 13 ms on the relay for every small request
(CREATE 13.09 ms, LOOKUP 12.96, UNLINK 13.13), against 0.12–0.43 ms direct (CREATE 0.31, LOOKUP 0.12, UNLINK 0.14),
and 0.66–1.13 ms with the node hop added. Over every request of a run, bulk WRITE and READ included, the mean is
34 ms on the relay and 4.4 ms direct. The PING-to-PONG figure (69 ms against 27.5 ms) is not the link's: the runner
answers a PING after its freshness work, and the PONG queues behind bulk frames.

| Row | Relay | Direct | Direct / relay | Direct, node hop | Sandbox's own disk |
| --- | ---: | ---: | ---: | ---: | ---: |
| Create 500 x 4 KiB, a process per file | 15.44 s | 2.53 s | 0.16 | 2.39 s | 1.95 s |
| Create 500 x 4 KiB, one process | 13.90 s | 0.31 s | 0.02 | 0.74 s | 0.02 s |
| `rm -r` 500 files | 6.73 s | 0.11 s | 0.02 | 0.37 s | 0.01 s |
| Write 100 MiB random, `dd bs=1M`, `fsync` | 6.67 s | 0.58 s | 0.09 | 0.59 s | 0.78 s |
| Write 500 MiB random, `dd bs=1M`, `fsync` | 36.39 s | 6.83 s | 0.19 | 6.83 s | 4.25 s |
| Write 100 MiB text, `dd bs=1M`, `fsync` | 6.48 s | 1.56 s | 0.24 | 2.19 s | 0.42 s |
| Re-read 100 MiB just written, `dd bs=1M` | 5.97 s | 0.38 s | 0.06 | 1.19 s | 0.02 s |

Direct, the link stops being the bound. A process per file now costs mostly its spawn (the sandbox's own disk takes
1.95 s for the same row), and a large write is held by the runner's disk: the data arrive faster than the disk takes
them, so the `fsync` that closes a write waits 1.36 s on average, against 0.56 s on the relay, and the 500 MiB write
took 6.82–6.88 s in all six direct samples.

**Cuts.** `lab.sh cut` ran the kit's create and write groups once more, direct, then two writes that `check.py`
verifies, and cut the direct connection four times in the middle of a command:

| Cut | Where | Back on the relay after | Direct again after |
| --- | --- | ---: | ---: |
| Reset | The kit's create row, a process per file, at file 250 of 500 | 0.12 s | 10.1 s |
| Drop | The kit's 500 MiB write, at 150 MiB | 5.34 s | 25.3 s |
| Drop | 2,000 files of 4 KiB with a log appended after each, at file 1,000 | 5.44 s | 45.6 s |
| Reset | 512 MiB in 1 MiB writes, `fsync` at the end, at 128 MiB | 0.13 s | 80.1 s |

The kit exited 0 with its 24 rows all succeeding, both writes exited 0, and the sha256, size and path of every file,
read in the sandbox and on the runner's disk, matched what was written. A reset is noticed at once; a path that drops
everything takes the 5 s `TCP_USER_TIMEOUT` (§6.13.5). The runner went direct again after 10 s, 20 s, 40 s and 80 s of
backoff. In each direct run, the lab also dialled the real listener without a certificate, with a key not derived
from K and without TLS: each was refused, and the mount stayed direct.

What the figures do not show: production. The relay here is a model of Phase 0's run 1, not the apiserver under load;
the direct path crosses one host's veth, not flannel's VXLAN between nodes, which the netem run only models; the
runner's disk is the host's; and there is no loaded condition, since the lab host's load tool is disabled at the
owner's request. The figures that count are the kit's on the cluster, idle and loaded, once the operator turns the
switch on (§6.13.7).

### 6.14 A preview's mount: what the server and the runner say

The owner approved on 2026-12-30 (ruling `35NNj32BKxqPOO2ZU6FhB`) that Orbit itself connects a session's files again,
read-only, for that session's own preview, and keeps them connected after a run that failed (§1.1, §6.4.5). This is the
interface between the two sides. The types are in `src/shared/src/dto.ts`: `PREVIEW_MOUNT_V1`, `PreviewMount`,
`PreviewMountRefusal`.

**Who takes part.** A Cloud runner that declares the capability `preview-mount/v1` in `X-Orbit-Runner-Capabilities`.
Every other runner is sent nothing new, and what it sends changes nothing new.

**The list.** Every heartbeat answer to such a runner carries `previewMounts`, an empty list included:

```json
{ "previewMounts": [
  { "sandboxId": "019b6e9c-2f0a-7c3e-9a51-6f1d2c3b4a59", "sandboxPublicId": "35NNm0f4t6S3ICWoeGkSf",
    "sessionId": "019b6e9c-1111-7c3e-9a51-6f1d2c3b4a59", "sessionPublicId": "3rS1VxVbbB4MQVdBfxUQ84",
    "waitSince": "2026-12-30T01:02:03.456Z" } ] }
```

- The ids come in both spellings, as in every answer. A mount an agent made is saved under the spelling the agent used.
- It is a state, not an order. A listed mount stays when its session's run ends, and a missing one is made again from
  the settings this runner saved.
- `waitSince` is there while the server waits for the files, and is when that wait began. It is an opaque string: every
  answer repeats it as it came. If the mount is already there, the runner reports it again with that `waitSince`.
- Without `waitSince` the server holds the files as connected, and there is nothing to answer. The runner makes a mount
  only for an entry with `waitSince`. If the mount is missing on an entry without one, as after a runner restart, the
  runner unmounts it by its id: the server then waits, and asks for a beat at once, whose answer has the `waitSince`.
  So every mount Orbit makes names its wait, and an unmount that crosses it is never undone.
- **No `previewMounts` is not an empty list.** The server could not say, or is an older one, and nothing changes. An
  empty list means that no preview's mount is wanted.

**The report.** The control message `mount-report` (kind 3), on the relay socket of `op=mount` and `op=mount-attach`,
and on the control socket of `op=mount-direct` once it has answered `direct-held`:

```json
{ "type": "mount-report", "unwatched": 0, "standing": true, "filesForMs": 1200, "waitSince": "2026-12-30T01:02:03.456Z" }
```

| Field | Meaning |
| --- | --- |
| `unwatched` | As before (§4). Required |
| `standing` | Whether the mount is a standing one. Left out: an older runner, and only `unwatched` is read. A per-command mount says `false`, and the report is sent again when it is made standing |
| `filesForMs` | For how many milliseconds the files have been there without a break: a whole number, counted by the runner, so the two clocks need not agree. A reconnect of the same mount does not start it again |
| `waitSince` | Only on a mount that answers a wait: the list's string. Left out on a mount an agent asked for |

A report with a field of the wrong type is ignored whole. A report whose `waitSince` is not the present wait's is
ignored, and the server ends that mount with `ctl unmount`: somebody unmounted while it was being made, or a newer wait
has begun. The runner is told `unmounted`, as after any unmount, and does nothing until the list asks again.

A standing read-only mount that is up makes the files connected, whoever asked for it, but only from the Cloud runner
its session is on. A standing read-write one makes the server forget that the preview wants them.

**The refusal.** When the runner cannot answer a wait with a mount, its next heartbeats carry `previewMountRefusals`,
until an answer no longer lists that wait:

```json
{ "previewMountRefusals": [
  { "sandboxId": "019b6e9c-2f0a-7c3e-9a51-6f1d2c3b4a59", "waitSince": "2026-12-30T01:02:03.456Z", "reason": "CHECKOUT_GONE" } ] }
```

Either spelling of the id is taken. One answer reads at most 100.

| `reason` | When |
| --- | --- |
| `CHECKOUT_GONE` | The session's checkout is no longer on this runner |
| `NO_SETTINGS` | There are no saved settings for this session and sandbox, or they cannot be read, are not read-only, or fail the checks of a new mount. Nothing is filled in from defaults |
| `LOST_TOO_OFTEN` | The mount was lost three times in ten minutes (§6.4.5) |
| `OTHER_MOUNT` | The sandbox has another mount |
| `MOUNT_FAILED` | Anything else, after the runner's own retries. A reason the server does not know is kept as this one |

A refused wait is over, and its preview leaves the list. A later wait, which a wake or a person's press begins, has a
later `waitSince`. A refusal of an older wait is ignored, and so is one that comes after the files.

**An unmount.** `op=unmount` without an `id` is one that somebody asked for: the server forgets that the preview wants
its files, whatever state the sandbox is in and whether or not it has a mount. The runner therefore passes every such
unmount on. Each unmount the runner makes for itself names its mount, and the server then waits for the files again.

**What the server keeps**, in five columns of `managed_sandbox` (migration 2492), written under the account's sandbox
lock (`managed-runners/kept-mount.ts`):

| What happens | The preview's files |
| --- | --- |
| A standing read-only mount reports in, from the session's Cloud runner | `CONNECTED`, by that mount |
| A standing read-write mount reports in; an unmount that names no mount; the session moves to another workspace or machine | Not wanted |
| The sandbox is woken, by anybody; the mount ends in any other way while the sandbox runs | `WAITING`, as a new wait |
| The runner refuses the present wait | `REFUSED`, with the reason |

**What is listed** is read anew for each answer (`managed-runners/preview-mounts.ts`): a Linux sandbox that is waking or
running and not waiting for room; sandboxes and previews on for the account; a route with a saved command that only the
owner can open, not revoked, whose command or directory names `/mnt/worktree`; files `WAITING` or `CONNECTED`; and the
session they are of is the one the sandbox runs for, on this runner, in the same account, and not ended on purpose
(`sessionStopsSandbox`). The rule is by session and never by person: whichever member of a team wakes a sandbox, it gets
the files of the session it runs for and of no other.

**Logs.** Ids, the step, the reason and durations. Never a path, a pattern, a file name or the command.

## 7. Open questions

### For part 2 (each names the spike item that settles it, where one does)

Each is answered in §6; the pointer follows the question.

1. **Frames and operations.** The opcode set for a read-write mount, the frame format inside the exec stream (v2:
   256 KiB frames), node ids and how they map to paths, `READDIR` chunking. Which opcodes work under gVisor: B1b
   "every write opcode". **Answered:** §6.3.1–§6.3.5; B1b.2 (§6.1).
2. **At most once (F6).** No write-behind; the kernel's reply follows the runner's acknowledgement; "acknowledged"
   means applied to the runner's OS, `fsync` only on `FSYNC`; after a runner restart or past the reattach limit the
   mount answers `EIO` and no mutating request is replayed, unless part 2 persists the id table, with reasons. The
   fault-injection spec that drops the acknowledgement after apply, per opcode. **Answered:** §6.4. What relaxing it
   would buy was measured and declined by the owner: §6.8.4; adopted on 2026-12-09 as write-behind (C11, §6.4.7).
3. **Reattach (F8).** The challenge-response in which the daemon proves it knows the per-mount secret and the runner
   never sends it first; the attach epoch; its own immediate-retry reattach rather than the CLI's 1–15 s backoff
   (`sandbox_cli.go`), sized by B1a's restart stall. **Answered:** §6.5; L = 60 s, from B1a.4's measured stall.
4. **Who mounts (F8).** Only the `ctl` process `pods/exec` starts; the fixed target, mounted from inside the chroot;
   no mount operation on the control socket (v2 §3.2). Whether a v1 command can already `unshare` and mount: B1b.
   **Answered:** §6.2.2; B1b.10.
5. **Lifecycle (F12).** The daemon out of `commandsRunning` (`serve.go`), reaped and killed at stop, a stop with the
   mount attached within `stopGrace` (20 s); idle and settle from the supervisor's `status`; the records; the old
   base image's refusal. B1b: the daemon surviving its `pods/exec` session, a dead mount detached and remounted.
   **Answered:** §6.6; B1b.7, B1b.8.
6. **Staleness.** What the sandbox sees of changes made on the runner, and how soon: FUSE invalidation notices (B1b);
   if they do not work, the bound v3 states and criterion 3 uses. **Answered:** §6.3.8: 2 s from a Linux runner, by
   the change stream, measured to 1,024 ms (B1c §7), with three kinds of change outside it and the waits stated
   apart. Mac mounts are not supported for now.
7. **Memory.** A stalled backend with writes of twice the Pod's memory must block, not `OOMKill` (B1b); the daemon's
   queue bound. **Answered:** §6.4.3, §6.6.6; B1b.7.
8. **mmap.** Shared writable `mmap` with `msync`, with and without `direct_io` (B1b). **Answered:** §6.8.5 (`ENOSYS`,
   B1b.5: a stated limit, with its workaround).
9. **The opt-in's surface.** The input on `sandbox_create` and on the call (answer a), read-only as a mode; the
   per-mount exclude list's syntax and who sets it (answer f); how the runner learns the session's current mode at
   each request (answer c). **Answered:** §6.2.3, §6.7.4.
10. **The computed denied paths.** How the runner watches git's configuration for changes during a mount.
    **Answered:** §6.7.7.
11. **Clock skew.** How it is measured at mount (§5.3). **Answered:** §6.7.8.
12. **Counts across a runner restart** (§4). **Answered:** §6.4.5.
13. **macOS CI (F11).** The macOS job verifies that the runner refuses mounts. **Answered:** §6.11, CI-MAC.
14. **F3–F5 and F10.** The project instructions quote F1, F2, F6–F9, F11 and F12 of the project-plan review (SubAgent
    run `358PXKLn2gTHh2UpkmZ3X`), not F3–F5 or F10. Part 2 reads them from the review and folds them in.
    **Answered:** §8. The coordinator has since supplied the text of F5 and F10 (review finding 15), and §8 traces
    each of their items.

### For the coordinator, to put to the owner

Every question below is answered; none is open. C11–C17 record the decisions of 2026-12-09 and 2026-12-10.

C1–C5 were answered by the owner on 2026-12-04 (ruling `358cUgJGlWXqhSAHfLmWE`, "as written"):

- **C1.** S22's number collides with S22 on `main` (the kept limit). **Answer:** record it as S26 in
  `sandbox-design.md`, keeping "S22" as this project's working name. **Since changed** (C10): `main` took S26.
- **C2.** S22 adds two disclosure sentences beyond the ones the owner listed: that a readable secret can be sent over
  the public internet, and that written files can carry instructions to the agent. **Answer:** both kept.
- **C3.** Answer b: should a later version let the owner lift the denied paths per mount by card? **Answer:** no, now
  or later.
- **C4.** ReFS (Windows Dev Drive) worktrees. **Answer:** refused in v1.1 (§5.1).
- **C5.** The reading of answer c. **Answer:** as proposed: Default and Don't Ask count as approval modes (read-only);
  Accept Edits, Auto and Bypass get read-write.

Raised by part 2, answered after B1c (ruling `358rUFQDvUtO6xHSnM8Zt`, 2026-12-04T13:19Z, "keep F6; write the misses up
as known limits"):

- **C6. Write-behind** (§6.8.4). Keep F6 and state the misses, or relax it as W1 or W2. **Answer:** F6 stays; W1 and
  W2 are declined; the daemon answers the SETATTR that repeats a CREATE's truncate, inside F6 (§6.3.6); the four
  misses are stated limits (§6.12). **Superseded on 2026-12-09 by C11.**
- **C7. Local directories** (§6.8.5) show the sandbox's own directory at a worktree path and hide the runner's, as an
  exclude does. **Answer:** the same ruling sends bulk file generation and large writes "to the sandbox's local
  directories", so they are within S22 as confirmed (review finding 16). They are kept per worktree (§6.2.3).

Raised by the review of v3, answered by the owner (ruling `358rpNTTgA9GOMle4u9f6`, 2026-12-04T13:33Z, "all three as
recommended"):

- **C8. The limit in S22's text** (review finding 1). **Answer:** "What this exposes" gains the two sentences that
  begin "The mount is slower than the sandbox's own disk" (§1.1).
- **C9. Hook managers' configuration** (review finding 12). **Answer:** both: `lefthook.yml`, `.lefthook.yml`,
  `lefthook-local.yml`, `.pre-commit-config.yaml` and `.overcommit.yml` are write-denied, and the turn-end
  auto-commit runs with `-c core.hooksPath=/dev/null` when a read-write mount was attached during the turn (§1.2,
  §6.7.10).
- **C10. The decision's number** (review finding 13). **Answer:** the next free number when DOCS lands (S36),
  not S26 (§1).

The owner's decisions of 2026-12-09 for project "Sandbox worktree mount performance" (its instructions, "which
supersede earlier ones"), and the rulings that project recorded on 2026-12-10:

- **C11. Write-behind, reopened.** Ruling `358rUFQDvUtO6xHSnM8Zt` is reopened. **Answer:** build write-behind as W3 and
  W4: a bounded journal, every change drained before a command is reported finished, refused changes named in the
  command's result, coalesced and batched operations; update §6.4, §6.8.4, S22's wording and the tool descriptions
  (§6.4.7, §6.8.4, §1.1, §6.12).
- **C12. The direct path.** **Answer** (2026-12-09): acceptable only if the architecture is elegant and robust: the
  relay stays the fallback, the existing mount proof authenticates it, and losing it mid-run must not fail a command
  (§6.13). On 2026-12-10 (ruling `35C6PGN02feHu6yZqFiHd`): turn it on in production with the project's final
  release (§6.13.7).
- **C13. §4's limits.** **Answer:** 1,000 operations a second and 32 in flight may be relaxed. Now 10,000 a second,
  bursts of 20,000, counted per file, and 256 in flight (§4).
- **C14. Git in the sandbox.** **Answer:** read-only only: a read-only, filtered `.git` view (this worktree's `HEAD`
  and index, the shared objects and refs read-only, the configuration without credentials and program-running keys,
  no hooks) so that `git status`, `git diff` and `git log` work, with a `git` built with `NO_MMAP`; no git command that
  changes the repository, and no forwarding of git writes to the runner (§3.4).
- **C15. A sandbox out of reach past the runner's wait** (2026-12-10, ruling `35CCyQzdPbIRJjFC16AsB`). When the
  daemon's list of unapplied changes cannot be read in time, what should the command's result do? **Answer:** "Name
  them later": the result says some may be missing and exits non-zero, and a session notice names the paths once the
  sandbox can be reached (§6.4.7).
- **C16. Small files from one process** (2026-12-10, ruling `35CFKYfDgr1WByv4RRAAZ`). W4 met 2× for a process per file
  but not for one-process create (5.5×) or `rm -r` (6.3×), whose floor is gVisor's FUSE cost. **Answer:** change the
  project's criterion to the measured result: at most 8× and under 3 s (§6.8.6).
- **C17. Accepted inside the design** (2026-12-09): git's configuration read at most once per 50 ms (A4c, §6.7.7), the
  sandbox's own written bytes kept in the daemon's cache (A7, §6.3.7), and CPU, IO and memory priority for the runner
  over batch work on hosts Orbit manages (A5). **Not chosen:** a local replica with two-way sync (N2), a daemon on the
  node (N1), a change to gVisor (N5).

## 8. Where the review findings land

These are the findings of the **project-plan review** (Fable 5.2, 2026-12-04, SubAgent run `358PXKLn2gTHh2UpkmZ3X`),
which the owner adopted as binding inputs to v3. The findings of the review **of v3** are §10's.

| Finding | Where in v3 |
| --- | --- |
| F1 (no-follow walk per OS, `.git` at any depth, aliases, portable names, identity check, one table) | §3.1–§3.5; §6.7.2, §6.7.3 |
| F2 (hard links, LINK, mount points) | §3.5 E25–E28; §6.3.4 (LINK) |
| F3 (the disclosure understates what a write does, and the owner has not been asked what follows; one fixed target means one mount per sandbox) | The owner's answers a–e and S22's confirmed text, §1; one mount per sandbox, §6.2.1, §6.2.3 |
| F4 (the spikes have no thresholds and do not measure the product; `MAX_FRAME` is 1 MiB, not v2's 256 KiB) | The thresholds in the project instructions; B1a.2–B1a.4 and B1b.6, B1b.11 (§6.1); §6.3.1 (the frame); §6.8.3 (each result beside its threshold) |
| F5 (blocker: B1b's item list lacked the items that decide the write design) | Each item, below |
| F6 (at most once) | §6.4; §6.3.6; write-behind measured and declined by the owner, §6.8.4 |
| F7 (runner disk, caps, rates) | §4; §3.5 E45–E47; §6.7.5 |
| F8 (enforcement on the runner; reattach; who mounts) | §2.3; §6.2.2; §6.3.7 (the cache enforces nothing); §6.5; §6.7.2 (every path that feeds the cache) |
| F9 (per-OS semantics) | §5; §6.7.9 (the watchers) |
| F10 (important: the review was sequenced before the facts that decide the design) | Satisfied by the sequence, below |
| F11 (macOS CI) | §6.11, CI-MAC |
| F12 (daemon lifecycle) | §6.6 |
| Owner answers a–g | §1; §6.2.3; §6.7.4; §6.7.5 |
| B1b, and the owner's ruling after it (`358heNT0EXWWZQnZj9lfH`) | §6.1; §6.3.6–§6.3.8; §6.8; §6.9 |
| B1c, and the owner's ruling after it (`358rUFQDvUtO6xHSnM8Zt`) | §6.8.3, §6.8.4, §6.10, §6.12; §6.3.6 (the repeated truncate); §6.5 (L) |

**F5, item by item.** F5 asked that B1b answer eight things before the write design was fixed. B1b answered each
(report `358hWiXHmy1FdkoL4vLN2`; §6.1 numbers them), and this is where each answer lands:

| F5 asked B1b | B1b's answer | Where it lands |
| --- | --- | --- |
| **Invalidation:** do `FUSE_NOTIFY_INVAL_INODE` and `INVAL_ENTRY` work under gVisor? If not, criterion 3 states a staleness bound | B1b.3: no; every notice gets `ENOENT` | The change stream to the daemon, and the bound criterion 3 uses, with its exceptions and waits: §6.3.8 |
| **Shared writable `mmap`:** `MAP_SHARED` with `PROT_WRITE` and `msync`, also with `direct_io` | B1b.5: no; every `mmap` of a FUSE file is `ENOSYS`, with or without `direct_io` | A stated limit with its workaround: §6.8.5, §6.12 |
| **A stalled upstream:** writing twice the Pod's memory with the backend stalled blocks the writer, not `OOMKilled`; the blocked writer dies on `SIGKILL`; a stop finishes within stopGrace (20 s) | B1b.7: it blocks, with the Pod at 326–328 MiB of 512 MiB; the writer was gone within 100 ms; stops took 3.2–4.4 s | §6.3.6 (no growth in memory), §6.4.4 (`SIGKILL`), §6.6.5 (the stop), §6.6.6 |
| **Each write opcode:** CREATE with `O_EXCL`, WRITE, `O_APPEND`, SETATTR (truncate, utimens, chmod), RENAME2's flags, UNLINK and RMDIR, FSYNC and FLUSH, FALLOCATE, SYMLINK | B1b.2: yes for each, with four findings: `RENAME_EXCHANGE` is `EINVAL` and FALLOCATE's other modes `EOPNOTSUPP` from gVisor itself; `RENAME_NOREPLACE` arrives as a plain RENAME; `UTIME_NOW` arrives as a literal time; an `O_APPEND` write arrives at gVisor's cached size | §6.3.4 (every opcode, served or refused), §6.3.5 (`O_APPEND` at the runner's end of file, RENAME's flags), §6.4.6 (a fault-injection case per opcode) |
| **The daemon's lifecycle:** does it survive the end of its `pods/exec` session, reparented to PID 1? Can a dead daemon's mountpoint be detached and mounted again? | B1b.8: yes, and yes | §6.2.2 (the daemon outlives `ctl`), §6.5 (a dead daemon), §6.6.1, §6.6.4 |
| **The daemon's isolation:** can a command ptrace the daemon or open `/proc/<daemon>/fd`? | B1b.9: no; it can signal the daemon. Another `pods/exec` process could open a dumpable daemon's `/dev/fuse` | §6.5 (`PR_SET_DUMPABLE` 0; the handshake as hygiene), §2.2 (the daemon is assumed readable anyway) |
| **Lab and production parity:** the lab's runsc flags beside .3's | B1b's environment table: the same release (`release-20261123.2`), the same binaries and an empty `[runsc_config]` on both, .3 read by a read-only SubAgent; B1c §2 found the lab unchanged | §6.1 (the spikes' conditions), §6.9; no task changes .3's runtime (§6.11) |
| **Item 6, `unshare` and mount, in the lab only.** If yes, it defeats `PR_CAPBSET_DROP`, and v3 says what that means for "commands cannot mount" | B1b.10, lab only: a v1 command cannot, but only because of the chroot; outside the chroot a user namespace gives the capabilities back. The owner ruled a seccomp seal and a spec (`358hensTVWT1yWl1L0wYL`) | §6.2.2: "commands cannot mount" rests on the dropped capability, the chroot and the seccomp filter, which is built and on this line; `ctl` and the daemon are outside the filter, by design |

**F10, satisfied by the sequence.** F10 asked to split the plan's task so that the review would come after the facts:

| F10 asked | What happened |
| --- | --- |
| **1a:** S22's text, the threat model, the escape table and the owner's questions, sent to the owner early | Part 1 (task `358aLr0qPOMa0Ad6zkGI7`, commit `31274497d4`); the owner confirmed S22 at 03:09Z (ruling `358cUgJGlWXqhSAHfLmWE`) |
| **1b:** protocol and design, each open fork naming the spike item that settles it | Part 2 (task `358aLr2P75HMV8Z9s8J1a`): §6, with §6.1's item numbers and §6.10's forks |
| **The review runs on v3 after the spike reports are in** | The Fable 5.2 review of v3 (task `358aLr7fZHSYWC0UrHGlW`) had B1a, B1a part 2, B1b and B1c in hand; §10 is its record |
| **Build tasks are filed from that version** | From this one: §6.11 |

## 9. Review record carried from v2 (Fable 5.2, on v1 of this plan)

Verdict on v1: rework. Accepted and folded into v2: control-socket mount and target-link blockers; interrupts, node
ids, generations, readdir snapshots and attach epochs; idle and settle at the right layer; "exactly what the seed
copies" corrected; allowlist and `os.Root` instead of walkers, no fallback outside git, no owner-shell mount; exposure
stated in S22; runner DoS bounds and frame size; spike items and an achievable bar; task split with a protocol task, a
Windows task and the missing tasks; sync first. Checked in the code by the coordinator then: `serve.go:28` (abstract
socket, no peer check), `mounts.go` (start mounts safe only because nothing runs yet), `serve.go:415`
(`commandsRunning` counts every tracked child), `sandbox-exec-records.ts:198-203` (an unheld row with no command id
goes `LOST`), `go.mod` Go 1.26, `sandbox_cli.go:574` (15 s backoff cap).

What v3 changes in that record: sync first and read-only are overruled by the owner (§0); the allowlist and `os.Root`
are replaced by §3's walk, name rules and identity check (F1); the rest stands and part 2 carries it.

## 10. Review record: Fable 5.2 on v3, with the spike reports

**The review.** Task `358aLr7fZHSYWC0UrHGlW`, 2026-12-04, an independent and adversarial review of v3 parts 1 and 2 at
commit `a5259a240f`, with the reports of B1a, B1a part 2, B1b and B1c in hand and against the owner's ruling after
B1c. The review is `orbit-attachment:358rfiHVy1CIalHDDrdKi` (sha256 `80ad739d…682ec2`). It has 23 findings: 3
blockers, 10 important, 10 minor. **Its verdict:** build tasks may be filed from v3 once findings 1 to 13 are
resolved in the plan; findings 14 to 23 may be resolved in the same pass or carried as notes in the build tasks.

**The resolution** (task `358aLr9oQ4V9dFTzy7HE1`). All 23 are resolved in this document: 22 by a change, one (23)
recorded and not adopted. None is carried only as a note; where a finding also leaves something for a build task
to do or to watch, the row names the task. Three needed the owner's word, and the owner gave it (ruling
`358rpNTTgA9GOMle4u9f6`, 2026-12-04T13:33Z, "all three as recommended"): the limit sentence in S22 (finding 1), the
hook managers' files and the auto-commit (finding 12), and the decision's number (finding 13).

| # | Severity | The finding | Resolution | Where |
| --- | --- | --- | --- | --- |
| 1 | Blocker | The plan does not state the accepted limits, and still presents predictions and an open write-behind question | **Changed.** The predictions are replaced by B1c's measured tables, Cloud and Mac apart, each row "met" or "missed; accepted by the owner as a stated limit". A known-limits section states every limit with its figure, and holds the text for the tool descriptions and the agent guide. What stands behind the figures is stated (two baselines, the Mac's link on a Linux stand-in, three runs on a host killed three times), and that `go build` is met only with cache and binary off the mount. What a directory off the mount costs is stated. Write-behind is marked declined and C6 closed. S22 gains the limit sentence, as the owner confirmed it | §6.8.3, §6.12, §6.8.5, §6.8.4, §7 C6 and C8, §1.1 |
| 2 | Blocker | The staleness bound has holes with no bound at all: two writes in one timestamp tick; writes the watcher never reports; directories past the watch limit | **Changed.** (1) Generations carry a settled mark by git's racy-timestamp rule, and the daemon keeps contents only under a settled one; it also drops them after its own WRITE, so there is no write-through. (2) Every write event drops cached contents whatever the generation says. The review asked this for events "the mount did not cause"; an event does not say who caused it, so the mount's own writes drop them too. (3) A sweep re-reads every entry of the trusted tree each 120 s. The review asked for a re-stat of the files whose contents the daemon holds; the whole tree is swept because a file's attributes can be stale without its contents being held. (4) The bound's text names the exceptions: 2 minutes through an outside hard link; for a shared mapping, 2 minutes when the store moved the file's times and **no bound when it did not**, since no check of times can see it. (5) A directory past the watch cap is said to be untrusted for the mount's life, served by round trips. Each case is in the specs. The kernel behaviour is reasoned, not tested here, as in the review | §6.3.3, §6.3.6, §6.3.7, §6.3.8, §6.11 (RUN, SUP, RUN-MAC, WIN) |
| 3 | Blocker | The runner-side surfaces the cache-first design added are not bounded: TREE and LISTDIR, PING, watches, the barrier | **Changed.** Each has a row in §4: walks are charged per entry against a budget of their own; TREE is served once per mount (stricter than the review's "one in flight", since the runner walks again by itself); the watcher is drained at most once per 100 ms; watches are capped per mount and per runner; the barrier's wait ends at 3 s. One departure: a PING sooner than 100 ms after the last is delayed to the next drain, not a protocol error, because after a stall honest PINGs arrive together on the ordered stream; 16 waiting is the error. A spec for each is in RUN | §4, §6.3.8, §6.7.5, §6.7.9, §6.11 (RUN, P) |
| 4 | Important | The bound is worded as a promise of visibility, but the design gives "never stale, sometimes late", and PONG can be starved | **Changed.** The bound is reworded as a bound on an answer's age, and the waits are a table of their own. A drain takes what was queued when it began, by a size read then, not "until empty". The specs assert staleness and waiting apart. The 2 s wait under a burst is a target the specs assert, and the text says it is not a measurement | §6.3.8, §6.11 (SUP, RUN) |
| 5 | Important | On a Mac the bound was not measured, and B1c's coverage was thinner than “settled” | RUN-MAC measured the former Mac implementation (§6.3.8). Those measurements no longer set a live bound. The Linux bound is 2 s | §6.3.8, §6.9, §6.11 |
| 6 | Important | The owner's local SETATTR needs CREATE to truncate, and the plan's CREATE cannot | **Changed.** CREATE carries truncate, with a truncate's own checks on an existing file (E25, E31, E43, the growth freed). The daemon's rule is written as B1c gives it, with its three conditions. The fault-injection table gains "CREATE with truncate on an existing file, then a runner-side write". SUP's specs check that every other SETATTR goes to the runner. The round-trip counts say 3 as sent and 2 with the rule | §6.3.5, §6.3.6, §6.4.6, §6.8.2, §6.11 (P, SUP, RUN) |
| 7 | Important | Prefetch can spend the mount's whole operation budget | **Changed.** Prefetch has a bucket of its own; a request a process waits on never waits for it; one miss asks for at most 1,024 files and 8 MiB of its directory. §4's operations row gives its reason anew: gVisor overlaps at most 3 requests, so 32 in flight is reached only with prefetch | §4, §6.3.7, §6.4.3, §6.7.5 |
| 8 | Important | Every fork the spikes settled is still written as open | **Changed.** §6.10 lists every fork as settled, with its value and source, and the fallback sentences through §6.3 are gone, the two-stream variants of the id table's rules among them. B1a.4's row has its figures. ACCESS is decided: answered `ENOSYS` only if SUP's lab spec of `access(2)` passes, otherwise from the cached mode. A rule and a spec keep the daemon from answering OPEN, or anything else it needs, with `ENOSYS` | §6.10, §6.3.1, §6.3.4, §6.3.6, §6.3.7, §6.1 |
| 9 | Important | The tree's memory does not fit its own budget | **Changed.** Bytes are the one limit: 1/16 of the Pod, at most 256 MiB, at a target of 512 bytes an entry that SUP's spec measures on a real tree. The daemon's share of the Pod (an eighth, plus about 20 MiB) is stated in the memory section, in the limits and in `sandbox_list` | §6.3.7, §6.6.6, §6.12, §6.2.3 |
| 10 | Important | The escape table is specified against requests, but the sandbox now sees the tree through TREE, CHANGE, LISTDIR and BULKREAD | **Changed.** Each row about what the sandbox sees is asserted through every path: TREE, LISTDIR, LOOKUP, GETATTR, READ, BULKREAD, CHANGE, a rescan and the sweep. BULKREAD is checked name by name and has hostile cases of its own. P defines the entry kind "listed, refused" with its errno. A directory that becomes a repository is sent as gone, and the rule is stated both ways | §3.5, §6.3.5, §6.3.8, §6.7.2, §6.7.3, §2.3 |
| 11 | Important | The reattach retry does not say what to do at the attach cap | **Changed.** A `mount-attach` takes the mount's own attachment over and is not counted against it; 429, 408 and 5xx are retried on the same schedule until L. API has the pg spec | §6.5, §6.6.3, §6.11 (API, RUN) |
| 12 | Important | Hook managers' configuration is writable, and runs at the turn-end commit | **Changed, both ways, as the owner confirmed.** The five files are in S22's denied list, and the turn-end auto-commit runs with `-c core.hooksPath=/dev/null` when a read-write mount was attached during the turn. The released-session save, which is that same automatic commit, follows the rule; a commit asked for through Orbit is left as it is | §1.1, §1.2, §6.7.10, §7 C9 |
| 13 | Important | S26 is taken | **Changed, as the owner confirmed:** the next free number when DOCS lands (S36) | §1, §7 C10, §6.11 (DOCS) |
| 14 | Minor | Stale statements about the code (the seccomp seal, `exec.go:96`, who the filter covers) | **Resolved in the plan.** The seal is described as built and on this line; the line numbers are corrected (`exec.go:101`; `dropPrivileges`, `exec.go:100-119`); the plan says the filter is the command helper's and that `ctl mount` and the daemon are outside it | §6.2.2, §6.1 (B1b.10), §6.10, §2.2 |
| 15 | Minor | F5 and F10 are still untraced | **Resolved in the plan.** The coordinator supplied both; each item of F5 is traced to B1b's answer and to where it lands, and F10 is recorded as satisfied by the sequence | §8 |
| 16 | Minor | C7 is answered and should be closed; a local directory is shared across sessions by path | **Resolved in the plan.** C7 is closed with the ruling. Local directories are kept per worktree, under a key the runner sends. What stays behind on the volume is for the guide (DOCS) | §7 C7, §6.2.3, §6.2.2 step 9, §6.8.5 |
| 17 | Minor | One slow request can stop the id window | **Resolved in the plan.** The table and the floor cover mutating requests only, so a read or a TREE never holds the floor; the window is a cap of 128 entries. A spec case is added | §6.4.2, §6.4.6 |
| 18 | Minor | A file id can be reused | **Resolved in the plan.** The file id includes the birth time where the file system gives one; the case that remains without one is stated | §6.3.3 |
| 19 | Minor | Path operations fail on a stale id | **Resolved in the plan.** After `ESTALE`, the daemon sends a request that names a path once more under a new id; one on an open handle is passed on | §6.3.7, §6.11 (SUP) |
| 20 | Minor | FSYNC has no limit of its own | **Resolved in the plan.** A bucket of its own: 20 a second, bursts of 40 | §4, §6.7.5 |
| 21 | Minor | A standing mount comes back after a runner restart but not after L or a dead daemon | **Resolved in the plan.** One rule for all three: made again, at most 3 times in 10 minutes. The limits say a runner update ends mounts. The Mac runner's unexplained shutdown after a deploy is a note for WALK | §6.4.5, §6.5, §6.12, §6.11 (WALK) |
| 22 | Minor | Smaller gaps: the rendezvous socket's unauthenticated connections; READDIR at offset 0; the nested-create burst | **Resolved in the plan.** At most 4 unproven connections, timed out at 5 and 10 s; a READDIR at offset 0 lists anew; the watcher adds the watch before it lists, and the burst is in `TestMountChangeStream` | §6.5, §6.3.4, §6.7.9, §6.11 (RUN, SUP) |
| 23 | Minor | An unmeasured lever inside F6: compressing kind-4 payloads on the relay | **Recorded, not adopted.** The relay runs without compression (`sandbox-exec.ts:555`). No spike measured it, the spikes' writes were zeros, and the review says it changes no verdict. It is not in any build task; if someone measures it later, the cold-read floor of §6.8.3 is the figure it would move | This row |

**The thresholds, as the review states them and this plan records them** (§6.8.3, §6.10):

| Spike | Cloud session | Registered Mac |
| --- | --- | --- |
| B1a: the relay's latency and throughput measured | Met: p95 22.08 ms idle | Met: p95 36.06 ms idle |
| B1a: the restart stall measured, and a reattach designed for it | Met: reattach 0.08–0.21 s, next frame 0.30–1.05 s; L = 60 s | Met: the same range |
| B1b: every yes/no item answered | Met; invalidation "no" is not a fail, and the bound is §6.3.8's | The same |
| B1c: `grep -r` over one package, cold | **Missed, accepted by the owner as a stated limit:** 13.3× | Met: 12.2× |
| B1c: `go build`, cache and binary on the volume | Met: 1.3× | Met: 1.0× |
| B1c: 5,000 small files | **Missed, accepted by the owner as a stated limit:** 364 s | **Missed, accepted by the owner as a stated limit:** 570 s |
| B1c: 500 MB sequential write | **Missed, accepted by the owner as a stated limit:** 7.8× | Met: 11.9× |

**What this resolution rests on, and what it did not do.**

- Nothing was run or measured for it. The rules added for finding 2 (the settle window, the sweep, what an event
  does to cached contents) are reasoned from how the file systems stamp files and how the watchers report; the specs
  of §6.11 are what tests them.
- Three figures are targets set here, not measurements: 512 bytes an entry for the tree, a wait of at most 2 s under
  a burst, and the sweep's 120 s. If a build task's spec cannot hold one, the measured figure replaces it here and in
  §6.12, through the coordinator.
- **No finding needs a further decision from the owner.** Two readings made here are the coordinator's to check:
  that the exceptions to the 2 s bound (§6.3.8) are within what criterion 3 means by "the staleness bound v3
  states"; and that the owner's ruling on the auto-commit covers the released-session save and not a commit asked
  for through Orbit (§6.7.10).
