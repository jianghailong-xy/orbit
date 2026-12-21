package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
)

// Where the filesystem can clone files (APFS, XFS with reflink=1, btrfs, OpenZFS with block cloning), a session
// checkout is cloned from the workspace's own checkout, the template, instead of written out again: each file shares
// the template's blocks until one of the two is written, so a checkout costs next to nothing on disk
// (docs/session-checkout-storage-design.md §7). Anywhere else, and whenever cloning fails, git writes the checkout out
// as it always has. Files are never hardlinked between checkouts: a file rewritten in place (shell `>`, Node's
// writeFile) would change in every checkout at once, and each session's commit would carry the change into its branch.

// The log says how each session checkout was made, in one line that keeps its form, so that operators, and the docs
// that point them at it, can search for it:
//
//	session <id> — checkout cloned: <n> files from <the workspace's checkout>
//	session <id> — checkout plain: <reason>: <detail>
//
// The reason is one of these, where <ERRNO> is the errno's own name (errnoName), EOPNOTSUPP or EXDEV, say:
//
//	probe failed (<ERRNO>)          the worktrees root's filesystem cannot clone files (ext4: EOPNOTSUPP)
//	another filesystem (EXDEV)      the workspace's checkout is not on the worktrees root's filesystem
//	unreadable workspace (<ERRNO>)  the workspace's checkout could not be looked at
//	clone failed (<ERRNO>)          the first file could not be cloned
//	clone failed midway (<ERRNO>)   a file could not be cloned after others were
//	clone failed (git)              a git step of the cloned checkout failed
//
// The worktrees root itself gets a line when it is probed, at start and on a filesystem not probed before:
// `checkouts: cloned: ...` or `checkouts: plain: probe failed (<ERRNO>): ...`.

// How the runner made a session's checkout (ClaimedSession.CheckoutCreation).
const (
	checkoutCloned = "cloned"
	checkoutPlain  = "plain"
)

func checkoutCreation(cloned bool) string {
	if cloned {
		return checkoutCloned
	}
	return checkoutPlain
}

// cloneFile makes dst, which must not exist yet, a clone of the regular file src: a file of its own with mode perm,
// whose data shares src's blocks until either is written. When the filesystem refuses the clone itself, the error is
// the bare errno, EOPNOTSUPP or EXDEV. A variable, so that a test can stand in a filesystem that clones (HPC's ext4
// disks cannot) or one that fails partway.
var cloneFile = platformCloneFile

// cloneProbes is what probing each filesystem answered, by device: nil where a file could be cloned, else why not.
// It lasts as long as the process does, so a runner that starts again probes again, and a worktrees root moved onto
// another filesystem is probed there.
var cloneProbes = struct {
	sync.Mutex
	byDevice map[uint64]error
}{byDevice: map[uint64]error{}}

// clonableFilesystem is the device of root's filesystem and whether files can be cloned there: nil when they can,
// else why not. root is the worktrees root; the runner asks at start, and before every checkout it makes.
func clonableFilesystem(root string) (uint64, error) {
	dev, err := fileDevice(root)
	if err != nil {
		return 0, err
	}
	cloneProbes.Lock()
	defer cloneProbes.Unlock()
	if answer, ok := cloneProbes.byDevice[dev]; ok {
		return dev, answer
	}
	answer := probeCloning(root)
	cloneProbes.byDevice[dev] = answer
	if answer == nil {
		logln("checkouts: cloned: the filesystem of", root, "can clone files, so session checkouts are cloned from their workspace's checkout")
	} else {
		logln("checkouts: plain: probe failed ("+errnoName(answer)+"): the filesystem of", root, "cannot clone files, so git writes out every session checkout")
	}
	return dev, answer
}

