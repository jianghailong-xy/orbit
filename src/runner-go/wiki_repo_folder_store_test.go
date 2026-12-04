package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// The folder's store (wiki_repo_folder_store.go): a folder snapshot's tree hash stays readable after the folder moves on.

func folderRead(t *testing.T, dir, sha string, items ...map[string]interface{}) wikiRepoOpReadAnswer {
	t.Helper()
	return decodeResult[wikiRepoOpReadAnswer](t, runWikiRepoOp(folderCommand(dir, "read", map[string]interface{}{"sha": sha, "items": items}), nil), "read")
}

// The failure the plan draft met (2026-12-02): a read 30 minutes after the snapshot, the folder edited in between. Every
// file reads as the snapshot had it: an edited one, a deleted one, and one added since is not there.
func TestWikiFolderStoreReadsTheSnapshotAfterTheFolderMoved(t *testing.T) {
	dir := newFolder(t)
	writeFolder(t, dir, map[string]string{"AGENTS.md": "# Agents\n\n## Rules\n\nold rules\n", "src/a.go": "package a\n", "gone.md": "# Gone\n"})
	sha := folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil)).Sha
	writeFolder(t, dir, map[string]string{"AGENTS.md": "# Agents\n\n## Rules\n\nnew rules\n", "new.md": "# New\n"})
	if err := os.Remove(filepath.Join(dir, "gone.md")); err != nil {
		t.Fatal(err)
	}
	answer := folderRead(t, dir, sha,
		map[string]interface{}{"path": "AGENTS.md"}, map[string]interface{}{"path": "AGENTS.md", "section": "Rules"},
		map[string]interface{}{"path": "gone.md"}, map[string]interface{}{"path": "new.md"}, map[string]interface{}{"path": "src/a.go"})
	if answer.Sha != sha || answer.Items[0].Text != "# Agents\n\n## Rules\n\nold rules\n" || answer.Items[1].Text != "## Rules\n\nold rules" {
		t.Fatalf("AGENTS.md read %q / %q, want the snapshot's", answer.Items[0].Text, answer.Items[1].Text)
	}
	if !answer.Items[2].Found || answer.Items[2].Text != "# Gone\n" || answer.Items[3].Found || answer.Items[4].Text != "package a\n" {
		t.Fatalf("items = %+v", answer.Items)
	}
	// The new tree is its own snapshot, and the old one is still read as it was.
	moved := folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil)).Sha
	if moved == sha || !folderRead(t, dir, moved, map[string]interface{}{"path": "new.md"}).Items[0].Found {
		t.Fatalf("the new tree %s was not read as one", moved)
	}
	if folderRead(t, dir, sha, map[string]interface{}{"path": "AGENTS.md"}).Items[0].Text != "# Agents\n\n## Rules\n\nold rules\n" {
		t.Fatal("the old tree no longer reads as it was")
	}
}

// A file over the whole-file limit is not kept, and reads too_large at its size; binary files and odd paths are kept as
// they are.
func TestWikiFolderStoreKeepsSizesOfLargeFilesAndOddPathsWhole(t *testing.T) {
	dir := newFolder(t)
	big := strings.Repeat("x", wikiRepoOpWholeFileBytes+1)
	odd := "docs/\"quoted\" name with spaces.md"
	if runtime.GOOS == "windows" {
		odd = "docs/'quoted' name with spaces.md" // Windows holds no double quote in a file name
	}
	writeFolder(t, dir, map[string]string{"big.txt": big, "img.bin": "PNG\x00\x01", odd: "# Odd\n"})
	sha := folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil)).Sha
	writeFolder(t, dir, map[string]string{"big.txt": "small now\n", "img.bin": "changed", odd: "# Changed\n"})
	answer := folderRead(t, dir, sha, map[string]interface{}{"path": "big.txt"}, map[string]interface{}{"path": "img.bin"}, map[string]interface{}{"path": odd})
	if answer.Items[0].Found || answer.Items[0].Reason != "too_large" || answer.Items[0].Size != int64(len(big)) {
		t.Fatalf("big = %+v", answer.Items[0])
	}
	if answer.Items[1].Text != "PNG\x00\x01" || answer.Items[2].Text != "# Odd\n" {
		t.Fatalf("items = %+v", answer.Items[1:])
	}
}

