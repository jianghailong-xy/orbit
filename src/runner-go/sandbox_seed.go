package main

import (
	"archive/tar"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"orbit/sandboxtar"
)

// The SEEDING step of `sandbox_create {seed: checkout}` (docs/sandbox-design.md §6, §7.1): once the sandbox's supervisor
// takes commands, this runner copies the session's checkout into its /work, over this machine's own connection, and
// tells the server how far it got and how it ended. The server's half is SandboxLifecycle.seedProgress and seedEnded
// (apiserver managed-runners/sandbox-lifecycle.ts): SEEDING fails after 120 s with no byte of the seed, and never
// runs past 3600 s; either way the sandbox goes on RUNNING with `seedFailure` recorded, and the session is told.
//
// What goes in, at most 4 GiB in all:
//   - a git bundle of one commit holding HEAD's tree as this checkout holds it (paths a sparse checkout leaves out
//     are not in it), on HEAD's branch, cloned into /work. Not HEAD's history: a full-history bundle of this
//     repository's HEAD was 2.44 GB on 2026-12-02, over the cap by itself, and the seed moves under 1 MB/s through
//     `pods/exec`. The commit's message names the branch and HEAD's real sha;
//   - then the deletions, and a tar of the tracked files that differ from HEAD and the untracked files git does not
//     ignore, extracted over /work, so `git status` there reads as it does here.
//
// It is built in a bare repository of its own under the runner's scratch directory, borrowing the checkout's objects
// (objects/info/alternates), so the session's repository is never written to.

const (
	// sandboxSeedStaging is where the bundle and the list of deletions land in the sandbox before the clone.
	sandboxSeedStaging = "/var/tmp/orbit-seed"
	// sandboxSeedWatchLimit is how long it reads: past every deadline a state before SEEDING has (§6).
	sandboxSeedWatchLimit = 2 * time.Hour
	// sandboxSeedPlace is the script that puts the bundle in /work: the clone of the bundle's branch, the deletions,
	// and the staging directory removed. A non-empty /work is not overwritten.
	sandboxSeedPlace = `set -e
s=` + sandboxSeedStaging + `
command -v git >/dev/null 2>&1 || { echo "this image has no git" >&2; exit 3; }
if [ -d /work ] && [ -n "$(ls -A /work 2>/dev/null)" ]; then echo "/work is not empty" >&2; exit 4; fi
git -c advice.detachedHead=false clone -q "$s/seed.bundle" /work
cd /work
git remote remove origin
if [ -s "$s/deleted" ]; then xargs -0 rm -f -- < "$s/deleted"; fi
rm -rf "$s"`
)

// sandboxSeedPollEvery is how often the runner reads a sandbox it is to seed until its supervisor takes commands. A
// variable for the tests.
var sandboxSeedPollEvery = 5 * time.Second

// sandboxSeedCopyAttempts is how many times one of the seed's copies runs when its connection drops mid-stream: a
// deploy's apiserver handover cuts it once (close 1012), and the copy starts again whole.
const sandboxSeedCopyAttempts = 3

// sandboxSeedRetryWait is the backoff before copy attempt n+1. A variable for the tests.
var sandboxSeedRetryWait = sandboxBackoff

// sandboxSeedProgressEvery is how often a seed that is moving bytes, or cloning them into /work, says so: well inside
// SEEDING's 120 s stall allowance. A variable for the tests.
var sandboxSeedProgressEvery = 10 * time.Second

// sandboxSeedPreRunning are the states a sandbox passes before SEEDING: the watch waits through them, and so does a
// create-time mount. QUEUED is one: a create waiting for capacity goes back to the state it left once room frees.
var sandboxSeedPreRunning = map[string]bool{"RESOLVING": true, "PROVISIONING": true, "UNPACKING": true, "STARTING": true, "QUEUED": true}

// sandboxSeedOp is the job socket's request to seed a sandbox this session created with seed checkout.
const sandboxSeedOp = "sandbox_seed"

// sandboxSeeds is the sandboxes this process is seeding or waiting to seed, so a repeated request starts no second.
var sandboxSeeds sync.Map

