package main

import (
	"strings"
	"testing"
)

// The index version a snapshot reports (contract `repoOps.indexVersion`): the server keeps it on the space's snapshot and
// names a held commit as skipSha only when that snapshot was built at the current version, so a snapshot an older indexer
// built is asked for again. This side builds and skips; which commit is worth skipping is the server's to say.

func TestWikiRepoIndexVersionIsTheContracts(t *testing.T) {
	repoOps, _ := wikiContract(t)["repoOps"].(map[string]interface{})
	block, _ := repoOps["indexVersion"].(map[string]interface{})
	if current, _ := block["current"].(float64); int(current) != wikiRepoIndexVersion || wikiRepoIndexVersion < 1 {
		t.Fatalf("repoOps.indexVersion.current = %v, the runner's wikiRepoIndexVersion = %d", block["current"], wikiRepoIndexVersion)
	}
}

func TestWikiRepoOpSnapshotReportsItsIndexVersion(t *testing.T) {
	f := newWikiRepoOpFixture(t)
	head := mustGit(t, f.checkout, "rev-parse", "refs/remotes/origin/main")

	// Built inline: the version travels in the result beside the digest, not inside the index, whose bytes are the
	// golden fixtures' (wiki_plan_fixture_test.go).
	built := runWikiRepoOp(f.command(t, "snapshot", map[string]interface{}{}), nil)
	if built.state != "succeeded" || built.result["sha"] != head {
		t.Fatalf("the snapshot failed: %+v", built)
	}
	if built.result["indexVersion"] != wikiRepoIndexVersion || built.indexVersion != wikiRepoIndexVersion {
		t.Fatalf("a built snapshot reports index version %v (outcome %d), want %d", built.result["indexVersion"], built.indexVersion, wikiRepoIndexVersion)
	}
	if index, _ := built.result["index"].(string); index == "" || strings.Contains(index, "indexVersion") {
		t.Fatalf("the index itself carries no version: %q", index)
	}

	// Built too large for one body: the result sent beside the fragments says it as well.
	large := built
	large.payload, large.result = built.result["index"].(string), nil
	shape := wikiRepoOpUploadedShape(large, 3)
	if shape["indexVersion"] != wikiRepoIndexVersion || shape["fragments"] != 3 || shape["sha"] != head {
		t.Fatalf("an uploaded snapshot's result = %+v", shape)
	}
	// A read's uploaded answer is no snapshot and names no version.
	if read := wikiRepoOpUploadedShape(wikiRepoOpOutcome{state: "succeeded", sha: head, payload: "{}", payloadKey: "read"}, 1); read["indexVersion"] != nil {
		t.Fatalf("a read's uploaded answer names an index version: %+v", read)
	}
}

// The skip path: the server names the commit it holds only when its snapshot is at the current version, and a skipSha that
// is the commit the fetch resolved is skipped — nothing built, no index, no version — so an unchanged branch costs nothing.
// A commit the server does not name (an older index's, for which it sends no skipSha) is built and reports the version.
func TestWikiRepoOpSnapshotSkipsTheCurrentIndexOfAnUnchangedBranch(t *testing.T) {
	f := newWikiRepoOpFixture(t)
	head := mustGit(t, f.checkout, "rev-parse", "refs/remotes/origin/main")

	skipped := runWikiRepoOp(f.command(t, "snapshot", map[string]interface{}{"skipSha": head}), nil)
	if skipped.state != "succeeded" || skipped.result["skipped"] != true || skipped.result["sha"] != head {
		t.Fatalf("a held commit at the current version was not skipped: %+v", skipped)
	}
	if _, ok := skipped.result["index"]; ok || skipped.payload != "" {
		t.Fatalf("a skipped snapshot sent an index: %+v", skipped.result)
	}
	if _, ok := skipped.result["indexVersion"]; ok || skipped.indexVersion != 0 {
		t.Fatalf("a skipped snapshot names an index version, which would rewrite the held one's: %+v", skipped.result)
	}

	// The same unchanged commit, asked with no skipSha (the server holds an older index of it): built again.
	rebuilt := runWikiRepoOp(f.command(t, "snapshot", map[string]interface{}{"skipSha": nil}), nil)
	if rebuilt.state != "succeeded" || rebuilt.result["sha"] != head || rebuilt.result["skipped"] != nil {
		t.Fatalf("the unchanged commit was not built again: %+v", rebuilt.result)
	}
	if _, ok := rebuilt.result["index"].(string); !ok || rebuilt.result["indexVersion"] != wikiRepoIndexVersion {
		t.Fatalf("the rebuilt snapshot has no index or no version: %+v", rebuilt.result)
	}
}

func TestWikiRepoOpFolderSnapshotReportsItsIndexVersion(t *testing.T) {
	dir := newFolder(t)
	writeFolder(t, dir, map[string]string{"README.md": "# r\n\nA folder.\n", "src/a.py": "def alpha():\n    return 1\n"})
	built := runWikiRepoOp(folderCommand(dir, "snapshot", map[string]interface{}{}), nil)
	if built.state != "succeeded" || built.result["indexVersion"] != wikiRepoIndexVersion {
		t.Fatalf("a folder's snapshot reports index version %v, want %d: %+v", built.result["indexVersion"], wikiRepoIndexVersion, built)
	}
}