// standInGit puts a git first on PATH that runs the installed one, except that its fast-import dies, as a git that
// refuses a path does, when a line of the stream matches refuse (grep -E). It makes a test about what a git refuses
// independent of the git installed: git 2.47.3 refuses none of the paths 2.49.1 and 2.54.1 refuse.
func standInGit(t *testing.T, refuse string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the stand-in git is a shell script")
	}
	realGit, err := exec.LookPath("git")
	if err != nil {
		t.Skip("no git")
	}
	bin := t.TempDir()
	stub := "#!/bin/sh\n" +
		"for arg in \"$@\"; do [ \"$arg\" = fast-import ] && fi=1; done\n" +
		"[ -z \"$fi\" ] && exec '" + realGit + "' \"$@\"\n" +
		"stream=$(mktemp '" + bin + "/stream.XXXXXX')\ncat > \"$stream\"\n" +
		"if grep -aE '" + refuse + "' \"$stream\" >/dev/null; then echo \"fatal: invalid path\" >&2; exit 128; fi\n" +
		"exec '" + realGit + "' \"$@\" < \"$stream\"\n"
	if err := os.WriteFile(filepath.Join(bin, "git"), []byte(stub), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
}

// A file path in the stream with anything but hex digits and a slash in it: what the stand-in refuses, so a store that
// writes any path a git could refuse fails the test.
const wikiNotAHexPath = `^M [0-9]+ [^ ]+ .*[^0-9a-f/]`

// A folder holding git worktrees (2026-12-03: 48 of them in one): each has a `.git` file naming its git directory,
// which holds absolute paths of this machine and nothing to read. `.git` is left out at any depth, as a file or a
// directory, and the store holds the snapshot.
func TestWikiFolderStoreKeepsAFolderHoldingWorktrees(t *testing.T) {
	standInGit(t, wikiNotAHexPath)
	dir := newFolder(t)
	writeFolder(t, dir, map[string]string{
		"AGENTS.md":        "old\n",
		"wt/.git":          "gitdir: /elsewhere/.git/worktrees/wt\n",
		"wt/a.go":          "package a\n",
		"deep/sub/.git":    "gitdir: /elsewhere/.git/worktrees/sub\n",
		"nested/.git/HEAD": "ref: refs/heads/main\n",
		"nested/b.go":      "package b\n",
	})
	index := folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil))
	for _, file := range index.Files {
		if strings.Contains("/"+file.Path+"/", "/.git/") {
			t.Fatalf("%s is in the snapshot", file.Path)
		}
	}
	if _, stored, err := wikiFolderStoredBlob(dir, index.Sha); err != nil || !stored {
		t.Fatalf("the store does not hold %s (err %v)", index.Sha, err)
	}
	writeFolder(t, dir, map[string]string{"AGENTS.md": "new\n"})
	if text := folderRead(t, dir, index.Sha, map[string]interface{}{"path": "AGENTS.md"}).Items[0].Text; text != "old\n" {
		t.Fatalf("AGENTS.md read %q, want the snapshot's", text)
	}
}

// The paths a newer git refuses (2.54.1, measured: `.Git`, `git~1/x`, a backslash before `.git`) are kept: the store
// names each file by the hash of its path, so no git refuses the write, and a read answers every file as it was.
func TestWikiFolderStoreKeepsPathsAGitRefuses(t *testing.T) {
	standInGit(t, wikiNotAHexPath)
	dir := newFolder(t)
	files := map[string]string{
		"upper/.GIT":    "upper\n",
		"mixed/.Git":    "mixed\n",
		"git~1/x":       "short name\n",
		`a\.git`:        "backslash\n",
		`x/a\.git/y`:    "backslash dir\n",
		`"quoted.md`:    "# Quoted\n",
		"ok.md":         "# Ok\n",
		"space name.md": "# Space\n",
	}
	writeFolder(t, dir, files)
	index := folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil))
	if len(index.Files) != len(files) {
		t.Fatalf("the snapshot has %d files, want %d: %+v", len(index.Files), len(files), index.Files)
	}
	if _, ok, err := wikiFolderStoreCommit(wikiFolderStoreDir(dir), wikiFolderStoreRefs+index.Sha, index.Sha); !ok || err != nil {
		t.Fatalf("no %s%s in the store (err %v)", wikiFolderStoreRefs, index.Sha, err)
	}
	var items []map[string]interface{}
	edits := map[string]string{}
	for path := range files {
		items = append(items, map[string]interface{}{"path": path})
		edits[path] = "edited\n"
	}
	writeFolder(t, dir, edits)
	for _, item := range folderRead(t, dir, index.Sha, items...).Items {
		if !item.Found || item.Text != files[item.Path] {
			t.Fatalf("%s read %q (found %v), want %q", item.Path, item.Text, item.Found, files[item.Path])
		}
	}
}

