package main

import (
	"context"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

// Answering "is this agent's working directory actually there, and can it be worktree-isolated?"
// costs a stat plus local git queries per agent. That is cheap but not free, and a hung network
// mount would make it unbounded — so it runs on the same single-flight, latest-wins background
// cache the session telemetry uses, and the heartbeat only ever reads the last completed scan.
const (
	agentDirProbeTimeout = 10 * time.Second
	agentDirProbeMax     = 200
)

type agentDirProbe struct {
	timeout time.Duration
	wake    chan struct{}
	done    chan struct{}

	pendingMu sync.Mutex
	pending   []AgentDirTarget

	stateMu sync.RWMutex
	state   []AgentDirProbe
	// Distinguishes "no scan has completed yet" from "scanned, and found nothing" — the
	// control plane must keep its previous snapshot in the first case rather than being told
	// every directory vanished.
	scanned bool
}

func newAgentDirProbe(timeout time.Duration) *agentDirProbe {
	if timeout <= 0 {
		timeout = agentDirProbeTimeout
	}
	return &agentDirProbe{
		timeout: timeout,
		wake:    make(chan struct{}, 1),
		done:    make(chan struct{}),
	}
}

// trigger replaces any queued work with the newest target set and never waits for the scan.
// Safe to call directly on a heartbeat tick.
func (p *agentDirProbe) trigger(targets []AgentDirTarget) {
	if len(targets) > agentDirProbeMax {
		targets = targets[:agentDirProbeMax]
	}
	p.pendingMu.Lock()
	p.pending = append(p.pending[:0], targets...)
	p.pendingMu.Unlock()
	select {
	case p.wake <- struct{}{}:
	default:
	}
}

// rescan scans the directories last named again, as soon as the scanner is free.
func (p *agentDirProbe) rescan() {
	select {
	case p.wake <- struct{}{}:
	default:
	}
}

func (p *agentDirProbe) takePending() []AgentDirTarget {
	p.pendingMu.Lock()
	defer p.pendingMu.Unlock()
	return append([]AgentDirTarget(nil), p.pending...)
}

func (p *agentDirProbe) run(ctx context.Context) {
	defer close(p.done)
	for {
		select {
		case <-ctx.Done():
			return
		case <-p.wake:
			jobs := p.takePending()
			scanCtx, cancel := context.WithTimeout(ctx, p.timeout)
			state := scanAgentDirs(scanCtx, jobs)
			cancel()
			if ctx.Err() != nil {
				return
			}
			p.stateMu.Lock()
			p.state = append(p.state[:0], state...)
			p.scanned = true
			p.stateMu.Unlock()
		}
	}
}

func (p *agentDirProbe) wait() { <-p.done }

// snapshot returns the last completed scan, or nil before the first one finishes. A finished
// scan that found nothing returns an empty (non-nil) slice: "this runner has no agent
// directories" is an answer, and only the never-scanned case may look like silence.
func (p *agentDirProbe) snapshot() []AgentDirProbe {
	p.stateMu.RLock()
	defer p.stateMu.RUnlock()
	if !p.scanned {
		return nil
	}
	out := make([]AgentDirProbe, len(p.state))
	copy(out, p.state)
	return out
}

// scanAgentDirs reports what is on disk at each target. A path that isn't a directory counts as
// missing: the runner would fail to run there just the same, and saying "exists" of a plain file
// would be a worse answer than saying it isn't there. isGitRepo is the same check setupWorktree
// makes, so the form can't promise isolation the runner would then decline.
func scanAgentDirs(ctx context.Context, targets []AgentDirTarget) []AgentDirProbe {
	out := make([]AgentDirProbe, 0, len(targets))
	for _, t := range targets {
		if ctx.Err() != nil {
			break
		}
		if t.AgentID == "" || t.WorkDir == "" {
			continue
		}
		dir := expandTilde(t.WorkDir)
		// The drive (drive_chat_cwd.go, S7d): no git and no statfs over the mount — its top-level .git is no repository
		// of the workspace's, its quota no free disk, and a hung mount would hold this single-flight scan. Whether it is
		// there is what mountinfo says, which touches nothing under it.
		if onDrive(dir) {
			out = append(out, AgentDirProbe{AgentID: t.AgentID, WorkDir: t.WorkDir, Exists: driveMounted()})
			continue
		}
		look := lookAtDir(ctx, dir)
		if look.info == nil || !look.info.IsDir() {
			out = append(out, AgentDirProbe{AgentID: t.AgentID, WorkDir: t.WorkDir, Exists: false})
			continue
		}
		probe := AgentDirProbe{AgentID: t.AgentID, WorkDir: t.WorkDir, Exists: true, IsGitRepo: look.isGit,
			FreeBytes: look.free, TotalBytes: look.total}
		if probe.IsGitRepo {
			if remotes := readGitRemotes(ctx, dir); remotes != nil {
				probe.GitRemotes = remotes
				if origin, ok := (*remotes)["origin"]; ok && origin != "" {
					probe.RepoURL = origin
				}
			}
		}
		out = append(out, probe)
	}
	return out
}

func readGitRemotes(ctx context.Context, dir string) *map[string]string {
	out, err := gitCtx(ctx, dir, "remote")
	if err != nil {
		return nil
	}
	remotes := make(map[string]string)
	for _, line := range strings.Split(out, "\n") {
		name := strings.TrimSpace(line)
		if name == "" {
			continue
		}
		if urlOut, uErr := gitCtx(ctx, dir, "remote", "get-url", name); uErr == nil {
			remotes[name] = agentDirRepoURL(urlOut)
		} else {
			remotes[name] = ""
		}
	}
	return &remotes
}

// dirLook is what lookAtDir found at one path.
type dirLook struct {
	// info is the path's os.Stat, nil when statErr says why there is none.
	info    os.FileInfo
	statErr error
	// isGit: a directory inside a git work tree.
	isGit bool
	// free and total are the bytes of a directory's filesystem; nil when unknown.
	free, total *uint64
}

// lookAtDir is the one look both directory answers take — an agent's working directory (scanAgentDirs) and a
// path typed while a machine's first workspace is given a folder (probeDir) — so the two never disagree about a
// directory.
func lookAtDir(ctx context.Context, dir string) dirLook {
	var look dirLook
	look.info, look.statErr = os.Stat(dir)
	if look.statErr != nil || !look.info.IsDir() {
		return look
	}
	inside, err := gitCtx(ctx, dir, "rev-parse", "--is-inside-work-tree")
	look.isGit = err == nil && inside == "true"
	// Same stat pass, one extra syscall: the filesystem this directory lives on. Reported
	// per directory rather than as a machine-wide figure because agents on one runner can sit
	// on different mounts, and a run can only be gated on the disk it will write to. A
	// platform or filesystem that won't answer leaves both nil rather than zero — "unknown"
	// and "full" must not look alike to the control plane.
	if free, total, ok := diskUsage(dir); ok {
		look.free, look.total = &free, &total
	}
	return look
}

// Origin URLs can contain local credentials. Report only the clone address; SSH usernames
// identify the remote account, while HTTP userinfo, passwords and query tokens stay local.
func agentDirRepoURL(origin string) string {
	if strings.ContainsAny(origin, "\r\n") {
		return ""
	}
	origin = strings.TrimSpace(origin)
	// Git falls back to the remote name when remote.origin.url is configured as empty.
	if origin == "origin" {
		return ""
	}
	if !strings.Contains(origin, "://") {
		return origin // SCP-style SSH addresses and local paths have no URL userinfo.
	}
	u, err := url.Parse(origin)
	if err != nil {
		return ""
	}
	if u.User != nil {
		if strings.EqualFold(u.Scheme, "ssh") {
			u.User = url.User(u.User.Username())
		} else {
			u.User = nil
		}
	}
	u.RawQuery, u.Fragment, u.RawFragment = "", "", ""
	u.ForceQuery = false
	return u.String()
}
