# Sandboxes v1.1: a read-write mount of the session's worktree — plan

**Status:** draft **v3, part 1** (2026-12-04), for project "Sandboxes v1.1: read-write FUSE mount of the session's
worktree". Not decided until the owner confirms the text of S22 (§1). Part 1 holds the decision, the threat model, the
escape-case table, the runner's bounds and the per-OS semantics. **Part 2** (a separate task) adds the protocol, the
lifecycle and the design; the questions it must answer are in §7. After both parts, Fable 5.2 reviews v3 with the B1a
and B1b spike reports in hand.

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
| **Files read per request** | One; no request makes the runner open more than one object for data | — | No request can amplify |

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
(lifecycle), §6.7 (the runner's file server) and §6.9 (build tasks). **Nothing here was measured.** Every choice that
depends on a measurement names the spike item that settles it and a fallback, and §6.8 lists them in one table.

### 6.1 Spike items, as this plan cites them

The spike tasks list their items in prose; this plan numbers them so that each fork can name one. B1a measures each
item from a Cloud session and from a registered Mac; B1b runs in the lab under gVisor release-20261123.2.

| Item | What it measures (from the spike task) | Where this plan uses it |
| --- | --- | --- |
| B1a.1 | Idle round trip of a small request through the relay: median, p95, p99, at least 1,000 samples | The latency B1b.11 runs at |
| B1a.2 | The round trip with 16 requests in flight beside a bulk transfer (head-of-line blocking) | max_write (§6.3.6) |
| B1a.3 | Throughput each way at 4 KiB, 64 KiB and 1 MiB frames | max_write (§6.3.6) |
| B1a.4 | The stall across an apiserver restart, and whether the stream reattaches by itself | The reattach limit L (§6.5) |
| B1b.1 | A FUSE mount made by a process `pods/exec` started, with no runtime flag change | The shape (§6.2.2) |
| B1b.2 | Every write opcode: CREATE with `O_EXCL`, WRITE, `O_APPEND`, SETATTR (truncate, utimens, chmod), RENAME2 flags, UNLINK and RMDIR, FSYNC and FLUSH, FALLOCATE, SYMLINK, LINK | The opcode table (§6.3.4) |
| B1b.3 | `FUSE_NOTIFY_INVAL_INODE` and `FUSE_NOTIFY_INVAL_ENTRY` | Invalidation and the staleness bound (§6.3.7) |
| B1b.4 | Interrupts | §6.4.4 |
| B1b.5 | Shared writable `mmap` with `msync`, with and without `direct_io` | The write path (§6.3.6) |
| B1b.6 | Whether gVisor honours `max_write` and the writeback cache: the write sizes that reach the daemon | The write path and max_write (§6.3.6) |
| B1b.7 | A stalled backend while writing twice the Pod's memory limit: blocked or `OOMKilled`; the writer dies on `SIGKILL`; a stop finishes within stopGrace (20 s) | The write path (§6.3.6); the drain at stop (§6.6.5) |
| B1b.8 | The daemon surviving the end of its `pods/exec` session; a dead daemon's mount detached and remounted | §6.2.2, §6.5 |
| B1b.9 | Whether a command can ptrace the daemon or open `/proc/<daemon>/fd` | Nothing depends on it (§6.5) |
| B1b.10 | Whether a v1 command can already `unshare` and mount (a v1 finding for the owner) | Nothing in this design depends on it (§6.2.2) |
| B1b.11 | Four workloads (`grep -r` over one package; `tsc` or `go build` writing outputs; creating 5,000 small files; one 500 MB sequential write) through a latency-injected prototype at 1, 10, 50 and 150 ms and at B1a.1's p95, against the same workload on the sandbox's volume | T and the open round trip (§6.3.7); the thresholds (§6.8) |

A B1b answer holds for .3 only where the lab's runsc flags match .3's; the B1b report sets them side by side. B1b.11's
times speak for this design as far as its prototype makes the same round trips per operation: one per LOOKUP or
GETATTR outside T, one per directory listed, one per OPEN, one per READ or WRITE of up to max_write, one per CREATE,
MKDIR, UNLINK, RENAME or SETATTR (§6.3.7). The review compares the prototype's counts with these.

### 6.2 Shape (task section 1)

#### 6.2.1 The pieces

```
the session's runner (a Cloud runner, or a registered Mac)
  └─ the session's job service (bgJobService; outlives the CLI and the engine)
       mount client: per mount, the secret K, the attach epoch, the id table (§6.4), the counts (§4)
       file server: runner-go package mountfs (§6.7): the walk, the name rules, the bounds, per request
          ⇅ exec WebSocket /api/sandboxes/:id/exec?v=1&op=mount | mount-attach | unmount; message kind 4 (§6.3.1)
the apiserver: relays kind 4 both ways, counted; one ManagedSandboxExec row per mount (§6.6.3)
          ⇅ pods/exec: /.orbit/init ctl mount <id> | ctl mount-attach <id> | ctl unmount <id>
the run Pod (gVisor)
  ctl mount (CAP_SYS_ADMIN, like every pods/exec process): starts the daemon, chroots into the root, checks
      /mnt/worktree, opens /dev/fuse, mount(2), hands the descriptor to the daemon, relays until its stream ends
  /.orbit/init __mountd <id>, the FUSE daemon: no capabilities; outlives ctl; an orphan that PID 1 reaps
  commands (ctl run, bg_run {sandbox}): read and write /mnt/worktree
```

Kept from v2 (§3.1, §3.2, §3.5): `ctl` from `pods/exec` mounts and a child serves; Orbit's frames ride the exec
stream; the fixed target, mounted from inside the chroot; no mount operation on the control socket; idle and settle at
the supervisor's `status`; mounts as exec rows; the older image's refusal. Changed: the mount is read-write; there is
**one mount per sandbox**, since the target is fixed (v2's "two per sandbox" no longer fits, F3); the secret never
goes to whatever answers a rendezvous (F8, §6.5); the allowlist and `os.Root` give way to §3.

#### 6.2.2 Who mounts, and where (F8)

- **Only `ctl mount`, started by `pods/exec`.** It holds the container's capabilities, `CAP_SYS_ADMIN` among them;
  commands do not (`PR_CAPBSET_DROP`, `exec.go:96`). The control socket (`@orbit-sandbox-init`, `serve.go:28`, no
  peer check) gains no operation: `mount`, `mount-attach` and `unmount` are `ctl` subcommands that do their work in
  the `ctl` process and never ask PID 1, so a command that dials the socket and names any of them gets "unknown op" (a
  supervisor spec, §6.9).
- **`ctl mount <id> [--read-only]`, in order:**
  1. Read the OPEN message (§6.3.2) from stdin: K (32 random bytes from the runner), T, L, max_write and the runner's
     clock.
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
     group_id=0,allow_other,default_permissions,max_read=M")`, plus `MS_RDONLY` for a read-only mount. Not
     `MS_NOEXEC`: running `./gradlew` or `node_modules/.bin` from the worktree is why it is mounted.
  7. Read `/proc/self/mountinfo` (parsed as `unpack.go:96` already does) and check that the new FUSE mount sits at
     `/mnt/worktree`. A command could swap the target between steps 5 and 6; then the mount is detached and the call
     fails. The swap could only move the mount elsewhere inside the sandbox's own root, which root in the sandbox can
     change anyway.
  8. Pass the FUSE descriptor to the daemon over fd 3 (`SCM_RIGHTS`), then K and the parameters; answer
     `{"mounted": …}` on the control kind; relay (§6.3.1) until stdin ends.
- **The daemon outlives `ctl`.** When the exec stream ends (an apiserver deploy ends every `pods/exec` stream it
  holds), `ctl` exits and the daemon becomes an orphan, which PID 1 reaps (`serve.go:216-233`) and never counts
  (§6.6.1). Whether gVisor lets a process that a `pods/exec` session started outlive it is **B1b.8**. **Fallback:** the
  mount lives exactly as long as its exec stream. A deploy then ends it: waiting writers get `EIO`, nothing is
  replayed, and the runner mounts again once the new apiserver answers. At most once still holds, but "exactly once
  when the reattach succeeds" can never apply, since no reattach can succeed; that changes what criterion 3 can show,
  so the coordinator puts it to the owner.
- **`unshare` (B1b.10).** If a v1 command can already `unshare` a user and mount namespace and mount FUSE there, that
  is the v1 finding the spike reports to the owner: gVisor's FUSE surface is then reachable today, past the
  `PR_CAPBSET_DROP` at `exec.go:96`. It changes nothing here: such a mount lives in the command's own namespace and
  can neither replace nor reach `/mnt/worktree` in the sandbox's, and no rule on the runner depends on who mounted
  (§2.3).

#### 6.2.3 How a mount is asked for (answers a, c, f)

- **Off by default** (answer a). Without one of the inputs below there is no mount.
- **Per sandbox: a standing mount.** `sandbox_create` takes `mount` (`"read-write"` or `"read-only"`) and
  `mountExclude` (patterns, below); `sandbox_wake` takes the same two, since a wake does not bring a mount back (it
  ends with the run, §6.6.4); `sandbox_mount {id, readOnly?, exclude?}` mounts a running sandbox, and
  `sandbox_unmount {id}` ends the mount. In the CLI: `orbit sandbox mount <id> [--read-only] [--exclude PATTERN]…` and
  `orbit sandbox unmount <id>`. `sandbox_list` shows each sandbox's mount: the session, the mode, since when.
- **Per call.** `bg_run {sandbox, mount}` and `orbit sandbox exec <id> --mount[=read-only] -- …` (which is what
  `bg_run {sandbox}` runs, `background_job.go:1486`): the session's job service mounts before the command starts and
  unmounts when the last holder ends. It counts holders: a standing mount is one, and each running call another; a
  call's hold ends with its job, or when the CLI's connection to the job service closes.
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
- **A Windows runner** refuses every mount with "Mounts from a Windows machine wait for the Windows runner's release."
  until then (criterion 4).
- **An older base image:** its `ctl` exits 2 with its usage on an unknown subcommand (`ctl.go:81-83`), which the
  apiserver answers with 409: "This sandbox runs an older base image without mounts. Stop and wake it to use a mount."

### 6.3 Protocol (task section 2)

#### 6.3.1 Three hops, one message size

1. **Runner ↔ apiserver: the exec WebSocket.** Each message is a kind byte and a payload
   (`sandbox-exec-protocol.ts:54-57`). A new kind, **4 (mount)**, carries one mount message each way. The apiserver
   takes client messages of up to `MAX_FRAME + 1` bytes (`sandbox-exec.ts:95`, `:555`); the runner reads up to 4 MiB
   (`sandbox_cli.go:518`).
2. **Apiserver ↔ `ctl`: the supervisor's frames**: a kind byte, a big-endian u32 length and at most `MAX_FRAME` = 1 MiB
   of payload (`sandbox-exec-protocol.ts:62`, `protocol.go:37`). Kind 4 passes through both ways, one mount message
   per frame. Kind 3 (control) stays `ctl`'s own: `mounted`, and the end with its reason. The relay never logs a kind-4
   payload, since OPEN carries K.
3. **`ctl` ↔ the daemon**, over fd 3 for the first stream and over the rendezvous socket for each reattach (§6.5): a
   u32 length, then the message. `ctl` reads each message whole and writes it as a kind-4 frame of its own, never
   copying raw bytes, so the daemon can neither forge a control frame nor send another kind.

So a mount message is at most 1 MiB at every hop. v2's 256 KiB frame rested on a misreading: `MAX_FRAME` is 1 MiB
(F4).

#### 6.3.2 Messages

Each message opens with a 32-byte header, integers big-endian as in the supervisor's frames:

| Field | Size | Meaning |
| --- | --- | --- |
| type | u8 | OPEN, READY, REQUEST, REPLY, NOTICE, CANCEL, HELLO, PROVE, ACCEPT, REFUSE, PING, PONG, END |
| version | u8 | 1; any other value ends the mount |
| op | u16 | the operation (§6.3.5), on REQUEST and REPLY |
| flags | u32 | per type and op; MORE on a REPLY with chunks still to come |
| id | u64 | the request id (REQUEST, REPLY, CANCEL; §6.4.2); the attach epoch (HELLO, PROVE, ACCEPT; §6.5) |
| floor | u64 | the daemon's floor (§6.4.2), on every message the daemon sends |

The body is binary, per type and op. A path travels as its components, never joined: a count (at most 64), then each
component as a u8 length (1–255) and its bytes, so a path costs at most 16,385 bytes. A WRITE's data is raw bytes. The
protocol task (§6.9, P) fixes every layout and ships golden vectors that the supervisor's and the runner's specs both
read: they are separate Go modules, so the vectors keep them in step.

| Type | Direction | Body |
| --- | --- | --- |
| OPEN | runner → daemon, the first message of `mount` | K, mode, T, L, max_write, the runner's clock t1 |
| READY | daemon → runner | the daemon's clock at receipt (t2) and at sending (t3) (§6.7.8) |
| REQUEST, REPLY | daemon → runner, runner → daemon | §6.3.5; a REPLY carries a Linux errno (0 on success) and the op's body |
| CANCEL | daemon → runner | §6.4.4 |
| NOTICE | runner → daemon | the barrier (§6.3.7) |
| HELLO, PROVE, ACCEPT, REFUSE | both | the reattach handshake (§6.5) |
| PING, PONG | both | liveness (§6.5) |
| END | both | the mount is over, with a reason |

A message the runner cannot parse, a field out of range, a path that breaks §3.3's lexical rules, an unknown type or
op: the runner answers nothing more, ends the mount (row E35) and logs why.

#### 6.3.3 Nodes, paths and generations

Node ids are the daemon's, as in v2: it keeps node → (parent, name, file id, generation), and FORGET drops a node. Each
request names the path as components from the worktree's root, with the **file id** the daemon expects there (from its
last LOOKUP or listing); the runner never sees a node id. The runner walks the path (§3.1) and compares the object's
file id (device and inode on Linux and macOS, `FileIdInfo` on Windows) with the expected one: a mismatch is `ESTALE`,
and nothing is applied. So a write meant for a file that a runner-side tool has since replaced (an editor's atomic
save, `git checkout`) fails instead of landing in the new file. This is not E44's check, which compares a handle with
the `fstatat` just before it inside one request; this one compares with what the daemon saw earlier.

A **generation** is (file id, size, mtime ns, ctime ns), as in v2, and every attribute the runner returns carries one.
v2 answered `ESTALE` to any READ whose generation had changed; with writers on both sides, that fails every read of a
file a runner-side tool is appending to. v3 checks the file id only, serves the read and returns the current
generation, which tells the daemon whether the kernel's cached pages still hold (§6.3.7).

#### 6.3.4 Every FUSE opcode, served or refused

`INIT` requests `FUSE_ASYNC_READ`, `FUSE_ATOMIC_O_TRUNC` (an `O_TRUNC` open is then one request, OPEN, which the id
table covers), `FUSE_BIG_WRITES`, `FUSE_MAX_PAGES` (only when max_write is over 128 KiB), `FUSE_AUTO_INVAL_DATA`,
`FUSE_DO_READDIRPLUS` and `FUSE_PARALLEL_DIROPS`, with max_write as §6.3.6. It does not request `FUSE_WRITEBACK_CACHE`
(write-behind, F6), `FUSE_POSIX_LOCKS` or `FUSE_FLOCK_LOCKS` (locks stay in the sandbox, §5.4), `FUSE_POSIX_ACL` or
`FUSE_SETXATTR_EXT` (E42), `FUSE_HANDLE_KILLPRIV` (no setuid or setgid file can exist, E41), export support, splice,
DAX or passthrough, or the no-open flags (OPEN is how contents stay fresh, §6.3.7).

| Opcode | Answered by | Answer |
| --- | --- | --- |
| INIT, DESTROY | daemon | as above; DESTROY ends the daemon |
| FORGET, BATCH_FORGET | daemon | drops nodes; no reply |
| LOOKUP | runner LOOKUP, or the daemon from a listing younger than T (§6.3.7) | entry and attributes; hidden and excluded names `ENOENT` (E1–E5, §6.2.3) |
| GETATTR | runner GETATTR, or the daemon as for LOOKUP | attributes |
| SETATTR | runner SETATTR | size, mode, atime, mtime; owner or group `EPERM` (E41) |
| READLINK | runner READLINK | the link's bytes (E17) |
| SYMLINK | runner SYMLINK | E18, E19; `EPERM` on Windows |
| MKNOD | a regular file: runner CREATE without opening; any other type: the daemon | `EPERM` for FIFOs, sockets and devices (E30) |
| MKDIR, UNLINK, RMDIR | runner MKDIR, UNLINK, RMDIR | |
| RENAME, RENAME2 | runner RENAME with its flags | `RENAME_NOREPLACE`; `RENAME_EXCHANGE` (`EINVAL` on Windows, §5.5); `RENAME_WHITEOUT` `EINVAL` |
| LINK | daemon | `EPERM` (E26); the runner has no LINK operation |
| OPEN | runner OPEN | access and mode checks; `O_TRUNC` applied (a mutating request); `FOPEN_KEEP_CACHE` per §6.3.7 |
| READ | runner READ | up to max_read bytes |
| WRITE | runner WRITE | applied before the reply (§6.4.1) |
| STATFS | runner STATFS | what the floor and the mount's caps leave (§6.7.5) |
| RELEASE, FLUSH | daemon | 0: the runner holds no handle (§5.5), and every write is already applied |
| FSYNC | runner FSYNC | `fsync` or `fdatasync` (Linux), `F_FULLFSYNC` (macOS), `FlushFileBuffers` (Windows) |
| OPENDIR | runner LISTDIR | the directory's snapshot (§6.3.7) |
| READDIR, READDIRPLUS, RELEASEDIR | daemon | from the snapshot; RELEASEDIR frees it |
| FSYNCDIR | runner FSYNCDIR | `fsync` of the directory; 0 on Windows |
| SETXATTR, GETXATTR, LISTXATTR, REMOVEXATTR | daemon | `EOPNOTSUPP` (E42); the runner has no xattr operation |
| FALLOCATE | daemon | `EOPNOTSUPP` (E45) |
| TMPFILE | daemon | `EOPNOTSUPP`: an `O_TMPFILE` file is named by `linkat`, which LINK refuses anyway; callers fall back to a named file |
| INTERRUPT | daemon | §6.4.4 |
| IOCTL | daemon | `ENOTTY` |
| GETLK, SETLK, SETLKW, ACCESS | daemon | `ENOSYS`; never sent, since locks are not negotiated and `default_permissions` has the kernel check modes itself |
| POLL, BMAP, LSEEK, COPY_FILE_RANGE, SETUPMAPPING, REMOVEMAPPING, SYNCFS, STATX | daemon | `ENOSYS`: the kernel falls back (POLL: always ready; LSEEK: a plain seek; COPY_FILE_RANGE: read and write; STATX: GETATTR), or never sends it |
| NOTIFY_REPLY | daemon | ignored: the daemon never asks for one |
| any other | daemon | `ENOSYS` |

Which write opcodes gVisor sends, and whether it passes each answer through as Linux does, is **B1b.2**; reads,
listings and metadata are exercised by B1b.11's workloads. **Fallback** for an opcode gVisor does not support: that
system call fails in the sandbox with gVisor's error, the guide names it, and nothing else changes. If one the mount
cannot do without is missing (CREATE, WRITE, SETATTR of the size, RENAME, UNLINK, MKDIR, RMDIR), the mount cannot work
as specified, and the coordinator asks the owner before build tasks are filed.

#### 6.3.5 The runner's operations

Seventeen, and nothing else. A request names a path (components) and, where the object exists, the file id it expects
(§6.3.3).

| Op | Mutating | Request | Reply |
| --- | --- | --- | --- |
| LOOKUP | no | parent, name | attributes, generation |
| GETATTR | no | path | attributes, generation |
| READLINK | no | path | the target (at most 4,095 bytes) |
| LISTDIR | no | path | every entry with its attributes, in chunks of at most 256 KiB (MORE) |
| OPEN | only with `O_TRUNC` | path, access, `O_TRUNC`, `O_APPEND` | attributes, generation |
| READ | no | path, offset, size (at most max_read) | bytes, generation |
| WRITE | yes | path, offset, data (at most max_write), append | count, generation before and after |
| CREATE | yes | parent, name, mode, exclusive | attributes, generation |
| MKDIR | yes | parent, name, mode | attributes |
| SYMLINK | yes | parent, name, target | attributes |
| UNLINK, RMDIR | yes | parent, name | — |
| RENAME | yes | from parent and name; to parent and name; flags | — |
| SETATTR | yes | path; any of size, mode, atime, mtime | attributes, generation |
| FSYNC, FSYNCDIR | no | path, datasync | — |
| STATFS | no | — | blocks, free blocks, files, free files, name limit |

- "Mutating" means the id table keeps its reply (§6.4.2) and the mode gate checks it (§6.7.4). An OPEN for writing
  without `O_TRUNC` changes nothing but meets the mode gate too, so a read-only session's `open(O_WRONLY)` fails at the
  open, not at its first write.
- **`O_APPEND`.** The offset in a FUSE WRITE is the sandbox kernel's, computed from a size it may have cached. So the
  daemon marks each WRITE on a handle opened with `O_APPEND` (from the open flags it saw), and the runner writes it at
  the end of its file (`O_APPEND` on the runner's open), whatever the offset says.
- **Listings** hold at most **100,000 entries**; OPENDIR of a larger directory is `EFBIG` (a row added to §4). The
  daemon holds at most 32 MiB of listings at once; an OPENDIR past that is `ENOMEM`.

#### 6.3.6 The write path and max_write

- **No writeback cache, ever** (F6). Each `write(2)` becomes one or more WRITE requests of at most max_write, sent one
  after another; the call returns after the last reply, so what it reports written is on the runner's OS.
- **Default: the page cache on, `direct_io` off.** Reads are cached in the sandbox's kernel under §6.3.7's rules;
  writes pass through it synchronously; shared writable `mmap` works where gVisor allows it, its dirty pages written
  back as ordinary WRITE requests at `msync` or by the kernel's writeback, all through the id table. **Settled by
  B1b.5, B1b.6 and B1b.7. Fallback**, if in this mode a stalled backend ends in `OOMKilled` (B1b.7) or gVisor holds
  writes back from the daemon (B1b.6): `FOPEN_DIRECT_IO` on every open for writing, so those files bypass the cache
  and each write waits for its request. Shared writable `mmap` of such a file then fails (`ENODEV`) unless B1b.5 shows
  gVisor allows it with `direct_io`, and the guide says to build anything that maps its outputs (linkers, sqlite) in
  `/work`. If B1b.7 shows the OOM in both modes, the mount cannot meet criterion 3 as specified, and the coordinator
  asks the owner.
- **max_write = max_read = 128 KiB by default**: Linux's own default without `FUSE_MAX_PAGES`, so it needs no
  measurement to work. One sequential writer moves at most max_write per round trip: 128 KiB at 5 ms is 25 MiB/s.
  **Settled by B1b.6, B1a.3 and B1a.2:** 512 KiB when gVisor delivers writes that large (B1b.6), the relay's
  throughput at 1 MiB frames is at least 1.5× that at 64 KiB frames (B1a.3), and the round trip's p95 with 16 requests
  in flight beside a bulk transfer stays within 2× its idle p95 (B1a.2: one ordered stream, so a large frame delays the
  small ones behind it). **Fallback:** 128 KiB. 512 KiB is the ceiling: a WRITE's header and path (under 17 KiB) and
  its data must fit one 1 MiB frame with room to spare.
- If B1b.6 shows that gVisor sends one request per 4 KiB whatever max_write says, B1b.11's 500 MB write shows the
  cost. There is no fallback inside F6 (the daemon may not answer before the runner does), so a missed threshold goes
  to the owner.

#### 6.3.7 Caching, invalidation and the staleness bound

- **Entries and attributes are cached for T**, positive and negative alike; **T = 1 s** by default. So a file made on
  the runner may stay invisible for up to T under a name the sandbox looked up and missed, and one changed or deleted
  may show its old attributes for up to T.
- **Listings.** OPENDIR fetches the whole directory as one snapshot (as v2), with each entry's attributes; READDIR and
  READDIRPLUS are served from it. For T after fetching it, the daemon answers LOOKUP and GETATTR of its entries from
  it too, so a cold `ls -l` or `grep -r` costs a round trip per directory, not per file.
- **Contents at open (close-to-open).** OPEN is a round trip and returns the current generation. The daemon sets
  `FOPEN_KEEP_CACHE` only when it equals the generation under which the kernel's cached pages were read; otherwise the
  kernel drops them. So a process that opens a file after a runner-side change has finished reads the new contents.
- **Inside an open file**, pages already cached may be served until it is reopened. A READ or WRITE reply whose
  generation is not the daemon's (someone else changed the file) makes the daemon invalidate that inode's pages and
  attributes, where notices work (B1b.3). `FUSE_AUTO_INVAL_DATA` is requested; the bound does not rely on it.
- **The sandbox's own writes:** a WRITE reply carries the generation before and after. When "before" is the daemon's,
  the change was the sandbox's own, and "after" becomes the cached generation.

**The bound criterion 3 uses:**

> A change on the runner is seen by a process in the sandbox that looks the path up, lists its directory, reads its
> attributes or opens it more than **T** (1 s) after the change finished. A file the process already has open may show
> older contents until it opens it again. A command the mounting session starts in the sandbox sees every change that
> finished before it started.

- **Invalidation notices (B1b.3).** Where `FUSE_NOTIFY_INVAL_ENTRY` and `FUSE_NOTIFY_INVAL_INODE` work, the daemon uses
  them for a generation change seen in any reply (that inode's pages and attributes, at once) and for the barrier.
  **Fallback:** without them, a generation change waits out T, as the bound allows, and the barrier waits as below.
- **The barrier.** The usual flow is: the agent edits files on the runner, then runs the tests in the sandbox. Before
  the runner starts a command in that sandbox for the mounting session (`bg_run {sandbox}`, or `orbit sandbox exec`,
  which asks the job service), it finishes every request it has in progress, sends the daemon NOTICE "barrier" on the
  same ordered stream, and waits for the answer; every reply that could predate the change has then reached the daemon.
  The daemon drops its listings and cached attributes and, with notices, invalidates each entry and inode it handed the
  kernel in the last T (it keeps that list; the request rate bounds it), then answers. Without notices, it answers T
  after the barrier, and until then gives the kernel only answers it may not cache; the command starts up to T later.
  Commands of other sessions and the owner's terminal do not pass through this runner; for them the bound is T.
- **T and the open round trip are measurement-dependent: B1b.11** at B1a.1's p95. **Fallbacks, in order:** (1) raise
  T, up to 5 s, and the bound with it; (2) answer an OPEN for reading in the daemon, with no round trip, when the
  node's attributes are younger than T, with `FOPEN_KEEP_CACHE` when its generation is unchanged: contents at open may
  then be stale by up to T, like metadata, and the bound says so. If the workloads still miss their thresholds, the
  coordinator asks the owner.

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

- The daemon keeps at most **32** requests in the runner's hands (§4) and at most **32** more waiting with their data.
  Past that it stops reading `/dev/fuse`, and further requests wait in the sandbox's kernel, where a signal still ends
  them, since they never reached the daemon. Its memory for requests is at most 64 × (max_write + 17 KiB): 9 MiB at
  128 KiB, 33 MiB at 512 KiB.
- The runner works on at most 32 requests at once and reads no further frame while it has 32, so a flood waits in the
  relay's TCP windows, not in anyone's memory.

#### 6.4.4 Interrupts (B1b.4)

- **A non-mutating request:** the daemon answers `EINTR` at once, gives the id up and drops the runner's late reply.
- **A mutating request not yet sent** on any stream (queued, or held while the stream was down): `EINTR` at once; it is
  never sent.
- **A mutating request in the runner's hands:** the daemon sends CANCEL. If the runner has not started applying it (it
  is still waiting on a rate limit or a slot), it enters it as done with `EINTR`, never applies it, and answers
  `EINTR`; a resend of that id later gets the same `EINTR`. Otherwise CANCEL is ignored and the real reply follows. The
  daemon passes on whichever arrives. So `EINTR` on a mutating request always means "not applied".
- **SIGKILL.** On Linux, the kernel waits for the answer to a request the daemon has already read, even for a killed
  process. So a writer killed while its mutating request is in the runner's hands ends when that request is answered:
  by the runner, with `EIO` at the reattach limit (§6.4.5), or with `EIO` within 5 s of a stop (§6.6.5). Its request
  is applied at most once. Whether gVisor behaves the same is part of B1b.4 and B1b.7; if it lets the killed writer go
  at once, nothing changes on the runner.
- **Fallback** if gVisor delivers no `FUSE_INTERRUPT` (B1b.4): a signal ends a request only when its answer comes; the
  guide says so, and the `EINTR` paths above are never taken.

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

On the daemon's side, the supervisor's spec (§6.9, SUP) checks that no reply reaches the (fake) kernel before the
runner's REPLY, that waiting requests are resent in id order after a reattach, and the SIGTERM and L paths. The .3 walk
(§6.9, WALK) repeats the append case across a real deploy.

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
  passed belongs to the mount instance that holds K. This is hygiene, not a boundary (F8): root in the sandbox may be
  able to read K out of the daemon (B1b.9; the run Pod adds only `SYS_ADMIN` to the runtime's default capabilities,
  `managed-sandbox-pods.ts:245`, which do not include `CAP_SYS_PTRACE`, and the daemon is not dumpable, but §2.2
  assumes the worst), and with K it could talk to the runner as the daemon, which gives it nothing the mount does not
  (§2.3). A command that dials the rendezvous cannot attach without K (a supervisor spec, §6.9).
- **Retries, at once.** The runner's mount client reattaches when the WebSocket closes with 1011 or 1012 or
  abnormally, or when nothing, not even a PONG, has arrived for 60 s: at once, then after 100 ms, doubling to 1 s, with
  ±20 % jitter, until L has passed since the loss. It stops early on 404 (the sandbox is gone), 409 (the mount's row
  has ended, or the sandbox is not running), 403, and after 3 refused proofs. The CLI's backoff (1 s doubling to 15 s,
  `sandbox_cli.go:568-572`) suits a person watching output; a mount blocks every file operation in the sandbox until it
  is back, so the gap after the apiserver returns must be short, here at most about a second.
- **L, the reattach limit: 120 s by default. Settled by B1a.4:** L = max(60 s, 4 × the longest stall B1a.4 measures
  from either side), at most 10 minutes (the commands' unattached limit, `commands.go:29`). **Fallback** without
  B1a.4's figure: 120 s. A writer waits at most L for an unreachable runner before `EIO`.
- **Liveness.** The runner sends PING every 20 s, and the daemon answers PONG. The WebSocket carries the client's ping
  as the CLI's does, so the relay beats the row every 30 s (§6.6.3).
- **A dead daemon** (killed, crashed): `ctl mount-attach` finds no listener and ends with "the mount is gone"; the
  apiserver closes the relay with 1000, the row ends `LOST`, and the runner stops. A standing mount is not made again
  by itself here: the session sees it in `sandbox_list` and mounts again, and `ctl mount` detaches the dead mount first
  (§6.2.2), which **B1b.8** checks is possible. **Fallback** if gVisor cannot detach a dead FUSE mount:
  `/mnt/worktree` answers `ENOTCONN` until the sandbox is stopped and woken, and the mount call says so.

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
whenever the commands exit on SIGTERM, as one without a mount does. **B1b.7** checks it with a stalled backend.
**Fallback** if 5 s of drain does not fit: 1 s, or none (`EIO` at SIGTERM); the in-flight writes then get errors,
which at most once allows.

#### 6.6.6 Memory

The daemon holds the requests of §6.4.3 (at most 33 MiB), listings (at most 32 MiB) and one node per inode the
sandbox's kernel holds (its name and about 100 bytes; FORGET bounds them). It runs within the Pod's memory limit like
any process; B1b.7 watches it with a stalled backend.

### 6.7 The runner's file server (task section 6)

#### 6.7.1 Where it lives

A new package, `src/runner-go/mountfs` (beside `sandboxtar`): `walk_linux.go`, `walk_darwin.go`, `walk_windows.go`
(§3.1, §3.2); `names.go` (§3.3, and §3.4's canonical form); `deny.go` (`.git`, repositories, the fixed and computed
denied paths, excludes); `bounds.go` (§4); `ops.go` (§6.3.5); `idtable.go` (§6.4.2); `server.go` (the handshake, the
streams, the pipeline below). The session's job service holds the mount client (attach, retries, holders, the
barrier), so a mount outlives the CLI and the engine but not the runner (v2 §3.4; §6.4.5).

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

Every handle is closed before the answer (§5.5); the root's is the only one kept.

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
from the next one, and a switch back restores writes with no remount.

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
  and one per runner process (128 and 256 MiB/s), shared by every session's mounts there.
- **Listings:** 100,000 entries (§6.3.5).
- **Across a restart:** the counts do not survive; the floor does (§6.4.5).

#### 6.7.6 Checks at mount

Before it answers `mount`, the runner checks that the worktree is the session's own checkout (the seed's check, design
§7.1) and that the call did not come by the owner's path (S17); that the root's file system is one §5.1 allows (on
Linux, without case folding on the root); the OS version (Linux 5.6, macOS 11); on Windows, once allowed, that the root
is not a volume's root. Then it opens the root's handle and records its device, file id, mount id and final path
(§3.1), reads git's configuration (§6.7.7) and probes `openat2` (§6.7.3).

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