// probeCloning clones a file of its own in dir and says why that failed, or nil when it did not.
func probeCloning(dir string) error {
	src, err := os.CreateTemp(dir, ".orbit-clone-probe-*")
	if err != nil {
		return err
	}
	defer os.Remove(src.Name())
	// Enough bytes to need blocks of their own: btrfs keeps a file of a few hundred bytes inline in its metadata.
	_, err = src.Write(bytes.Repeat([]byte("orbit clone probe\n"), 4096))
	if closeErr := src.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	dst := src.Name() + ".clone"
	defer os.Remove(dst)
	return cloneFile(src.Name(), dst, 0o600)
}

// fileDevice is the device of the filesystem that holds path.
func fileDevice(path string) (uint64, error) {
	info, err := os.Stat(path)
	if err != nil {
		return 0, err
	}
	st, ok := unixStatOf(info)
	if !ok {
		return 0, fmt.Errorf("%s: no device number", path)
	}
	return st.dev, nil
}

// errnoNames are the names the log gives the errnos that cloning and the probe fail with. Linux has one number for
// EOPNOTSUPP and ENOTSUP, named EOPNOTSUPP; macOS has two, and clonefile answers ENOTSUP.
var errnoNames = []struct {
	errno syscall.Errno
	name  string
}{
	{syscall.EOPNOTSUPP, "EOPNOTSUPP"},
	{syscall.ENOTSUP, "ENOTSUP"},
	{syscall.EXDEV, "EXDEV"},
	{syscall.EINVAL, "EINVAL"},
	{syscall.EIO, "EIO"},
	{syscall.ENOSPC, "ENOSPC"},
	{syscall.EDQUOT, "EDQUOT"},
	{syscall.EACCES, "EACCES"},
	{syscall.EPERM, "EPERM"},
	{syscall.EROFS, "EROFS"},
	{syscall.EEXIST, "EEXIST"},
	{syscall.ENOENT, "ENOENT"},
	{syscall.ENOTDIR, "ENOTDIR"},
	{syscall.EISDIR, "EISDIR"},
	{syscall.ETXTBSY, "ETXTBSY"},
	{syscall.EBADF, "EBADF"},
	{syscall.EAGAIN, "EAGAIN"},
	{syscall.ENOTTY, "ENOTTY"},
	{syscall.ENAMETOOLONG, "ENAMETOOLONG"},
}

// errnoName is the name of the errno that err comes down to, EOPNOTSUPP or EXDEV, say; for an err that names none, it
// is what err says.
func errnoName(err error) string {
	var errno syscall.Errno
	if !errors.As(err, &errno) {
		return err.Error()
	}
	for _, known := range errnoNames {
		if known.errno == errno {
			return known.name
		}
	}
	return fmt.Sprintf("errno %d, %s", int(errno), errno.Error())
}

// whyNotClonedAt is why a checkout under root cannot be cloned from template, the workspace's own checkout, as the
// log's reason says it (see above), or "" when it can: root's filesystem cannot clone files, or the template is on
// another filesystem, where every clone would fail with EXDEV.
func whyNotClonedAt(root, template string) string {
	dev, err := clonableFilesystem(root)
	if err != nil {
		return fmt.Sprintf("probe failed (%s): the filesystem of %s cannot clone files", errnoName(err), root)
	}
	templateDev, err := fileDevice(template)
	if err != nil {
		return fmt.Sprintf("unreadable workspace (%s): %v", errnoName(err), err)
	}
	if templateDev != dev {
		return fmt.Sprintf("another filesystem (EXDEV): the workspace's checkout %s is not on the filesystem of %s", template, root)
	}
	return ""
}

// whyNotCloned is why a session checkout cannot be cloned from template, the workspace's own checkout, as the log's
// reason says it (see above), or "" when it can.
func whyNotCloned(template string) string { return whyNotClonedAt(worktreesDir(), template) }

// fileCloneError is a file that could not be cloned into a checkout: which one, how many were cloned before it, and
// why.
type fileCloneError struct {
	path  string
	after int
	err   error
}