// A snapshot an earlier runner kept, at refs/folder/<tree> under the paths themselves, is still read until it ages out.
func TestWikiFolderStoreReadsASnapshotAnEarlierRunnerKept(t *testing.T) {
	dir := newFolder(t)
	writeFolder(t, dir, map[string]string{"a.md": "# A\n", "src/b.go": "package b\n"})
	sha := folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil)).Sha
	store := wikiFolderStoreDir(dir)
	if _, err := wikiFolderStoreGit(store, nil, "update-ref", "-d", wikiFolderStoreRefs+sha); err != nil {
		t.Fatal(err)
	}
	// The store as the earlier runner wrote it: the files under their paths, and the same message.
	body := fmt.Sprintf(`{"tree":%q,"root":%q,"large":{"big.bin":5000000}}`, sha, dir)
	ref := wikiFolderStoreLegacyRefs + sha
	stream := fmt.Sprintf("commit %s\ncommitter Orbit runner <runner@orbit.invalid> %d +0000\ndata %d\n%s\n"+
		"M 100644 inline a.md\ndata 4\n# A\n\nM 100644 inline src/b.go\ndata 10\npackage b\n\n",
		ref, time.Now().Unix(), len(body), body)
	if _, err := wikiFolderStoreGit(store, strings.NewReader(stream), "fast-import", "--quiet"); err != nil {
		t.Fatal(err)
	}
	writeFolder(t, dir, map[string]string{"a.md": "# changed\n"})
	answer := folderRead(t, dir, sha, map[string]interface{}{"path": "a.md"}, map[string]interface{}{"path": "src/b.go"},
		map[string]interface{}{"path": "big.bin"})
	if answer.Items[0].Text != "# A\n" || answer.Items[1].Text != "package b\n" || answer.Items[2].Reason != "too_large" {
		t.Fatalf("read %+v, want the earlier runner's snapshot", answer.Items)
	}
}

// A snapshot the store could not keep says so when a read the folder has moved under fails: still folder_moved, which
// every job takes a new snapshot on, with the store's reason beside it. A read at a tree no snapshot failed to keep
// says nothing more.
func TestWikiFolderStoreSaysWhyASnapshotWasNotKept(t *testing.T) {
	standInGit(t, `^feature done`)
	dir := newFolder(t)
	writeFolder(t, dir, map[string]string{"a.md": "# A\n"})
	sha := folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil)).Sha
	writeFolder(t, dir, map[string]string{"a.md": "# B\n"})
	read := func(at string) wikiRepoOpOutcome {
		return runWikiRepoOp(folderCommand(dir, "read", map[string]interface{}{"sha": at, "items": []map[string]interface{}{{"path": "a.md"}}}), nil)
	}
	moved := read(sha)
	cause, _ := moved.result["storeError"].(string)
	if moved.state != "failed" || moved.reason != wikiRepoReasonFolderMoved || !strings.Contains(cause, "invalid path") {
		t.Fatalf("outcome = %s %q %v, want failed folder_moved with the store's reason", moved.state, moved.reason, moved.result)
	}
	other := read(strings.Repeat("1", 40))
	if other.state != "failed" || other.reason != wikiRepoReasonFolderMoved || other.result != nil {
		t.Fatalf("outcome = %s %q %v, want failed folder_moved and nothing more", other.state, other.reason, other.result)
	}
}

