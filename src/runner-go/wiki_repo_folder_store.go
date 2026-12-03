package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha1"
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
// repository the runner owns (one per folder, under its home), at `refs/folder/<tree hash>`. A read at a tree hash the
// store holds is answered from there, whatever the folder is now; only a tree the store does not hold (a snapshot an
// older runner took, or one whose store write failed) is read from the folder, held to its tree hash as before.
//
// WHAT IS KEPT. Every file of the snapshot within wikiRepoOpWholeFileBytes, byte for byte, as the folder scan read it
// (its blob id is taken during the scan, and a file read again to be stored must still be that blob). A larger file is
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

const wikiFolderStoreRefs = "refs/folder/"

// wikiFolderStoreNow is the clock a stored snapshot is dated by; a variable only so a test can age one.
var wikiFolderStoreNow = time.Now

// One store write at a time: two snapshots of one folder write the same ref.
var wikiFolderStoreMu sync.Mutex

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

// storeWikiFolderTree writes the scan into its folder's store at refs/folder/<tree hash>. A file that changed between
// the scan and its write fails the write: the store never holds a tree that is not the one the hash names.
func storeWikiFolderTree(scan *wikiFolderScan) error {
	wikiFolderStoreMu.Lock()
	defer wikiFolderStoreMu.Unlock()
	dir := wikiFolderStoreDir(scan.root)
	if _, err := os.Stat(filepath.Join(dir, "HEAD")); err != nil {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
		if _, err := wikiImportGit("", "init", "--bare", "-q", dir); err != nil {
			return fmt.Errorf("the folder's store could not be made at %s: %v", dir, err)
		}
	}
	message := wikiFolderStoreMessage{Tree: scan.tree, Root: scan.root, Large: map[string]int64{}}
	var kept []wikiFolderFile
	for _, file := range scan.files {
		switch {
		case file.size > wikiRepoOpWholeFileBytes:
			message.Large[file.path] = file.size
		case file.oid == "":
			return fmt.Errorf("%s changed while the folder was scanned", file.path)
		default:
			kept = append(kept, file)
		}
	}
	missing, err := wikiFolderStoreMissing(dir, kept)
	if err != nil {
		return err
	}
	body, err := json.Marshal(message)
	if err != nil {
		return err
	}
	stream, writer := io.Pipe()
	written := make(chan error, 1)
	go func() {
		err := writeWikiFolderImport(writer, scan, kept, missing, body)
		writer.CloseWithError(err)
		written <- err
	}()
	_, err = wikiFolderStoreGit(dir, stream, "fast-import", "--quiet", "--force")
	// A fast-import that stopped reading leaves the stream's writer nothing to write to.
	stream.CloseWithError(io.ErrClosedPipe)
	if streamErr := <-written; streamErr != nil && !errors.Is(streamErr, io.ErrClosedPipe) {
		// What the stream failed with says more than fast-import's complaint about the stream ending.
		return streamErr
	}
	if err != nil {
		return err
	}
	pruneWikiFolderStore(dir, scan.tree)
	return nil
}

// wikiFolderStoreMissing is the blob ids of kept files the store does not have yet: only those are read again.
func wikiFolderStoreMissing(dir string, kept []wikiFolderFile) (map[string]bool, error) {
	missing := map[string]bool{}
	if len(kept) == 0 {
		return missing, nil
	}
	var ask bytes.Buffer
	for _, file := range kept {
		ask.WriteString(file.oid + "\n")
	}
	out, err := wikiFolderStoreGit(dir, &ask, "cat-file", "--batch-check=%(objectname)")
	if err != nil {
		return nil, err
	}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if oid, ok := strings.CutSuffix(line, " missing"); ok {
			missing[oid] = true
		}
	}
	return missing, nil
}