// startSandboxSeed answers sandboxSeedOp: the watch starts at once and the call returns. It lives as long as the
// session's job service.
func (s *bgJobService) startSandboxSeed(args map[string]interface{}) bgSocketResponse {
	id := strings.TrimSpace(getString(args, "sandbox"))
	if !sandboxIDPattern.MatchString(id) {
		return bgSocketResponse{Error: fmt.Sprintf("sandbox %q is not a sandbox id", id)}
	}
	if s.t == nil {
		return bgSocketResponse{Error: "this runner has no control plane to seed a sandbox through"}
	}
	if _, busy := sandboxSeeds.LoadOrStore(id, true); busy {
		return bgSocketResponse{OK: true, Result: map[string]string{"seed": "already under way"}}
	}
	ctx := s.leaseCtx
	if ctx == nil {
		ctx = context.Background()
	}
	seeder := &sandboxSeeder{
		caller:   sandboxCaller{t: s.t, session: publicID(s.sessionID)},
		id:       id,
		checkout: s.execDir,
		scratch:  s.scratchDir,
	}
	// The queue can outlast a cold supervisor. Keep its context and checkout alive until the seed
	// ends, without occupying a turn slot while waiting for capacity.
	watch := "sandbox_seed:" + id
	if s.pool != nil {
		s.pool.holdWorktreeForRunnerWatch(s.sessionID, watch, "sandbox seed "+id)
	}
	go func() {
		defer sandboxSeeds.Delete(id)
		if s.pool != nil {
			defer s.pool.releaseWorktreeBackgroundJob(s.sessionID, watch)
		}
		seeder.run(ctx)
	}()
	return bgSocketResponse{OK: true, Result: map[string]string{"seed": "starts when the sandbox takes commands"}}
}

// sandboxSeedFallback is what a failed seed tells the session to do instead. A Linux sandbox can mount the worktree,
// which fetches only what is read, rather than copy the whole checkout over the link the seed used; Windows has no mount.
func sandboxSeedFallback(kind string) string {
	if kind == sandboxKindWindows || kind == sandboxKindMacos {
		return "copy what you need in with orbit sandbox cp"
	}
	return "mount this session's worktree with sandbox_mount, which reads files as they are needed (not from a Mac), or copy what you need in with orbit sandbox cp"
}

// requestSandboxSeed is the tool's and the in-session CLI's side: after sandbox_create {seed: checkout}, it asks this
// session's runner to seed the sandbox. The result says what came of the request.
func requestSandboxSeed(id, kind string) string {
	_, err := bgSocketCall(os.Getenv(envBgSocket), os.Getenv(envBgToken), sandboxSeedOp, map[string]interface{}{"sandbox": id})
	if err != nil {
		return "not started: " + err.Error() + ". The seed fails after 120 s and the sandbox runs on; " + sandboxSeedFallback(kind) + "."
	}
	dir := sandboxJobDir
	if kind == sandboxKindWindows {
		dir = `C:\work`
	}
	if kind == sandboxKindMacos {
		dir = macosWorkDir
	}
	return "the runner copies this session's checkout into " + dir + " once the sandbox takes commands"
}

// sandboxSeeder seeds one sandbox from one checkout.
type sandboxSeeder struct {
	caller   sandboxCaller
	id       string
	checkout string
	scratch  string
	// state reads the sandbox's state; nil reads it from sandbox_list.
	state func(ctx context.Context) (string, error)
	// kind is the sandbox's kind, read with its state from the same row (LINUX when the row names none): a Windows
	// checkout goes to C:\work, placed by PowerShell (docs/windows-sandbox-design.md §8).
	kind string
	// lastProgress is when the server was last told of a byte.
	lastProgress time.Time
}

// run waits for SEEDING, seeds, and reports the end. Anything else the sandbox goes to ends the watch: a sandbox that
// failed or was stopped first has nothing to seed, and one RUNNING was not asked to be seeded.
func (sd *sandboxSeeder) run(ctx context.Context) {
	deadline := time.Now().Add(sandboxSeedWatchLimit)
	for {
		state, err := sd.readState(ctx)
		switch {
		case err != nil:
			logln(fmt.Sprintf("sandbox %s: reading it for its seed: %v", sd.id, err))
		case state == "SEEDING":
			failure := sd.seed(ctx)
			if failure != "" {
				logln(fmt.Sprintf("sandbox %s: the seed failed: %s", sd.id, failure))
			}
			if err := sd.ended(failure); err != nil {
				logln(fmt.Sprintf("sandbox %s: telling the server the seed ended: %v", sd.id, err))
			}
			return
		case !sandboxSeedPreRunning[state]:
			logln(fmt.Sprintf("sandbox %s is %s, not to be seeded", sd.id, state))
			return
		}
		if time.Now().After(deadline) {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(sandboxSeedPollEvery):
		}
	}
}

