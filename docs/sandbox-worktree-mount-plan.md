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

Not in this part. A separate task writes it into this document, taking §2–§5 as fixed inputs, v2's stage B design (§3
of `10a4ad0d41:docs/sandbox-worktree-mount-plan.md`) as its starting point, and the questions in §7 as its list.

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
