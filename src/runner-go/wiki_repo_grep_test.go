package main

import (
	"fmt"
	"strings"
	"testing"
)

// The `grep` repository operation (wiki_repo_grep.go): a line inside a file is found with its path and line number, on
// git's snapshot and on a folder, within its caps.

const wikiShotsTest = "package io.orbitd.android\n\nclass DrawerShotsTest {\n" +
	"    private val out = File(System.getProperty(\"orbit.evidence\") ?: \"build/evidence/drawer\")\n}\n"

func grepAnswer(t *testing.T, outcome wikiRepoOpOutcome) wikiRepoOpGrepAnswer {
	t.Helper()
	return decodeResult[wikiRepoOpGrepAnswer](t, outcome, "grep")
}

func TestWikiRepoOpGrepFindsALineInsideAFileAtTheCommit(t *testing.T) {
	f := newWikiRepoOpFixture(t)
	head := f.push(t, "shots", func() {
		f.write(t, "src/android/app/src/test/kotlin/DrawerShotsTest.kt", wikiShotsTest)
		f.write(t, "docs/evidence.md", "# Evidence\n\nScreenshots go to build/evidence/, never docs/evidence/.\n")
	})
	mustGit(t, f.checkout, "fetch", "-q", "origin")

	// A fixed string, case aside, with the line it is on.
	answer := grepAnswer(t, runWikiRepoOp(f.command(t, "grep", map[string]interface{}{"sha": head, "pattern": "BUILD/EVIDENCE"}), nil))
	want := []wikiRepoGrepLine{
		{Path: "docs/evidence.md", Line: 3, Text: "Screenshots go to build/evidence/, never docs/evidence/."},
		{Path: "src/android/app/src/test/kotlin/DrawerShotsTest.kt", Line: 4,
			Text: "private val out = File(System.getProperty(\"orbit.evidence\") ?: \"build/evidence/drawer\")"},
	}
	if fmt.Sprint(answer.Hits) != fmt.Sprint(want) || answer.Sha != head || answer.Files != 2 || answer.Matches != 2 || !answer.Complete {
		t.Fatalf("grep = %+v, want hits %+v at %s", answer, want, head)
	}

	// Under a path only.
	under := grepAnswer(t, runWikiRepoOp(f.command(t, "grep", map[string]interface{}{"sha": head, "pattern": "build/evidence", "path": "src/android"}), nil))
	if len(under.Hits) != 1 || under.Hits[0].Path != "src/android/app/src/test/kotlin/DrawerShotsTest.kt" || under.Path != "src/android" {
		t.Fatalf("grep under src/android = %+v", under)
	}

	// An extended regular expression; one git cannot read is answered invalid, not failed.
	regex := grepAnswer(t, runWikiRepoOp(f.command(t, "grep", map[string]interface{}{"sha": head, "pattern": "class [A-Za-z]+ShotsTest", "regex": true}), nil))
	if len(regex.Hits) != 1 || regex.Hits[0].Line != 3 {
		t.Fatalf("grep -E = %+v", regex)
	}
	invalid := grepAnswer(t, runWikiRepoOp(f.command(t, "grep", map[string]interface{}{"sha": head, "pattern": "a(b", "regex": true}), nil))
	if invalid.Invalid == "" || len(invalid.Hits) != 0 {
		t.Fatalf("an invalid pattern = %+v", invalid)
	}

	// Nothing found is an answer, at the commit asked: the first one has no such file.
	none := grepAnswer(t, runWikiRepoOp(f.command(t, "grep", map[string]interface{}{"sha": f.first, "pattern": "build/evidence"}), nil))
	if len(none.Hits) != 0 || none.Files != 0 || !none.Complete || none.Sha != f.first {
		t.Fatalf("grep at the first commit = %+v", none)
	}

	// A path out of the repository, or no pattern, is refused.
	for _, input := range []map[string]interface{}{
		{"sha": head, "pattern": "x", "path": "../etc"},
		{"sha": head, "pattern": "  "},
		{"sha": head, "pattern": strings.Repeat("x", wikiRepoGrepPatternChars+1)},
	} {
		if outcome := runWikiRepoOp(f.command(t, "grep", input), nil); outcome.state != "failed" {
			t.Fatalf("grep %v = %+v, want failed", input, outcome)
		}
	}
}

