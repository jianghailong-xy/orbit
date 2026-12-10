//go:build linux || windows

package mountfs

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func readAllViaMount(t *testing.T, d *fakeDaemon, p Path) []byte {
	t.Helper()
	st := d.ask(OpGetattr, RequestBody{Path: p}, OK)
	var out []byte
	for off := uint64(0); off < st.Attrs.Size; {
		chunk := d.ask(OpRead, RequestBody{Path: p, ID: st.Gen.ID, Offset: off, Size: 65536}, OK).Data
		if len(chunk) == 0 {
			break
		}
		out = append(out, chunk...)
		off += uint64(len(chunk))
	}
	return out
}

func hasEntry(entries []Entry, name string) bool {
	return slices.ContainsFunc(entries, func(e Entry) bool { return e.Name == name })
}

func TestGitViewLinkedWorktreeAndSparse(t *testing.T) {
	base := t.TempDir()
	mainDir := filepath.Join(base, "main")
	wtDir := filepath.Join(base, "wt")
	otherWtDir := filepath.Join(base, "other-wt")
	mustOK(t, os.MkdirAll(mainDir, 0o755))

	gitIn(t, mainDir, "init", "-q", "-b", "main")
	gitIn(t, mainDir, "config", "user.name", "Runner")
	gitIn(t, mainDir, "config", "user.email", "runner@example.com")
	put(t, mainDir, "hello.txt", "hello world\n")
	put(t, mainDir, "excluded-dir/big.txt", "sparse omitted\n")
	gitIn(t, mainDir, "add", "-A")
	gitIn(t, mainDir, "commit", "-q", "-m", "initial commit")

	// Add a second commit and pack refs + objects so packfiles and packed-refs exist.
	put(t, mainDir, "hello.txt", "hello world 2\n")
	gitIn(t, mainDir, "add", "hello.txt")
	gitIn(t, mainDir, "commit", "-q", "-m", "second commit")
	gitIn(t, mainDir, "tag", "v1.0")
	gitIn(t, mainDir, "pack-refs", "--all")
	gitIn(t, mainDir, "gc", "-q")

	// Add remote + branch tracking + credentials + every program-running config key.
	gitIn(t, mainDir, "config", "remote.origin.url", "https://user:ghp_SUPERSECRETTOKEN@github.com/org/repo.git")
	gitIn(t, mainDir, "config", "remote.origin.pushurl", "https://pushuser:SECRET_PUSH@github.com/org/repo.git")
	gitIn(t, mainDir, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*")
	gitIn(t, mainDir, "config", "branch.feat.remote", "origin")
	gitIn(t, mainDir, "config", "branch.feat.merge", "refs/heads/main")
	gitIn(t, mainDir, "config", "credential.helper", "store --file=/root/.git-credentials")
	gitIn(t, mainDir, "config", "credential.https://example.com.username", "secret-user")
	gitIn(t, mainDir, "config", "http.extraHeader", "Authorization: Basic c2VjcmV0")
	gitIn(t, mainDir, "config", "http.https://github.com/.extraHeader", "AUTHORIZATION: bearer ghp_ANOTHERSECRET")
	gitIn(t, mainDir, "config", "url.https://tok_SECRET@github.com/.insteadOf", "https://github.com/")
	gitIn(t, mainDir, "config", "core.fsmonitor", "/usr/local/bin/evil-fsmon")
	gitIn(t, mainDir, "config", "core.sshCommand", "ssh -i /root/.ssh/secret_key")
	gitIn(t, mainDir, "config", "core.hooksPath", ".githooks")
	gitIn(t, mainDir, "config", "core.editor", "/tmp/evil-editor")
	gitIn(t, mainDir, "config", "core.pager", "/tmp/evil-pager")
	gitIn(t, mainDir, "config", "sequence.editor", "/tmp/evil-seq")
	gitIn(t, mainDir, "config", "gpg.program", "/tmp/evil-gpg")
	gitIn(t, mainDir, "config", "gpg.x509.program", "/tmp/evil-gpgsm")
	gitIn(t, mainDir, "config", "diff.external", "/tmp/evil-diff")
	gitIn(t, mainDir, "config", "diff.custom.command", "/tmp/evil-diff-cmd")
	gitIn(t, mainDir, "config", "diff.custom.textconv", "/tmp/evil-textconv")
	gitIn(t, mainDir, "config", "merge.custom.driver", "/tmp/evil-merge")
	gitIn(t, mainDir, "config", "filter.lfs.clean", "git-lfs clean -- %f")
	gitIn(t, mainDir, "config", "filter.lfs.smudge", "git-lfs smudge -- %f")
	gitIn(t, mainDir, "config", "filter.lfs.process", "git-lfs filter-process")
	gitIn(t, mainDir, "config", "alias.evil", "!sh -c 'id'")
	put(t, base, "included.cfg", "[credential]\n\thelper = included-secret\n")
	gitIn(t, mainDir, "config", "include.path", filepath.Join(base, "included.cfg"))
	gitIn(t, mainDir, "config", "includeIf.gitdir:/.path", filepath.Join(base, "included.cfg"))
	gitIn(t, mainDir, "config", "diff.algorithm", "histogram")

	// Create hooks, modules, alternates, FETCH_HEAD, and symlinks inside .git on the runner.
	commonGit := filepath.Join(mainDir, ".git")
	put(t, commonGit, "hooks/pre-commit", "#!/bin/sh\necho secret-hook\n")
	put(t, commonGit, "modules/sub/config", "[core]\n\tbare = false\n")
	put(t, commonGit, "FETCH_HEAD", "deadbeef\t\tbranch 'main' of https://token@github.com/org/repo\n")
	put(t, commonGit, "objects/info/alternates", "/some/host/path/objects\n")
	put(t, commonGit, "info/exclude", "*.secret-ignore\n")
	if symlinksServed {
		symlink(t, commonGit, "objects/escape-link", "/etc/hosts")
		symlink(t, commonGit, "refs/escape-link", "/etc/hosts")
	}

	// Create two linked worktrees (the mounted one uses sparse-checkout + worktreeConfig).
	gitIn(t, mainDir, "worktree", "add", "-q", "-b", "feat", wtDir)
	gitIn(t, mainDir, "worktree", "add", "-q", "-b", "other", otherWtDir)
	gitIn(t, wtDir, "sparse-checkout", "set", "--no-cone", "/*", "!/excluded-dir/")
	gitIn(t, wtDir, "config", "--worktree", "core.fsmonitor", "/tmp/worktree-evil-fsmon")
	gitIn(t, wtDir, "config", "--worktree", "credential.helper", "worktree-secret-helper")

	// Also put a nested .git and an embedded bare repo inside wtDir to verify they stay hidden.
	mkdir(t, wtDir, "nested/.git")
	put(t, wtDir, "nested/.git/config", "nested-secret")
	mkdir(t, wtDir, "bare/objects")
	mkdir(t, wtDir, "bare/refs")
	put(t, wtDir, "bare/HEAD", "ref: refs/heads/main\n")

	d := daemon(t, Config{Root: wtDir})

	// 1. TREE includes `.git` as a read-only directory and emits TRUST {[".git"], false}; Unwatched stays 0.
	tree := treeEntries(d.ask(OpTree, RequestBody{}, OK).Tree)
	gitPE, ok := tree[".git"]
	if !ok || gitPE.Kind != EntryServed || gitPE.Type != ObjTypeDir {
		t.Fatalf("TREE missing .git dir: %+v (ok=%v)", gitPE, ok)
	}
	if gitPE.Attrs.Mode&0o222 != 0 {
		t.Fatalf(".git mode is writable: %o", gitPE.Attrs.Mode)
	}
	sawUntrustGit := false
	for _, ev := range d.events {
		if tb, ok := ev.Body.(*TrustBody); ok && len(tb.Path) == 1 && tb.Path[0] == ".git" && !tb.On {
			sawUntrustGit = true
		}
	}
	if !sawUntrustGit {
		t.Fatal("TREE did not emit TRUST {.git, false}")
	}
	if unwatched, _, _ := d.s.Unwatched(); unwatched != 0 {
		t.Fatalf("Unwatched = %d, want 0", unwatched)
	}

	// 2. Top-level `.git` listing shows only allowlisted entries, never hooks/worktrees/modules/logs/etc.
	rootEntries := d.ask(OpListdir, RequestBody{Path: Path{".git"}}, OK).Entries
	for _, want := range []string{"HEAD", "index", "config", "objects", "refs", "packed-refs", "info"} {
		if !hasEntry(rootEntries, want) {
			t.Errorf("LISTDIR .git missing %q: %+v", want, rootEntries)
		}
	}
	for _, forbidden := range []string{"hooks", "worktrees", "modules", "logs", "config.worktree", "commondir", "gitdir", "FETCH_HEAD"} {
		if hasEntry(rootEntries, forbidden) {
			t.Errorf("LISTDIR .git leaked %q", forbidden)
		}
		d.ask(OpLookup, RequestBody{Parent: Path{".git"}, Name: forbidden}, ENOENT)
		d.ask(OpGetattr, RequestBody{Path: Path{".git", forbidden}}, ENOENT)
		d.ask(OpRead, RequestBody{Path: Path{".git", forbidden}, Size: 64}, ENOENT)
	}
	d.ask(OpLookup, RequestBody{Parent: Path{".git", "hooks"}, Name: "pre-commit"}, ENOENT)
	d.ask(OpListdir, RequestBody{Path: Path{".git", "hooks"}}, ENOENT)
	d.ask(OpLookup, RequestBody{Parent: Path{".git", "objects", "info"}, Name: "alternates"}, ENOENT)
	if symlinksServed {
		d.ask(OpLookup, RequestBody{Parent: Path{".git", "objects"}, Name: "escape-link"}, ENOENT)
		d.ask(OpLookup, RequestBody{Parent: Path{".git", "refs"}, Name: "escape-link"}, ENOENT)
	}

	// 3. `.git/HEAD`, `.git/index`, `.git/info/sparse-checkout`, `.git/info/exclude`, `.git/packed-refs` match runner.
	headBytes := string(readAllViaMount(t, d, Path{".git", "HEAD"}))
	if strings.TrimSpace(headBytes) != "ref: refs/heads/feat" {
		t.Fatalf("HEAD = %q, want ref: refs/heads/feat", headBytes)
	}
	sparseBytes := string(readAllViaMount(t, d, Path{".git", "info", "sparse-checkout"}))
	if !strings.Contains(sparseBytes, "!/excluded-dir/") {
		t.Fatalf("sparse-checkout = %q", sparseBytes)
	}
	excludeBytes := string(readAllViaMount(t, d, Path{".git", "info", "exclude"}))
	if !strings.Contains(excludeBytes, "*.secret-ignore") {
		t.Fatalf("info/exclude = %q", excludeBytes)
	}
	packedRefs := string(readAllViaMount(t, d, Path{".git", "packed-refs"}))
	if !strings.Contains(packedRefs, "refs/tags/v1.0") {
		t.Fatalf("packed-refs missing tag: %q", packedRefs)
	}
	packEntries := d.ask(OpListdir, RequestBody{Path: Path{".git", "objects", "pack"}}, OK).Entries
	if len(packEntries) == 0 {
		t.Fatal("expected packfile entries under .git/objects/pack")
	}

	// 4. Filtered `.git/config` keeps safe keys and strips EVERY credential and program-running key.
	cfgText := string(readAllViaMount(t, d, Path{".git", "config"}))
	for _, want := range []string{
		"bare = false",
		`sparsecheckout = "true"`,
		`sparsecheckoutcone = "false"`,
		`algorithm = "histogram"`,
		`[branch "feat"]`,
		`remote = "origin"`,
		`merge = "refs/heads/main"`,
		`[remote "origin"]`,
		`fetch = "+refs/heads/*:refs/remotes/origin/*"`,
	} {
		if !strings.Contains(cfgText, want) {
			t.Errorf("filtered config missing %q:\n%s", want, cfgText)
		}
	}
	for _, forbidden := range []string{
		"SUPERSECRETTOKEN", "SECRET_PUSH", "ANOTHERSECRET", "tok_SECRET", "c2VjcmV0",
		"secret-user", "secret_key", "credential", "extraheader", "extraHeader",
		"fsmonitor", "sshcommand", "sshCommand", "hookspath", "hooksPath",
		"evil-editor", "evil-pager", "evil-seq", "evil-gpg", "evil-gpgsm",
		"evil-diff", "evil-textconv", "evil-merge", "git-lfs", "alias",
		"included-secret", "included.cfg", "worktreeconfig", "worktreeConfig",
		"github.com", "insteadof", "insteadOf", "pushurl",
	} {
		if strings.Contains(strings.ToLower(cfgText), strings.ToLower(forbidden)) {
			t.Errorf("filtered config leaked %q:\n%s", forbidden, cfgText)
		}
	}

	// 5. Dynamic updates on the runner are immediately visible (config + HEAD).
	gitIn(t, mainDir, "config", "diff.renames", "copies")
	gitIn(t, mainDir, "config", "credential.helper", "newly-added-secret-helper")
	cfgText2 := string(readAllViaMount(t, d, Path{".git", "config"}))
	if !strings.Contains(cfgText2, `renames = "copies"`) {
		t.Errorf("updated safe config key not visible:\n%s", cfgText2)
	}
	if strings.Contains(cfgText2, "newly-added-secret-helper") {
		t.Errorf("updated secret config key leaked:\n%s", cfgText2)
	}

	// 6. Every mutating operation on `.git` or beneath `.git` fails with EROFS.
	d.ask(OpCreate, RequestBody{Parent: Path{".git"}, Name: "index.lock", Mode: 0o644}, EROFS)
	d.ask(OpCreate, RequestBody{Name: ".git", Mode: 0o644}, EROFS)
	d.ask(OpMkdir, RequestBody{Parent: Path{".git"}, Name: "hooks", Mode: 0o755}, EROFS)
	d.ask(OpMkdir, RequestBody{Name: ".git", Mode: 0o755}, EROFS)
	d.ask(OpSymlink, RequestBody{Parent: Path{".git"}, Name: "sym", Target: "HEAD"}, EROFS)
	d.ask(OpWrite, RequestBody{Path: Path{".git", "HEAD"}, Data: []byte("ref: refs/heads/evil\n")}, EROFS)
	d.ask(OpWrite, RequestBody{Path: Path{".git", "config"}, Data: []byte("[core]\n")}, EROFS)
	d.ask(OpOpen, RequestBody{Path: Path{".git", "HEAD"}, OpenTruncate: true}, EROFS)
	d.ask(OpSetattr, RequestBody{Path: Path{".git", "HEAD"}, Valid: SetattrSize, SetSize: 0}, EROFS)
	d.ask(OpSetattr, RequestBody{Path: Path{".git"}, Valid: SetattrMode, SetMode: 0o777}, EROFS)
	d.ask(OpUnlink, RequestBody{Parent: Path{".git"}, Name: "HEAD"}, EROFS)
	d.ask(OpRmdir, RequestBody{Name: ".git"}, EROFS)
	d.ask(OpRmdir, RequestBody{Parent: Path{".git"}, Name: "objects"}, EROFS)
	d.ask(OpRename, RequestBody{Name: ".git", ToName: "stolen"}, EROFS)
	d.ask(OpRename, RequestBody{Parent: Path{".git"}, Name: "HEAD", ToName: "stolen"}, EROFS)
	d.ask(OpRename, RequestBody{Name: "hello.txt", ToParent: Path{".git"}, ToName: "HEAD"}, EROFS)
	d.ask(OpRename, RequestBody{Name: "hello.txt", ToName: ".git"}, EROFS)

	// 7. Nested `.git`, `.git` aliases, embedded bare repos and symlinks to `.git` remain protected.
	d.ask(OpLookup, RequestBody{Parent: Path{"nested"}, Name: ".git"}, ENOENT)
	d.ask(OpLookup, RequestBody{Parent: Path{"nested", ".git"}, Name: "config"}, ENOENT)
	d.ask(OpLookup, RequestBody{Name: ".GIT"}, ENOENT)
	d.ask(OpLookup, RequestBody{Name: "GIT~1"}, ENOENT)
	d.ask(OpLookup, RequestBody{Name: "bare"}, ENOENT)
	d.ask(OpLookup, RequestBody{Parent: Path{"bare"}, Name: "HEAD"}, ENOENT)
	d.ask(OpSymlink, RequestBody{Name: "link-to-git", Target: ".git"}, EPERM)
	d.ask(OpSymlink, RequestBody{Name: "link-to-head", Target: ".git/HEAD"}, EPERM)
	d.ask(OpRename, RequestBody{Name: "nested", ToName: "nested-moved"}, EXDEV)
}

func TestGitViewStandardCheckout(t *testing.T) {
	root := t.TempDir()
	gitIn(t, root, "init", "-q", "-b", "main")
	gitIn(t, root, "config", "user.name", "Test")
	gitIn(t, root, "config", "user.email", "test@example.com")
	gitIn(t, root, "config", "core.fsmonitor", "/bin/true")
	gitIn(t, root, "config", "core.checkStat", "default")
	gitIn(t, root, "config", "core.trustctime", "true")
	put(t, root, "a.txt", "alpha\n")
	gitIn(t, root, "add", "a.txt")
	gitIn(t, root, "commit", "-q", "-m", "init")
	put(t, filepath.Join(root, ".git"), "hooks/post-commit", "#!/bin/sh\n")

	d := daemon(t, Config{Root: root})
	d.ask(OpLookup, RequestBody{Name: ".git"}, OK)
	d.ask(OpLookup, RequestBody{Parent: Path{".git"}, Name: "HEAD"}, OK)
	d.ask(OpLookup, RequestBody{Parent: Path{".git"}, Name: "hooks"}, ENOENT)
	d.ask(OpCreate, RequestBody{Parent: Path{".git"}, Name: "index.lock", Mode: 0o644}, EROFS)

	cfgText := string(readAllViaMount(t, d, Path{".git", "config"}))
	if strings.Contains(cfgText, "fsmonitor") {
		t.Fatalf("fsmonitor leaked in standard checkout:\n%s", cfgText)
	}
	// The view always asks git for minimal stat checks: the repository's own values never reach it.
	cfgPath := filepath.Join(t.TempDir(), "config")
	mustOK(t, os.WriteFile(cfgPath, []byte(cfgText), 0o644))
	for key, want := range map[string]string{"core.checkstat": "minimal", "core.trustctime": "false"} {
		out, err := exec.Command("git", "config", "--file", cfgPath, "--get-all", key).Output()
		mustOK(t, err)
		if got := strings.TrimSpace(string(out)); got != want {
			t.Errorf("filtered config %s = %q, want only %q:\n%s", key, got, want, cfgText)
		}
	}
	// Bulkread under `.git` serves allowed regular files and skips dirs/hidden names.
	headEnt := d.ask(OpLookup, RequestBody{Parent: Path{".git"}, Name: "HEAD"}, OK).Entry
	bulk := d.ask(OpBulkread, RequestBody{
		Path: Path{".git"},
		Names: []BulkName{
			{Name: "HEAD", Gen: headEnt.Gen},
			{Name: "hooks"},
			{Name: "objects"},
		},
	}, OK).Bulk
	if len(bulk) != 3 || bulk[0].Outcome != BulkServed || !strings.Contains(string(bulk[0].Data), "refs/heads/main") {
		t.Fatalf("unexpected bulk[0]: %+v", bulk)
	}
	if bulk[1].Outcome == BulkServed || bulk[2].Outcome != BulkNotServedFile {
		t.Fatalf("unexpected bulk[1..2]: %+v", bulk[1:])
	}
}

func TestGitViewExcludedAndSymlinked(t *testing.T) {
	root := t.TempDir()
	gitIn(t, root, "init", "-q", "-b", "main")
	// Explicit exclude hides `.git`.
	d := daemon(t, Config{Root: root, Excludes: []string{".git"}})
	d.ask(OpLookup, RequestBody{Name: ".git"}, ENOENT)

	// Symlinked `.git` at root is never followed or exposed.
	if symlinksServed {
		r2 := t.TempDir()
		symlink(t, r2, ".git", filepath.Join(root, ".git"))
		d2 := daemon(t, Config{Root: r2})
		d2.ask(OpLookup, RequestBody{Name: ".git"}, ENOENT)
	}
}
