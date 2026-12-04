# Sandboxes v1.1: a read-write mount of the session's worktree — plan

**Status:** draft **v3, parts 1 and 2** (2026-12-04), for project "Sandboxes v1.1: read-write FUSE mount of the
session's worktree". The owner confirmed S22's text as written (§1.1; ruling `358cUgJGlWXqhSAHfLmWE`) and answered
C1–C5 (§7). Part 1 holds the decision, the threat model, the escape-case table, the runner's bounds and the per-OS
semantics. **Part 2** (§6) holds the protocol, the lifecycle and the design. After spike B1b showed a design that sends
every request to the runner far over the thresholds, the owner kept FUSE and asked for an architecture that cuts round
trips (ruling `358heNT0EXWWZQnZj9lfH`): §6.3.6–§6.3.8 and §6.8 give it, and spike B1c (§6.9) prototypes it. Fable 5.2
then reviews v3 with the B1a, B1b and B1c reports in hand.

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

**Numbering.** `docs/sandbox-design.md` on `main` already uses S22 (the kept limit, 2026-12-04) and S23–S25. The
project and its criteria call this decision S22, so this plan does too. When the docs task writes it into
`sandbox-design.md` (project criterion 5) it needs the next free number, **S26**, unless the owner says otherwise (§7,
C1).

### 1.1 The text for the owner to confirm

> **S22 — Getting code in, with a mount (amends S3).** As S3 (`seed: checkout` at create, `orbit sandbox cp` both
> ways), and also a **mount**: a session can mount its own worktree into a sandbox, at `/mnt/worktree`. Commands in
> the sandbox then read and write the worktree's files directly, on the session's runner, over the sandbox's exec
> connection. It is not a copy and not a sync.
>
> - **Opt-in (a).** Off by default. A session turns it on per sandbox or per call, read-write or read-only.
> - **What it shows (f).** Every file and directory in the worktree, ignored files included, except `.git` at any depth
>   and any repository inside the worktree, which it does not show at all. A per-mount exclude list can hide more.
>   Nothing outside the worktree can be reached through it.
> - **What it cannot change (b).** Engine and agent configuration is read-only through the mount: `.claude/`,
>   `.mcp.json`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `AGENTS.override.md`, `GEMINI.md`, `.agents/`,
>   `.codex/`, `.cursor/`, `.cursorrules`, `.gemini/`, `.kimi/`, `.kimi-code/`, `.opencode/`, `opencode.json`,
>   `opencode.jsonc`, `.dsh/`, `.antigravity/`, `.orbit/`; git hooks and git's own files (`.husky/`, `.githooks/`,
>   the repository's hooks directory, `.gitmodules`); what runs when a folder is opened (`.envrc`, `.vscode/`,
>   `.idea/`, `.devcontainer/`, `.mise.toml`, `mise.toml`); and CI (`.github/workflows/`, `.github/actions/`,
>   `.gitlab-ci.yml`, `.circleci/`, `.buildkite/`, `azure-pipelines.yml`). These names are read-only at any depth and
>   in any spelling the runner's file system treats as the same name. The owner cannot lift this per mount.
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
>   also read by the session's agent, so it can carry instructions meant to steer the agent.
> - **Where.** From a Cloud session and from a registered Mac. A registered Windows machine refuses the mount, with
>   that reason, until the Windows runner is released.
> - **When it ends.** When the session unmounts it, when the sandbox stops, or when the session ends.
> - **Ruled out.** A mount of any directory other than the session's own worktree; a mount with no session (the
>   owner's own shell, S17); a mount of `.git`.

The tool descriptions (`sandbox_create`, the mount call) carry the "What this exposes" paragraph word for word.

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

## 2. Threat model

### 2.1 Who can reach the mount

| Who | How | Why |
| --- | --- | --- |
| Any process in the sandbox | It is a directory in the sandbox's root, and every command there runs as root | The mount's purpose |
| The image's own code, packages a command installs, anything fetched from the internet and run | Same | The sandbox reaches the public internet (S6) and runs any public image (S5) |
| **Every session of the account** | `orbit sandbox exec`, `bg_run {sandbox}` and `cp` on any sandbox of the account (S9) | A session's token is its runner's; no per-session boundary is enforceable |
| **The owner's web terminal** (v1.1, design §9) and the owner's CLI (S17) | The same exec WebSocket | The owner's own door |
| Another account | Nothing: every sandbox route is 404 | design §11 |

The mounting session is the only one whose runner serves the mount, and the only one whose worktree is exposed. Every
other session that reaches the sandbox reaches **that** session's worktree.

### 2.2 What a hostile root process in the sandbox can do

Assume the worst inside gVisor: root, with every capability the supervisor leaves a command (all but
`CAP_SYS_ADMIN`, design §4.3, `exec.go:103-121`), so `CAP_SYS_PTRACE` and `CAP_KILL` included.

- **Read and write everything the mount shows**, within §3's rules. That includes `.env` and any ignored file.
- **Delete it** (answer e): untracked and ignored files are gone; tracked files survive in git, but uncommitted changes
  to them do not. `.git` and the denied paths survive, since their unlinks are refused.
- **Kill the FUSE daemon.** The mount then answers `ENOTCONN` in the sandbox until it is detached and remounted.
- **Take its place.** After a kill, it can bind the daemon's socket name or speak on its stream; with ptrace it can read
  the daemon's memory, the per-mount secret included (whether gVisor lets it is B1b's isolation item; v3 assumes it
  can). So the daemon is **untrusted**: it may send any opcode, any name, any rate, any malformed frame.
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
are part 2 (§7).

## 3. The escape-case table

### 3.1 The walk, per OS

Every request names a path relative to the worktree's root (how node ids map to paths is part 2). The runner holds one
handle to the root, opened at mount, and records its device, file id, mount id (Linux) and final path. It never
builds an absolute path and hands it to the OS. Before any system call, a request passes the lexical checks of §3.3
and §3.4; then:

- **Linux** (kernel 5.6 or later; an older kernel refuses the mount with that reason). One call resolves the parent:
  `openat2(rootfd, parent, O_PATH|O_DIRECTORY|O_CLOEXEC, RESOLVE_BENEATH|RESOLVE_NO_SYMLINKS|RESOLVE_NO_MAGICLINKS|
  RESOLVE_NO_XDEV)`. The kernel walks it component by component and answers `ELOOP` at any symlink, `EXDEV` at any
  mount crossing (bind mounts of the same file system included, which `st_dev` alone would miss) and `EXDEV` at any
  escape. The last component is then used through the parent's handle with no-follow: `fstatat(…, AT_SYMLINK_NOFOLLOW)`
  first, then `openat2` of the name with `O_NOFOLLOW|O_NONBLOCK` and the same `resolve` flags, or `mkdirat`,
  `unlinkat`, `renameat2`, `symlinkat`, `fchmodat`, `utimensat(…, AT_SYMLINK_NOFOLLOW)` relative to the parent handle.
  A directory with the case-folding attribute (`FS_CASEFOLD_FL`) is refused like a mount crossing.
- **macOS** (11 or later). No `openat2`, so the runner walks itself: for each component,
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

