package main

import (
	"os"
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

// A file that changed between the scan and its write is not stored as the tree it was not: the write fails, no ref is
// made, and a read at that hash falls to the folder as before.
func TestWikiFolderStoreRefusesAFileThatChangedAfterTheScan(t *testing.T) {
	dir := newFolder(t)
	writeFolder(t, dir, map[string]string{"a.md": "# A\n"})
	scan, err := scanWikiFolder(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	writeFolder(t, dir, map[string]string{"a.md": "# B\n"})
	if err := storeWikiFolderTree(scan); err == nil || !strings.Contains(err.Error(), "a.md changed") {
		t.Fatalf("store = %v, want a.md changed", err)
	}
	if _, stored, err := wikiFolderStoredBlob(dir, scan.tree); stored || err != nil {
		t.Fatalf("stored %v (%v): a tree that was not written is held", stored, err)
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
