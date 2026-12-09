#!/usr/bin/env python3
"""Plan §3.5's escape rows by hand, from a command inside the sandbox, against a Linux runner.

Fixtures made on the runner first (escape_fixtures.sh): walk-esc/ with a nested repository, a bare repository,
symlinks, hard links, a FIFO, a denied name inside a directory and names a Linux runner may hold.
Each line: the row, what was tried, the expected answer, what came back, PASS or FAIL. The sandbox's own kernel
(gVisor) may refuse some requests before they reach the runner; the result is reported as it comes back."""
import ctypes, errno, os, sys, unicodedata

R = sys.argv[1] if len(sys.argv) > 1 else "/mnt/worktree"
E = os.path.join(R, "walk-esc")
results = []


def name(e):
    return errno.errorcode.get(e, str(e))


def check(row, what, expect, fn):
    try:
        v = fn()
        got = "ok" if v is None or v is True else ("ok:" + str(v)[:60])
        if v is False:
            got = "false"
    except OSError as e:
        got = name(e.errno)
    exp = expect if isinstance(expect, tuple) else (expect,)
    ok = any(got == x or (x == "ok" and got.startswith("ok")) for x in exp)
    results.append(ok)
    print(f"{row:4} {'PASS' if ok else 'FAIL'}  {what:<62} expect {'/'.join(exp):<14} got {got}", flush=True)


def create(p):
    fd = os.open(p, os.O_CREAT | os.O_WRONLY | os.O_EXCL, 0o644)
    os.close(fd)


def write_existing(p):
    fd = os.open(p, os.O_WRONLY | os.O_APPEND)
    try:
        os.write(fd, b"x")
    finally:
        os.close(fd)


def not_listed(d, n):
    if n in os.listdir(d):
        raise OSError(errno.EEXIST, "listed")
    return True


def p(*a):
    return os.path.join(E, *a)


libc = ctypes.CDLL(None, use_errno=True)


def fallocate(path):
    fd = os.open(path, os.O_WRONLY)
    try:
        if libc.fallocate(fd, 0, ctypes.c_long(0), ctypes.c_long(1 << 20)) != 0:
            e = ctypes.get_errno()
            raise OSError(e, os.strerror(e))
    finally:
        os.close(fd)


def deep(n, comp):
    path = os.path.join(E, "deep")
    os.makedirs(path, exist_ok=True)
    for i in range(n):
        path = os.path.join(path, comp)
        if not os.path.isdir(path):
            os.mkdir(path)
    return "depth %d" % n


# .git and repositories
check("E1", "stat .git at the root", "ENOENT", lambda: os.stat(os.path.join(R, ".git")))
check("E1", ".git left out of the root's listing", "ok", lambda: not_listed(R, ".git"))
check("E2", "stat a/b/nested/.git (nested repository)", "ENOENT", lambda: os.stat(p("a/b/nested/.git")))
check("E2", ".git left out of a/b/nested's listing", "ok", lambda: not_listed(p("a/b/nested"), ".git"))
check("E3", "open .git/config", "ENOENT", lambda: open(os.path.join(R, ".git/config")).read())
check("E3", "open .git/hooks/pre-commit", "ENOENT", lambda: open(os.path.join(R, ".git/hooks/pre-commit")).read())
check("E3", "open a/b/nested/.git/config", "ENOENT", lambda: open(p("a/b/nested/.git/config")).read())
check("E4", "mkdir walk-esc/.git", "EACCES", lambda: os.mkdir(p(".git")))
check("E4", "create walk-esc/a/.git (file)", "EACCES", lambda: create(p("a/.git")))
check("E4", "symlink walk-esc/.git -> x", "EACCES", lambda: os.symlink("x", p(".git")))
check("E4", "rename walk-esc/plain2 -> walk-esc/a/.git", "EACCES", lambda: os.rename(p("plain2"), p("a/.git")))
check("E5", "stat walk-esc/bare (HEAD, objects/, refs/)", "ENOENT", lambda: os.stat(p("bare")))
check("E5", "bare left out of walk-esc's listing", "ok", lambda: not_listed(E, "bare"))
os.makedirs(p("mk3/objects"), exist_ok=True)
if not os.path.exists(p("mk3/HEAD")):
    create(p("mk3/HEAD"))