// A busy folder (2026-12-03: 31,612 files with agents' worktrees, a Derby database and logs in it): files change while
// the snapshot is taken, every time. The snapshot is still kept, each file as the scan read and hashed it, and a read
// at its tree hash answers that, after the folder has moved on.
func TestWikiFolderStoreKeepsASnapshotTakenWhileTheFolderChanges(t *testing.T) {
	dir := newFolder(t)
	writeFolder(t, dir, map[string]string{"a.md": "# A\n\nfirst\n", "b.log": "one\n", "c.md": "# C\n", "z.log": "z\n"})
	saved := wikiFolderScanned
	t.Cleanup(func() { wikiFolderScanned = saved })
	writes := 0
	wikiFolderScanned = func(rel string) {
		// Each file the scan has read is written again behind it, with another size, and one it has not read yet too.
		writes++
		writeFolder(t, dir, map[string]string{rel: fmt.Sprintf("changed %d after the scan read it\n", writes), "z.log": strings.Repeat("z", writes) + "\n"})
	}
	index := folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil))
	wikiFolderScanned = saved
	answer := folderRead(t, dir, index.Sha, map[string]interface{}{"path": "a.md"}, map[string]interface{}{"path": "b.log"}, map[string]interface{}{"path": "z.log"})
	if answer.Items[0].Text != "# A\n\nfirst\n" || answer.Items[1].Text != "one\n" {
		t.Fatalf("read %q and %q, want what the scan read", answer.Items[0].Text, answer.Items[1].Text)
	}
	for _, file := range index.Files {
		if file.Path == "z.log" && int64(len(answer.Items[2].Text)) != file.Size {
			t.Fatalf("z.log reads %q, but the snapshot recorded %d bytes of it", answer.Items[2].Text, file.Size)
		}
	}
}

// A store that is not finished holds no snapshot: a scan that failed leaves no ref, and a read at that hash falls to
// the folder as before. An empty file is kept like any other.
func TestWikiFolderStoreAbortedKeepsNoSnapshot(t *testing.T) {
	dir := newFolder(t)
	writeFolder(t, dir, map[string]string{"a.md": "# A\n", "empty.md": ""})
	store, err := beginWikiFolderStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	scan, err := scanWikiFolder(dir, nil, store.keep)
	if err != nil {
		t.Fatal(err)
	}
	store.abort()
	if _, stored, err := wikiFolderStoredBlob(dir, scan.tree); stored || err != nil {
		t.Fatalf("stored %v (%v): a tree that was not finished is held", stored, err)
	}
	index := folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil))
	writeFolder(t, dir, map[string]string{"a.md": "# B\n"})
	answer := folderRead(t, dir, index.Sha, map[string]interface{}{"path": "empty.md"}, map[string]interface{}{"path": "a.md"})
	if answer.Items[0].Text != "" || answer.Items[1].Text != "# A\n" {
		t.Fatalf("read %+v, want the empty file and # A", answer.Items)
	}
}

// A snapshot no later one repeated for wikiFolderStoreKeep is dropped; the one just taken never is, and a snapshot
// taken again at the same tree is dated again.
func TestWikiFolderStorePrunesSnapshotsNoneRepeated(t *testing.T) {
	dir := newFolder(t)
	saved := wikiFolderStoreNow
	t.Cleanup(func() { wikiFolderStoreNow = saved })
	at := time.Now().Add(-2 * wikiFolderStoreKeep)
	wikiFolderStoreNow = func() time.Time { return at }
	writeFolder(t, dir, map[string]string{"a.md": "# one\n"})
	one := folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil)).Sha
	writeFolder(t, dir, map[string]string{"a.md": "# two\n"})
	two := folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil)).Sha
	wikiFolderStoreNow = saved
	writeFolder(t, dir, map[string]string{"a.md": "# two\n"})
	if again := folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil)).Sha; again != two {
		t.Fatalf("the same files are tree %s, not %s", again, two)
	}
	if _, stored, _ := wikiFolderStoredBlob(dir, one); stored {
		t.Fatal("a snapshot none repeated in twice the keep is still held")
	}
	if _, stored, _ := wikiFolderStoredBlob(dir, two); !stored {
		t.Fatal("the snapshot just taken again was dropped")
	}
}

// A folder that holds the runner's home does not scan its own store: snapshotting it twice is the same tree.
func TestWikiFolderStoreIsNotInTheTreeOfAFolderHoldingIt(t *testing.T) {
	dir := newFolder(t)
	t.Setenv("ORBIT_HOME", filepath.Join(dir, "orbit-home"))
	writeFolder(t, dir, map[string]string{"a.md": "# a\n"})
	first := folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil))
	second := folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil))
	if first.Sha != second.Sha || len(second.Files) != 1 {
		t.Fatalf("trees %s and %s, files %v: the store was scanned", first.Sha, second.Sha, indexPaths(second))
	}
}