func (sd *sandboxSeeder) readState(ctx context.Context) (string, error) {
	if sd.state != nil {
		return sd.state(ctx)
	}
	data, err := runSandboxTool(sd.caller.t, sd.caller.session, "sandbox_list", map[string]interface{}{"query": sd.id, "limit": 1})
	if err != nil {
		return "", err
	}
	list, _ := data.(map[string]interface{})["sandboxes"].([]interface{})
	for _, item := range list {
		row, _ := item.(map[string]interface{})
		if rowID, _ := row["id"].(string); rowID == sd.id {
			state, _ := row["state"].(string)
			if kind, _ := row["kind"].(string); kind != "" {
				sd.kind = kind
			}
			return state, nil
		}
	}
	return "", fmt.Errorf("sandbox %s is not in this account's list", sd.id)
}

// seed copies the checkout in, and returns why it failed ("" when it did not).
func (sd *sandboxSeeder) seed(ctx context.Context) string {
	work, err := os.MkdirTemp(sd.scratch, "sandbox-seed-")
	if err != nil {
		return "the runner could not make a scratch directory: " + err.Error()
	}
	defer os.RemoveAll(work)
	material, err := buildSandboxSeed(ctx, sd.checkout, work)
	if err != nil {
		return err.Error() + "; " + sandboxSeedFallback(sd.kind)
	}
	if material.bytes > sandboxtar.MaxBytes {
		return fmt.Sprintf("the checkout is %s as a seed (its HEAD as one commit, %s, and %d changed or untracked files), over the 4 GiB a seed copies; %s",
			humanBytes(material.bytes), humanBytes(material.bundleBytes), len(material.files), sandboxSeedFallback(sd.kind))
	}
	sd.progress()
	var stderr bytes.Buffer
	c := newSandboxExecClientFor(sd.caller.t, sd.id, sd.caller.session, nil, io.Discard, &stderr)
	staging, work, place := sandboxSeedStaging, sandboxJobDir, []string{"sh", "-c", sandboxSeedPlace}
	if sd.kind == sandboxKindWindows {
		staging, work, place = windowsSeedStaging, windowsWorkDir, append(append([]string{}, windowsPwsh...), windowsSeedPlace)
	}
	if sd.kind == sandboxKindMacos {
		staging, work, place = sandboxSeedStaging, macosWorkDir, []string{"sh", "-c", macosSeedPlace}
	}
	if err := sd.copy(ctx, c, staging, material.writeStaging); err != nil {
		return "copying the checkout's bundle in: " + err.Error()
	}
	code := sd.whileWorking(func() int {
		return runSandboxExec(c, sandboxExecOptions{id: sd.id, argv: place})
	})
	if code != 0 {
		return fmt.Sprintf("cloning the bundle into %s exited %d: %s", work, code, lastLine(stderr.String()))
	}
	sd.progress()
	if len(material.files) > 0 {
		if err := sd.copy(ctx, c, work, material.writeOverlay); err != nil {
			return "copying the uncommitted changes into " + work + ": " + err.Error()
		}
	}
	return ""
}

// copy streams one of the seed's tars in, starting it over when its connection drops mid-stream: a deploy's
// apiserver handover or a gateway reload cuts the socket (close 1012), and a fresh attempt sends the whole tar
// again, which the supervisor extracts over what a cut attempt left — staging's bundle and deletions are
// overwritten by name, the overlay's files are the same ones. A refusal and a non-zero exit in the sandbox end
// the seed at once: neither is a dropped connection.
func (sd *sandboxSeeder) copy(ctx context.Context, c *sandboxExecClient, dir string, write func(io.Writer) error) error {
	for attempt := 1; ; attempt++ {
		err := streamIntoSandbox(ctx, c, dir, sd.counting(write))
		var lost *copyConnectionLost
		if err == nil || !errors.As(err, &lost) || attempt >= sandboxSeedCopyAttempts {
			return err
		}
		wait := sandboxSeedRetryWait(attempt - 1)
		logln(fmt.Sprintf("sandbox %s: the copy into %s lost its connection (%v); copying it again in %s (attempt %d of %d)",
			sd.id, dir, lost, wait, attempt+1, sandboxSeedCopyAttempts))
		select {
		case <-ctx.Done():
			return err
		case <-time.After(wait):
		}
	}
}