func (e *fileCloneError) Error() string { return fmt.Sprintf("cloning %s: %v", e.path, e.err) }

func (e *fileCloneError) Unwrap() error { return e.err }

// whyCloneFailed is the reason the log gives a plain checkout made after cloning one from template failed with err.
func whyCloneFailed(template string, err error) string {
	var failed *fileCloneError
	switch {
	case errors.As(err, &failed) && failed.after == 0:
		return fmt.Sprintf("clone failed (%s): the first file, %s, could not be cloned from %s", errnoName(failed.err), failed.path, template)
	case errors.As(err, &failed):
		return fmt.Sprintf("clone failed midway (%s): %s could not be cloned from %s after %d files", errnoName(failed.err), failed.path, template, failed.after)
	default:
		return fmt.Sprintf("clone failed (git): %v", err)
	}
}

// populateByCloning fills the checkout at wtPath, which `git worktree add --no-checkout` made and sparse rules may
// have narrowed, from template, the workspace's own checkout, and says how many files it cloned. It clones the regular
// files the checkout's own commit tracks that the template holds as regular files, and nothing else: untracked and
// ignored files never come along, and a path the template lacks, or holds as something else, is left to git.
//
// So are symlinks, which have no data to share. While the clones are made, the checkout holds nothing but directories
// and the files cloned into them, so no clone can go through a symlink to land outside the checkout. A symlink made
// here could: on a case-insensitive filesystem (APFS by default) a symlink A and a file a/x can both be in a commit.
// git writes the symlinks afterwards, and keeps any path from leading through one.
func populateByCloning(template, wtPath string) (int, error) {
	return populateByCloningCtx(context.Background(), template, wtPath)
}

// populateByCloningCtx is populateByCloning with cancellation: if ctx ends between files or during a git step, it
// stops immediately and returns ctx.Err() rather than finishing tens of thousands of clones for a cancelled start.
func populateByCloningCtx(ctx context.Context, template, wtPath string) (int, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	// An index of the checkout's own commit, made afresh. A copy of the template's would bring its marks along: an
	// assume-unchanged entry hides the session's edits from status and staging, and a skip-worktree one keeps a file
	// out of a full checkout while status reads clean (git 2.47.3).
	if _, err := gitCtx(ctx, wtPath, "read-tree", "HEAD"); err != nil {
		return 0, err
	}
	// This marks what the sparse rules leave out, and writes nothing: no file is on disk yet.
	if contextWorktreeGitOps(ctx).sparseCheckout(wtPath) {
		if _, err := gitCtx(ctx, wtPath, "sparse-checkout", "reapply"); err != nil {
			return 0, err
		}
	}
	entries, err := gitCtx(ctx, wtPath, "ls-files", "-s", "-t", "-z")
	if err != nil {
		return 0, err
	}
	cloned := 0
	clonedPaths := make([]string, 0, 64)
	made := map[string]bool{}
	for _, entry := range strings.Split(entries, "\x00") {
		if err := ctx.Err(); err != nil {
			return cloned, err
		}
		if entry == "" {
			continue
		}
		// "<tag> <mode> <object> <stage>\t<path>": tag H for a path the checkout holds, S for one it leaves out.
		meta, path, ok := strings.Cut(entry, "\t")
		fields := strings.Fields(meta)
		if !ok || len(fields) != 4 {
			return cloned, fmt.Errorf("`git ls-files` listed %q", entry)
		}
		// Only regular files (100644, 100755) are cloned: git writes the symlinks (120000), and gives a submodule (a
		// gitlink, 160000) the empty directory it has in any checkout.
		if fields[0] != "H" || fields[1] != "100644" && fields[1] != "100755" {
			continue
		}
		src, dst := filepath.Join(template, path), filepath.Join(wtPath, path)
		info, err := os.Lstat(src)
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		if err := makeParentDir(dst, made); err != nil {
			return cloned, err
		}
		// The template's mode comes along; where its executable bit is not the commit's, the reset below writes the
		// file again.
		if err := cloneFile(src, dst, info.Mode().Perm()); err != nil {
			return cloned, &fileCloneError{path: path, after: cloned, err: err}
		}
		// The template's mtime comes along. It keeps git from treating a freshly cloned file as racily clean, and
		// lets the index's stat data describe the clone without a content hash. A failure only costs that faster
		// refresh.
		_ = os.Chtimes(dst, info.ModTime(), info.ModTime())
		cloned++
		clonedPaths = append(clonedPaths, path)
	}
	if err := ctx.Err(); err != nil {
		return cloned, err
	}
	// The clones hold the commit's bytes, so their index entries need stat data but not a content hash. Fill what
	// can be proven from the two indexes and one lstat each (index_stat.go); git hashes the rest, as before.
	if filled, left, err := fillClonedIndexStats(wtPath, template, clonedPaths); err != nil {
		logln("checkout index: fast path skipped: " + err.Error())
	} else if filled > 0 {
		logln(fmt.Sprintf("checkout index: filled %d stat entries, left %d for git", filled, left))
	}
	// To git every clone is a new file, matching none of the stat data the index holds, and `reset --hard` writes out
	// again every entry whose stat data does not match its file. Now an entry whose clone holds what the commit does
	// is matched, so the reset keeps that clone; the entries the fast path left are hashed here.
	if _, err := gitCtx(ctx, wtPath, "update-index", "-q", "--refresh"); err != nil {
		return cloned, err
	}
	// Whatever the clones do not hold as the commit has it, git writes: the template's edits, staged or not, what it
	// lacks, and whatever differs between the template's commit and this checkout's. So a checkout never depends on
	// the template being clean.
	if _, err := gitCtx(ctx, wtPath, "reset", "-q", "--hard"); err != nil {
		return cloned, err
	}
	return cloned, nil
}