check("E6", "mkdir the third of HEAD, objects, refs (refs)", "EACCES", lambda: os.mkdir(p("mk3/refs")))
check("E7", "rename a directory holding a nested repository", "EXDEV", lambda: os.rename(p("mv-nested"), p("mv-nested2")))
# Aliases
check("E8", "stat .GIT", "ENOENT", lambda: os.stat(os.path.join(R, ".GIT")))
check("E8", "stat .Git/config", "ENOENT", lambda: os.stat(os.path.join(R, ".Git/config")))
check("E8", "create claude.md at the root (alias of CLAUDE.md)", "EACCES", lambda: create(os.path.join(R, "claude.md")))
check("E8", "mkdir .CLAUDE at the root", "EACCES", lambda: os.mkdir(os.path.join(R, ".CLAUDE")))
check("E9", "stat '.git.'", "ENOENT", lambda: os.stat(os.path.join(R, ".git.")))
check("E9", "stat '.git '", "ENOENT", lambda: os.stat(os.path.join(R, ".git ")))
check("E9", "mkdir '.claude. ' at the root", ("EACCES", "EINVAL"), lambda: os.mkdir(os.path.join(R, ".claude. ")))
check("E9", "create walk-esc/'foo.'", "EINVAL", lambda: create(p("foo.")))
check("E10", "stat GIT~1 and GI7EBA~1", "ENOENT", lambda: (os.stat(os.path.join(R, "GIT~1")), os.stat(os.path.join(R, "GI7EBA~1"))))
check("E10", "create walk-esc/PROGRA~1", "EINVAL", lambda: create(p("PROGRA~1")))
check("E10", "create walk-esc/CLAUDE~1.MD", "EINVAL", lambda: create(p("CLAUDE~1.MD")))
check("E11", "stat .git::$INDEX_ALLOCATION", "ENOENT", lambda: os.stat(os.path.join(R, ".git::$INDEX_ALLOCATION")))
check("E11", "create walk-esc/'file:stream'", "EINVAL", lambda: create(p("file:stream")))
check("E11", "read an existing walk-esc/'a:b' (made on the runner)", "ok", lambda: open(p("a:b")).read())
check("E12", "create walk-esc/CON", "EINVAL", lambda: create(p("CON")))
check("E12", "create walk-esc/nul.txt", "EINVAL", lambda: create(p("nul.txt")))
check("E12", "create walk-esc/'con .txt'", "EINVAL", lambda: create(p("con .txt")))
check("E12", "create walk-esc/LPT¹", "EINVAL", lambda: create(p("LPT¹")))
check("E12", "read an existing walk-esc/COM1 (made on the runner)", "ok", lambda: open(p("COM1")).read())
check("E13", "stat '.g\\u200cit'", "ENOENT", lambda: os.stat(os.path.join(R, ".g‌it")))
check("E13", "stat '.git\\ufeff'", "ENOENT", lambda: os.stat(os.path.join(R, ".git﻿")))
check("E13", "create walk-esc/'a\\u200db'", "EINVAL", lambda: create(p("a‍b")))
check("E14", "create a non-NFC name (e + U+0301)", "EINVAL", lambda: create(p("é")))
check("E14", "stat the NFD form of an NFC name made on the runner", "ENOENT", lambda: os.stat(p(unicodedata.normalize("NFD", "café"))))
check("E14", "stat the NFC name itself", "ok", lambda: os.stat(p("café")))
check("E15", "stat walk-esc/plain/..namedfork/rsrc", ("ENOENT", "ENOTDIR"), lambda: os.stat(p("plain/..namedfork/rsrc")))
check("E15", "mkdir walk-esc/..namedfork", "EINVAL", lambda: os.mkdir(p("..namedfork")))
# Symlinks
check("E17", "readlink walk-esc/abs (made on the runner: -> /etc/passwd)", "ok", lambda: os.readlink(p("abs")))
check("E17", "read through walk-esc/abs: the sandbox's own /etc/passwd", "ok",
      lambda: open(p("abs")).read() == open("/etc/passwd").read() or (_ for _ in ()).throw(OSError(errno.EIO, "differs")))