// counting wraps a tar writer so the bytes it moves tell the server the seed is alive.
func (sd *sandboxSeeder) counting(write func(io.Writer) error) func(io.Writer) error {
	return func(w io.Writer) error {
		return write(writerFunc(func(p []byte) (int, error) {
			if time.Since(sd.lastProgress) >= sandboxSeedProgressEvery {
				sd.progress()
			}
			return w.Write(p)
		}))
	}
}

// whileWorking runs a step of the seed that moves no byte over this connection, the clone of the bundle into /work,
// and tells the server every sandboxSeedProgressEvery that the seed is still at work. A large checkout's clone takes
// minutes under gVisor (2.5 GB took 124 s on .3, T18), which SEEDING's 120 s stall allowance would otherwise end as a
// stalled seed; a clone that never ends is still bounded by SEEDING's 3600 s cap.
func (sd *sandboxSeeder) whileWorking(step func() int) int {
	done := make(chan struct{})
	var ticking sync.WaitGroup
	ticking.Add(1)
	go func() {
		defer ticking.Done()
		ticks := time.NewTicker(sandboxSeedProgressEvery)
		defer ticks.Stop()
		for {
			select {
			case <-done:
				return
			case <-ticks.C:
				sd.progress()
			}
		}
	}()
	code := step()
	close(done)
	ticking.Wait()
	return code
}

// progress tells the server a byte of the seed moved, which starts SEEDING's stall allowance again.
func (sd *sandboxSeeder) progress() {
	sd.lastProgress = time.Now()
	path := "/runner/sandboxes/" + url.PathEscape(sd.id) + "/seed/progress"
	if err := sd.caller.t.doHeaders(nil, "POST", path, map[string]interface{}{}, nil, taskOpTimeout, sessionHeader(sd.caller.session)); err != nil {
		logln(fmt.Sprintf("sandbox %s: telling the server the seed moved: %v", sd.id, err))
	}
}

// ended tells the server the seed is in, or why it is not: the sandbox goes on RUNNING either way.
func (sd *sandboxSeeder) ended(failure string) error {
	var body map[string]interface{}
	if failure == "" {
		body = map[string]interface{}{"failure": nil}
	} else {
		body = map[string]interface{}{"failure": failure}
	}
	path := "/runner/sandboxes/" + url.PathEscape(sd.id) + "/seed/end"
	return sd.caller.t.doHeaders(nil, "POST", path, body, nil, taskOpTimeout, sessionHeader(sd.caller.session))
}

type writerFunc func([]byte) (int, error)

func (f writerFunc) Write(p []byte) (int, error) { return f(p) }

// sandboxSeedMaterial is what a seed sends: the bundle, the deletions, and the files over HEAD.
type sandboxSeedMaterial struct {
	checkout    string
	bundle      string
	bundleBytes int64
	// files are the checkout's paths (slash-separated, from its top) that differ from HEAD or are untracked and not
	// ignored, and are a regular file or a symlink; deleted are HEAD's paths the checkout no longer has.
	files   []string
	deleted []string
	bytes   int64
}