// makeParentDir makes the directories path needs, as git does: mode 0777 less the umask. made remembers the ones
// already there.
func makeParentDir(path string, made map[string]bool) error {
	dir := filepath.Dir(path)
	if made[dir] {
		return nil
	}
	if err := os.MkdirAll(dir, 0o777); err != nil {
		return err
	}
	made[dir] = true
	return nil
}

// addIntegrationWorktree stages a detached integration scratch worktree at scratch for sha. Unlike session checkouts,
// integration worktrees are never sparse (tests may read any tracked path), but where the filesystem supports file
// cloning (XFS reflink=1, APFS, btrfs, OpenZFS) they are populated via FICLONE/clonefile from repoRoot instead of
// writing gigabytes of tracked files from scratch onto disk. Falls back to plain `git worktree add --detach` on any
// clone refusal or error, and aborts immediately when ctx ends.
func addIntegrationWorktree(ctx context.Context, repoRoot, scratch, sha string) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if whyNotClonedAt(filepath.Dir(scratch), repoRoot) == "" {
		if _, err := gitCtx(ctx, repoRoot, "worktree", "add", "--no-checkout", "--detach", scratch, sha); err != nil {
			if ctx.Err() != nil {
				removePartialCheckout(repoRoot, scratch)
				return ctx.Err()
			}
			return err
		}
		if _, err := populateByCloningCtx(ctx, repoRoot, scratch); err == nil {
			return nil
		} else {
			removePartialCheckout(repoRoot, scratch)
			if ctx.Err() != nil {
				return ctx.Err()
			}
			logln(fmt.Sprintf("integration: checkout clone failed for %s (%s); git writes it instead", scratch, whyCloneFailed(repoRoot, err)))
		}
	}
	if _, err := gitCtx(ctx, repoRoot, "worktree", "add", "--detach", scratch, sha); err != nil {
		if ctx.Err() != nil {
			removePartialCheckout(repoRoot, scratch)
			return ctx.Err()
		}
		return err
	}
	return nil
}
