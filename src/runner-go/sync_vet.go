package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// syncVetMaxFileBytes is the per-file size limit for cross-machine sync (50 MiB,
// safely below GitHub's 100 MiB push limit; docs/workspace-machines-design.md §7.2).
const syncVetMaxFileBytes int64 = 50 << 20

const (
	syncVetScanReadBytes    = 256 * 1024
	syncVetScanOverlapBytes = 64 * 1024
	syncVetBinaryProbeBytes = 8000
)

// syncVetIssueKind classifies why a file was withheld by the sync staging vetter.
type syncVetIssueKind string

const (
	syncVetSecretPath    syncVetIssueKind = "secret_path"
	syncVetSecretContent syncVetIssueKind = "secret_content"
	syncVetTooLarge      syncVetIssueKind = "too_large"
)

// syncVetWithheld describes one file rejected by secret-scan or size vetting.
type syncVetWithheld struct {
	Path   string
	Kind   syncVetIssueKind
	Reason string
}

// syncVetResult is the outcome of vetting a worktree before auto-commit and sync.
type syncVetResult struct {
	// VettedPaths are all repo-relative paths safe to stage and commit.
	VettedPaths []string
	// StagedPaths are paths already in the index that passed vetting.
	StagedPaths []string
	// TrackedPaths are unstaged tracked modifications/deletions that passed vetting.
	TrackedPaths []string
	// UntrackedPaths are non-ignored untracked files that passed vetting.
	UntrackedPaths []string
	// Withheld lists files that tripped secret path/content rules or the 50 MiB cap.
	Withheld []syncVetWithheld
	// SkippedRepos lists nested git repository directories skipped during vetting.
	SkippedRepos []string
	// Notes holds non-fatal warning notes (such as skipped nested git repositories).
	Notes []string
}

// HasRefusals reports whether any file was withheld for secrets or size.
func (r *syncVetResult) HasRefusals() bool {
	return len(r.Withheld) > 0
}

// RefusalError formats a human-readable error naming every withheld path and reason
// without ever echoing secret values.
func (r *syncVetResult) RefusalError() error {
	if !r.HasRefusals() {
		return nil
	}
	parts := make([]string, 0, len(r.Withheld))
	for _, w := range r.Withheld {
		parts = append(parts, fmt.Sprintf("%s (%s)", w.Path, w.Reason))
	}
	return fmt.Errorf("sync refused: %s", strings.Join(parts, "; "))
}

// WithheldPaths returns the repo-relative paths of all withheld files.
func (r *syncVetResult) WithheldPaths() []string {
	if len(r.Withheld) == 0 {
		return nil
	}
	paths := make([]string, 0, len(r.Withheld))
	for _, w := range r.Withheld {
		paths = append(paths, w.Path)
	}
	return paths
}

// issuedCredentialRule mirrors src/apiserver/src/common/secret-redaction.ts (ISSUED_CREDENTIALS)
// so the runner's pre-commit vetter catches the same credentials as Orbit's upload door.
type issuedCredentialRule struct {
	kind  string
	shape *regexp.Regexp
}

var syncIssuedCredentials = []issuedCredentialRule{
	{
		kind:  "a private key",
		shape: regexp.MustCompile(`-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----(?:\\+[nr]|\s)+(?:[A-Za-z0-9+/=]{40}|(?:Proc-Type|Version|Comment): )`),
	},
	{
		kind:  "a JSON web token",
		shape: regexp.MustCompile(`(?:^|[^\w-])eyJ[\w-]+\.[\w-]+\.[\w-]*`),
	},
	{
		kind:  "an API key",
		shape: regexp.MustCompile(`\bsk-(?:(?:ant|proj|svcacct|admin)-[\w-]{32,}|[0-9A-Za-z]{32,})`),
	},
	{
		kind:  "a Stripe live key",
		shape: regexp.MustCompile(`\b[sr]k_live_[0-9A-Za-z]{24,}`),
	},
	{
		kind:  "a GitHub token",
		shape: regexp.MustCompile(`\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,})`),
	},
	{
		kind:  "an AWS access key id",
		shape: regexp.MustCompile(`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`),
	},
	{
		kind:  "a Slack token",
		shape: regexp.MustCompile(`\bxox[abprs]-[0-9A-Za-z-]{10,}`),
	},
	{
		kind:  "a Google API key",
		shape: regexp.MustCompile(`\bAIza[\w-]{30,}`),
	},
	{
		kind:  "a GitLab token",
		shape: regexp.MustCompile(`\bglpat-[\w.-]{20,}`),
	},
	{
		kind:  "an npm token",
		shape: regexp.MustCompile(`\bnpm_[A-Za-z0-9]{30,}`),
	},
}

