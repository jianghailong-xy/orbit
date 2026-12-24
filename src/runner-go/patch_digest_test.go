package main

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

var sha256HexRe = regexp.MustCompile(`^[0-9a-f]{64}$`)

func writeRepoFile(t *testing.T, dir, rel string, content []byte, mode os.FileMode) {
	t.Helper()
	full := filepath.Join(dir, rel)
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, content, mode); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(full, mode); err != nil {
		t.Fatal(err)
	}
}

func commitAll(t *testing.T, dir, msg string) string {
	t.Helper()
	if _, err := git(dir, "add", "-A"); err != nil {
		t.Fatalf("git add: %v", err)
	}
	if _, err := git(dir, "commit", "-q", "--no-verify", "-m", msg); err != nil {
		t.Fatalf("git commit: %v", err)
	}
	sha, err := git(dir, "rev-parse", "HEAD")
	if err != nil {
		t.Fatalf("rev-parse: %v", err)
	}
	return strings.TrimSpace(sha)
}

func initDigestRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if _, err := git(dir, "init", "-q", "-b", "main"); err != nil {
		t.Fatal(err)
	}
	for _, kv := range [][2]string{
		{"user.name", "Test"},
		{"user.email", "test@example.com"},
		{"commit.gpgsign", "false"},
	} {
		if _, err := git(dir, "config", kv[0], kv[1]); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestComputeCandidatePatchDigest(t *testing.T) {
	ctx := context.Background()

	t.Run("stable across unrelated main move and same-file line shift", func(t *testing.T) {
		dir := initDigestRepo(t)
		var lines []string
		lines = append(lines, "func alpha() {")
		lines = append(lines, "  return 1")
		lines = append(lines, "}")
		lines = append(lines, "")
		lines = append(lines, "func target() {")
		lines = append(lines, "  x := 10")
		lines = append(lines, "  return x")
		lines = append(lines, "}")
		writeRepoFile(t, dir, "code.go", []byte(strings.Join(lines, "\n")+"\n"), 0o644)
		writeRepoFile(t, dir, "other.txt", []byte("base\n"), 0o644)
		base := commitAll(t, dir, "base")

		// Candidate edits func target().
		candLines := append([]string{}, lines...)
		candLines[5] = "  x := 42"
		writeRepoFile(t, dir, "code.go", []byte(strings.Join(candLines, "\n")+"\n"), 0o644)
		cand := commitAll(t, dir, "cand")

		d1, err := computeCandidatePatchDigest(ctx, dir, base, cand)
		if err != nil {
			t.Fatal(err)
		}
		if !sha256HexRe.MatchString(d1) {
			t.Fatalf("digest %q is not 64-char lowercase hex", d1)
		}

		// Main adds lines earlier in the same file (shifting line numbers and index blob SHA)
		// and also modifies an unrelated file.
		if _, err := git(dir, "checkout", "-q", "-B", "moved", base); err != nil {
			t.Fatal(err)
		}
		prefix := []string{"// header 1", "// header 2", "// header 3", "func helper() {}"}
		movedLines := append(prefix, lines...)
		writeRepoFile(t, dir, "code.go", []byte(strings.Join(movedLines, "\n")+"\n"), 0o644)
		writeRepoFile(t, dir, "other.txt", []byte("moved\n"), 0o644)
		movedBase := commitAll(t, dir, "moved base")

		movedCandLines := append(prefix, candLines...)
		writeRepoFile(t, dir, "code.go", []byte(strings.Join(movedCandLines, "\n")+"\n"), 0o644)
		movedCand := commitAll(t, dir, "moved cand")

		d2, err := computeCandidatePatchDigest(ctx, dir, movedBase, movedCand)
		if err != nil {
			t.Fatal(err)
		}
		if d1 != d2 {
			t.Fatalf("expected identical patch digest across line shift and unrelated move, got %s vs %s", d1, d2)
		}
	})

	t.Run("detects 1-byte edit, added line, mode change, empty file add/delete, and binary change", func(t *testing.T) {
		dir := initDigestRepo(t)
		writeRepoFile(t, dir, "a.txt", []byte("hello world\n"), 0o644)
		writeRepoFile(t, dir, "bin.dat", []byte{0x00, 0x01, 0x02, 0x03}, 0o644)
		writeRepoFile(t, dir, "empty-old.txt", nil, 0o644)
		base := commitAll(t, dir, "base")

		makeCand := func(name string, fn func()) string {
			if _, err := git(dir, "checkout", "-q", "-B", name, base); err != nil {
				t.Fatal(err)
			}
			fn()
			return commitAll(t, dir, name)
		}

		cBase := makeCand("c1", func() {
			writeRepoFile(t, dir, "a.txt", []byte("hello Orbit\n"), 0o644)
		})
		cByte := makeCand("c2", func() {
			writeRepoFile(t, dir, "a.txt", []byte("hello orbit\n"), 0o644)
		})
		cAddLine := makeCand("c3", func() {
			writeRepoFile(t, dir, "a.txt", []byte("hello Orbit\nextra\n"), 0o644)
		})
		cMode := makeCand("c4", func() {
			writeRepoFile(t, dir, "a.txt", []byte("hello Orbit\n"), 0o755)
			// Stage and flip the index exec bit explicitly: on Windows, core.fileMode is false
			// and os.Chmod cannot record a POSIX 100755 mode in Git.
			if _, err := git(dir, "add", "a.txt"); err != nil {
				t.Fatal(err)
			}
			if _, err := git(dir, "update-index", "--chmod=+x", "a.txt"); err != nil {
				t.Fatal(err)
			}
		})
		cAddEmpty := makeCand("c5", func() {
			writeRepoFile(t, dir, "a.txt", []byte("hello Orbit\n"), 0o644)
			writeRepoFile(t, dir, "empty-new.txt", nil, 0o644)
		})
		cDelEmpty := makeCand("c6", func() {
			writeRepoFile(t, dir, "a.txt", []byte("hello Orbit\n"), 0o644)
			if err := os.Remove(filepath.Join(dir, "empty-old.txt")); err != nil {
				t.Fatal(err)
			}
		})
		cBin := makeCand("c7", func() {
			writeRepoFile(t, dir, "a.txt", []byte("hello Orbit\n"), 0o644)
			writeRepoFile(t, dir, "bin.dat", []byte{0x00, 0x01, 0x02, 0x04}, 0o644)
		})

		seen := map[string]string{}
		for name, sha := range map[string]string{
			"base":      cBase,
			"byte":      cByte,
			"addLine":   cAddLine,
			"mode":      cMode,
			"addEmpty":  cAddEmpty,
			"delEmpty":  cDelEmpty,
			"binary":    cBin,
		} {
			d, err := computeCandidatePatchDigest(ctx, dir, base, sha)
			if err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			if !sha256HexRe.MatchString(d) {
				t.Fatalf("%s: bad digest %q", name, d)
			}
			if prev, dup := seen[d]; dup {
				t.Fatalf("%s collided with %s on digest %s", name, prev, d)
			}
			seen[d] = name
		}
	})

	t.Run("sorts paths lexicographically by UTF-8 byte order", func(t *testing.T) {
		dir := initDigestRepo(t)
		writeRepoFile(t, dir, "a-b/x.txt", []byte("base\n"), 0o644)
		writeRepoFile(t, dir, "a/x.txt", []byte("base\n"), 0o644)
		base := commitAll(t, dir, "base")

		writeRepoFile(t, dir, "a/x.txt", []byte("one\n"), 0o644)
		writeRepoFile(t, dir, "a-b/x.txt", []byte("two\n"), 0o644)
		c1 := commitAll(t, dir, "c1")
		d1, err := computeCandidatePatchDigest(ctx, dir, base, c1)
		if err != nil {
			t.Fatal(err)
		}

		// Commit in reverse order; digest must match identically.
		if _, err := git(dir, "checkout", "-q", "-B", "rev", base); err != nil {
			t.Fatal(err)
		}
		writeRepoFile(t, dir, "a-b/x.txt", []byte("two\n"), 0o644)
		writeRepoFile(t, dir, "a/x.txt", []byte("one\n"), 0o644)
		c2 := commitAll(t, dir, "c2")
		d2, err := computeCandidatePatchDigest(ctx, dir, base, c2)
		if err != nil {
			t.Fatal(err)
		}
		if d1 != d2 {
			t.Fatalf("digest depended on commit order: %s vs %s", d1, d2)
		}
		// Empty diff is stable too.
		empty1, err := computeCandidatePatchDigest(ctx, dir, base, base)
		if err != nil || !sha256HexRe.MatchString(empty1) {
			t.Fatalf("empty digest = %q, err = %v", empty1, err)
		}
	})
}

func TestNormalizeUnifiedPatchStripsDiffAndIndexHeaders(t *testing.T) {
	raw := strings.Join([]string{
		"diff --git a/foo.go b/foo.go",
		"index 1111111..2222222 100644",
		"--- a/foo.go",
		"+++ b/foo.go",
		"@@ -10,1 +10,1 @@ func oldHeader()",
		"-old",
		"+new",
		"",
	}, "\n")
	want := strings.Join([]string{
		"--- a/foo.go",
		"+++ b/foo.go",
		"@@",
		"-old",
		"+new",
		"",
	}, "\n")
	if got := normalizeUnifiedPatch(raw); got != want {
		t.Fatalf("normalizeUnifiedPatch:\ngot:\n%q\nwant:\n%q", got, want)
	}
}