// buildSandboxSeed reads the checkout and writes the bundle into work.
func buildSandboxSeed(ctx context.Context, checkout, work string) (*sandboxSeedMaterial, error) {
	top, err := seedGit(ctx, checkout, nil, "rev-parse", "--show-toplevel")
	if err != nil {
		return nil, errors.New("the session's checkout is not a git repository, so there is no checkout to seed")
	}
	top = strings.TrimSpace(top)
	head, err := seedGit(ctx, top, nil, "rev-parse", "--verify", "-q", "HEAD^{commit}")
	if err != nil {
		return nil, errors.New("the session's checkout has no commit yet")
	}
	head = strings.TrimSpace(head)
	branch, _ := seedGit(ctx, top, nil, "symbolic-ref", "-q", "--short", "HEAD")
	branch = strings.TrimSpace(branch)
	if branch == "" {
		branch = "orbit-seed"
	}
	objects, err := seedGit(ctx, top, nil, "rev-parse", "--path-format=absolute", "--git-path", "objects")
	if err != nil {
		return nil, fmt.Errorf("finding the checkout's objects: %w", err)
	}
	m := &sandboxSeedMaterial{checkout: top, bundle: filepath.Join(work, "seed.bundle")}
	if err := m.writeBundle(ctx, work, strings.TrimSpace(objects), head, branch); err != nil {
		return nil, err
	}
	if err := m.readChanges(ctx); err != nil {
		return nil, err
	}
	return m, nil
}

// writeBundle makes the one commit and bundles it, in a bare repository of its own that borrows the checkout's objects.
func (m *sandboxSeedMaterial) writeBundle(ctx context.Context, work, objects, head, branch string) error {
	repo, index, empty := filepath.Join(work, "repo"), filepath.Join(work, "index"), filepath.Join(work, "empty")
	if err := os.MkdirAll(empty, 0o700); err != nil {
		return err
	}
	if _, err := seedGit(ctx, work, nil, "init", "-q", "--bare", repo); err != nil {
		return fmt.Errorf("making the seed's repository: %w", err)
	}
	if err := os.WriteFile(filepath.Join(repo, "objects", "info", "alternates"), []byte(objects+"\n"), 0o600); err != nil {
		return err
	}
	in := func(env []string, args ...string) (string, error) {
		return seedGit(ctx, work, append([]string{"GIT_INDEX_FILE=" + index}, env...), append([]string{"--git-dir=" + repo, "--work-tree=" + empty}, args...)...)
	}
	if _, err := in(nil, "read-tree", head); err != nil {
		return fmt.Errorf("reading HEAD's tree: %w", err)
	}
	// What a sparse checkout leaves out stays out: the seed is what this checkout holds.
	tagged, err := seedGit(ctx, m.checkout, nil, "ls-files", "-t", "-z")
	if err != nil {
		return fmt.Errorf("reading the checkout's index: %w", err)
	}
	var skipped bytes.Buffer
	for _, entry := range strings.Split(tagged, "\x00") {
		if strings.HasPrefix(entry, "S ") {
			skipped.WriteString(entry[2:] + "\x00")
		}
	}
	if skipped.Len() > 0 {
		cmd := seedGitCmd(ctx, work, []string{"GIT_INDEX_FILE=" + index}, "--git-dir="+repo, "--work-tree="+empty, "update-index", "--force-remove", "-z", "--stdin")
		cmd.Stdin = &skipped
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("leaving out what the sparse checkout leaves out: %v: %s", err, lastLine(string(out)))
		}
	}
	tree, err := in(nil, "write-tree")
	if err != nil {
		return fmt.Errorf("writing the seed's tree: %w", err)
	}
	message := fmt.Sprintf("Orbit seed of %s at %s\n\nThe session's checkout at %s as one commit: its history is not copied. "+
		"Its uncommitted changes are in the working tree, uncommitted.\n", branch, head, head)
	identity := []string{"GIT_AUTHOR_NAME=Orbit", "GIT_AUTHOR_EMAIL=orbit@localhost", "GIT_COMMITTER_NAME=Orbit", "GIT_COMMITTER_EMAIL=orbit@localhost"}
	commit, err := in(identity, "commit-tree", strings.TrimSpace(tree), "-m", message)
	if err != nil {
		return fmt.Errorf("making the seed's commit: %w", err)
	}
	ref := "refs/heads/" + branch
	if _, err := in(nil, "update-ref", ref, strings.TrimSpace(commit)); err != nil {
		return fmt.Errorf("naming the seed's branch %s: %w", branch, err)
	}
	if _, err := in(nil, "symbolic-ref", "HEAD", ref); err != nil {
		return err
	}
	if _, err := in(nil, "bundle", "create", "-q", m.bundle, "HEAD", ref); err != nil {
		return fmt.Errorf("bundling the checkout: %w", err)
	}
	info, err := os.Stat(m.bundle)
	if err != nil {
		return err
	}
	m.bundleBytes = info.Size()
	m.bytes = m.bundleBytes
	return nil
}