### 6.8 Forks a measurement settles

| Fork | Default | Settled by | Fallback |
| --- | --- | --- | --- |
| A FUSE mount from a `pods/exec` process with no runtime change (§6.2.2) | it works | B1b.1 | None inside the project's limits: the mount cannot work, and the coordinator asks the owner |
| The daemon outlives its `pods/exec` session (§6.2.2) | it does | B1b.8 | The mount lives as long as its exec stream; a deploy ends it with `EIO`, and the runner mounts again; criterion 3's exactly-once clause goes to the owner |
| A dead mount can be detached and replaced (§6.5) | it can | B1b.8 | Stop and wake to use `/mnt/worktree` again |
| The write path (§6.3.6) | page cache, no `direct_io` | B1b.5, B1b.6, B1b.7 | `direct_io` on opens for writing; shared writable `mmap` of those only if B1b.5 allows it; an OOM in both modes goes to the owner |
| max_write (§6.3.6) | 128 KiB | B1b.6, B1a.3, B1a.2 | 128 KiB; 512 KiB only when all three allow it |
| The write opcodes (§6.3.4) | all pass through | B1b.2 | An unsupported one fails with gVisor's error, named in the guide; a missing core one goes to the owner |
| Invalidation notices (§6.3.7) | used for generation changes and the barrier | B1b.3 | Changes wait out T; the barrier waits up to T |
| T and the open round trip (§6.3.7) | T = 1 s; every OPEN asks the runner | B1b.11 at B1a.1's p95 | T up to 5 s; then local opens within T; then the owner |
| Interrupts (§6.4.4) | the `EINTR` paths | B1b.4 | A signal ends a request only when its answer comes |
| The drain at stop (§6.6.5) | 5 s | B1b.7 | 1 s, or `EIO` at SIGTERM |
| The reattach limit L (§6.5) | 120 s | B1a.4 | 120 s |
| ptrace of the daemon, its `/proc/<pid>/fd` (§6.5) | assumed possible | B1b.9 | None needed: no rule rests on the daemon (§2.3) |
| A v1 command can `unshare` and mount (§6.2.2) | — | B1b.10 | None needed here: a v1 finding for the owner |
| The thresholds: 5× from a Cloud session, 20× from the Mac | — | B1b.11 at B1a.1's p95 from each side | A miss goes to the owner before build tasks are filed (project instructions). At most once sets the floor of the cost: two round trips per small file (CREATE, WRITE), and one per max_write of a sequential write |

