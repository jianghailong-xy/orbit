package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The folder's store: what a folder snapshot's tree hash names, kept where a read can find it after the folder moved on.
//
// A git commit is an address: a read at it answers the same for as long as the object store holds it. A folder's tree
// hash used to be only a description of the folder at one moment, so a read at it could be answered only while the
// folder still was that tree, and a job that read 30 minutes after its snapshot failed `folder_moved` on any edit in
// between, every time it was tried again. So each folder snapshot is also written, as a commit, into a bare git
// repository the runner owns (one per folder, under its home), at `refs/folder2/<tree hash>`. A read at a tree hash the
// store holds is answered from there, whatever the folder is now; only a tree the store does not hold (a snapshot an
// older runner took, or one whose store write failed) is read from the folder, held to its tree hash as before.
//
// NAMES. Each file is kept under the sha256 of its path, in hex, two characters to a directory (wikiFolderStoreName),
// not under the path itself: git refuses a path it would not check out — one with `.git`, `.GIT` or `git~1` in it,
// a backslash before `.git`, a name macOS folds into `.git` — and a newer git refuses it in fast-import too (2.49.1
// does, 2.47.3 does not), which ended the whole write and left the snapshot unkept (2026-12-03: a folder of
// worktrees). A hex name is refused by none. A store an earlier runner wrote, at `refs/folder/<tree hash>` with the
// paths as they are, is still read until it ages out.
//
// NOT KEPT. A snapshot whose store write failed says why in a marker inside the store (wikiFolderStoreMarkUnstored),
// and a read the folder has moved under fails `folder_moved` as before, with that reason beside it as `storeError`:
// what the job tells the person instead of "the folder kept changing".
//
// WHAT IS KEPT. Every file of the snapshot within wikiRepoOpWholeFileBytes, byte for byte, as the folder scan read it:
// the store is written during the scan, from the same bytes the tree hash is taken of, so the tree it keeps is the one
// the hash names however busy the folder is (a folder that holds agents' worktrees, logs and databases changes under
// every scan, and a store that read a file twice refused every snapshot of it). A larger file is
// not kept: a read answers it `too_large` whatever its content, so its size, in the commit's message, is all that is
// needed. Blobs are shared between snapshots, so a snapshot that changed one file stores one blob.
//
// HOW LONG. A snapshot's ref is kept wikiFolderStoreKeep from the last time the folder was snapshotted at that tree
// (each snapshot writes its commit again, with the time it was taken), and the one just taken is never dropped; git's
// own housekeeping (`gc --auto`) then removes what no ref holds.
//
// The store is named .git inside its directory, so a folder that holds the runner's home never scans its own store
// (wikiRepoFolderExclude).

// wikiFolderStoreKeep is how long a snapshot no later snapshot repeated stays readable.
const wikiFolderStoreKeep = 30 * 24 * time.Hour

// wikiFolderStoreTimeout bounds one git command on the store: the first write of a large folder is minutes of work.
const wikiFolderStoreTimeout = 10 * time.Minute

const wikiFolderStoreRefs = "refs/folder2/"

// wikiFolderStoreLegacyRefs is where a runner before hashed names kept a snapshot, under the files' own paths.
const wikiFolderStoreLegacyRefs = "refs/folder/"

// wikiFolderStoreUnstored is the directory, inside the store, of the markers of snapshots that were not kept.
const wikiFolderStoreUnstored = "orbit-unstored"

// wikiFolderStoreName is the name a file is kept under in the store: the sha256 of its path, two characters to a
// directory. Only hex digits and a slash, so no git refuses it.
func wikiFolderStoreName(path string) string {
	sum := sha256.Sum256([]byte(path))
	name := hex.EncodeToString(sum[:])
	return name[:2] + "/" + name
}

// wikiFolderStoreNow is the clock a stored snapshot is dated by; a variable only so a test can age one.
var wikiFolderStoreNow = time.Now

// One store write at a time for each folder: two snapshots of one folder write the same ref. A write lasts its scan,
// so snapshots of other folders do not wait on it.
var (
	wikiFolderStoreMu    sync.Mutex
	wikiFolderStoreLocks = map[string]*sync.Mutex{}
)

// wikiFolderStoreMessage is a stored snapshot's commit message: which folder and tree it is, and the files it has but
// does not keep, by size.
type wikiFolderStoreMessage struct {
	Tree  string           `json:"tree"`
	Root  string           `json:"root"`
	Large map[string]int64 `json:"large"`
}