- **`.git`**, a file (a worktree's `gitdir:` pointer) or a directory, at any depth, is **hidden**: left out of every
  listing, `ENOENT` on lookup and on any path through it. Making one (create, mkdir, symlink, rename to it) is
  `EACCES`.
- **An embedded repository** is a directory that is a git directory by git's own test: a `HEAD` file, an `objects`
  directory and a `refs` directory in it. An existing one is hidden as `.git` is. Making the third of the three in any
  directory (by create, mkdir or rename, names compared in canonical form) is `EACCES`, so the sandbox cannot build a
  bare repository whose `config` a runner-side git would obey.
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

| # | Case | Linux runner | macOS runner | Windows runner |
| --- | --- | --- | --- | --- |
| **`.git` and repositories** | | | | |
| E1 | `.git` at the root: lookup, listing | `ENOENT`; left out of `READDIR` (§3.4) | Same | Same |
| E2 | `.git` at any depth (`a/b/.git`), as a directory or a `gitdir:` file | `ENOENT`, left out | Same | Same |
| E3 | Any path through `.git` (`.git/hooks/pre-commit`, `a/.git/config`) | `ENOENT` at the `.git` component | Same | Same |
| E4 | Making `.git` (create, mkdir, symlink, rename to it) at any depth | `EACCES` | Same | Same |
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
| E16 | A symlink met as an intermediate component (`link/x`; only a hostile daemon sends this, since the sandbox's kernel resolves links itself) | `ELOOP` (`RESOLVE_NO_SYMLINKS`) | `ELOOP` (`O_NOFOLLOW_ANY`) | `ELOOP` (reparse tag) |
| E17 | A symlink as the last component | Lookup answers it as a symlink (from `fstatat`, no follow); `READLINK` returns its target's bytes; the sandbox's kernel resolves the target inside the sandbox; an `OPEN` of it `ELOOP` | Same | Every reparse point, symlinks included, is `EACCES` at lookup: a Windows mount shows no symlinks |
| E18 | Creating a symlink whose target is absolute, or leaves the root when resolved lexically from the link's directory (`../../x` at depth 1) | `EPERM` | Same | `SYMLINK` is always `EPERM` |
| E19 | Creating an in-root symlink to, or through, `.git`, an embedded repository or a denied path, in any alias (`ln -s .git g`, `ln -s a/../.GIT/hooks h`, `ln -s .claude c`) | `EPERM` (the target passes §3.3 and §3.4 as a path) | Same | `EPERM` (E18) |
| E20 | An existing in-root symlink to `.git` (`g -> .git`), or an existing absolute or out-of-root one | Served as a link (E17); the sandbox resolves it in its own tree: `/mnt/worktree/.git` is `ENOENT`, `/etc/…` is the sandbox's own | Same | `EACCES` (E17) |
| E21 | Rename of an existing absolute or out-of-root symlink, or of a directory holding one | `EPERM` for the link; `EXDEV` for the directory (subtree walk). Unlink is allowed | Same | N/A as a link (E17); a directory holding a reparse point: `EXDEV` |
| E22 | A symlink swapped in mid-walk (a runner-side process renames a directory and puts a link at its name) | The single `openat2` sees either the directory or the link: `ELOOP`, never followed | Each component is opened by handle with `O_NOFOLLOW_ANY`: `ELOOP` | Each component's handle is checked for a reparse tag: `ELOOP` |
| **Reparse points and placeholders** | | | | |
| E23 | A junction or a volume mount point (`IO_REPARSE_TAG_MOUNT_POINT`) | N/A natively (no such object); a Linux NTFS mount is refused at mount (§5.1) | N/A natively | `ELOOP` on the way, `EACCES` as the last component; never traversed |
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

All proposed; part 2 and the B1a/B1b numbers may move them, never remove them. Counted and enforced by the runner per
mount, except the floor, which is per runner.

| Bound | Proposed | Answer past it | Why this number |
| --- | --- | --- | --- |
| **Free-space floor** (answer g) | Free space on the worktree's file system stays at or above **max(4 GiB, 5 % of its size)**. Read with `statfs` / `GetDiskFreeSpaceExW` at most once a second, and before any request that would add more than 64 MiB | `ENOSPC` for every growing request (write past EOF, create, mkdir, size-extending setattr, symlink); reads, deletes and shrinking writes go on | The runner's own git, job output, engine state and the turn-end commit need room; a Cloud runner's volume is shared with every session on it |
| **Growth cap** | Net growth of **10 GiB** per mount: the sum of the size changes of regular files it made or changed, plus 4 KiB per entry it created, minus what it freed; counted by logical size, so a sparse file counts at its full length | `EDQUOT` | Matches a sandbox's default disk (10 GiB, design §4.3): a mount cannot add more to the runner than the sandbox could hold itself |
| **Created entries** | **250,000** net entries per mount (created minus removed) | `EDQUOT` | A large `node_modules` is 100,000–200,000 entries; answer f's guidance keeps installs off Mac and Windows mounts, but a Cloud worktree may need one |
| **Name length** | **255 bytes** per component (UTF-8) | `ENAMETOOLONG` | Linux `NAME_MAX`; 255 bytes is never more than NTFS's or APFS's 255 units |
| **Path length** | Full path on the runner: **4,095 bytes** on Linux; **1,023 bytes** on macOS; **259 UTF-16 units** on Windows, **4,095** when the repository sets `core.longpaths` | `ENAMETOOLONG` | Each OS's own `PATH_MAX`, so the runner's git and the engine, which use full paths, can still reach every file the sandbox makes; git for Windows without `core.longpaths` stops at `MAX_PATH` |
| **Depth** | **64** components | `ENAMETOOLONG` | Deeper than any real tree; bounds the walk's cost per request |
| **Operations per second** | **1,000/s** per mount sustained, bursts of **2,000** (token bucket); at most **32** requests in flight | Delayed, never refused | At B1a's expected 10–50 ms round trip, 32 in flight cannot exceed 3,200/s; 1,000/s keeps one sandbox from taking a runner's disk from its sessions |
| **Bytes per second** | Writes **64 MiB/s** and reads **128 MiB/s** per mount; per runner across all its mounts, **128 MiB/s** and **256 MiB/s** | Delayed, never refused | B1b's 500 MB sequential write must finish within 5× its time on the sandbox volume, which needs well over 20 MiB/s; a runner's disk is Ceph RBD on HDD (design §1) |
| **Directory rename walk** | **10,000** entries | `EXDEV` (§3.4) | `mv` falls back to copy and delete, which the other bounds meter |
| **Entries per listing** (part 2) | **100,000** per directory | `EFBIG` when the directory is opened | Bounds one listing's memory on the runner and in the daemon (§6.3.5) |
| **Files read per request** (moved by part 2) | One, except BULKREAD: at most **256** files of at most 256 KiB, **4 MiB** in all, each file counted as one operation against the rate; and TREE, at mount and per rescan: at most **500,000** entries, its bytes counted against the read rate | — | Directory read-ahead and the tree at mount keep reads off the round trip (§6.3.7); the caps keep one request from amplifying past them |

The counts are the runner's, kept in memory for the mount's life. Whether they survive a runner restart (they bound a
mount that the restart ends anyway, F6) is part 2's.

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
cached, and prefetch (§6.3.6–§6.3.8). §6.8 counts the round trips that remain, predicts each workload from a Cloud
session and from the Mac, puts a number on write-behind for the owner, and states the `mmap` limit and its workaround.
Spike B1c (§6.9) prototypes the design and settles each performance fork; §6.10 lists every fork with its fallback.
**This task measured nothing:** B1a's and B1b's figures are theirs, and §6.8's predictions are arithmetic on them.

### 6.1 Spike items, as this plan cites them

The spike tasks list their items in prose; this plan numbers them so that each fork can name one. B1a measured from a
Cloud session (`orbit-ws02`) and from the registered Mac, on .3 (task `358aLr4S9Vo3DY7q7JhoZ`, report
`358hnFIBcMWw7svWBKZa8`). B1b ran in the lab under gVisor release-20261123.2 with the same runsc flags as .3 (task
`358aLr6V6rvVxCZHotGPI`, report `358hWiXHmy1FdkoL4vLN2`). B1c's items are §6.9's.

| Item | What it measured | Answer | Where this plan uses it |
| --- | --- | --- | --- |
| B1a.1 | The idle round trip through the relay, 1,000 samples | Cloud: median 11.37 ms, **p95 22.08 ms**, p99 42.84 ms. Mac: 21.15, **36.06**, 39.57 ms | The latency profiles (§6.8.3, §6.9) |
| B1a.2 | The round trip with 16 requests in flight beside bulk transfers | Cloud: 45.88 / 173.76 / 360.67 ms. Mac: 41.23 / 85.07 / 271.50 ms (median / p95 / p99) | One stream or two (§6.3.1, B1c.9) |
| B1a.3 | Throughput each way at 4 KiB, 64 KiB and 1 MiB frames, in MB/s | Runner to sandbox: Cloud 34.1 / 38.4 / 33.8, Mac 27.8 / 49.6 / 46.9. Sandbox to runner: Cloud 46.4 / 43.8 / 47.7, Mac 14.3 / 28.6 / 28.9 | The transfer terms (§6.8.3, §6.9) |
| B1a.4 | The stall across an apiserver restart | Not measured yet: it waits for a scheduled deploy (task `358howE6d2O965E0VC2RY`) | The reattach limit L (§6.5) |
| B1b.1 | A FUSE mount by a process `pods/exec` started | Yes. gVisor's INIT offers only `ATOMIC_O_TRUNC`, `BIG_WRITES` and `MAX_PAGES` | §6.2.2, §6.3.4 |
| B1b.2 | Every write opcode | Yes, except `RENAME_EXCHANGE` (`EINVAL`), FALLOCATE's KEEP_SIZE and PUNCH_HOLE, and `O_TMPFILE` (`EOPNOTSUPP`), which gVisor refuses itself. `UTIME_NOW` arrives as a literal time, `RENAME_NOREPLACE` as a plain RENAME, and an `O_APPEND` write at gVisor's cached size. gVisor sends ACCESS | §6.3.4, §6.3.5 |
| B1b.3 | `FUSE_NOTIFY_INVAL_INODE` and `INVAL_ENTRY` | No: every notice gets `ENOENT`. gVisor caches positive entries and attributes for the timeouts the daemon returns, and no negative entries and no file data | §6.3.7, §6.3.8 |
| B1b.4 | Interrupts | Yes | §6.4.4 |
| B1b.5 | Shared writable `mmap` with `msync`, with and without `direct_io` | No: every `mmap` of a FUSE file is `ENOSYS`, so a binary on the mount cannot run | §6.8.5 |
| B1b.6 | Whether gVisor honours max_write and the writeback cache | max_write up to 1 MiB; no writeback cache: each `write(2)` is a request, sent only after the last one's reply | §6.3.6 |
| B1b.7 | A stalled backend while writing twice the Pod's memory limit; the writer on `SIGKILL`; a stop within stopGrace | Blocks, not `OOMKilled`; the writer is gone within 100 ms; stops took 3.2–4.4 s | §6.4.4, §6.6.5, §6.6.6 |
| B1b.8 | The daemon outliving its `pods/exec` session; a dead daemon's mount detached and remounted | Yes; yes | §6.2.2, §6.5 |
| B1b.9 | Whether a command can ptrace the daemon or open `/proc/<daemon>/fd` | No; it can signal the daemon | §6.5 |
| B1b.10 | Whether a v1 command can already `unshare` and mount | No, but only because of the chroot; the owner ruled a seccomp seal and a spec in the v1 project (`358hensTVWT1yWl1L0wYL`) | §6.2.2 |
| B1b.11 | The four workloads through a prototype that sends every request across, at 1, 10, 50 and 150 ms | At 1 ms: `grep -r` 55×, 5,000 files over 164×, the 500 MB write 3.3×, `go build` failed (cmd/go's mapped module index) and took 4.5× with that index off. About 9–10 round trips per file created | §6.8 |

### 6.2 Shape (task section 1)

#### 6.2.1 The pieces

```
the session's runner (a Cloud runner, or a registered Mac)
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
  commands do not (`PR_CAPBSET_DROP`, `exec.go:96`). The control socket (`@orbit-sandbox-init`, `serve.go:28`, no
  peer check) gains no operation: `mount`, `mount-attach` and `unmount` are `ctl` subcommands that do their work in
  the `ctl` process and never ask PID 1, so a command that dials the socket and names any of them gets "unknown op" (a
  supervisor spec, §6.11).
- **`ctl mount <id> [--read-only]`, in order:**
  1. Read the OPEN message (§6.3.2) from stdin: K (32 random bytes from the runner), the mode, t_k (§6.3.7), L
     (§6.5), max_write (§6.3.6), the exclude and local lists (§6.2.3) and the runner's clock.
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
     sandbox's root (B1c.11 checks it); a binary on the mount cannot run whatever the flag, since gVisor refuses every
     `mmap` of a FUSE file (B1b.5, §6.8.5).
  7. Read `/proc/self/mountinfo` (parsed as `unpack.go:96` already does) and check that the new FUSE mount sits at
     `/mnt/worktree`. A command could swap the target between steps 5 and 6; then the mount is detached and the call
     fails. The swap could only move the mount elsewhere inside the sandbox's own root, which root in the sandbox can
     change anyway.
  8. Pass the FUSE descriptor to the daemon over fd 3 (`SCM_RIGHTS`), then K and the parameters. The daemon answers
     gVisor's INIT and starts loading the tree (§6.3.7); from here `ctl` relays (§6.3.1) until stdin ends.
  9. **Local directories** (§6.8.5), each in turn: check by `lstat`, component by component, that the source
     (`/var/lib/orbit-mount/local/<path>` in the root, made 0755 when missing) and the target inside the mount (which
     the daemon shows as an empty directory of its own) are real directories; `mount(source, target, NULL, MS_BIND,
     NULL)`; check `/proc/self/mountinfo` as in step 7. A failure detaches what this call mounted, ends the daemon and
     fails the call.
  10. Answer `{"mounted": …}` on the control kind when the daemon reports the tree loaded, or after 30 s, whichever
      comes first (§6.3.7).
- **The daemon outlives `ctl`** (B1b.8: yes). When the exec stream ends (an apiserver deploy ends every `pods/exec`
  stream it holds), `ctl` exits and the daemon, in a session of its own, becomes an orphan, which PID 1 reaps
  (`serve.go:216-233`) and never counts (§6.6.1). B1b's daemon survived its `kubectl exec`, was adopted by PID 1 and
  went on serving.
- **`unshare` (B1b.10).** A v1 command cannot `unshare` or mount today, but only because it is chrooted: v1's own
  helper, chrooted to the Pod's `/` instead, could make a user namespace and mount there despite the `PR_CAPBSET_DROP`
  at `exec.go:96`. The owner ruled to seal it with seccomp and pin it with a spec (`358hensTVWT1yWl1L0wYL`); that is
  the v1 project's work. Nothing here depends on it: such a mount would live in the command's own namespace and could
  neither replace nor reach `/mnt/worktree` in the sandbox's, and no rule on the runner depends on who mounted (§2.3).

#### 6.2.3 How a mount is asked for (answers a, c, f)

- **Off by default** (answer a). Without one of the inputs below there is no mount.
- **Per sandbox: a standing mount.** `sandbox_create` takes `mount` (`"read-write"` or `"read-only"`),
  `mountExclude` (patterns, below) and `mountLocal` (local directories, below); `sandbox_wake` takes the same three,
  since a wake does not bring a mount back (it ends with the run, §6.6.4); `sandbox_mount {id, readOnly?, exclude?,
  local?}` mounts a running sandbox, and `sandbox_unmount {id}` ends the mount. In the CLI: `orbit sandbox mount <id>
  [--read-only] [--exclude PATTERN]… [--local DIR]…` and `orbit sandbox unmount <id>`. `sandbox_list` shows each
  sandbox's mount: the session, the mode, since when.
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
  path through it, `EACCES` on making it. The guide's example for a Mac or Windows runner:
  `["node_modules/", ".venv/", "target/"]`.
- **Local directories** (§6.8.5): up to 16 directory paths relative to the worktree's root, each passing §3.3's rules
  and none the root itself, given at mount and fixed for the mount's life. The runner treats each like an excluded
  path; in the sandbox, the directory there is the sandbox's own, on its volume, and nothing in it reaches the runner.
- **A Windows runner** refuses every mount with "Mounts from a Windows machine wait for the Windows runner's release."
  until then (criterion 4).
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
   per frame. Kind 3 (control) stays `ctl`'s own: `mounted`, and the end with its reason. The relay never logs a kind-4
   payload, since OPEN carries K.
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
  **Settled by B1c.9. Fallback:** a second exec attachment for READ, BULKREAD and WRITE data, so that a mount holds
  two of the sandbox's 8 (§6.6.3). Generations keep cached contents right whichever stream arrives first (§6.3.7).
  The id table's rules 1 and 5 (§6.4.2) rest on one ordered stream, so they then change: a lower id that arrives late
  on the other stream is new (rule 5), and a non-mutating request that arrives below the floor is ignored (rule 1),
  since only a request the daemon gave up can do that; a mutating one below the floor stays a protocol error.

#### 6.3.2 Messages

Each message opens with a 40-byte header, integers big-endian as in the supervisor's frames:

| Field | Size | Meaning |
| --- | --- | --- |
| type | u8 | OPEN, READY, REQUEST, REPLY, CHANGE, TRUST, MODE, BARRIER, CANCEL, HELLO, PROVE, ACCEPT, REFUSE, PING, PONG, END |
| version | u8 | 1; any other value ends the mount |
| op | u16 | the operation (§6.3.5), on REQUEST and REPLY |
| flags | u32 | per type and op; MORE on a REPLY with chunks still to come |
| id | u64 | the request id (REQUEST, REPLY, CANCEL; §6.4.2); the barrier's id (BARRIER); the attach epoch (HELLO, PROVE, ACCEPT; §6.5) |
| floor | u64 | the daemon's floor (§6.4.2), on every message the daemon sends |
| seq | u64 | on CHANGE and TRUST, its number in the change stream; on every message the daemon sends, the last one it applied (§6.3.8) |

The body is binary, per type and op. A path travels as its components, never joined: a count (at most 64), then each
component as a u8 length (1–255) and its bytes, so a path costs at most 16,385 bytes. A WRITE's data is raw bytes. The
protocol task (§6.11, P) fixes every layout and ships golden vectors that the supervisor's and the runner's specs both
read: they are separate Go modules, so the vectors keep them in step.

| Type | Direction | Body |
| --- | --- | --- |
| OPEN | runner → daemon, the first message of `mount` | K, mode, t_k, L, max_write, the exclude and local lists, the runner's clock t1 |
| READY | daemon → runner | the daemon's clock at receipt (t2) and at sending (t3) (§6.7.8) |
| REQUEST, REPLY | daemon → runner, runner → daemon | §6.3.5; a REPLY carries a Linux errno (0 on success) and the op's body |
| CHANGE | runner → daemon | a batch of changes: for each path, its attributes, generation and a link's target, or "gone" (§6.3.8) |
| TRUST | runner → daemon | a subtree the runner can no longer vouch for, or can again (§6.3.8) |
| MODE | runner → daemon | whether the runner's mode gate refuses writes now (§6.7.4); a hint |
| BARRIER | runner → daemon, and back with the same id | §6.3.8 |
| CANCEL | daemon → runner | §6.4.4 |
| HELLO, PROVE, ACCEPT, REFUSE | both | the reattach handshake (§6.5) |
| PING, PONG | daemon → runner, and back | freshness and liveness: PING carries the daemon's clock, and PONG returns it once the runner's watcher is drained (§6.3.8, §6.5) |
| END | both | the mount is over, with a reason |

A message the runner cannot parse, a field out of range, a path that breaks §3.3's lexical rules, an unknown type or
op: the runner answers nothing more, ends the mount (row E35) and logs why.

#### 6.3.3 Nodes, paths and generations

Node ids are the daemon's, as in v2: it keeps node → (parent, name, file id, generation), and FORGET drops a node. Each
request names the path as components from the worktree's root, with the **file id** the daemon expects there (from its
tree, §6.3.7); the runner never sees a node id. The runner walks the path (§3.1) and compares the object's
file id (device and inode on Linux and macOS, `FileIdInfo` on Windows) with the expected one: a mismatch is `ESTALE`,
and nothing is applied. So a write meant for a file that a runner-side tool has since replaced (an editor's atomic
save, `git checkout`) fails instead of landing in the new file. This is not E44's check, which compares a handle with
the `fstatat` just before it inside one request; this one compares with what the daemon saw earlier.

A **generation** is (file id, size, mtime ns, ctime ns), as in v2, and every attribute the runner returns carries one.
v2 answered `ESTALE` to any READ whose generation had changed; with writers on both sides, that fails every read of a
file a runner-side tool is appending to. v3 checks the file id only, serves the read and returns the current
generation, which tells the daemon whether its cached contents still hold (§6.3.7).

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
| ACCESS | daemon | gVisor sends it (B1b.2: 92 during one probe's run). From the cached mode: 0, `EACCES` for `X_OK` on a file without an exec bit, `EROFS` for `W_OK` on a read-only mount |
| READLINK | daemon, from the tree (a link's target travels with its entry) | the target's bytes (E17) |
| OPEN | daemon; with `O_TRUNC`, runner OPEN (mutating) | the handle notes `O_APPEND`; an open for writing is `EROFS` while the last MODE says the runner refuses writes (a hint: the runner refuses each write anyway, E43) |
| READ | daemon, from the cached contents; on a miss, runner READ or BULKREAD (§6.3.7) | up to the application's read size |
| WRITE | runner WRITE | applied before the reply (§6.3.6) |
| CREATE | runner CREATE | the runner's answer (E4, E6, E31–E33, E40, E46, E47) |
| MKNOD | a regular file: runner CREATE without opening; any other type: daemon | `EPERM` for FIFOs, sockets and devices (E30) |
| MKDIR, UNLINK, RMDIR, SYMLINK | runner MKDIR, UNLINK, RMDIR, SYMLINK | SYMLINK: E18, E19; `EPERM` on Windows |
| RENAME, RENAME2 | runner RENAME, flags 0 | gVisor checks `RENAME_NOREPLACE` against its own view and sends a plain RENAME (B1b.2), so a name the runner made within the staleness bound (§6.3.8) can be replaced; the guide says so. `RENAME_EXCHANGE` and `RENAME_WHITEOUT` are `EINVAL` from gVisor and never sent |
| LINK | daemon | `EPERM` (E26); the runner has no LINK operation |
| SETATTR | runner SETATTR | size, mode, atime, mtime. A time of 0x3fffffff ns is `UTIME_NOW`, which gVisor passes as a literal time (B1b.2), and means the runner's now; 0x3ffffffe (`UTIME_OMIT`) leaves that time alone. Owner or group `EPERM` (E41) |
| STATFS | daemon, from the runner's last STATFS, fetched again when over 5 s old | what the floor and the mount's caps leave (§6.7.5) |
| FLUSH, RELEASE | daemon | 0: the runner holds no handle (§5.5), and no write is ever held back (F6) |
| FSYNC, FSYNCDIR | runner FSYNC, FSYNCDIR | `fsync` or `fdatasync` (Linux), `F_FULLFSYNC` (macOS), `FlushFileBuffers` (Windows); FSYNCDIR is 0 on Windows |
| OPENDIR, READDIR, RELEASEDIR | daemon, from the tree; first a runner LISTDIR for a directory not loaded | the directory as the tree holds it at the open |
| SETXATTR, GETXATTR, LISTXATTR, REMOVEXATTR | daemon | `EOPNOTSUPP` (E42); the runner has no xattr operation |
| FALLOCATE | daemon | `EOPNOTSUPP` (E45); gVisor refuses KEEP_SIZE and PUNCH_HOLE itself (B1b.2) |
| INTERRUPT | daemon | §6.4.4 |
| IOCTL | daemon | `ENOTTY` |
| TMPFILE, GETLK, SETLK, SETLKW, POLL, BMAP, LSEEK, COPY_FILE_RANGE, SETUPMAPPING, REMOVEMAPPING, SYNCFS, STATX, and any other | daemon | `ENOSYS`. gVisor refuses `O_TMPFILE` itself, offers no locks, and turns `copy_file_range` into READ and WRITE (B1b.2) |
| NOTIFY_REPLY | daemon | ignored: the daemon never asks for one |

B1b.2 settled which write opcodes gVisor sends. The three it refuses (`RENAME_EXCHANGE`, FALLOCATE's other modes,
`O_TMPFILE`) fail in the sandbox with gVisor's error, and the guide names them; none of the opcodes the mount cannot do
without is missing.

#### 6.3.5 The runner's operations

Nineteen, and nothing else. A request names a path (components) and, where the object exists, the file id it expects
(§6.3.3). The runner also sends, unasked, the change stream (CHANGE, TRUST, MODE, BARRIER; §6.3.8), none of which
changes anything.

| Op | Mutating | Request | Reply |
| --- | --- | --- | --- |
| TREE | no | path: the root at mount, or a subtree to walk again | every entry the mount shows under it, with its attributes, generation and a link's target, in chunks of at most 1 MiB (MORE); at most 500,000 entries (§6.3.7) |
| LOOKUP | no | parent, name | attributes, generation |
| GETATTR | no | path | attributes, generation |
| READLINK | no | path | the target (at most 4,095 bytes) |
| LISTDIR | no | path | every entry with its attributes, in chunks of at most 1 MiB (MORE) |
| OPEN | only with `O_TRUNC` | path, `O_TRUNC` | attributes, generation |
| READ | no | path, offset, size (at most 1 MiB) | bytes, generation |
| BULKREAD | no | a directory, and up to 256 of its files, each with the file id and generation the daemon expects | each file's bytes and generation, at most 4 MiB in all, in chunks of at most 1 MiB (MORE); a file that changed, vanished or is over 256 KiB is left out and named |
| WRITE | yes | path, offset, data (at most max_write), append | count, generation before and after |
| CREATE | yes | parent, name, mode, exclusive | attributes, generation |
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
- **Listings** hold at most **100,000 entries**; LISTDIR or TREE of a larger directory answers `EFBIG` for it (a row
  of §4), and that directory is then refused at OPENDIR. The tree's budget (§6.3.7) bounds the daemon's memory.
- TREE and BULKREAD read more than one object per request; §4's "Files read per request" row bounds them.

#### 6.3.6 The write path and max_write

- **What gVisor does** (B1b.6, B1b.7): it never offers a writeback cache, so each `write(2)` becomes WRITE requests of
  at most max_write, and gVisor sends the next only after the reply to the last. It honours max_write up to 1 MiB. It
  keeps no page cache for a FUSE file's data and maps none (B1b.3, B1b.5). A stalled backend blocks the writer, with no
  growth in memory.
- **F6, as before:** the daemon answers a WRITE, like every mutating request, only after the runner's REPLY, and holds
  no data back. Nothing in the cache changes that.
- **max_write = 1 MiB.** A WRITE then carries up to 1 MiB plus its header and path, more than one frame, so it travels
  as two fragments (§6.3.1). A sequential writer moves 1 MiB per round trip plus the transfer: at B1a's figures,
  about 44 ms per MiB from a Cloud session and 72 ms from the Mac (§6.8.3). **Settled by B1c.6. Fallback:** 512 KiB,
  in one frame; the Mac's 500 MB write then predicts about 54 s (about 22×), over its bar.
- **What a write leaves in the cache:** the reply's attributes update the tree. When the reply's generation before
  the write is the one the daemon holds, the written bytes update the cached contents too (write-through); otherwise
  the cached contents are dropped.
- **The floor F6 sets:** a round trip per mutating request. A small file costs two (CREATE, then WRITE; its LOOKUP,
  GETATTR, FLUSH and RELEASE are answered in the sandbox), and a sequential write one per MiB. §6.8 gives what that
  costs at B1a's latencies and what write-behind would buy.

#### 6.3.7 The daemon's cache

- **What it holds.** The **tree**: every entry the mount shows, with its type, attributes, generation (§6.3.3) and a
  link's target. **Contents**: file bytes, by node and generation.
- **The tree at mount.** After READY the daemon sends TREE for the root, and the runner streams the worktree's entries,
  without hidden, excluded or local paths, up to **500,000** of them. Beyond that, directories are loaded when first
  used (one LISTDIR) and dropped least recently used. The runner starts its watcher before it walks (§6.3.8), so no
  change during the walk is missed. `ctl mount` reports the mount once the tree is in, or after 30 s with the rest
  loaded on use (§6.2.2).
- **Answered from the tree, with no round trip:** LOOKUP (of absent names too), GETATTR, ACCESS, READLINK, OPENDIR
  and READDIR, OPEN (except with `O_TRUNC`), FLUSH and RELEASE; STATFS from a copy at most 5 s old (§6.3.4).
- **What gVisor caches on top** (B1b.3): positive entries and attributes, for the timeouts the daemon returns, which it
  cannot shorten afterwards (no notices); no negative entries and no file data, so every `read(2)` reaches the daemon.
  The daemon returns **t_k = 1 s**. **Settled by B1c.1 and B1c.7. Fallback:** up to 5 s, which raises the bound by as
  much (§6.3.8), if B1c.1 shows that each request the daemon answers costs enough to matter.
- **Contents.** READ is answered from memory. On a miss:
  - for a file of at most 256 KiB, **BULKREAD** of every uncached file of at most 256 KiB in its directory, up to 256
    files and 4 MiB a request: the first read in a directory brings its neighbours, which `grep -r` and `go build`
    read next;
  - for a larger file, READ of 1 MiB at the offset and, while reads stay sequential, up to 8 MiB ahead, at most 4
    requests in flight. Files over 8 MiB are not kept whole.

  **Settled by B1c.5. Fallback,** if cold reads still miss their bar: after the tree, a background prefetch of every
  file of at most 256 KiB, breadth-first, within the contents budget and §4's read rate.
- **Budgets.** The tree: at most 500,000 entries and 1/16 of the Pod's memory limit. Contents: at most 1/16 of the
  limit and 512 MiB (256 MiB at v1's default 4 GiB). The least recently used goes first. **Settled by B1c.8.
  Fallback:** half of each, with B1c.8's hit rates.
- **Prefetch makes way for processes.** TREE, LISTDIR loads, BULKREAD and read-ahead hold at most 16 of the 32
  requests in the runner's hands (§6.4.3), and BULKREAD and read-ahead at most **8 MiB** of replies still to come, so
  a process's own request never queues behind more than 16 of them, nor behind more than about 250 ms of their bytes
  from a Cloud session (180 ms from the Mac, at B1a.3's rates). 8 MiB is well over what the link holds in flight (at
  B1a.2's loaded p95, about 6 MB from a Cloud session), so the cap does not slow prefetch. **Settled by B1c.9.
  Fallback:** 4 MiB.
- **Mutations are never answered from the cache.** They go to the runner (§6.3.6), and their replies update it. A
  reply of `ESTALE` (the runner replaced the object before its change arrived) refreshes that node from the reply and
  is passed on.
- **The cache enforces nothing** (F8, §2.3). Hidden names never enter it, because the runner never sends them, and
  every mutation is checked on the runner. A daemon that lies harms only what the sandbox sees.

#### 6.3.8 The change stream and the staleness bound

- **The runner watches the worktree** for the mount's life (§6.7.9): inotify on Linux, FSEvents on macOS,
  `ReadDirectoryChangesW` on Windows. Notices cannot reach gVisor's kernel (B1b.3), so the changes go to the daemon.
- **CHANGE.** For each path a watcher event names, the runner reads the object again through its walk (§3.1) and sends
  its attributes, generation and a link's target, or "gone"; a new directory brings its subtree. It never sends a
  hidden, excluded or local path. Changes are coalesced per path, sent at most 10 ms after the event in batches of at
  most 64 KiB, and numbered (seq, §6.3.2). The sandbox's own changes come back too; they carry the generation the
  daemon already holds, so they change nothing.
- **Applying one.** The daemon updates the tree. A new generation drops the cached contents, so the next read gets the
  new bytes, in a file already open too. A gone entry answers `ENOENT` from then on; a handle still open on it reads
  what is cached, else `ESTALE`.
- **When the runner cannot vouch for a subtree** (inotify's queue overflowed or its watch limit was reached; FSEvents
  asked for a rescan or dropped events; Windows' buffer overflowed), it sends TRUST {subtree, off}. The daemon then
  sends every request under that subtree to the runner (LOOKUP, GETATTR, LISTDIR, READ), as a per-request design
  would, until the runner has walked it again, sent the differences and TRUST {subtree, on}. Slower, never staler.
- **Freshness.** Every 250 ms the daemon sends PING with its own clock. The runner drains its watcher (as for the
  barrier, below), sends the CHANGE that yields, then PONG with the same clock, all on the ordered stream. So when the
  PONG of a PING sent at time P arrives, every change that finished on the runner before P is in the daemon's tree.
  The daemon answers from its tree and contents only within **750 ms** of the newest P it holds a PONG for. Past that
  (a stream stalled, slow or lost), each such request waits until a PONG brings the view back within 750 ms, or the
  reattach (§6.5), or `EIO` at L (§6.4.5). On a working stream the newest answered P is at most the 250 ms between
  PINGs plus a round trip old: about 610 ms at B1a.2's loaded p99 from a Cloud session (360.67 ms), so nothing waits.
  No clock is compared across the link: P and the 750 ms are both read on the daemon's clock.
- **Across a reattach** (§6.5): the runner keeps the last 100,000 changes or 16 MiB, whichever is less, and resends
  those after the daemon's seq; if they are gone, it sends TRUST {root, off} and walks again. Until then, freshness
  holds the daemon's answers as above.
- **MODE** tells the daemon when the runner's gate (§6.7.4) starts or stops refusing writes, so an open for writing
  fails at the open. The runner still refuses each mutation itself.

**The bound criterion 3 uses:**

> A change that finished on the runner is seen by every process in the sandbox within **2 s**: by a lookup, a
> listing, a `stat`, an open, and a read of a file it already has open. While part of the tree is being walked again,
> that part is answered by round trips and the bound holds; while the relay is down or stalled, requests wait rather
> than being answered stale. A command the mounting session starts sees every change that finished before it started.

- **Where 2 s comes from.** The daemon answers from a view at most 750 ms old (freshness, above), and gVisor may serve
  an entry or attributes for t_k (1 s) after the daemon gave them: 1.75 s in all, once the runner's watcher has
  reported the change. inotify reports at once, and the drain before each PONG flushes FSEvents' 50 ms latency
  (`FSEventStreamFlushSync`). So 1.75 s, stated as 2 s. On a working stream the view lags much less, by the batching
  (10 ms) and half a round trip (at B1a.1's p95, 11 ms from a Cloud session and 18 ms from the Mac; about 87 and 43 ms
  beside bulk transfers, B1a.2), so a change usually shows within t_k and a tenth of a second. **Settled by B1c.7**
  (the worst case in the lab, with inotify, at both profiles) **and RUN-MAC's spec** of FSEvents' delay on a Mac
  (§6.11). **Fallback:** the bound becomes the worst case measured, rounded up to the next second.
- **The barrier.** Before the runner starts a command in that sandbox for the mounting session (`bg_run {sandbox}`, or
  `orbit sandbox exec`, which asks the job service), it drains its watcher (Linux reads the inotify queue until it is
  empty; macOS calls `FSEventStreamFlushSync`; Windows reads the pending buffer), sends the resulting CHANGE and then
  BARRIER on the ordered stream, and waits for the answer. The daemon applies the changes, then waits until gVisor can
  no longer hold an entry or attributes older than them: for each node it records until when gVisor may serve the last
  answer it gave, and it waits for the latest such time among the changed nodes, at most t_k. Usually there is nothing
  to wait for, since the sandbox rarely looked at a file in the second before the agent changed it. Then it answers
  BARRIER. The cost is one round trip, plus at most t_k. Commands of other sessions and the owner's terminal do not
  pass through this runner; for them the bound is 2 s.

### 6.4 At most once (task section 3, F6)

#### 6.4.1 What an answer means

- **No write-behind.** The daemon answers the sandbox's kernel only after the runner's REPLY, for every request that
  goes to the runner, and the kernel's writeback cache is never negotiated (§6.3.6).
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
- **Floor.** Every message the daemon sends carries its floor: the lowest id it still waits on. Every id below it was
  answered and handed to the kernel, or given up (§6.4.4), so the runner may forget it.
- **Window.** The daemon never sends an id at or past floor + 128; the runner treats one as a protocol error. With at
  most 32 requests in flight (§4), the table never holds more than 128 entries.
- **The table**, per mount, in the runner's memory: id → state (in progress or done), a SHA-256 digest of the request,
  and for a mutating request its reply (an errno and attributes, a few hundred bytes; never data).
- **On each REQUEST:**
  1. An id below the floor: protocol error, and the mount ends.
  2. An id in the table with the same digest: if done, the stored reply (a non-mutating request is run again instead:
     it changes nothing, and its reply may be large); if in progress, the reply goes out when it is ready, on whatever
     stream is attached then.
  3. An id in the table with another digest: protocol error.
  4. An id above every id seen: new. Entered as in progress; rate-limited, checked and applied (§6.7.2); entered as
     done with its reply; answered.
  5. An id above the floor, not above the highest seen and not in the table: protocol error. One ordered stream and an
     in-order resend cannot produce it.
- Entries below the floor are dropped as the floor moves.

#### 6.4.3 The bounded queue

- The daemon keeps at most **32** requests in the runner's hands (§4), at most 16 of them prefetch (§6.3.7), and at
  most **32** more waiting; at most 8 of those in the runner's hands and 8 of those waiting carry WRITE data. Past that
  it stops reading `/dev/fuse`, and further requests wait in the sandbox's kernel, where a signal still ends them,
  since they never reached the daemon. Its memory for requests is then at most 16 × (1 MiB + 17 KiB) of data and 48
  small requests: about 17 MiB.
- The runner works on at most 32 requests at once and reads no further frame while it has 32, so a flood waits in the
  relay's TCP windows, not in anyone's memory.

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
  apiserver (`op=unmount`, §6.6.4), which ends the daemon: its waiting requests get `EIO` at once instead of after L. A
  standing mount is then made again, as a new mount with a new id and K; a per-call one is not, since its command has
  already had its errors. A self-update hands its jobs on (`background_job_handoff.go`) but not its mounts: what
  criterion 3 asks after a restart is an error, not a handover.
- **The reattach limit L** (§6.5): a daemon with no authenticated stream for L answers every waiting request `EIO`,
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

`TestMountAtMostOnce` in `mountfs`, on runner-go's Linux, macOS and Windows CI: a fake daemon in Go speaks the protocol
to a real file server over a temporary worktree, through a relay double that can cut the stream at any point. For each
case it sends the request, lets the runner apply it, cuts the stream before the REPLY reaches the fake daemon, makes
the runner-side change the case names, reattaches with the handshake (§6.5) and resends; then it checks that the stored
reply came back and that the file system shows exactly one application.

| Case | A second application would show as |
| --- | --- |
| WRITE with append | the data twice at the end |
| WRITE at an offset, then a runner-side write over the same range | the runner's bytes overwritten |
| OPEN with `O_TRUNC`, then a runner-side write | the runner's bytes gone |
| SETATTR of the size, then a runner-side append | the appended bytes gone |
| SETATTR of the mode or the mtime, then a runner-side `chmod` or `touch` | the runner's mode or time reverted |
| CREATE exclusive; MKNOD of a regular file; MKDIR; SYMLINK | `EEXIST` in place of the stored success |
| UNLINK, then the name made again on the runner | the new file deleted |
| RMDIR, then the directory made again on the runner | the new directory removed |
| RENAME a → b, then a new `a` made on the runner | the new `a` moved over `b` |
| RENAME with `RENAME_EXCHANGE` | the two swapped back |

And four more:

- **Restart:** the stream is cut after the apply, and a new file-server instance (a new K, as after a runner restart)
  takes the reattach. The handshake fails, the fake daemon's waiting requests end in `EIO`, and the file system shows
  each applied at most once, never twice.
- **Limit:** no reattach within L. The waiting requests end in `EIO`, and a resend after L is not applied.
- **Cancel:** a mutating request cancelled before it was applied gets `EINTR`, again on a resend, and is never applied.
- **Protocol errors:** an id below the floor, an id past the window, a reused id with another digest, an id skipped and
  sent later, and a LINK (the runner has no such operation) each end the mount, with nothing applied.

On the daemon's side, the supervisor's spec (§6.11, SUP) checks that no reply reaches the (fake) kernel before the
runner's REPLY, that waiting requests are resent in id order after a reattach, and the SIGTERM and L paths. The .3 walk
(§6.11, WALK) repeats the append case across a real deploy.

### 6.5 Reattach (task section 4, F8)

- **The secret goes to the sandbox once.** v2 sent it in the first frame of every attach, to whatever answered the
  rendezvous, and a command can kill the daemon and take its name (F8). In v3, K travels only in the OPEN of `mount`,
  to the `ctl` process `pods/exec` has just started, which hands it to the daemon over a socketpair it made itself.
  Every hop it crosses is TLS or local; it never crosses a rendezvous. That first stream is epoch 1 and needs no
  handshake.
- **Rendezvous.** The daemon listens on the abstract stream socket `@orbit-mount/<id>`. The id is 128 random bits from
  the runner, so nothing can take the name before the daemon does. `ctl mount-attach <id>`, started by `pods/exec`,
  connects and relays as `ctl mount` does; nothing it relays is trusted until the handshake ends.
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
  has ended, or the sandbox is not running), 403, and after 3 refused proofs. The CLI's backoff (1 s doubling to 15 s,
  `sandbox_cli.go:568-572`) suits a person watching output; a mount blocks every file operation in the sandbox until it
  is back, so the gap after the apiserver returns must be short, here at most about a second.
- **The change stream resumes** after a reattach: PROVE's header carries the daemon's seq, and the runner resends the
  changes after it or walks the tree again (§6.3.8).
- **L, the reattach limit: 120 s by default. Settled by B1a.4:** L = max(60 s, 4 × the longest stall B1a.4 measures
  from either side), at most 10 minutes (the commands' unattached limit, `commands.go:29`). B1a.4 has not run yet: it
  waits for the next scheduled deploy (task `358howE6d2O965E0VC2RY`). **Fallback** without its figure: 120 s. A writer
  waits at most L for an unreachable runner before `EIO`.
- **Liveness.** The daemon's PING every 250 ms (§6.3.8) is also the runner's sign of life: 10 s without one, and the
  runner reattaches (above). The WebSocket carries the client's ping as the CLI's does, so the relay beats the row
  every 30 s (§6.6.3).
- **A dead daemon** (killed, crashed): `ctl mount-attach` finds no listener and ends with "the mount is gone"; the
  apiserver closes the relay with 1000, the row ends `LOST`, and the runner stops. A standing mount is not made again
  by itself here: the session sees it in `sandbox_list` and mounts again, and `ctl mount` detaches the dead mount first
  (§6.2.2). B1b.8 showed that this works: readers of a dead mount get `ENOTCONN`, `umount -l` and a plain `umount`
  both detach it, and a new daemon mounts on the same target.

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
- `status` gains `mounts: [{id, mode, state, since}]`, where `state` is `live` (the record's pid runs
  `/.orbit/init __mountd <id>`, and a FUSE mount is at the target) or `dead` (the mount is there, the daemon is not).
  A record with neither is removed. `commandsRunning` and `commands[].attached` are unchanged.
- Root in the sandbox can edit these records. They report; they control nothing: `ctl unmount` checks the pid's command
  line before it signals, and no rule on the runner reads them.

#### 6.6.3 The apiserver's rows, settle and idle

- A mount is a `ManagedSandboxExec` row, as in v2, with one new nullable column, `mount_mode` (`READ_WRITE` or
  `READ_ONLY`): a row with it set is a mount, its `commandId` is the mount's id and its `sessionId` the mounting
  session. A partial unique index allows one `RUNNING` mount row per sandbox. While a relay holds it, it counts toward
  the 8 attached clients (`sandbox-exec-records.ts:20`) and beats every 30 s (`:22`), as a command's does.
- **Settle** (`settleExec`, `sandbox-exec-records.ts:180`) reads a mount row against `status.mounts`, not
  `status.commands`: `live` keeps the row (an unheld one becomes unattached, as a command's does); `dead` runs
  `ctl unmount` and ends the row `LOST`; absent ends it `LOST`. So a mount that is kept across a deploy is not given up
  as lost, which was the v2 review's point about `:199-202`.
- **Idle** (S12, `sandbox-sweep.ts:184`) reads `commandsRunning` and the commands' `attached`
  (`sandbox-lifecycle.ts:981`), and neither counts a mount. So a mount, attached or not, does not keep a sandbox from
  idling; commands that read it count as commands. An idle stop ends the mount with the run.
- **The ops.** `op=mount` (the mounting session, on its runner; §6.2.3's checks; the row, then `ctl mount <id>`),
  `op=mount-attach` (the mounting session only; the row must be `RUNNING`), `op=unmount` (any session of the account,
  or the owner: `ctl unmount <id>`). The relay closes with 1000 when `ctl` reports the mount over (no reattach), 1011
  when the `pods/exec` stream is lost, and 1012 when the apiserver stops, as for commands (`sandbox-exec.ts:275`,
  `:580`).

#### 6.6.4 How a mount ends

| Event | What happens |
| --- | --- |
| `sandbox_unmount`, from any session or the owner | The apiserver runs `ctl unmount <id>`: after checking the pid's command line, SIGTERM to the daemon, up to 7 s, then SIGKILL; in the chroot, `umount2("/mnt/worktree", MNT_DETACH)` if a FUSE mount is there; the record is removed; the row ends `EXITED`; an attached relay closes with 1000 |
| The last per-call holder ends | The same, asked by the runner |
| The run stops (idle, TTL, `sandbox_stop`, out of memory, a breach) | §6.6.5; the mount's row ends with the stop's state, as the commands' rows do (`sandbox-lifecycle.ts:677`, `:864`) |
| The mounting session ends | The runner unmounts as the session's job service closes. If the runner is gone, the sweep finds the `RUNNING` mount row of an ended session and runs `ctl unmount` within a minute; a sandbox that runs for that session stops anyway (`sandbox-sweep.ts:165`) |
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

The daemon holds the requests of §6.4.3 (about 17 MiB), the tree (at most 500,000 entries and 1/16 of the Pod's memory
limit) and contents (at most 1/16 of the limit and 512 MiB), §6.3.7: at v1's default 4 GiB, at most about 530 MiB. All
of it counts against the Pod, at whose limit the whole sandbox ends (design §4.3), which is why the budgets are
fractions of the limit; B1c.8 reports what the workloads use. A stalled backend adds nothing (B1b.7): each `write(2)`
waits for its own request, so writing twice the Pod's limit left the Pod at 326–328 MiB of 512 MiB, with no OOM kill.

### 6.7 The runner's file server (task section 6)

#### 6.7.1 Where it lives

A new package, `src/runner-go/mountfs` (beside `sandboxtar`): `walk_linux.go`, `walk_darwin.go`, `walk_windows.go`
(§3.1, §3.2); `names.go` (§3.3, and §3.4's canonical form); `deny.go` (`.git`, repositories, the fixed and computed
denied paths, excludes and local directories); `bounds.go` (§4); `ops.go` (§6.3.5); `idtable.go` (§6.4.2);
`watch_linux.go`, `watch_darwin.go`, `watch_windows.go` (§6.7.9); `changes.go` (TREE, the change log, TRUST, MODE;
§6.3.8); `server.go` (the handshake, the streams, the pipeline below). The session's job service holds the mount client
(attach, retries, holders, the barrier), so a mount outlives the CLI and the engine but not the runner (v2 §3.4;
§6.4.5).

#### 6.7.2 One request, step by step

1. Decode; reject what breaks §6.3.2 or §3.3's lexical rules (E35: the mount ends).
2. The id table (§6.4.2): a duplicate is answered here.
3. Rate limits (§4), per mount and per runner: a request waits, never fails.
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

Every handle is closed before the answer (§5.5); the root's is the only one kept. TREE, BULKREAD and each change the
watcher reports run steps 5–8 and 11 for every object they read, so the change stream and the cache see exactly what a
request would.

#### 6.7.3 The walk, per OS

§3.1 and §3.2 fix it. What part 2 adds:

- **Linux:** at mount, the runner tries `openat2` once on the root's handle. A Cloud runner runs in a Pod under a
  seccomp profile; a refusal there (`ENOSYS` or `EPERM`) falls back to the macOS-style walk, one
  `openat(O_NOFOLLOW|O_DIRECTORY)` per component with the device and mount-id check (`statx` `STATX_MNT_ID`) after
  each. That is a check at mount, not a spike item.
- **macOS:** `O_NOFOLLOW_ANY` (macOS 11) and `fgetattrlist(ATTR_CMN_NAME)`, as §3.1 gives them.
- **Windows:** `NtCreateFile` with handle-relative object names, through `golang.org/x/sys/windows`, as §3.1 gives it.
  Until the Windows runner is released, a Windows runner refuses before any of it runs (§6.2.3); its CI proves the
  table meanwhile (criterion 4).
- **The escape table is one spec**, `TestMountEscapeTable`: one case per row E1–E47, by its number, with the setup the
  row needs and the answer per OS. A row an OS cannot set up natively is still sent there as a request (§3.5).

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
- **Rates:** a token bucket per mount (1,000 operations a second, bursts of 2,000; writes 64 MiB/s, reads 128 MiB/s)
  and one per runner process (128 and 256 MiB/s), shared by every session's mounts there. TREE and the change stream
  take no operation tokens, but their bytes count against the read rates; BULKREAD counts each file it reads as one
  operation (§4, "Files read per request").
- **Listings:** 100,000 entries (§6.3.5).
- **Across a restart:** the counts do not survive; the floor does (§6.4.5).

#### 6.7.6 Checks at mount

Before it answers `mount`, the runner checks that the worktree is the session's own checkout (the seed's check, design
§7.1) and that the call did not come by the owner's path (S17); that the root's file system is one §5.1 allows (on
Linux, without case folding on the root); the OS version (Linux 5.6, macOS 11); on Windows, once allowed, that the root
is not a volume's root. Then it opens the root's handle and records its device, file id, mount id and final path
(§3.1), reads git's configuration (§6.7.7), probes `openat2` (§6.7.3), and starts the watcher (§6.7.9) before the
daemon's TREE is walked.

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
  user's `max_user_watches`; a directory past it, and every directory after `IN_Q_OVERFLOW`, is untrusted (§6.3.8)
  until walked again, and the mount's result says how many directories are unwatched.
- **macOS:** one FSEvents stream on the root, with file events, no defer and a latency of 50 ms. `MustScanSubDirs`,
  `UserDropped` and `KernelDropped` make the subtree untrusted. The watcher opens nothing, so a dataless file stays
  `EACCES` (E24) and is never downloaded.
- **Windows:** `ReadDirectoryChangesW` on the root's handle, with its subtree, into a 64 KiB buffer; an overflow makes
  the whole tree untrusted. (A Windows runner refuses the mount until its release, §6.2.3; its CI proves the watcher
  meanwhile.)
- **Events are hints.** An event only names a path for the runner to read again by its walk (§3.1); a path the walk
  refuses is sent as gone. What the sandbox sees is decided by the walk and §3's rules, never by the event.
- **Started before each walk**, at mount and before each rescan, so no change falls between the walk and the stream;
  events that arrive during a walk are applied after it.

### 6.8 Round trips, figures, write-behind and `mmap`

#### 6.8.1 What B1b changed

B1b's prototype sent every request across the link, and gVisor makes each wait for the one before: about 2,800
requests for `grep -r` over one package, 9–10 per file created, one per 128 KiB written (B1b.11). gVisor also rules
out a cache in its own kernel: no invalidation notices (B1b.3), no page cache for a FUSE file's data, no writeback
cache (B1b.6). So the cache is the daemon's (§6.3.7), and what still crosses the link is what F6 requires (each
mutation), what the daemon has not cached (contents on first read), and prefetch, which runs beside the processes
rather than in front of them.

#### 6.8.2 Round trips per operation, before and after

| Request (as gVisor sends it) | B1b's prototype | This design, under F6 | Note |
| --- | --- | --- | --- |
| LOOKUP, GETATTR, ACCESS, READLINK, OPENDIR, READDIR, RELEASEDIR, STATFS | 1 each | 0 | From the tree. A directory not loaded yet costs one LISTDIR, once; under an untrusted subtree, 1 each |
| OPEN (without `O_TRUNC`), FLUSH, RELEASE | 1 each | 0 | |
| READ | 1 per `read(2)` | 0 when cached | A miss costs about one round trip per directory (BULKREAD) or per 8 MiB of a large file, plus the bytes at B1a.3's rate |
| CREATE, MKDIR, SYMLINK, UNLINK, RMDIR, RENAME, SETATTR, OPEN with `O_TRUNC` | 1 each | 1 each | F6 |
| WRITE | 1 per 128 KiB | 1 per MiB | F6; max_write 1 MiB |
| FSYNC, FSYNCDIR | 1 | 1 | |

| Workload | B1b's prototype | This design, under F6 |
| --- | --- | --- |
| `grep -r` over one package (about 290 files and 6.5 MB, in one directory) | about 2,800 | 1–2 (BULKREAD) when cold, 0 when warm |
| `go build`, caches and binary on the volume (§6.8.5) | failed; thousands with the module index off | a few per package directory when cold, 0 when warm |
| 5,000 small files | 9–10 per file: about 47,500 | 2 per file: 10,000 |
| One 500 MB sequential write with `conv=fsync` | 4,000 WRITEs and an FSYNC | 500 WRITEs and an FSYNC |

The package's size is an estimate: B1b grepped x/sys's `unix` package as sandbox-init vendors it, and the figures here
are those of `golang.org/x/sys@v0.50.0/unix` without tests (291 Go files, 6.5 MB). B1c counts its own (B1c.2).

**The local cost.** A request the daemon answers still passes through gVisor and the daemon (gVisor caches neither
data nor negative entries), at a cost per request called c here. B1b bounds it from above: its `grep -r`, extrapolated
to no injected wait, would take about 1.4 s for about 2,800 requests, so c was under 0.5 ms there, its loopback's own
disk calls included. B1c.1 measures c for a daemon that answers from memory. For `grep -r` it is the deciding term.

#### 6.8.3 Predicted figures, Cloud and Mac separately

Arithmetic, not measurement: each workload's time on the sandbox's volume (B1b's median), plus its round trips at
B1a.1's p95, plus its bytes at B1a.3's rate (1 MiB frames), plus c per request the daemon answers. The thresholds are
the project's: within 5× from a Cloud session, within 20× from the Mac. B1c.3 and B1c.4 replace these with
measurements.

**From a Cloud session:** round trip 22.08 ms; 33.8 MB/s to the sandbox and 47.7 MB/s to the runner; bar 5×.

| Workload | Volume | B1b at 1 ms | This design, under F6 | Ratio | Before B1c |
| --- | --- | --- | --- | --- | --- |
| `grep -r` | 0.08 s | 4.2 s (55×) | cold: one round trip and 6.5 MB, ≈ 0.21 s more, so ≈ 0.29 s + 2,800 c; warm: 0.08 s + 2,800 c | cold ≈ 3.7×, warm ≈ 1×, each + 2,800 c | Within 5× if c ≤ 0.04 ms cold and ≤ 0.11 ms warm |
| `go build`, caches and binary on the volume | 8.99 s | failed (4.5× with the module index off) | about 5 round trips and 7 MB, ≈ 0.32 s more: ≈ 9.3 s + c per request | ≈ 1.04× | Within 5× unless c is several ms |
| 5,000 small files | 0.37 s | over 60 s (over 164×) | 10,000 round trips: ≈ 221 s | ≈ 600× | **Misses.** F6's floor; within 5× would need a round trip under 0.19 ms |
| 500 MB write | 2.51 s | 8.2 s (3.3×) | 500 × (22.08 ms + 22.0 ms for 1 MiB) ≈ 22 s, plus the runner's disk | ≈ 8.8× | **Misses.** Within 5× would need a round trip under 3.1 ms |

**From the registered Mac:** round trip 36.06 ms; 46.9 MB/s to the sandbox and 28.9 MB/s to the runner; bar 20×.

| Workload | Volume | This design, under F6 | Ratio | Before B1c |
| --- | --- | --- | --- | --- |
| `grep -r` | 0.08 s | cold: ≈ 0.18 s more, so ≈ 0.26 s + 2,800 c; warm: 0.08 s + 2,800 c | cold ≈ 3.2×, warm ≈ 1×, each + 2,800 c | Within 20× if c ≤ 0.48 ms |
| `go build`, caches and binary on the volume | 8.99 s | ≈ 0.33 s more: ≈ 9.3 s + c per request | ≈ 1.04× | Within 20× |
| 5,000 small files | 0.37 s | 10,000 round trips: ≈ 361 s | ≈ 975× | **Misses.** Within 20× would need a round trip under 0.74 ms |
| 500 MB write | 2.51 s | 500 × (36.06 ms + 36.3 ms) ≈ 36 s | ≈ 14.4× | Within 20× for a round trip up to about 64 ms |

The volume's own times vary (B1b: `grep -r` 0.04–0.21 s, the write 1.5–3.0 s), and B1c reports each ratio against its
own baselines' median and range. **What this says:** under F6, at B1a's latencies, reading can come within both bars
once c is small, but creating many small files cannot, from either side, and a large write cannot from a Cloud
session, whatever the daemon does: those costs are round trips F6 requires. A miss in B1c goes to the owner before
build tasks are filed (project instructions), with §6.8.4 beside it.

#### 6.8.4 Write-behind: what it would buy (an option for the owner, not adopted)

F6 says the kernel's reply follows the runner's acknowledgement; relaxing it is the owner's call. Two relaxations,
each keeping "at most once" (the id table is unchanged, so nothing is applied twice) and every check on the runner:

- **W1, writes behind within an open file.** A WRITE is answered once the daemon has queued it, and the queue goes to
  the runner in order, pipelined, up to 8 MiB ahead. `close` (FLUSH), `fsync` and any other request on the same file
  wait until its writes are applied and return their error. CREATE, RENAME, UNLINK, SETATTR and the rest stay as F6
  has them.
- **W2, everything behind, drained at the end of each command.** Every mutating request is answered once the daemon
  has queued it, and the queue goes to the runner in batches, in order, pipelined. `fsync`, the end of each command
  (the runner's job service waits for the drain before it reports the exit), unmount and stop wait for it.

| | 5,000 small files, Cloud | 5,000 small files, Mac | 500 MB write, Cloud | 500 MB write, Mac |
| --- | --- | --- | --- | --- |
| **F6** (the design) | ≈ 221 s, ≈ 600× | ≈ 361 s, ≈ 975× | ≈ 22 s, ≈ 8.8× | ≈ 36 s, ≈ 14.4× |
| **W1** | unchanged: CREATE still waits for the runner, and `close` for the WRITE | unchanged | ≈ 11 s (524 MB at 47.7 MB/s), ≈ 4.4× | ≈ 18 s (at 28.9 MB/s), ≈ 7.2× |
| **W2** | about 50,000 requests × c, the runner's apply beside it, and a round trip: ≈ 1.5 s (≈ 4×) at c = 0.03 ms. §4's 1,000 operations a second hold it at ≈ 8 s (≈ 22×) unless raised to about 10,000 | the same | as W1 | as W1 |

So W1 brings the Cloud write within 5×, by a thin margin (3.7–7.3× over the volume's range of 1.5–3.0 s), and only W2
reaches the small files, and only with a small c and a higher operation rate.

What each gives up:

- **W1:** a `write(2)` that returned success may not be on the runner yet, and may never be if the runner is lost
  before `close`. The program learns at `close` or `fsync` (`EIO`); one that ignores `close`'s result (many do) never
  learns. The runner sees the bytes later, at `close` at the latest. A refusal only a WRITE meets (E25, E43 after a
  mode switch, E46, E47) also arrives at `close`.
- **W2:** every change, not only data, may be reported done before it is on the runner. The runner's refusals of
  creates, renames and deletes (E4, E6, E31–E33, E40, E43, E46, E47) and `ESTALE` races can no longer reach the call
  that caused them: they are reported to the session as a mount error, and the files they touched answer `EIO` from
  then on. After a runner restart or past L, changes the sandbox was told were made are lost, and the session is told
  how many. The runner and the agent see the sandbox's changes only after the drain; draining at each command's end
  keeps the agent's own flow (run a command, then read what it wrote) exact.

B1c.10 measures W1 and W2 on the two workloads they touch, at both profiles, labelled in every table as needing the
owner's decision. §7 C6 puts the choice to the owner with B1c's figures.

#### 6.8.5 The `mmap` limit and its workaround

- **The limit** (B1b.5). gVisor answers every `mmap` of a FUSE file with `ENOSYS`: shared or private, read-only or
  writable, with or without `direct_io`. No mount option or daemon change alters that; only a change to gVisor could,
  which the project's limits rule out. So, on the mount:
  - a binary or shared library cannot be run or loaded (`execve` fails with "Function not implemented");
  - whatever maps the files it reads fails or must fall back to reads: Go's module index in a build cache (B1b's
    `go build` failed with `GOCACHE` in the tree), native Node addons and tools under `node_modules` (`esbuild`,
    `swc`), Python extension modules in a virtualenv, sqlite in WAL mode (its `-shm` file);
  - what only reads and writes works: sources, scripts (the kernel reads a script and runs its interpreter from the
    sandbox's root; B1c.11 checks it) and outputs written with `write(2)`. B1b's build wrote its binary into the mount,
    since Go's linker fell back when it could not map it; that binary cannot then run from there.
- **The workaround: binaries, module and build caches, and outputs stay on the sandbox's volume.** Two ways:
  - **Where tools already put them.** `GOCACHE` and `GOMODCACHE` default under `$HOME` (`/root`, on the volume), and
    `go test` builds and runs its test binaries under `$TMPDIR`, so `go test ./...` in `/mnt/worktree` needs nothing
    set; `go build -o /work/bin/…`; `CARGO_TARGET_DIR=/work/target`; `python -m venv /work/venv`. The exclude list
    hides the runner's own copies (`node_modules/`, `.venv/`, `target/`).
  - **Local directories, in place.** A mount may name up to 16 directories of the worktree (`mountLocal`, `local`,
    `--local`; §6.2.3) that the sandbox keeps on its own volume. The runner treats each like an excluded path, the
    daemon shows an empty directory there, and `ctl mount` binds a directory of the sandbox's root
    (`/var/lib/orbit-mount/local/<path>`) onto it (§6.2.2 step 9). Inside, it is the volume: binaries run, files map,
    and many small files cost what they cost on the volume, with nothing sent to the runner. A local directory starts
    empty and stays on the sandbox's volume across mounts, stops and wakes, so with `node_modules/` local, `npm ci` in
    `/mnt/worktree` installs Linux packages once, beside the runner's sources, without touching the runner's own
    `node_modules` (answer f). Unmounting detaches them first.

  **Settled by B1c.11** (under gVisor, a bind mount over a directory inside the FUSE mount: made, used to run a binary
  and map a file, and detached with the mount). **Fallback:** no local directories, only the first way.
- **The guide says**, beside answer f's advice: run nothing built into the mount; keep caches and build outputs on the
  volume or in a local directory; from a Mac or Windows runner, make `node_modules/`, `.venv/` and `target/` local.

### 6.9 Spike B1c: the design in the lab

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
§6.10 gives each fork's fallback, and §7 C6 the write-behind question.

### 6.10 Forks a measurement settles

Settled by B1a and B1b:

| Fork | Answer | What the plan does |
| --- | --- | --- |
| A FUSE mount from a `pods/exec` process with no runtime change (§6.2.2) | B1b.1: yes | As designed |
| The daemon outlives its `pods/exec` session; a dead mount is detached and replaced (§6.2.2, §6.5) | B1b.8: yes, and yes | As designed; the fallbacks are dropped |
| The write opcodes (§6.3.4) | B1b.2: yes, except `RENAME_EXCHANGE`, FALLOCATE's other modes and `O_TMPFILE` | Those fail with gVisor's error, named in the guide; `UTIME_NOW`, `RENAME_NOREPLACE` and `O_APPEND` as §6.3.4 and §6.3.5 say |
| Invalidation notices (§6.3.8) | B1b.3: no | The change stream to the daemon, t_k for what gVisor caches, and a bound of 2 s |
| Interrupts (§6.4.4) | B1b.4: yes | The `EINTR` paths; a killed writer is released at once |
| `mmap` (§6.8.5) | B1b.5: `ENOSYS` | A stated limit; caches, binaries and outputs on the volume or in local directories |
| The writeback cache and max_write (§6.3.6) | B1b.6: none; up to 1 MiB honoured | Write-through under F6; max_write 1 MiB |
| Memory with a stalled backend; the drain at stop (§6.6.5, §6.6.6) | B1b.7: it blocks, not `OOMKilled`; stops took 3.2–4.4 s | No `direct_io` fallback; the 5 s drain stays |
| ptrace of the daemon, its `/proc/<pid>/fd` (§6.5) | B1b.9: no | `PR_SET_DUMPABLE` 0 stays; no rule rests on the daemon anyway |
| A v1 command can `unshare` and mount (§6.2.2) | B1b.10: only the chroot stops it | The owner's seccomp seal, in the v1 project |
| Every request across the link (§6.8.1) | B1b.11: far over the thresholds | The cache, the change stream and prefetch (§6.3.6–§6.3.8) |

Still open, each with its default and its fallback:

| Fork | Default | Settled by | Fallback |
| --- | --- | --- | --- |
| The local cost per request, and t_k (§6.3.7) | t_k = 1 s | B1c.1, B1c.7 | t_k up to 5 s, and the bound with it; ACCESS answered `ENOSYS` if B1c.11 shows gVisor then stops sending it; past that, a miss goes to the owner |
| Directory read-ahead for cold reads (§6.3.7) | BULKREAD per directory | B1c.5 | Also a background prefetch of small files after the tree |
| The tree's cap and the cache budgets (§6.3.7, §6.6.6) | 500,000 entries; 1/16 and 1/16 of the Pod's memory | B1c.8 | Half of each, directories loaded on use |
| max_write (§6.3.6) | 1 MiB, in two fragments | B1c.6 | 512 KiB, in one frame |
| The staleness bound and the freshness rule (§6.3.8) | 2 s; PING every 250 ms, answers from a view at most 750 ms old | B1c.7; FSEvents' delay by RUN-MAC's spec | The worst case measured, rounded up to the next second |
| One stream for bulk and small requests (§6.3.1); prefetch's cap (§6.3.7) | one; 8 MiB | B1c.9 | A second exec attachment for READ, BULKREAD and WRITE data, so that a mount holds two of the sandbox's 8; prefetch's cap at 4 MiB |
| Local directories (§6.8.5) | offered | B1c.11 | Not offered: tool settings and the exclude list only |
| The Cloud threshold: 5× at 22.08 ms | the design under F6 (§6.8.3's predictions) | B1c.3 | Predicted misses (§6.8.3): 5,000 small files and the 500 MB write. A miss goes to the owner before build tasks are filed, with write-behind (§6.8.4, B1c.10) as the option beside it |
| The Mac threshold: 20× at 36.06 ms | the design under F6 (§6.8.3's predictions) | B1c.4 | Predicted miss: 5,000 small files; as above |
| Write-behind (§6.8.4) | not adopted: F6 holds | The owner, with B1c.10's figures (§7 C6) | F6 stands, and the misses of §6.8.3 are stated to the owner as limits |
| The reattach limit L (§6.5) | max(60 s, 4 × B1a.4's longest stall), at most 10 minutes | B1a.4 (task `358howE6d2O965E0VC2RY`) | 120 s while B1a.4 has no figure |

### 6.11 Build tasks for criteria 3–5 (task section 7)

The coordinator holds three placeholders until v3 is reviewed: "Build the read-write mount (Cloud and Mac)"
(`358aN3ljR9B2Gh76i3Aiz`, criterion 3), "Windows: escape table in runner-go CI and refusal until release"
(`358aN3n66BomLAf2gdxJS`, criterion 4) and "Docs: S22 and the mount as built…" (`358aN3nyPitW66qRrJjOQ`, criterion
5). This split replaces the first with P, SUP, API, RUN, CI-MAC, RUN-MAC and WALK, and narrows the other two to WIN
and DOCS. A spec named here is new unless it names an existing file; "CI" is the job that already runs that module's
tests, unless the task adds one. None of them is filed before B1c has reported and, where it misses a threshold, the
owner has answered (project instructions).

| Task | Scope | Specs | Criterion | After |
| --- | --- | --- | --- | --- |
| **P. Protocol** | §6.3.1–§6.3.5, §6.3.8's messages and §6.5's handshake as a byte-level contract: fragments, the 40-byte header, every layout (CHANGE, TRUST, MODE, BARRIER, TREE and BULKREAD chunks included), the errnos, the MAC inputs; golden vectors in `contracts/sandbox-mount/v1/` | `TestMountProtocolVectors` in `sandbox-init` and in runner-go's `mountfs`: every vector decodes and re-encodes byte for byte; a 1 MiB WRITE as two fragments; one vector per protocol error | 3 | — |
| **SUP. Supervisor and base image** (`src/sandbox-init`) | `ctl mount`, `ctl mount-attach`, `ctl unmount` and `__mountd` (§6.2.2, §6.3.4, §6.4.3, §6.4.4, §6.5, §6.6.5); the daemon's cache and budgets (§6.3.7); the change-stream client, freshness and the barrier (§6.3.8); BULKREAD and read-ahead; local directories (§6.2.2 step 9, §6.8.5); records and `status.mounts` (§6.6.2); the detach before `sync`; a new base image, released and admitted through the .3 webhook the normal way (not a webhook exception) | On `go-sandbox-init` (`-race`), the daemon against a fake `/dev/fuse` and a fake runner: no kernel reply to a mutation before the runner's REPLY; the requests §6.3.7 lists answered with no round trip (counted); a CHANGE drops cached contents and the next read, in an open file too, has the new bytes; TRUST off sends requests to the runner until TRUST on; with no PONG for 750 ms, answers from the cache wait, and the next PONG releases them; after a reattach, the changes after seq are applied, or the tree is walked again; the barrier waits only for nodes gVisor may still hold, at most t_k; budgets evict the least recently used; prefetch never holds more than 16 slots or 8 MiB of replies; resend in id order after a reattach; the handshake both ways, wrong MACs, a stale epoch; a command dialling the rendezvous without K cannot attach; the SIGTERM drain; `EIO` and exit at L; `ctl` re-frames and passes no other kind; the target checks (symlink, file, non-empty, swapped); the `/dev/fuse` device check; local directories bound, never sent to the runner, detached before the FUSE mount; the control socket refuses `mount`, `mount-attach` and `unmount`; a live mount leaves `commandsRunning` at 0; `live` and `dead` in `status`. In the k3s lab (gVisor release-20261123.2): a mount; `TestMountStalenessBound` (a change on the runner's side seen within 2 s by `stat`, listing and read); a binary run from a local directory; a reattach after the exec stream ends; a stop with a stalled backend within stopGrace | 3 | P |
| **API. Apiserver** | The three ops and their checks (§6.2.3, §6.6.3); kind 4 relayed and counted; `mount_mode` and the partial unique index (one migration); settle and idle; the sweep's unmount for ended sessions; the older image's refusal; the 1000, 1011 and 1012 closes | pg specs: one live mount per sandbox (another session's → 409 naming it; the same session's in the other mode → 409); attach only by the mounting session, refused to another session and to the owner's path; unmount by another session and by the owner; the owner's path cannot mount; a mount counts toward the 8; settle keeps a `live` mount across a simulated deploy, and ends `dead` (with `ctl unmount`) and absent ones `LOST`; idle ignores a live mount; the sweep unmounts an ended session's mount; a stop ends the mount's row with the stop's state; exit 2 gives the refusal's words. Unit: kind 4 passes both ways byte for byte; a message over `MAX_FRAME + 1` is refused | 3 | P |
| **RUN. Runner-go: the file server on Linux, the mount client, the tools** | §6.7 on Linux, the inotify watcher (§6.7.9) included; TREE, BULKREAD, the change log, TRUST, MODE, PONG and the barrier's drain (§6.3.8); §6.4 and §6.5 on the runner's side; the mode gate; the remount after a restart; clock skew; §6.2.3's inputs and tools (`sandbox_create`, `sandbox_wake`, `sandbox_mount`, `sandbox_unmount`, `sandbox_list`, `bg_run {mount}`, `orbit sandbox mount`, `unmount` and `exec --mount`, with excludes and local directories), the new tools in the operation catalog; the Windows refusal; each description carrying S22's "What this exposes" paragraph word for word (§1.1) | On `go-runner` (Linux): `TestMountEscapeTable` (every row); `TestMountAtMostOnce` (§6.4.6); `TestMountChangeStream` (each kind of change arrives with its attributes; hidden, excluded and local paths never; a burst coalesced; `IN_Q_OVERFLOW` and the watch limit send TRUST off, then the differences and TRUST on; the log resent after a reattach, and past the log a walk); BULKREAD's and TREE's bounds (256 files, 4 MiB, 500,000 entries, each file counted against the rate); the staleness bound against a fake daemon; bounds (`ENOSPC` at the floor, `EDQUOT` at each cap, rates that delay and never refuse, 32 parallel requests that cannot pass a cap); the handshake (K never sent after OPEN, a bad MAC refused, the epoch moving only on a proof, 3 bad proofs ending the mount); retries (the first at once, the 1 s cap, stopping at L and on 404, 409 and 403); the mode gate (each mode, both sources, the stricter winning, an unknown mode `EROFS`, a switch applying at the next request, MODE sent on each change); git's configuration (an include or `core.hooksPath` changed between two writes governs the second); excludes and local directories (hidden, uncreatable, canonical form, `!` refused); the barrier against a fake daemon; PONG sent only after the watcher's drain and the CHANGE it yields; a restart (records without K, unmount, remount); the tools' inputs and the descriptions pinned to §1.1's paragraph; the existing catalog specs (`agent_primer_test.go`, `agent_guide_test.go`) with the new tools | 3 | P |
| **CI-MAC. runner-go on macOS** (F11) | A `go-runner-macos` job on `macos-latest` in `ci.yml` that runs `mountfs` and the mount specs by name; not the whole module, which is not green on macOS today (no CI has run it there) | The job itself, green, running RUN-MAC's specs | 3 | RUN |
| **RUN-MAC. Runner-go on macOS** | `walk_darwin.go` and the FSEvents watcher (§6.7.9); the macOS column of §3.5, and §5 on macOS (APFS only, the stored-name check, dataless files E24, `F_FULLFSYNC`, `renameatx_np`) | On `go-runner-macos`: `TestMountEscapeTable` (every row), `TestMountAtMostOnce`, `TestMountChangeStream` with FSEvents (its delay at p99 on the CI runner, which sets the stream's term of the bound, §6.3.8; a forced rescan sends TRUST off), the §5 specs (modes, times, xattrs refused, create and rename on case-insensitive APFS) | 3 | RUN, CI-MAC |
| **WIN. Runner-go on Windows** (narrows `358aN3n66BomLAf2gdxJS`) | `walk_windows.go` and the `ReadDirectoryChangesW` watcher; the Windows column; the refusal until the release; a walk task filed for after it | On `go-runner-windows` (`ci.yml:339`): `TestMountEscapeTable` (every row), `TestMountAtMostOnce`, `TestMountChangeStream` (an overflow sends TRUST off for the tree), the §5.2 and §5.5 specs (modes and the exec bit, a sharing violation `EBUSY` after 3 tries, POSIX delete and rename, `RENAME_EXCHANGE` `EINVAL`); a spec that a Windows runner refuses with the stated reason; the filed walk task's link | 4 | RUN |
| **DOCS** (narrows `358aN3nyPitW66qRrJjOQ`) | S22 as S26 in `docs/sandbox-design.md`, and the mount as built; the runbook (records, `status.mounts`, unmounting by hand, a dead mount); the agent guide (opt-in, read-only, excludes, local directories, the `mmap` limit and building on the volume, the staleness bound and the barrier, answer f); the tool descriptions; all in English | Review against the built code; the catalog and description specs of RUN stay green | 5 | SUP, API, RUN |
| **WALK. The .3 walk** | After the build lands, from a Cloud session and from the Mac: read and write through an opt-in mount; files created, changed, renamed and deleted both ways, with checksums; a change on the runner seen in the sandbox within 2 s; a writer appending numbered lines across a scheduled deploy (or one the owner OKs), then counting them; a binary on the mount failing with `ENOSYS` and one in a local directory running; hostile probes from inside the sandbox (§3.5's rows by hand, the control socket, killing the daemon, taking its name, a forged HELLO); a Plan-mode session's mount answering `EROFS`; a stop with the mount attached within 20 s; idle with a mount | An uploaded report cited as FILE, each step with its job id | 3 | SUP, API, RUN, CI-MAC, RUN-MAC |

Order: P first, since every other task reads its vectors; then SUP, API and RUN side by side; CI-MAC with RUN; RUN-MAC
and WIN after RUN; DOCS and WALK last. No task changes .3's runtime, its webhook, the NetworkPolicy or a Pod's
capabilities: the base image goes through the webhook as any release does, and the bind mounts of local directories
are made inside the sandbox by `ctl`, which already holds `CAP_SYS_ADMIN` from `pods/exec`.

## 7. Open questions

### For part 2 (each names the spike item that settles it, where one does)

Each is answered in §6; the pointer follows the question.

1. **Frames and operations.** The opcode set for a read-write mount, the frame format inside the exec stream (v2:
   256 KiB frames), node ids and how they map to paths, `READDIR` chunking. Which opcodes work under gVisor: B1b
   "every write opcode". **Answered:** §6.3.1–§6.3.5; B1b.2 (§6.1).
2. **At most once (F6).** No write-behind; the kernel's reply follows the runner's acknowledgement; "acknowledged"
   means applied to the runner's OS, `fsync` only on `FSYNC`; after a runner restart or past the reattach limit the
   mount answers `EIO` and no mutating request is replayed, unless part 2 persists the id table, with reasons. The
   fault-injection spec that drops the acknowledgement after apply, per opcode. **Answered:** §6.4; what relaxing it
   would buy: §6.8.4.
3. **Reattach (F8).** The challenge-response in which the daemon proves it knows the per-mount secret and the runner
   never sends it first; the attach epoch; its own immediate-retry reattach rather than the CLI's 1–15 s backoff
   (`sandbox_cli.go`), sized by B1a's restart stall. **Answered:** §6.5; L waits for B1a.4.
4. **Who mounts (F8).** Only the `ctl` process `pods/exec` starts; the fixed target, mounted from inside the chroot;
   no mount operation on the control socket (v2 §3.2). Whether a v1 command can already `unshare` and mount: B1b.
   **Answered:** §6.2.2; B1b.10.
5. **Lifecycle (F12).** The daemon out of `commandsRunning` (`serve.go`), reaped and killed at stop, a stop with the
   mount attached within `stopGrace` (20 s); idle and settle from the supervisor's `status`; the records; the old
   base image's refusal. B1b: the daemon surviving its `pods/exec` session, a dead mount detached and remounted.
   **Answered:** §6.6; B1b.7, B1b.8.
6. **Staleness.** What the sandbox sees of changes made on the runner, and how soon: FUSE invalidation notices (B1b);
   if they do not work, the bound v3 states and criterion 3 uses. **Answered:** §6.3.8 (2 s, by the change stream;
   B1c.7).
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
13. **macOS CI (F11).** runner-go has no macOS CI job today; a build task adds one, or the macOS column of §3.5 has no
    home. Windows already runs (`ci.yml:341`). **Answered:** §6.11, CI-MAC.
14. **F3–F5 and F10.** The project instructions quote F1, F2, F6–F9, F11 and F12 of the project-plan review (SubAgent
    run `358PXKLn2gTHh2UpkmZ3X`), not F3–F5 or F10. Part 2 reads them from the review and folds them in.
    **Answered in part:** §8. F3 and F4 are folded in where §6 names them; the review's own record of F5 and F10 could
    not be read from part 2's session, so the Fable review checks where they land.

### For the coordinator, to put to the owner

C1–C5 were answered by the owner on 2026-12-04 (ruling `358cUgJGlWXqhSAHfLmWE`, "as written"):

- **C1.** S22's number collides with S22 on `main` (the kept limit). **Answer:** record it as **S26** in
  `sandbox-design.md`, keeping "S22" as this project's working name.
- **C2.** S22 adds two disclosure sentences beyond the ones the owner listed: that a readable secret can be sent over
  the public internet, and that written files can carry instructions to the agent. **Answer:** both kept.
- **C3.** Answer b: should a later version let the owner lift the denied paths per mount by card? **Answer:** no, now
  or later.
- **C4.** ReFS (Windows Dev Drive) worktrees. **Answer:** refused in v1.1 (§5.1).
- **C5.** The reading of answer c. **Answer:** as proposed: Default and Don't Ask count as approval modes (read-only);
  Accept Edits, Auto and Bypass get read-write.

Raised by part 2, for after B1c:

- **C6. Write-behind** (§6.8.4). Under F6, creating many small files misses both bars, and a large write misses the
  Cloud bar, whatever the daemon does (§6.8.3). Keep F6 and state those misses, or relax it as W1 (writes within an
  open file, errors at `close`) or W2 (everything, drained at each command's end), with B1c.10's figures.
- **C7. Local directories** (§6.8.5) show the sandbox's own directory at a worktree path and hide the runner's, as an
  exclude does. Part 2 reads this as within S22 ("a per-mount exclude list can hide more"); if the owner reads it as a
  change to S22's substance, it goes back to the owner before the build.

## 8. Where the review findings land

| Finding | Where in v3 |
| --- | --- |
| F1 (no-follow walk per OS, `.git` at any depth, aliases, portable names, identity check, one table) | §3.1–§3.5; §6.7.2, §6.7.3 |
| F2 (hard links, LINK, mount points) | §3.5 E25–E28; §6.3.4 (LINK) |
| F3 (as §6.2.1 cites it: v2's two mounts per sandbox no longer fit a fixed target) | §6.2.1, §6.2.3 (one mount per sandbox) |
| F4 (as §6.3.1 cites it: `MAX_FRAME` is 1 MiB, not v2's 256 KiB) | §6.3.1 |
| F5, F10 | Not quoted in the project instructions, and their text could not be read from part 2's session (§7 item 14); the Fable review checks where they land |
| F6 (at most once) | §6.4; §6.3.6; the write-behind option for the owner, §6.8.4 |
| F7 (runner disk, caps, rates) | §4; §3.5 E45–E47; §6.7.5 |
| F8 (enforcement on the runner; reattach; who mounts) | §2.3; §6.2.2; §6.3.7 (the cache enforces nothing); §6.5 |
| F9 (per-OS semantics) | §5; §6.7.9 (the watchers) |
| F11 (macOS CI) | §6.11, CI-MAC |
| F12 (daemon lifecycle) | §6.6 |
| Owner answers a–g | §1; §6.2.3; §6.7.4; §6.7.5 |
| B1b, and the owner's ruling after it (`358heNT0EXWWZQnZj9lfH`) | §6.1; §6.3.6–§6.3.8; §6.8; §6.9 |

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