### 6.9 Build tasks for criteria 3–5 (task section 7)

The coordinator holds three placeholders until v3 is reviewed: "Build the read-write mount (Cloud and Mac)"
(`358aN3ljR9B2Gh76i3Aiz`, criterion 3), "Windows: escape table in runner-go CI and refusal until release"
(`358aN3n66BomLAf2gdxJS`, criterion 4) and "Docs: S22 and the mount as built…" (`358aN3nyPitW66qRrJjOQ`, criterion
5). This split replaces the first with P, SUP, API, RUN, CI-MAC, RUN-MAC and WALK, and narrows the other two to WIN
and DOCS. A spec named here is new unless it names an existing file; "CI" is the job that already runs that module's
tests, unless the task adds one.

| Task | Scope | Specs | Criterion | After |
| --- | --- | --- | --- | --- |
| **P. Protocol** | §6.3.1–§6.3.5 and §6.5's handshake as a byte-level contract: every layout, the errnos, the MAC inputs; golden vectors in `contracts/sandbox-mount/v1/` | `TestMountProtocolVectors` in `sandbox-init` and in runner-go's `mountfs`: every vector decodes and re-encodes byte for byte; one vector per protocol error | 3 | — |
| **SUP. Supervisor and base image** (`src/sandbox-init`) | `ctl mount`, `ctl mount-attach`, `ctl unmount` and `__mountd` (§6.2.2, §6.3.4, §6.4.3, §6.4.4, §6.5, §6.6.5); records and `status.mounts` (§6.6.2); the detach before `sync`; a new base image, released and admitted through the .3 webhook the normal way (not a webhook exception) | On `go-sandbox-init` (`-race`), the daemon against a fake `/dev/fuse` and a fake runner: no kernel reply before the runner's REPLY; resend in id order after a reattach; the handshake both ways, wrong MACs, a stale epoch; a command dialling the rendezvous without K cannot attach; the SIGTERM drain; `EIO` and exit at L; the local opcodes of §6.3.4; `ctl` re-frames and passes no other kind; the target checks (symlink, file, non-empty, swapped); the `/dev/fuse` device check; the control socket refuses `mount`, `mount-attach` and `unmount`; a live mount leaves `commandsRunning` at 0; `live` and `dead` in `status`. In the k3s lab (gVisor release-20261123.2): a mount, a reattach after the exec stream ends, a stop with a stalled backend within stopGrace | 3 | P |
| **API. Apiserver** | The three ops and their checks (§6.2.3, §6.6.3); kind 4 relayed and counted; `mount_mode` and the partial unique index (one migration); settle and idle; the sweep's unmount for ended sessions; the older image's refusal; the 1000, 1011 and 1012 closes | pg specs: one live mount per sandbox (another session's → 409 naming it; the same session's in the other mode → 409); attach only by the mounting session, refused to another session and to the owner's path; unmount by another session and by the owner; the owner's path cannot mount; a mount counts toward the 8; settle keeps a `live` mount across a simulated deploy, and ends `dead` (with `ctl unmount`) and absent ones `LOST`; idle ignores a live mount; the sweep unmounts an ended session's mount; a stop ends the mount's row with the stop's state; exit 2 gives the refusal's words. Unit: kind 4 passes both ways byte for byte; a message over `MAX_FRAME + 1` is refused | 3 | P |
| **RUN. Runner-go: the file server on Linux, the mount client, the tools** | §6.7 on Linux; §6.4 and §6.5 on the runner's side; the mode gate; the barrier; the remount after a restart; clock skew; §6.2.3's inputs and tools (`sandbox_create`, `sandbox_wake`, `sandbox_mount`, `sandbox_unmount`, `sandbox_list`, `bg_run {mount}`, `orbit sandbox mount`, `unmount` and `exec --mount`), the new tools in the operation catalog; the Windows refusal; each description carrying S22's "What this exposes" paragraph word for word (§1.1) | On `go-runner` (Linux): `TestMountEscapeTable` (every row); `TestMountAtMostOnce` (§6.4.6); bounds (`ENOSPC` at the floor, `EDQUOT` at each cap, rates that delay and never refuse, 32 parallel requests that cannot pass a cap); the handshake (K never sent after OPEN, a bad MAC refused, the epoch moving only on a proof, 3 bad proofs ending the mount); retries (the first at once, the 1 s cap, stopping at L and on 404, 409 and 403); the mode gate (each mode, both sources, the stricter winning, an unknown mode `EROFS`, a switch applying at the next request); git's configuration (an include or `core.hooksPath` changed between two writes governs the second); excludes (hidden, uncreatable, canonical form, `!` refused); the barrier, with and without notices, against a fake daemon; a restart (records without K, unmount, remount); the tools' inputs and the descriptions pinned to §1.1's paragraph; the existing catalog specs (`agent_primer_test.go`, `agent_guide_test.go`) with the new tools | 3 | P |
| **CI-MAC. runner-go on macOS** (F11) | A `go-runner-macos` job on `macos-latest` in `ci.yml` that runs `mountfs` and the mount specs by name; not the whole module, which is not green on macOS today (no CI has run it there) | The job itself, green, running RUN-MAC's specs | 3 | RUN |
| **RUN-MAC. Runner-go on macOS** | `walk_darwin.go`; the macOS column of §3.5, and §5 on macOS (APFS only, the stored-name check, dataless files E24, `F_FULLFSYNC`, `renameatx_np`) | On `go-runner-macos`: `TestMountEscapeTable` (every row), `TestMountAtMostOnce`, the §5 specs (modes, times, xattrs refused, create and rename on case-insensitive APFS) | 3 | RUN, CI-MAC |
| **WIN. Runner-go on Windows** (narrows `358aN3n66BomLAf2gdxJS`) | `walk_windows.go`; the Windows column; the refusal until the release; a walk task filed for after it | On `go-runner-windows` (`ci.yml:339`): `TestMountEscapeTable` (every row), `TestMountAtMostOnce`, the §5.2 and §5.5 specs (modes and the exec bit, a sharing violation `EBUSY` after 3 tries, POSIX delete and rename, `RENAME_EXCHANGE` `EINVAL`); a spec that a Windows runner refuses with the stated reason; the filed walk task's link | 4 | RUN |
| **DOCS** (narrows `358aN3nyPitW66qRrJjOQ`) | S22 as S26 in `docs/sandbox-design.md`, and the mount as built; the runbook (records, `status.mounts`, unmounting by hand, a dead mount); the agent guide (opt-in, read-only, excludes, the barrier, building in `/work`, answer f); the tool descriptions; all in English | Review against the built code; the catalog and description specs of RUN stay green | 5 | SUP, API, RUN |
| **WALK. The .3 walk** | After the build lands, from a Cloud session and from the Mac: read and write through an opt-in mount; files created, changed, renamed and deleted both ways, with checksums; a writer appending numbered lines across a scheduled deploy (or one the owner OKs), then counting them; hostile probes from inside the sandbox (§3.5's rows by hand, the control socket, killing the daemon, taking its name, a forged HELLO); a Plan-mode session's mount answering `EROFS`; a stop with the mount attached within 20 s; idle with a mount | An uploaded report cited as FILE, each step with its job id | 3 | SUP, API, RUN, CI-MAC, RUN-MAC |

Order: P first, since every other task reads its vectors; then SUP, API and RUN side by side; CI-MAC with RUN; RUN-MAC
and WIN after RUN; DOCS and WALK last. No task changes .3's runtime, its webhook, the NetworkPolicy or a Pod's
capabilities: the base image goes through the webhook as any release does.

## 7. Open questions

### For part 2 (each names the spike item that settles it, where one does)

1. **Frames and operations.** The opcode set for a read-write mount, the frame format inside the exec stream (v2:
   256 KiB frames), node ids and how they map to paths, `READDIR` chunking. Which opcodes work under gVisor: B1b
   "every write opcode".
2. **At most once (F6).** No write-behind; the kernel's reply follows the runner's acknowledgement; "acknowledged"
   means applied to the runner's OS, `fsync` only on `FSYNC`; after a runner restart or past the reattach limit the
   mount answers `EIO` and no mutating request is replayed, unless part 2 persists the id table, with reasons. The
   fault-injection spec that drops the acknowledgement after apply, per opcode.
3. **Reattach (F8).** The challenge-response in which the daemon proves it knows the per-mount secret and the runner
   never sends it first; the attach epoch; its own immediate-retry reattach rather than the CLI's 1–15 s backoff
   (`sandbox_cli.go`), sized by B1a's restart stall.
4. **Who mounts (F8).** Only the `ctl` process `pods/exec` starts; the fixed target, mounted from inside the chroot;
   no mount operation on the control socket (v2 §3.2). Whether a v1 command can already `unshare` and mount: B1b.
5. **Lifecycle (F12).** The daemon out of `commandsRunning` (`serve.go`), reaped and killed at stop, a stop with the
   mount attached within `stopGrace` (20 s); idle and settle from the supervisor's `status`; the records; the old
   base image's refusal. B1b: the daemon surviving its `pods/exec` session, a dead mount detached and remounted.
6. **Staleness.** What the sandbox sees of changes made on the runner, and how soon: FUSE invalidation notices (B1b);
   if they do not work, the bound v3 states and criterion 3 uses.
7. **Memory.** A stalled backend with writes of twice the Pod's memory must block, not `OOMKill` (B1b); the daemon's
   queue bound.
8. **mmap.** Shared writable `mmap` with `msync`, with and without `direct_io` (B1b).
9. **The opt-in's surface.** The input on `sandbox_create` and on the call (answer a), read-only as a mode; the
   per-mount exclude list's syntax and who sets it (answer f); how the runner learns the session's current mode at
   each request (answer c).
10. **The computed denied paths.** How the runner watches git's configuration for changes during a mount.
11. **Clock skew.** How it is measured at mount (§5.3).
12. **Counts across a runner restart** (§4).
13. **macOS CI (F11).** runner-go has no macOS CI job today; a build task adds one, or the macOS column of §3.5 has no
    home. Windows already runs (`ci.yml:341`).
14. **F3–F5 and F10.** The project instructions quote F1, F2, F6–F9, F11 and F12 of the project-plan review (SubAgent
    run `358PXKLn2gTHh2UpkmZ3X`), not F3–F5 or F10. Part 2 reads them from the review and folds them in.

### For the coordinator, to put to the owner

- **C1.** S22's number collides with S22 on `main` (the kept limit). Proposed: record it as **S26** in
  `sandbox-design.md`, keeping "S22" as this project's working name.
- **C2.** S22 adds two disclosure sentences beyond the ones the owner listed: that a readable secret can be sent over
  the public internet, and that written files can carry instructions to the agent. Both follow from the design; the
  owner may strike them.
- **C3.** Answer b: should a later version let the owner lift the denied paths per mount by card? v1.1: no.
- **C4.** ReFS (Windows Dev Drive) worktrees: refused in v1.1 (§5.1). Supporting them needs its own rows (no 8.3
  names, different reparse behaviour).
- **C5.** The reading of answer c: Default and Don't Ask count as approval modes (read-only); Accept Edits, Auto and
  Bypass get read-write.

## 8. Where the review findings land

| Finding | Where in v3 |
| --- | --- |
| F1 (no-follow walk per OS, `.git` at any depth, aliases, portable names, identity check, one table) | §3.1–§3.5 |
| F2 (hard links, LINK, mount points) | §3.5 E25–E28 |
| F6 (at most once) | Part 2 (§7 item 2) |
| F7 (runner disk, caps, rates) | §4; §3.5 E45–E47 |
| F8 (enforcement on the runner; reattach; who mounts) | §2.3; part 2 (§7 items 3–4) |
| F9 (per-OS semantics) | §5 |
| F11 (macOS CI) | §7 item 13 |
| F12 (daemon lifecycle) | Part 2 (§7 item 5) |
| Owner answers a–g | §1 |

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
