package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// logWikiGitCommands puts a git in front of the real one that records what it is asked: each command's arguments,
// and every object id fed to `cat-file --batch`.
func logWikiGitCommands(t *testing.T) (commands, batch func() string) {
	t.Helper()
	real, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	argv, stdin := filepath.Join(dir, "argv"), filepath.Join(dir, "batch")
	script := "#!/bin/sh\necho \"$@\" >> '" + argv + "'\n" +
		"case \"$*\" in *'cat-file --batch'*) tee -a '" + stdin + "' | '" + real + "' \"$@\"; exit ;; esac\n" +
		"exec '" + real + "' \"$@\"\n"
	if err := os.WriteFile(filepath.Join(dir, "git"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	read := func(file string) func() string {
		return func() string {
			data, err := os.ReadFile(file)
			if err != nil {
				t.Fatalf("git was not asked through the recording one: %v", err)
			}
			return string(data)
		}
	}
	return read(argv), read(stdin)
}

// capTree is a source file just over the cap, one of exactly the cap, and a small one — and an over-cap source
// file under contracts/, which is read for its keys by another road.
func capTree() map[string]string {
	sized := func(head string, size int) string { return head + strings.Repeat("-", size-len(head)) }
	return map[string]string{
		"db/dump.sql":        sized("CREATE TABLE dumped (id int);\n--", wikiPlanSourceFileBytes+1),
		"db/edge.sql":        sized("CREATE TABLE edge (id int);\n--", wikiPlanSourceFileBytes),
		"db/schema.sql":      "CREATE TABLE orders (id int);\n",
		"contracts/seed.sql": sized("CREATE TABLE seeded (id int);\n--", wikiPlanSourceFileBytes+2),
	}
}

func assertWikiCapIndex(t *testing.T, index wikiRepoOpIndex, tree map[string]string) {
	t.Helper()
	got := map[string][]string{}
	for file, text := range tree {
		if entry := findFile(index, file); entry == nil || entry.Size != int64(len(text)) {
			t.Errorf("%s is not listed with its size %d: %+v", file, len(text), entry)
		}
		if symbols, ok := index.Symbols[file]; ok {
			got[file] = symbols
		}
	}
	if want := map[string][]string{"db/edge.sql": {"edge"}, "db/schema.sql": {"orders"}}; !reflect.DeepEqual(got, want) {
		t.Errorf("symbols:\n got %v\nwant %v", got, want)
	}
}

func TestWikiPlanSourceFileOverTheCapIsListedAndNeverRead(t *testing.T) {
	f := newWikiRepoOpFixture(t)
	tree := capTree()
	head := f.push(t, "dumps", func() {
		for file, text := range tree {
			f.write(t, file, text)
		}
	})
	oid := map[string]string{}
	for file := range tree {
		oid[file] = mustGit(t, f.seed, "rev-parse", head+":"+file)
	}

	commands, batch := logWikiGitCommands(t)
	index := folderIndex(t, runWikiRepoOp(f.command(t, "snapshot", map[string]interface{}{}), nil))
	assertWikiCapIndex(t, index, tree)

	asked := batch()
	for _, file := range []string{"db/edge.sql", "db/schema.sql"} {
		if !strings.Contains(asked, oid[file]) {
			t.Errorf("%s is within the cap and its blob was not asked for", file)
		}
	}
	for _, file := range []string{"db/dump.sql", "contracts/seed.sql"} {
		if strings.Contains(asked, oid[file]) {
			t.Errorf("%s is over the cap and cat-file was asked for its blob", file)
		}
		for _, command := range strings.Split(commands(), "\n") {
			if strings.Contains(command, head+":"+file) || strings.Contains(command, oid[file]) {
				t.Errorf("%s is over the cap and git was asked for it: %s", file, command)
			}
		}
	}
}

// A folder of the same files declares the same (wiki_repo_folder.go).
func TestWikiPlanSourceFileOverTheCapInAFolder(t *testing.T) {
	dir := newFolder(t)
	tree := capTree()
	writeFolder(t, dir, tree)
	assertWikiCapIndex(t, folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil)), tree)
}