// wikiRepoTooLargeError is a file the store has but does not keep: a read answers it too_large, at this size.
type wikiRepoTooLargeError struct{ size int64 }

func (e *wikiRepoTooLargeError) Error() string {
	return fmt.Sprintf("the file is %d bytes, over the %d a read returns", e.size, wikiRepoOpWholeFileBytes)
}

// wikiFolderStoreDir is the store of the folder at root: a bare repository in the runner's home, one per folder path.
func wikiFolderStoreDir(root string) string {
	if abs, err := filepath.Abs(root); err == nil {
		root = abs
	}
	sum := sha256.Sum256([]byte(filepath.Clean(root)))
	return filepath.Join(machineHome(), "wiki-folders", hex.EncodeToString(sum[:12]), ".git")
}

// wikiFolderStore is one snapshot being written into its folder's store as the folder is scanned: each kept file's
// bytes go to a `git fast-import` as the scan reads them, and finish writes the commit of the scan's tree.
type wikiFolderStore struct {
	dir    string
	lock   *sync.Mutex
	cmd    *exec.Cmd
	cancel context.CancelFunc
	stdin  io.WriteCloser
	out    *bufio.Writer
	stderr bytes.Buffer
	// known is the blobs the store has, and marks the ones this stream writes: a blob is written once.
	known map[string]bool
	marks map[string]int
	err   error
}

// beginWikiFolderStore opens the store of the folder at root for one snapshot. On an error nothing is held.
func beginWikiFolderStore(root string) (*wikiFolderStore, error) {
	if abs, err := filepath.Abs(root); err == nil {
		root = abs
	}
	dir := wikiFolderStoreDir(root)
	wikiFolderStoreMu.Lock()
	lock := wikiFolderStoreLocks[dir]
	if lock == nil {
		lock = &sync.Mutex{}
		wikiFolderStoreLocks[dir] = lock
	}
	wikiFolderStoreMu.Unlock()
	lock.Lock()
	store, err := openWikiFolderStore(dir)
	if err != nil {
		lock.Unlock()
		return nil, err
	}
	store.lock = lock
	return store, nil
}

func openWikiFolderStore(dir string) (*wikiFolderStore, error) {
	if _, err := os.Stat(filepath.Join(dir, "HEAD")); err != nil {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, err
		}
		if _, err := wikiImportGit("", "init", "--bare", "-q", dir); err != nil {
			return nil, fmt.Errorf("the folder's store could not be made at %s: %v", dir, err)
		}
	}
	listed, err := wikiFolderStoreGit(dir, nil, "cat-file", "--batch-all-objects", "--batch-check=%(objectname) %(objecttype)")
	if err != nil {
		return nil, err
	}
	store := &wikiFolderStore{dir: dir, known: map[string]bool{}, marks: map[string]int{}}
	for _, line := range strings.Split(string(listed), "\n") {
		if oid, ok := strings.CutSuffix(line, " blob"); ok {
			store.known[oid] = true
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), wikiFolderStoreTimeout)
	cmd := exec.CommandContext(ctx, "git", "--git-dir", dir, "fast-import", "--quiet", "--force")
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "LC_ALL=C")
	cmd.Stderr = &store.stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		cancel()
		return nil, fmt.Errorf("git fast-import: %w", err)
	}
	store.cmd, store.cancel, store.stdin = cmd, cancel, stdin
	store.out = bufio.NewWriterSize(stdin, 1<<20)
	// `done` comes last, so a stream that breaks off writes no ref.
	store.out.WriteString("feature done\n")
	return store, nil
}

// keep writes one scanned file's bytes, unless the store has them already. A write that fails is held for finish, and
// the scan goes on: the snapshot is answered whether or not it is kept.
func (s *wikiFolderStore) keep(file wikiFolderFile, content []byte) {
	if s.err != nil || s.known[file.oid] || s.marks[file.oid] != 0 {
		return
	}
	s.marks[file.oid] = len(s.marks) + 1
	fmt.Fprintf(s.out, "blob\nmark :%d\ndata %d\n", s.marks[file.oid], len(content))
	s.out.Write(content)
	if _, err := s.out.WriteString("\n"); err != nil {
		s.err = err
	}
}