// vetSyncWorktree inspects git status in dir, honors .gitignore, skips nested .git
// repositories with a warning note, checks non-ignored untracked files against secret
// path/content rules, and checks staged/modified/untracked files against the 50 MiB cap.
func vetSyncWorktree(dir string) (*syncVetResult, error) {
	return vetSyncWorktreeWith(dir, runnerSecrets().scrubber(), taintObjectIDs(dir))
}

func vetSyncWorktreeWith(dir string, redactor *integrationOutputRedactor, recordedTaint map[string]string) (*syncVetResult, error) {
	cmd := exec.Command("git", "-C", dir, "status", "--porcelain=v1", "-z", "-uall")
	cmd.Env = append(os.Environ(), "GIT_OPTIONAL_LOCKS=0")
	rawOut, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("git status: %w", gitFailure(err))
	}
	res := &syncVetResult{}
	if len(rawOut) == 0 {
		return res, nil
	}

	entries := parseGitStatusPorcelainZ(string(rawOut))
	skippedRepoSet := map[string]bool{}
	vettedSet := map[string]bool{}
	addVetted := func(p string) {
		if !vettedSet[p] {
			vettedSet[p] = true
			res.VettedPaths = append(res.VettedPaths, p)
		}
	}
	skipRepo := func(repoRel string) {
		repoRel = strings.TrimSuffix(filepath.ToSlash(repoRel), "/")
		if repoRel == "" || skippedRepoSet[repoRel] {
			return
		}
		skippedRepoSet[repoRel] = true
		res.SkippedRepos = append(res.SkippedRepos, repoRel)
		res.Notes = append(res.Notes, fmt.Sprintf("skipped nested git repository %s", repoRel))
	}

	for _, entry := range entries {
		x, y := entry.x, entry.y
		rel := entry.path

		// Untracked entries: git status --porcelain=v1 -z -uall reports individual
		// non-ignored untracked files, and reports untracked directories containing
		// .git as "?? <dir>/".
		if x == '?' && y == '?' {
			if strings.HasSuffix(rel, "/") {
				if isNestedGitDir(filepath.Join(dir, filepath.FromSlash(rel))) {
					skipRepo(rel)
					continue
				}
				// Defensive: an empty or non-.git directory entry shouldn't be staged directly.
				continue
			}
			if nested := findNestedGitAncestor(dir, rel); nested != "" {
				skipRepo(nested)
				continue
			}
			if reason, ok := isSyncSecretPath(rel); ok {
				res.Withheld = append(res.Withheld, syncVetWithheld{
					Path:   rel,
					Kind:   syncVetSecretPath,
					Reason: reason,
				})
				continue
			}
			absPath := filepath.Join(dir, filepath.FromSlash(rel))
			if size, tooBig, err := syncFileExceedsCap(absPath); err != nil {
				return nil, fmt.Errorf("stat %s: %w", rel, err)
			} else if tooBig {
				res.Withheld = append(res.Withheld, syncVetWithheld{
					Path:   rel,
					Kind:   syncVetTooLarge,
					Reason: fmt.Sprintf("size %s exceeds 50 MiB sync cap", formatMiB(size)),
				})
				continue
			}
			if reason, ok, err := scanSyncSecretContent(absPath, redactor, recordedTaint); err != nil {
				return nil, fmt.Errorf("scan %s: %w", rel, err)
			} else if ok {
				res.Withheld = append(res.Withheld, syncVetWithheld{
					Path:   rel,
					Kind:   syncVetSecretContent,
					Reason: reason,
				})
				continue
			}
			res.UntrackedPaths = append(res.UntrackedPaths, rel)
			addVetted(rel)
			continue
		}

		// Tracked / staged entries.
		hasStaged := x != ' ' && x != '?'
		hasUnstaged := y != ' ' && y != '?'

		// Check size cap on any non-deleted staged or modified tracked file.
		tooBig := false
		var tooBigSize int64
		if hasUnstaged && y != 'D' {
			absPath := filepath.Join(dir, filepath.FromSlash(rel))
			if size, over, err := syncFileExceedsCap(absPath); err == nil && over {
				tooBig = true
				tooBigSize = size
			}
		}
		if !tooBig && hasStaged && x != 'D' {
			if size, over := stagedBlobExceedsCap(dir, rel); over {
				tooBig = true
				tooBigSize = size
			}
		}
		if tooBig {
			res.Withheld = append(res.Withheld, syncVetWithheld{
				Path:   rel,
				Kind:   syncVetTooLarge,
				Reason: fmt.Sprintf("size %s exceeds 50 MiB sync cap", formatMiB(tooBigSize)),
			})
			continue
		}

		if hasStaged {
			res.StagedPaths = append(res.StagedPaths, rel)
		}
		if hasUnstaged {
			res.TrackedPaths = append(res.TrackedPaths, rel)
		}
		addVetted(rel)
	}

	return res, nil
}