// writeWikiFolderImport is the fast-import stream of one snapshot: the blobs the store lacks, read again and held to
// the blob id the scan took, then a commit that has no parent, replacing the ref. `done` comes last, so a stream that
// breaks off writes no ref.
func writeWikiFolderImport(w io.Writer, scan *wikiFolderScan, kept []wikiFolderFile, missing map[string]bool, message []byte) error {
	out := bufio.NewWriterSize(w, 1<<20)
	out.WriteString("feature done\n")
	marks := map[string]int{}
	for _, file := range kept {
		if !missing[file.oid] || marks[file.oid] != 0 {
			continue
		}
		content, err := os.ReadFile(filepath.Join(scan.root, filepath.FromSlash(file.path)))
		if err != nil {
			return fmt.Errorf("%s could not be read again to be stored: %v", file.path, err)
		}
		id := sha1.New()
		fmt.Fprintf(id, "blob %d\x00", len(content))
		id.Write(content)
		if hex.EncodeToString(id.Sum(nil)) != file.oid {
			return fmt.Errorf("%s changed after the folder was scanned", file.path)
		}
		marks[file.oid] = len(marks) + 1
		fmt.Fprintf(out, "blob\nmark :%d\ndata %d\n", marks[file.oid], len(content))
		out.Write(content)
		out.WriteString("\n")
	}
	ref := wikiFolderStoreRefs + scan.tree
	fmt.Fprintf(out, "reset %s\ncommit %s\ncommitter Orbit runner <runner@orbit.invalid> %d +0000\ndata %d\n", ref, ref, wikiFolderStoreNow().Unix(), len(message))
	out.Write(message)
	out.WriteString("\n")
	for _, file := range kept {
		data := file.oid
		if mark := marks[file.oid]; mark != 0 {
			data = ":" + strconv.Itoa(mark)
		}
		fmt.Fprintf(out, "M 100644 %s %s\n", data, wikiFastImportPath(file.path))
	}
	out.WriteString("\ndone\n")
	return out.Flush()
}

// wikiFastImportPath is a path as fast-import reads one: quoted, C style, when it starts with a quote or has a line break.
func wikiFastImportPath(path string) string {
	if !strings.HasPrefix(path, `"`) && !strings.ContainsAny(path, "\n") {
		return path
	}
	quoted := strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`).Replace(path)
	return `"` + quoted + `"`
}

// pruneWikiFolderStore drops the snapshots no snapshot has repeated for wikiFolderStoreKeep, never the one just taken,
// and leaves what nothing holds to git's housekeeping. Best effort: a store that keeps more is still a store.
func pruneWikiFolderStore(dir, current string) {
	out, err := wikiFolderStoreGit(dir, nil, "for-each-ref", "--format=%(refname) %(committerdate:unix)", wikiFolderStoreRefs)
	if err != nil {
		return
	}
	cutoff := wikiFolderStoreNow().Add(-wikiFolderStoreKeep).Unix()
	var drop bytes.Buffer
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		ref, at, ok := strings.Cut(line, " ")
		when, parseErr := strconv.ParseInt(at, 10, 64)
		if !ok || parseErr != nil || ref == wikiFolderStoreRefs+current || when >= cutoff {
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
// hold that tree. A file the snapshot has but did not keep reads as wikiRepoTooLargeError.
func wikiFolderStoredBlob(root, sha string) (func(path string) (string, bool, error), bool, error) {
	dir := wikiFolderStoreDir(root)
	if !wikiCommitSha.MatchString(sha) {
		return nil, false, nil
	}
	if _, err := os.Stat(filepath.Join(dir, "HEAD")); err != nil {
		return nil, false, nil
	}
	out, code, stderr, err := wikiAnchorGit(dir, wikiRepoOpGitTimeout, "cat-file", "commit", wikiFolderStoreRefs+sha)
	if err != nil {
		return nil, false, err
	}
	if code != 0 {
		if wikiGitSaysAbsent(code, stderr) || strings.Contains(stderr, "Not a valid object name") {
			return nil, false, nil
		}
		return nil, false, fmt.Errorf("the folder's store could not be read: %s", strings.TrimSpace(stderr))
	}
	var message wikiFolderStoreMessage
	if _, text, found := bytes.Cut(out, []byte("\n\n")); !found || json.Unmarshal(text, &message) != nil || message.Tree != sha {
		return nil, false, fmt.Errorf("the folder's store holds %s%s, but not as this runner writes it", wikiFolderStoreRefs, sha)
	}
	commit := wikiFolderStoreRefs + sha
	return func(path string) (string, bool, error) {
		if size, large := message.Large[path]; large {
			return "", false, &wikiRepoTooLargeError{size: size}
		}
		return wikiRepoOpBlob(dir, commit, path)
	}, true, nil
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