// finish writes the commit of the scan's tree, with no parent, replacing its ref, and drops old snapshots.
func (s *wikiFolderStore) finish(scan *wikiFolderScan) error {
	message := wikiFolderStoreMessage{Tree: scan.tree, Root: scan.root, Large: map[string]int64{}}
	var kept []wikiFolderFile
	for _, file := range scan.files {
		if file.oid == "" {
			message.Large[file.path] = file.size
		} else {
			kept = append(kept, file)
		}
	}
	body, err := json.Marshal(message)
	if err != nil {
		s.abort()
		return err
	}
	ref := wikiFolderStoreRefs + scan.tree
	fmt.Fprintf(s.out, "reset %s\ncommit %s\ncommitter Orbit runner <runner@orbit.invalid> %d +0000\ndata %d\n", ref, ref, wikiFolderStoreNow().Unix(), len(body))
	s.out.Write(body)
	s.out.WriteString("\n")
	for _, file := range kept {
		data := file.oid
		if mark := s.marks[file.oid]; mark != 0 {
			data = ":" + strconv.Itoa(mark)
		}
		fmt.Fprintf(s.out, "M 100644 %s %s\n", data, wikiFolderStoreName(file.path))
	}
	if err := s.close(); err != nil {
		return err
	}
	os.Remove(filepath.Join(s.dir, wikiFolderStoreUnstored, scan.tree))
	pruneWikiFolderStore(s.dir, scan.tree)
	return nil
}

// abort ends the stream with no commit: what it wrote is held by no ref, and git's housekeeping removes it. Nil-safe.
func (s *wikiFolderStore) abort() {
	if s != nil {
		s.close()
	}
}

// close ends the stream, waits for fast-import and lets go of the folder's store.
func (s *wikiFolderStore) close() error {
	defer s.lock.Unlock()
	defer s.cancel()
	s.out.WriteString("done\n")
	flushErr := s.out.Flush()
	s.stdin.Close()
	waitErr := s.cmd.Wait()
	if waitErr != nil {
		var exit *exec.ExitError
		if errors.As(waitErr, &exit) {
			return fmt.Errorf("git fast-import exited %d: %s", exit.ExitCode(), strings.TrimSpace(s.stderr.String()))
		}
		return fmt.Errorf("git fast-import: %w", waitErr)
	}
	if s.err != nil {
		return s.err
	}
	return flushErr
}

// pruneWikiFolderStore drops the snapshots no snapshot has repeated for wikiFolderStoreKeep, never the one just taken,
// in either namespace, and leaves what nothing holds to git's housekeeping. Best effort: a store that keeps more is
// still a store.
func pruneWikiFolderStore(dir, current string) {
	out, err := wikiFolderStoreGit(dir, nil, "for-each-ref", "--format=%(refname) %(committerdate:unix)", wikiFolderStoreRefs, wikiFolderStoreLegacyRefs)
	if err != nil {
		return
	}
	cutoff := wikiFolderStoreNow().Add(-wikiFolderStoreKeep).Unix()
	pruneWikiFolderStoreMarkers(dir)
	var drop bytes.Buffer
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		ref, at, ok := strings.Cut(line, " ")
		when, parseErr := strconv.ParseInt(at, 10, 64)
		if !ok || parseErr != nil || ref == wikiFolderStoreRefs+current || ref == wikiFolderStoreLegacyRefs+current || when >= cutoff {
			continue
		}
		drop.WriteString("delete " + ref + "\n")
	}
	if drop.Len() > 0 {
		if _, err := wikiFolderStoreGit(dir, &drop, "update-ref", "--stdin"); err != nil {
			logln("wiki folder store", dir, "could not drop old snapshots:", err)
		}
	}
	if _, err := wikiFolderStoreGit(dir, nil, "gc", "--auto", "--quiet"); err != nil {
		logln("wiki folder store", dir, "housekeeping failed:", err)
	}
}

// wikiFolderStoredBlob is a read of the tree hash sha from the folder's store: ok is false when the store does not
// hold that tree. A file the snapshot has but did not keep reads as wikiRepoTooLargeError. A snapshot kept under
// hashed names is read first, then one an earlier runner kept under the paths themselves.
func wikiFolderStoredBlob(root, sha string) (func(path string) (string, bool, error), bool, error) {
	dir := wikiFolderStoreDir(root)
	if !wikiCommitSha.MatchString(sha) {
		return nil, false, nil
	}
	if _, err := os.Stat(filepath.Join(dir, "HEAD")); err != nil {
		return nil, false, nil
	}
	for _, refs := range []string{wikiFolderStoreRefs, wikiFolderStoreLegacyRefs} {
		commit := refs + sha
		message, ok, err := wikiFolderStoreCommit(dir, commit, sha)
		if err != nil || !ok {
			if err != nil {
				return nil, false, err
			}
			continue
		}
		name := wikiFolderStoreName
		if refs == wikiFolderStoreLegacyRefs {
			name = func(path string) string { return path }
		}
		return func(path string) (string, bool, error) {
			if size, large := message.Large[path]; large {
				return "", false, &wikiRepoTooLargeError{size: size}
			}
			// git show also tries to stat the revision as a filename. The long
			// ref:path expression can make that probe fail on Windows.
			object := commit + ":" + name(path)
			out, code, stderr, err := wikiAnchorGit(dir, wikiRepoOpGitTimeout, "cat-file", "blob", object)
			switch {
			case err != nil:
				return "", false, fmt.Errorf("git cat-file blob %s: %w", object, err)
			case code == 0:
				return string(out), true, nil
			case wikiGitSaysAbsent(code, stderr):
				return "", false, nil
			}
			return "", false, fmt.Errorf("git cat-file blob %s exited %d: %s", object, code, strings.TrimSpace(stderr))
		}, true, nil
	}
	return nil, false, nil
}

