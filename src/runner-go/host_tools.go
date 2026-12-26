package main

import (
	"context"
	"os/exec"
	"strings"
	"sync/atomic"
	"time"
)

// The tools of this machine, for the landing planner (docs/design/agent-first-landing.md §6.4.1): a check without a
// sandbox runs here, and a plan that calls a tool this machine lacks fails the candidate for it.

const (
	hostToolsEvery   = 10 * time.Minute
	hostToolsTimeout = 30 * time.Second
)

// hostToolNames are looked up on the login shell's PATH. Xcode and ANDROID_HOME, which are not programs, come beside them.
var hostToolNames = []string{
	"git", "go", "node", "npm", "python3", "java", "cargo", "gcc", "clang", "make", "swift", "docker", "psql", "postgres", "redis-server",
}

// hostToolsScript prints one marked line per tool found. On a Mac, /usr/bin holds a stub for each developer tool
// whether or not one is installed, so a tool found there counts only once `xcode-select -p` names a developer directory, and java once a JDK is installed.
const hostToolsScript = `mac=; dev=
if [ "$(uname -s)" = Darwin ]; then mac=1; dev=$(xcode-select -p 2>/dev/null); fi
for n in "$@"; do
  p=$(type -P -- "$n") || continue
  if [ -n "$mac" ] && [ -z "$dev" ] && [ "$p" = "/usr/bin/$n" ]; then continue; fi
  if [ -n "$mac" ] && [ "$p" = /usr/bin/java ] && ! /usr/libexec/java_home >/dev/null 2>&1; then continue; fi
  printf 'orbit-host-tool:%s\n' "$n"
done
if [ -n "$mac" ]; then case "$dev" in *.app/*) echo orbit-host-tool:xcode;; *) [ -d /Applications/Xcode.app ] && echo orbit-host-tool:xcode;; esac; fi
a=${ANDROID_HOME:-$ANDROID_SDK_ROOT}; [ -n "$a" ] && [ -d "$a" ] && echo orbit-host-tool:android-home
echo orbit-host-tools-end`

// lookupHostTools answers, for each tool, whether the login shell a landing step runs in has it. Nil when the lookup
// did not run to its end: that says nothing about any of them.
func lookupHostTools(ctx context.Context) map[string]bool {
	cctx, cancel := context.WithTimeout(ctx, hostToolsTimeout)
	defer cancel()
	cmd := exec.CommandContext(cctx, agentBash(), append([]string{"-lc", hostToolsScript, "orbit-host-tools"}, hostToolNames...)...)
	cmd.WaitDelay = 2 * time.Second
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	found := map[string]bool{"xcode": false, "android-home": false}
	for _, n := range hostToolNames {
		found[n] = false
	}
	ended := false
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSpace(line)
		if line == "orbit-host-tools-end" {
			ended = true
		}
		if n, ok := strings.CutPrefix(line, "orbit-host-tool:"); ok {
			if _, asked := found[n]; asked {
				found[n] = true
			}
		}
	}
	if !ended {
		return nil
	}
	return found
}

// hostToolsProbe keeps the last lookup for the heartbeat, which never waits for one.
type hostToolsProbe struct {
	last atomic.Pointer[map[string]bool]
}

func (p *hostToolsProbe) snapshotNow() map[string]bool {
	if m := p.last.Load(); m != nil {
		return *m
	}
	return nil
}

func (p *hostToolsProbe) run(ctx context.Context) {
	for {
		if found := lookupHostTools(ctx); found != nil {
			p.last.Store(&found)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(hostToolsEvery):
		}
	}
}