// readChanges lists the files over HEAD and the deletions.
func (m *sandboxSeedMaterial) readChanges(ctx context.Context) error {
	changed, err := seedGit(ctx, m.checkout, nil, "diff", "--name-only", "-z", "--no-renames", "HEAD")
	if err != nil {
		return fmt.Errorf("reading the checkout's changes: %w", err)
	}
	untracked, err := seedGit(ctx, m.checkout, nil, "ls-files", "-z", "--others", "--exclude-standard")
	if err != nil {
		return fmt.Errorf("reading the checkout's untracked files: %w", err)
	}
	seen := map[string]bool{}
	for _, name := range append(strings.Split(changed, "\x00"), strings.Split(untracked, "\x00")...) {
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		info, err := os.Lstat(filepath.Join(m.checkout, filepath.FromSlash(name)))
		switch {
		case errors.Is(err, os.ErrNotExist):
			m.deleted = append(m.deleted, name)
		case err != nil:
			return err
		case info.Mode().IsRegular():
			m.files = append(m.files, name)
			m.bytes += info.Size()
		case info.Mode()&os.ModeSymlink != 0:
			m.files = append(m.files, name)
		}
		// A directory here is a submodule or a nested repository: not seeded.
	}
	return nil
}

// writeStaging is the first tar: the bundle and the NUL-separated deletions.
func (m *sandboxSeedMaterial) writeStaging(w io.Writer) error {
	tw := tar.NewWriter(w)
	f, err := os.Open(m.bundle)
	if err != nil {
		return err
	}
	defer f.Close()
	if err := tw.WriteHeader(&tar.Header{Name: "seed.bundle", Mode: 0o600, Size: m.bundleBytes, Typeflag: tar.TypeReg, ModTime: time.Now()}); err != nil {
		return err
	}
	if _, err := io.Copy(tw, f); err != nil {
		return err
	}
	var deleted bytes.Buffer
	for _, name := range m.deleted {
		deleted.WriteString(name + "\x00")
	}
	if err := tw.WriteHeader(&tar.Header{Name: "deleted", Mode: 0o600, Size: int64(deleted.Len()), Typeflag: tar.TypeReg, ModTime: time.Now()}); err != nil {
		return err
	}
	if _, err := tw.Write(deleted.Bytes()); err != nil {
		return err
	}
	return tw.Close()
}

// writeOverlay is the second tar: the changed and untracked files, extracted over /work.
func (m *sandboxSeedMaterial) writeOverlay(w io.Writer) error {
	tw := tar.NewWriter(w)
	for _, name := range m.files {
		local := filepath.Join(m.checkout, filepath.FromSlash(name))
		info, err := os.Lstat(local)
		if err != nil {
			return err
		}
		link := ""
		if info.Mode()&os.ModeSymlink != 0 {
			if link, err = os.Readlink(local); err != nil {
				return err
			}
		}
		hdr, err := tar.FileInfoHeader(info, filepath.ToSlash(link))
		if err != nil {
			return err
		}
		hdr.Name = path.Clean(name)
		hdr.Uid, hdr.Gid, hdr.Uname, hdr.Gname = 0, 0, "", ""
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		if info.Mode().IsRegular() {
			f, err := os.Open(local)
			if err != nil {
				return err
			}
			_, err = io.CopyN(tw, f, info.Size())
			f.Close()
			if err != nil {
				return fmt.Errorf("%s changed while it was copied: %w", name, err)
			}
		}
	}
	return tw.Close()
}

func seedGitCmd(ctx context.Context, dir string, env []string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = dir
	cmd.Env = append(append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_OPTIONAL_LOCKS=0"), env...)
	return cmd
}

func seedGit(ctx context.Context, dir string, env []string, args ...string) (string, error) {
	var stdout, stderr bytes.Buffer
	cmd := seedGitCmd(ctx, dir, env, args...)
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		return "", fmt.Errorf("git %s: %v: %s", args[0], err, lastLine(stderr.String()))
	}
	return stdout.String(), nil
}
