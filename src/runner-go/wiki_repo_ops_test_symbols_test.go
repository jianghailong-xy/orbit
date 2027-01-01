package main

import (
	"encoding/json"
	"reflect"
	"testing"
)

// What a test file declares is in the snapshot's index too, apart from the source files' symbols (contract
// `repoOps.source.testSymbols`). Production, method 7 (2026-12-17): wiki research retired "new engines are registered in the
// steer refusal's session-loop test" because no search for TestEverySessionLoopThatCannotSteerRefusesOne found a declared
// name, while src/runner-go/provider_steer_refusal_test.go:95 declares it. The index read symbols only of what
// wikiPlanIsSource calls source, and every _test.go, .spec.ts and src/test/ Kotlin file is a test to it: no test
// declaration was ever indexed, on git's snapshot or a folder's.

const wikiSteerTest = "package main\n\nimport \"testing\"\n\n" +
	"func TestEverySessionLoopThatCannotSteerRefusesOne(t *testing.T) {\n\tt.Helper()\n}\n\n" +
	"func steerRefusalCase(name string) string { return name }\n"

const wikiMenuTest = "package io.orbitd.android\n\nclass MenuStyleConsistencyTest {\n    @Test\n    fun everyMenuUsesTheSharedStyle() {}\n}\n"

func TestWikiRepoOpSnapshotIndexesWhatTestFilesDeclare(t *testing.T) {
	f := newWikiRepoOpFixture(t)
	f.push(t, "tests", func() {
		f.write(t, "src/runner-go/provider_steer_refusal_test.go", wikiSteerTest)
		f.write(t, "src/android/app/src/test/kotlin/MenuStyleConsistencyTest.kt", wikiMenuTest)
		f.write(t, "src/web/a.spec.ts", "export function specHelperOne() {}\n")
	})
	outcome := runWikiRepoOp(f.command(t, "snapshot", map[string]interface{}{}), nil)
	if outcome.state != "succeeded" {
		t.Fatalf("the snapshot failed: %s", outcome.err)
	}
	var index wikiRepoOpIndex
	if err := json.Unmarshal([]byte(outcome.result["index"].(string)), &index); err != nil {
		t.Fatalf("the index did not read back: %v (%+v)", err, outcome)
	}
	wikiAssertTestSymbols(t, index)
}

func TestWikiRepoOpFolderSnapshotIndexesWhatTestFilesDeclare(t *testing.T) {
	dir := newFolder(t)
	writeFolder(t, dir, map[string]string{
		"README.md": "# r\n\nA folder.\n",
		"src/a.ts":  "export function alphaOne() {}\n",
		"src/runner-go/provider_steer_refusal_test.go":                wikiSteerTest,
		"src/android/app/src/test/kotlin/MenuStyleConsistencyTest.kt": wikiMenuTest,
		"src/web/a.spec.ts": "export function specHelperOne() {}\n",
	})
	outcome := runWikiRepoOp(folderCommand(dir, "snapshot", map[string]interface{}{}), nil)
	if outcome.state != "succeeded" {
		t.Fatalf("the folder's snapshot failed: %+v", outcome)
	}
	var index wikiRepoOpIndex
	if err := json.Unmarshal([]byte(outcome.result["index"].(string)), &index); err != nil {
		t.Fatalf("the index did not read back: %v", err)
	}
	wikiAssertTestSymbols(t, index)
}

func wikiAssertTestSymbols(t *testing.T, index wikiRepoOpIndex) {
	t.Helper()
	want := map[string][]string{
		"src/runner-go/provider_steer_refusal_test.go":                {"TestEverySessionLoopThatCannotSteerRefusesOne()", "steerRefusalCase()"},
		"src/android/app/src/test/kotlin/MenuStyleConsistencyTest.kt": {"MenuStyleConsistencyTest", "MenuStyleConsistencyTest.everyMenuUsesTheSharedStyle"},
		"src/web/a.spec.ts": {"specHelperOne()"},
	}
	for file, names := range want {
		if got := index.TestSymbols[file]; !reflect.DeepEqual(got, names) {
			t.Errorf("testSymbols[%s] = %v, want %v", file, got, names)
		}
		// The source files' symbols stay what the plan gate reads: a test's declarations are not listed there.
		if got, ok := index.Symbols[file]; ok {
			t.Errorf("symbols[%s] = %v: a test file's declarations are listed as source", file, got)
		}
	}
	if got := index.Symbols["src/a.ts"]; len(got) == 0 || got[0] != "alphaOne()" {
		t.Errorf("symbols[src/a.ts] = %v, want alphaOne() first", got)
	}
	if _, ok := index.TestSymbols["src/a.ts"]; ok {
		t.Errorf("testSymbols lists src/a.ts, a source file")
	}
}
