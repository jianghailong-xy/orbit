package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func initSyncVetTestRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	runGit := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}
	runGit("init")
	runGit("config", "user.name", "Test")
	runGit("config", "user.email", "test@example.com")
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit("add", "README.md")
	runGit("commit", "-m", "init")
	return dir
}

func TestSyncVetFlagsSecretPaths(t *testing.T) {
	dir := initSyncVetTestRepo(t)
	secretFiles := []string{
		".env",
		"config/.env.production",
		"certs/server.key",
		"certs/ca.pem",
		".ssh/id_ed25519",
		".aws/credentials",
		".npmrc",
	}
	for _, rel := range secretFiles {
		abs := filepath.Join(dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(abs, []byte("plain placeholder\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "main.go"), []byte("package main\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	res, err := vetSyncWorktreeWith(dir, nil, nil)
	if err != nil {
		t.Fatalf("vetSyncWorktreeWith: %v", err)
	}
	if !res.HasRefusals() {
		t.Fatal("expected refusals for secret paths")
	}
	if len(res.VettedPaths) != 1 || res.VettedPaths[0] != "main.go" {
		t.Fatalf("VettedPaths = %v, want [main.go]", res.VettedPaths)
	}

	withheldByPath := map[string]syncVetIssueKind{}
	for _, w := range res.Withheld {
		withheldByPath[w.Path] = w.Kind
	}
	for _, rel := range secretFiles {
		if got := withheldByPath[rel]; got != syncVetSecretPath {
			t.Errorf("withheld[%q] = %q, want %q", rel, got, syncVetSecretPath)
		}
	}
	errMsg := res.RefusalError().Error()
	if !strings.Contains(errMsg, ".env") {
		t.Errorf("RefusalError() = %q, want it to name .env", errMsg)
	}
}

func TestSyncVetFlagsSecretContent(t *testing.T) {
	dir := initSyncVetTestRepo(t)

	// Innocent filenames carrying credentials by content.
	pemBody := "-----BEGIN RSA PRIVATE KEY-----\n" +
		"MIIEowIBAAKCAQEAw8f9zX1kL2mN3pQ4rS5tU6vW7xY8zA9bC0dE1fG2hI3jK4lM\n" +
		"-----END RSA PRIVATE KEY-----\n"
	if err := os.WriteFile(filepath.Join(dir, "notes.txt"), []byte(pemBody), 0o644); err != nil {
		t.Fatal(err)
	}
	ghToken := "ghp_" + strings.Repeat("a1B2c3D4e5", 3)
	if err := os.WriteFile(filepath.Join(dir, "config.json"), []byte(`{"token":"`+ghToken+`"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	// Runner-held owner-request secret.
	heldSecret := "orbit-owner-secret-value-123456"
	if err := os.WriteFile(filepath.Join(dir, "app.txt"), []byte("val="+heldSecret+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Binary file with NUL bytes should not trip text regexes.
	if err := os.WriteFile(filepath.Join(dir, "image.bin"), []byte{0x00, 0x01, 0x02, 'g', 'h', 'p', '_'}, 0o644); err != nil {
		t.Fatal(err)
	}
	// Clean text file.
	if err := os.WriteFile(filepath.Join(dir, "ok.txt"), []byte("ordinary code\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	redactor := newSecretRedactor([]string{heldSecret})
	res, err := vetSyncWorktreeWith(dir, redactor, nil)
	if err != nil {
		t.Fatalf("vetSyncWorktreeWith: %v", err)
	}
	if !res.HasRefusals() {
		t.Fatal("expected refusals for secret content")
	}

	withheldByPath := map[string]syncVetWithheld{}
	for _, w := range res.Withheld {
		withheldByPath[w.Path] = w
	}
	for _, secretPath := range []string{"notes.txt", "config.json", "app.txt"} {
		w, ok := withheldByPath[secretPath]
		if !ok {
			t.Fatalf("expected %s to be withheld", secretPath)
		}
		if w.Kind != syncVetSecretContent {
			t.Errorf("%s kind = %q, want %q", secretPath, w.Kind, syncVetSecretContent)
		}
		if strings.Contains(w.Reason, heldSecret) || strings.Contains(w.Reason, ghToken) {
			t.Errorf("%s reason leaked secret value: %q", secretPath, w.Reason)
		}
	}
	if len(res.VettedPaths) != 2 {
		t.Fatalf("VettedPaths = %v, want [image.bin ok.txt]", res.VettedPaths)
	}
}

func TestSyncVetFlagsOversizedFiles(t *testing.T) {
	dir := initSyncVetTestRepo(t)

	// Untracked >50 MiB file (sparse file).
	tooBigUntracked := filepath.Join(dir, "dump.bin")
	f, err := os.Create(tooBigUntracked)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(syncVetMaxFileBytes + 1); err != nil {
		f.Close()
		t.Fatal(err)
	}
	f.Close()

	// Untracked exactly 50 MiB file should pass.
	exactUntracked := filepath.Join(dir, "exact.bin")
	f2, err := os.Create(exactUntracked)
	if err != nil {
		t.Fatal(err)
	}
	if err := f2.Truncate(syncVetMaxFileBytes); err != nil {
		f2.Close()
		t.Fatal(err)
	}
	f2.Close()

	// Staged >50 MiB file.
	tooBigStaged := filepath.Join(dir, "staged.bin")
	f3, err := os.Create(tooBigStaged)
	if err != nil {
		t.Fatal(err)
	}
	if err := f3.Truncate(syncVetMaxFileBytes + 1024); err != nil {
		f3.Close()
		t.Fatal(err)
	}
	f3.Close()
	if _, err := git(dir, "add", "staged.bin"); err != nil {
		t.Fatal(err)
	}

	res, err := vetSyncWorktreeWith(dir, nil, nil)
	if err != nil {
		t.Fatalf("vetSyncWorktreeWith: %v", err)
	}
	withheldByPath := map[string]syncVetIssueKind{}
	for _, w := range res.Withheld {
		withheldByPath[w.Path] = w.Kind
	}
	if withheldByPath["dump.bin"] != syncVetTooLarge {
		t.Errorf("dump.bin withheld = %q, want %q", withheldByPath["dump.bin"], syncVetTooLarge)
	}
	if withheldByPath["staged.bin"] != syncVetTooLarge {
		t.Errorf("staged.bin withheld = %q, want %q", withheldByPath["staged.bin"], syncVetTooLarge)
	}
	if len(res.VettedPaths) != 1 || res.VettedPaths[0] != "exact.bin" {
		t.Errorf("VettedPaths = %v, want [exact.bin]", res.VettedPaths)
	}

	// stageVettedPaths should unstage withheld staged files and stage vetted ones.
	if err := stageVettedPaths(dir, res); err != nil {
		t.Fatalf("stageVettedPaths: %v", err)
	}
	staged, err := git(dir, "diff", "--cached", "--name-only")
	if err != nil {
		t.Fatal(err)
	}
	if staged != "exact.bin" {
		t.Fatalf("staged after stageVettedPaths = %q, want %q", staged, "exact.bin")
	}
}

func TestSyncVetSkipsNestedGitRepoWithNote(t *testing.T) {
	dir := initSyncVetTestRepo(t)

	nested := filepath.Join(dir, "vendor", "subrepo")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := git(nested, "init"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(nested, "lib.go"), []byte("package sub\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "keep.txt"), []byte("keep\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	res, err := vetSyncWorktreeWith(dir, nil, nil)
	if err != nil {
		t.Fatalf("vetSyncWorktreeWith: %v", err)
	}
	if res.HasRefusals() {
		t.Fatalf("unexpected refusals: %v", res.Withheld)
	}
	if len(res.SkippedRepos) != 1 || res.SkippedRepos[0] != "vendor/subrepo" {
		t.Fatalf("SkippedRepos = %v, want [vendor/subrepo]", res.SkippedRepos)
	}
	if len(res.Notes) != 1 || !strings.Contains(res.Notes[0], "vendor/subrepo") {
		t.Fatalf("Notes = %v, want warning mentioning vendor/subrepo", res.Notes)
	}
	if len(res.VettedPaths) != 1 || res.VettedPaths[0] != "keep.txt" {
		t.Fatalf("VettedPaths = %v, want [keep.txt]", res.VettedPaths)
	}
}

func TestSyncVetHonorsGitignoreAndStagesModifiedFiles(t *testing.T) {
	dir := initSyncVetTestRepo(t)

	if err := os.WriteFile(filepath.Join(dir, ".gitignore"), []byte(".env\ndist/\n*.log\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Ignored files, including an ignored .env, must never be flagged or staged.
	if err := os.WriteFile(filepath.Join(dir, ".env"), []byte("SECRET=123\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "dist"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "dist", "bundle.js"), []byte("console.log(1)\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "debug.log"), []byte("trace\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Modify tracked file README.md (tests leading-space porcelain entry " M README.md").
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("updated\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	res, err := vetSyncWorktreeWith(dir, nil, nil)
	if err != nil {
		t.Fatalf("vetSyncWorktreeWith: %v", err)
	}
	if res.HasRefusals() {
		t.Fatalf("unexpected refusals: %v", res.Withheld)
	}
	if err := stageVettedPaths(dir, res); err != nil {
		t.Fatalf("stageVettedPaths: %v", err)
	}
	staged, err := git(dir, "diff", "--cached", "--name-only")
	if err != nil {
		t.Fatal(err)
	}
	want := ".gitignore\nREADME.md"
	if staged != want {
		t.Fatalf("staged = %q, want %q", staged, want)
	}
}