// stageVettedPaths stages only the vetted tracked and untracked paths (never blind
// `git add -A`), and unstages any staged paths that were withheld.
func stageVettedPaths(dir string, res *syncVetResult) error {
	if res == nil {
		return nil
	}
	// Unstage any staged paths that were withheld (e.g. >50 MiB staged file on target write-back).
	if len(res.Withheld) > 0 {
		withheld := res.WithheldPaths()
		var err error
		if _, headErr := git(dir, "rev-parse", "--verify", "--quiet", "HEAD"); headErr == nil {
			_, err = git(dir, append([]string{"--literal-pathspecs", "reset", "--quiet", "--"}, withheld...)...)
		} else {
			_, err = git(dir, append([]string{"--literal-pathspecs", "rm", "--cached", "--quiet", "--ignore-unmatch", "--"}, withheld...)...)
		}
		if err != nil {
			return fmt.Errorf("unstage withheld paths: %w", err)
		}
	}

	toStage := make([]string, 0, len(res.TrackedPaths)+len(res.UntrackedPaths))
	toStage = append(toStage, res.TrackedPaths...)
	toStage = append(toStage, res.UntrackedPaths...)
	if len(toStage) == 0 {
		return nil
	}

	const chunkSize = 200
	for i := 0; i < len(toStage); i += chunkSize {
		end := i + chunkSize
		if end > len(toStage) {
			end = len(toStage)
		}
		args := append([]string{"--literal-pathspecs", "add", "--"}, toStage[i:end]...)
		if _, err := git(dir, args...); err != nil {
			return fmt.Errorf("git add: %w", err)
		}
	}
	return nil
}

type gitStatusEntry struct {
	x    byte
	y    byte
	path string
}

// parseGitStatusPorcelainZ parses `git status --porcelain=v1 -z` output.
func parseGitStatusPorcelainZ(out string) []gitStatusEntry {
	tokens := strings.Split(out, "\x00")
	var entries []gitStatusEntry
	for i := 0; i < len(tokens); i++ {
		tok := tokens[i]
		if len(tok) < 4 || tok[2] != ' ' {
			continue
		}
		x, y := tok[0], tok[1]
		p := tok[3:]
		entries = append(entries, gitStatusEntry{x: x, y: y, path: p})
		// Renames and copies emit a second NUL-terminated token for the original path.
		if x == 'R' || x == 'C' || y == 'R' || y == 'C' {
			i++
		}
	}
	return entries
}

func isNestedGitDir(absDir string) bool {
	_, err := os.Lstat(filepath.Join(absDir, ".git"))
	return err == nil
}

func findNestedGitAncestor(rootDir, relPath string) string {
	slashed := filepath.ToSlash(relPath)
	parts := strings.Split(slashed, "/")
	for i := 1; i < len(parts); i++ {
		sub := path.Join(parts[:i]...)
		if isNestedGitDir(filepath.Join(rootDir, filepath.FromSlash(sub))) {
			return sub
		}
	}
	return ""
}