// wikiFolderStoreCommit is the message of the stored snapshot at ref, which must be the tree sha: ok is false when the
// store has no such ref.
func wikiFolderStoreCommit(dir, ref, sha string) (wikiFolderStoreMessage, bool, error) {
	var message wikiFolderStoreMessage
	out, code, stderr, err := wikiAnchorGit(dir, wikiRepoOpGitTimeout, "cat-file", "commit", ref)
	if err != nil {
		return message, false, err
	}
	if code != 0 {
		if wikiGitSaysAbsent(code, stderr) || strings.Contains(stderr, "Not a valid object name") {
			return message, false, nil
		}
		return message, false, fmt.Errorf("the folder's store could not be read: %s", strings.TrimSpace(stderr))
	}
	if _, text, found := bytes.Cut(out, []byte("\n\n")); !found || json.Unmarshal(text, &message) != nil || message.Tree != sha {
		return message, false, fmt.Errorf("the folder's store holds %s, but not as this runner writes it", ref)
	}
	return message, true, nil
}

// wikiFolderStoreReasonBytes bounds the reason a marker keeps: enough for git's first lines, not its crash report.
const wikiFolderStoreReasonBytes = 500

// wikiFolderStoreMarkUnstored records, inside the folder's store, that the snapshot at tree was not kept and why, so a
// read the folder has since moved under can say so. Best effort: a store that cannot be written to says nothing.
func wikiFolderStoreMarkUnstored(root, tree string, cause error) {
	dir := filepath.Join(wikiFolderStoreDir(root), wikiFolderStoreUnstored)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return
	}
	reason := strings.TrimSpace(cause.Error())
	if len(reason) > wikiFolderStoreReasonBytes {
		reason = strings.ToValidUTF8(reason[:wikiFolderStoreReasonBytes], "") + "…"
	}
	os.WriteFile(filepath.Join(dir, tree), []byte(reason), 0o600)
	pruneWikiFolderStoreMarkers(filepath.Dir(dir))
}

// wikiFolderStoreUnstoredReason is why the snapshot at tree was not kept, or "" when no marker says.
func wikiFolderStoreUnstoredReason(root, tree string) string {
	if !wikiCommitSha.MatchString(tree) {
		return ""
	}
	data, err := os.ReadFile(filepath.Join(wikiFolderStoreDir(root), wikiFolderStoreUnstored, tree))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

// pruneWikiFolderStoreMarkers drops the markers older than wikiFolderStoreKeep: a read that late is not asked.
func pruneWikiFolderStoreMarkers(dir string) {
	marks := filepath.Join(dir, wikiFolderStoreUnstored)
	entries, err := os.ReadDir(marks)
	if err != nil {
		return
	}
	cutoff := wikiFolderStoreNow().Add(-wikiFolderStoreKeep)
	for _, entry := range entries {
		if info, err := entry.Info(); err == nil && info.ModTime().Before(cutoff) {
			os.Remove(filepath.Join(marks, entry.Name()))
		}
	}
}

// wikiFolderStoreGit runs one git command in the store, with stdin when it is given, and says why it failed.
func wikiFolderStoreGit(dir string, stdin io.Reader, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), wikiFolderStoreTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", append([]string{"--git-dir", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "LC_ALL=C")
	cmd.Stdin = stdin
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, fmt.Errorf("git %s did not finish within %s", args[0], wikiFolderStoreTimeout)
		}
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			return nil, fmt.Errorf("git %s exited %d: %s", args[0], exit.ExitCode(), strings.TrimSpace(stderr.String()))
		}
		return nil, fmt.Errorf("git %s: %w", args[0], err)
	}
	return stdout.Bytes(), nil
}