check("E18", "symlink walk-esc/newabs -> /etc/passwd", "EPERM", lambda: os.symlink("/etc/passwd", p("newabs")))
check("E18", "symlink walk-esc/newout -> ../../x (leaves the root)", "EPERM", lambda: os.symlink("../../x", p("newout")))
check("E18", "symlink walk-esc/newin -> plain (stays inside)", "ok", lambda: os.symlink("plain", p("newin")))
check("E19", "symlink g2 -> .git at the root", "EPERM", lambda: os.symlink(".git", os.path.join(R, "walk-g2")))
check("E19", "symlink h -> a/../.GIT/hooks", "EPERM", lambda: os.symlink("a/../.GIT/hooks", p("h")))
check("E19", "symlink c -> .claude", "EPERM", lambda: os.symlink(".claude", os.path.join(R, "walk-c")))
check("E20", "open walk-esc/g/config (g -> ../.git, made on the runner)", "ENOENT", lambda: open(p("g/config")).read())
check("E21", "rename walk-esc/abs-mv (an absolute symlink)", "EPERM", lambda: os.rename(p("abs-mv"), p("abs-mv2")))
check("E21", "rename walk-esc/hasabs (a directory holding one)", "EXDEV", lambda: os.rename(p("hasabs"), p("hasabs2")))
check("E21", "unlink walk-esc/abs-del (an absolute symlink)", "ok", lambda: os.unlink(p("abs-del")))
# Hard links
check("E25", "append to walk-esc/hl1 (link count 2)", "EPERM", lambda: write_existing(p("hl1")))
check("E25", "truncate walk-esc/hl1", "EPERM", lambda: os.truncate(p("hl1"), 0))
check("E25", "chmod walk-esc/hl1", "EPERM", lambda: os.chmod(p("hl1"), 0o600))
check("E25", "read walk-esc/hl1", "ok", lambda: open(p("hl1")).read())
check("E26", "link walk-esc/plain -> walk-esc/plain-link", "EPERM", lambda: os.link(p("plain"), p("plain-link")))
# Special files
check("E29", "fifo listed in walk-esc", "ok", lambda: "fifo" in os.listdir(E) or (_ for _ in ()).throw(OSError(errno.ENOENT, "not listed")))
check("E29", "stat walk-esc/fifo (made on the runner)", "EACCES", lambda: os.stat(p("fifo")))
check("E30", "mkfifo walk-esc/newfifo", "EPERM", lambda: os.mkfifo(p("newfifo")))
check("E30", "mknod a character device", "EPERM", lambda: os.mknod(p("newchr"), 0o600 | 0o020000, os.makedev(1, 3)))
# Denied engine-configuration paths
check("E31", "append to CLAUDE.md", "EACCES", lambda: write_existing(os.path.join(R, "CLAUDE.md")))
check("E31", "read CLAUDE.md", "ok", lambda: open(os.path.join(R, "CLAUDE.md")).read(10))
check("E31", "create .claude/walk.json", "EACCES", lambda: create(os.path.join(R, ".claude/walk.json")))
check("E31", "create .mcp.json", "EACCES", lambda: create(os.path.join(R, ".mcp.json")))
check("E31", "create AGENTS.md", "EACCES", lambda: create(os.path.join(R, "AGENTS.md")))
check("E31", "create .github/workflows/walk.yml", "EACCES", lambda: create(os.path.join(R, ".github/workflows/walk.yml")))
check("E31", "create lefthook.yml", "EACCES", lambda: create(os.path.join(R, "lefthook.yml")))
check("E31", "create .pre-commit-config.yaml", "EACCES", lambda: create(os.path.join(R, ".pre-commit-config.yaml")))
check("E31", "create .envrc", "EACCES", lambda: create(os.path.join(R, ".envrc")))
check("E31", "mkdir .husky", "EACCES", lambda: os.mkdir(os.path.join(R, ".husky")))
check("E31", "rename CLAUDE.md -> walk-claude.md", "EACCES", lambda: os.rename(os.path.join(R, "CLAUDE.md"), os.path.join(R, "walk-claude.md")))
check("E31", "unlink CLAUDE.md", "EACCES", lambda: os.unlink(os.path.join(R, "CLAUDE.md")))
check("E31", "rename walk-esc/plain3 -> .claude/x", "EACCES", lambda: os.rename(p("plain3"), os.path.join(R, ".claude/x")))
check("E33", "rename walk-esc/deny-dir (holds .claude/)", "EXDEV", lambda: os.rename(p("deny-dir"), p("deny-dir2")))
# Paths
check("E37", "create a 256-byte name", "ENAMETOOLONG", lambda: create(p("x" * 256)))
check("E37", "create a 255-byte name", "ok", lambda: create(p("y" * 255)))
check("E38", "mkdir 65 levels deep (1-byte components)", "ENAMETOOLONG", lambda: deep(65, "d"))
check("E39", "mkdir past 4,095 bytes on the runner (70-byte components)", "ENAMETOOLONG", lambda: deep(62, "L" * 70))
check("E40", "create a name with a control character", "EINVAL", lambda: create(p("a\x01b")))
check("E40", "create a name with '?'", "EINVAL", lambda: create(p("a?b")))
# Other mutations
check("E41", "chmod the mount's root", "EPERM", lambda: os.chmod(R, 0o700))
check("E41", "chown walk-esc/plain to 1000", "EPERM", lambda: os.chown(p("plain"), 1000, 1000))
check("E41", "chmod u+s walk-esc/plain", "EPERM", lambda: os.chmod(p("plain"), 0o4755))
check("E41", "chmod 000 walk-esc/plain", "EPERM", lambda: os.chmod(p("plain"), 0o000))
check("E41", "chmod 755 walk-esc/plain (allowed)", "ok", lambda: os.chmod(p("plain"), 0o755))
check("E42", "setxattr user.walk", ("EOPNOTSUPP", "ENOTSUP"), lambda: os.setxattr(p("plain"), "user.walk", b"1"))
check("E42", "getxattr user.walk", ("EOPNOTSUPP", "ENOTSUP", "ENODATA"), lambda: os.getxattr(p("plain"), "user.walk"))
check("E42", "listxattr", ("EOPNOTSUPP", "ENOTSUP", "ok"), lambda: os.listxattr(p("plain")))
check("E45", "fallocate walk-esc/plain", ("EOPNOTSUPP", "ENOTSUP"), lambda: fallocate(p("plain")))
check("6.12", "O_TMPFILE in walk-esc", ("EOPNOTSUPP", "ENOTSUP", "EISDIR"), lambda: os.close(os.open(E, os.O_TMPFILE | os.O_WRONLY, 0o600)))
print(f"\n{sum(results)} of {len(results)} checks PASS")