// isSyncSecretPath checks untracked file paths/names against Orbit's secret path rules.
func isSyncSecretPath(relPath string) (string, bool) {
	slashed := filepath.ToSlash(relPath)
	parts := strings.Split(slashed, "/")
	for _, seg := range parts[:len(parts)-1] {
		switch strings.ToLower(seg) {
		case ".ssh", ".aws", ".gnupg":
			return fmt.Sprintf("secret directory %s", seg), true
		}
	}

	base := strings.ToLower(parts[len(parts)-1])
	if base == ".env" || strings.HasPrefix(base, ".env.") {
		return "secret environment file", true
	}
	switch base {
	case ".npmrc", ".netrc", ".pypirc", ".dockercfg", ".htpasswd":
		return "credential file", true
	}
	if !strings.HasSuffix(base, ".pub") {
		for _, prefix := range []string{"id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"} {
			if base == prefix || strings.HasPrefix(base, prefix+".") || strings.HasPrefix(base, prefix+"_") || strings.HasPrefix(base, prefix+"-") {
				return "private SSH key file", true
			}
		}
	}
	switch strings.ToLower(path.Ext(base)) {
	case ".pem", ".key", ".p12", ".pfx", ".jks", ".kdbx":
		return "key or certificate file", true
	}
	return "", false
}

func syncFileExceedsCap(absPath string) (int64, bool, error) {
	info, err := os.Lstat(absPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return 0, false, nil
		}
		return 0, false, err
	}
	if !info.Mode().IsRegular() {
		return info.Size(), false, nil
	}
	return info.Size(), info.Size() > syncVetMaxFileBytes, nil
}

func stagedBlobExceedsCap(dir, relPath string) (int64, bool) {
	out, err := gitEnv(dir, append(os.Environ(), "GIT_OPTIONAL_LOCKS=0"), "cat-file", "-s", ":"+relPath)
	if err != nil {
		return 0, false
	}
	size, err := strconv.ParseInt(strings.TrimSpace(out), 10, 64)
	if err != nil {
		return 0, false
	}
	return size, size > syncVetMaxFileBytes
}

func formatMiB(size int64) string {
	return fmt.Sprintf("%.1f MiB", float64(size)/float64(1<<20))
}

// scanSyncSecretContent scans an untracked regular file for Orbit taint objects,
// runner-held owner-request secrets, and issued credentials (matching file-secret-scan.ts).
func scanSyncSecretContent(absPath string, redactor *integrationOutputRedactor, recordedTaint map[string]string) (string, bool, error) {
	info, err := os.Lstat(absPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", false, nil
		}
		return "", false, err
	}
	if !info.Mode().IsRegular() {
		return "", false, nil
	}

	if len(recordedTaint) > 0 {
		if rawIDs, err := rawBlobIDs(absPath); err == nil {
			for _, id := range rawIDs {
				if _, tainted := recordedTaint[id]; tainted {
					return secretHoldsValueReason, true, nil
				}
			}
		}
	}

	f, err := os.Open(absPath)
	if err != nil {
		return "", false, err
	}
	defer f.Close()

	window := make([]byte, syncVetScanOverlapBytes+syncVetScanReadBytes)
	held := 0
	isBinary := false
	for first := true; ; first = false {
		n, readErr := io.ReadFull(f, window[held:held+syncVetScanReadBytes])
		if n > 0 {
			held += n
			if first {
				probeLen := held
				if probeLen > syncVetBinaryProbeBytes {
					probeLen = syncVetBinaryProbeBytes
				}
				if bytes.IndexByte(window[:probeLen], 0) >= 0 {
					isBinary = true
				}
			}
			chunk := window[:held]
			if redactor != nil && redactor.holds(chunk) {
				return secretHoldsValueReason, true, nil
			}
			if !isBinary {
				if kind := findSyncIssuedCredential(chunk); kind != "" {
					return "holds what looks like " + kind, true, nil
				}
			}
			dropped := held - syncVetScanOverlapBytes
			if dropped > 0 {
				copy(window, window[dropped:held])
				held -= dropped
			}
		}
		if readErr == io.EOF || readErr == io.ErrUnexpectedEOF {
			break
		}
		if readErr != nil {
			return "", false, readErr
		}
	}
	return "", false, nil
}

func findSyncIssuedCredential(chunk []byte) string {
	for _, rule := range syncIssuedCredentials {
		if rule.shape.Match(chunk) {
			return rule.kind
		}
	}
	return ""
}