func TestWikiRepoOpGrepKeepsToItsCaps(t *testing.T) {
	f := newWikiRepoOpFixture(t)
	long := strings.Repeat("y", 5000)
	head := f.push(t, "many", func() {
		// One file with ten hits, and more files with a hit than the search goes through.
		f.write(t, "a/one.txt", strings.Repeat("needle here\n", 10))
		f.write(t, "a/long.txt", "needle "+long+"\n")
		for i := 0; i < wikiRepoGrepMaxFiles+5; i++ {
			f.write(t, fmt.Sprintf("b/f%03d.txt", i), "a needle\n")
		}
	})
	mustGit(t, f.checkout, "fetch", "-q", "origin")
	answer := grepAnswer(t, runWikiRepoOp(f.command(t, "grep", map[string]interface{}{"sha": head, "pattern": "needle"}), nil))
	perFile := map[string]int{}
	for _, hit := range answer.Hits {
		perFile[hit.Path]++
		if n := len([]rune(hit.Text)); n > wikiRepoGrepLineChars {
			t.Fatalf("a line of %d characters was shown, over %d", n, wikiRepoGrepLineChars)
		}
	}
	if len(answer.Hits) != wikiRepoGrepMaxHits || perFile["a/one.txt"] != wikiRepoGrepFileHits {
		t.Fatalf("%d lines shown, %d of a/one.txt; want %d and %d", len(answer.Hits), perFile["a/one.txt"], wikiRepoGrepMaxHits, wikiRepoGrepFileHits)
	}
	if answer.Complete || answer.Files != wikiRepoGrepMaxFiles {
		t.Fatalf("the search went on past %d files: files %d, complete %v", wikiRepoGrepMaxFiles, answer.Files, answer.Complete)
	}
	if !strings.HasSuffix(answer.Hits[0].Text, "…") || !strings.HasPrefix(answer.Hits[0].Text, "needle yyy") {
		t.Fatalf("the long line is not cut: %q", answer.Hits[0].Text[:40])
	}
}

func TestWikiRepoOpFolderGrepReadsTheFolderAsItIs(t *testing.T) {
	dir := newFolder(t)
	writeFolder(t, dir, map[string]string{
		"README.md": "# r\n\nA folder.\n",
		"src/android/app/src/test/kotlin/DrawerShotsTest.kt": wikiShotsTest,
		"build/evidence/old.txt":                             "build/evidence is excluded from the folder\n",
		".env":                                               "TOKEN=build/evidence\n",
	})
	snapshot := folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil))
	outcome := runWikiRepoOp(folderCommand(dir, "grep", map[string]interface{}{"sha": snapshot.Sha, "pattern": "Build/Evidence"}), nil)
	answer := grepAnswer(t, outcome)
	if len(answer.Hits) != 1 || answer.Hits[0].Path != "src/android/app/src/test/kotlin/DrawerShotsTest.kt" || answer.Hits[0].Line != 4 ||
		answer.Sha != snapshot.Sha || !answer.Complete {
		t.Fatalf("folder grep = %+v (snapshot %s)", answer, snapshot.Sha)
	}
	// The folder moved on: what was read is named by its own tree, which is not the snapshot's.
	writeFolder(t, dir, map[string]string{"src/b.kt": "val x = \"build/evidence\"\n"})
	moved := grepAnswer(t, runWikiRepoOp(folderCommand(dir, "grep", map[string]interface{}{"sha": snapshot.Sha, "pattern": "build/evidence"}), nil))
	if len(moved.Hits) != 2 || moved.Sha == snapshot.Sha {
		t.Fatalf("folder grep after a change = %+v", moved)
	}
	regex := grepAnswer(t, runWikiRepoOp(folderCommand(dir, "grep", map[string]interface{}{"pattern": "class [a-z]+ShotsTest", "regex": true}), nil))
	if len(regex.Hits) != 1 || regex.Hits[0].Line != 3 {
		t.Fatalf("folder grep -E = %+v", regex)
	}
	invalid := grepAnswer(t, runWikiRepoOp(folderCommand(dir, "grep", map[string]interface{}{"pattern": "a(b", "regex": true}), nil))
	if invalid.Invalid == "" {
		t.Fatalf("an invalid pattern on a folder = %+v", invalid)
	}
}
