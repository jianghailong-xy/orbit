package main

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
)

// The snapshot index the server's plan code is held to (src/apiserver/src/wiki-worker/wiki-plan-golden.spec.ts
// reads src/shared/src/wiki-plan.fixture.json): the fixture's `index` is what the runner's snapshot operation
// (wikiRepoOpSnapshot, wiki-repo-op/v1) builds of a checkout of the fixture's `files`, and this test holds the
// runner to it. The rest of the fixture — the materials, the prompts, the drafts and the gate's conclusions — is
// the server's alone now, written by the Go drafting job before it was removed and frozen since: this test reads
// the fixture and never writes it.

const wikiPlanFixturePath = "../shared/src/wiki-plan.fixture.json"

// The eight languages' tree (src/shared/src/wiki-plan-languages.fixture.json): a source file a language beside its
// tests, a build's output and a virtual environment. Its `files` are written by hand; its `sources` and `index`
// are the runner's, written by TestWikiPlanLanguagesFixtureIsTheRunnersSnapshot when it is asked to and held by
// it otherwise, and the server's specs read the same snapshot.
const wikiPlanLanguagesFixturePath = "../shared/src/wiki-plan-languages.fixture.json"

// wikiPlanFixtureGit runs git with the identity and the clock fixed, so the fixture's commit is the same
// commit every time the checkout is made.
func wikiPlanFixtureGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=Test", "GIT_AUTHOR_EMAIL=test@orbit", "GIT_COMMITTER_NAME=Test", "GIT_COMMITTER_EMAIL=test@orbit",
		"GIT_AUTHOR_DATE=2026-10-01T00:00:00Z", "GIT_COMMITTER_DATE=2026-10-01T00:00:00Z", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
	return strings.TrimSpace(string(out))
}

func wikiPlanFixtureCheckout(t *testing.T, files map[string]string) (string, string) {
	t.Helper()
	root := t.TempDir()
	wikiPlanFixtureGit(t, root, "init", "-q", "-b", "main")
	for name, content := range files {
		file := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	wikiPlanFixtureGit(t, root, "add", ".")
	wikiPlanFixtureGit(t, root, "commit", "-q", "-m", "first")
	return root, wikiPlanFixtureGit(t, root, "rev-parse", "HEAD")
}

func TestWikiPlanFixtureIndexIsTheRunnersSnapshot(t *testing.T) {
	raw, err := os.ReadFile(wikiPlanFixturePath)
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Files map[string]string `json:"files"`
		Index json.RawMessage   `json:"index"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if len(fixture.Files) == 0 || len(fixture.Index) == 0 {
		t.Fatalf("%s has no files or no index to hold the snapshot to", wikiPlanFixturePath)
	}
	root, head := wikiPlanFixtureCheckout(t, fixture.Files)
	outcome := wikiRepoOpSnapshot(WikiRepoOpCommand{}, root, head, wikiRepoOpInput{})
	index, ok := outcome.result["index"].(string)
	if outcome.state != "succeeded" || !ok {
		t.Fatalf("the snapshot of the fixture's files: %+v", outcome)
	}
	var want bytes.Buffer
	if err := json.Compact(&want, fixture.Index); err != nil {
		t.Fatal(err)
	}
	if got := []byte(index); !bytes.Equal(got, want.Bytes()) {
		at := 0
		for at < len(got) && at < want.Len() && got[at] == want.Bytes()[at] {
			at++
		}
		from := max(at-80, 0)
		t.Fatalf("the snapshot of the fixture's files is not the fixture's index, from byte %d:\n got …%s\nwant …%s",
			at, got[from:min(at+80, len(got))], want.Bytes()[from:min(at+80, want.Len())])
	}
}

// wikiPlanLanguagesFixture is the eight languages' fixture, in the order its file keeps its fields.
type wikiPlanLanguagesFixture struct {
	Why     string            `json:"why"`
	Write   string            `json:"write"`
	Files   map[string]string `json:"files"`
	Sources []string          `json:"sources"`
	Index   json.RawMessage   `json:"index"`
}

func readWikiPlanLanguagesFixture(t *testing.T) wikiPlanLanguagesFixture {
	t.Helper()
	raw, err := os.ReadFile(wikiPlanLanguagesFixturePath)
	if err != nil {
		t.Fatal(err)
	}
	var fixture wikiPlanLanguagesFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if len(fixture.Files) == 0 {
		t.Fatalf("%s has no files", wikiPlanLanguagesFixturePath)
	}
	return fixture
}

func TestWikiPlanLanguagesFixtureIsTheRunnersSnapshot(t *testing.T) {
	fixture := readWikiPlanLanguagesFixture(t)
	root, head := wikiPlanFixtureCheckout(t, fixture.Files)
	repo, err := loadWikiPlanRepo(root, head)
	if err != nil {
		t.Fatal(err)
	}
	var sources []string
	for _, file := range repo.files {
		if repo.isSource(file) {
			sources = append(sources, file)
		}
	}
	sort.Strings(sources)
	outcome := wikiRepoOpSnapshot(WikiRepoOpCommand{}, root, head, wikiRepoOpInput{})
	index, ok := outcome.result["index"].(string)
	if outcome.state != "succeeded" || !ok {
		t.Fatalf("the snapshot of the fixture's files: %+v", outcome)
	}
	if os.Getenv("ORBIT_UPDATE_WIKI_LANGUAGES_FIXTURE") == "1" {
		fixture.Sources, fixture.Index = sources, json.RawMessage(index)
		var out bytes.Buffer
		encoder := json.NewEncoder(&out)
		encoder.SetEscapeHTML(false)
		encoder.SetIndent("", "  ")
		if err := encoder.Encode(fixture); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(wikiPlanLanguagesFixturePath, out.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	if !reflect.DeepEqual(sources, fixture.Sources) {
		t.Fatalf("the fixture's source files:\n got %q\nwant %q", sources, fixture.Sources)
	}
	var want bytes.Buffer
	if err := json.Compact(&want, fixture.Index); err != nil {
		t.Fatal(err)
	}
	if index != want.String() {
		t.Fatalf("the snapshot of the eight languages' files is not the fixture's index:\n got %s\nwant %s", index, want.String())
	}
}
