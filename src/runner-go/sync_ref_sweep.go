package main

import (
	"regexp"
	"strings"
	"sync/atomic"
	"time"
)

const syncRefSweepInterval = 24 * time.Hour

var syncRefSweepLine = regexp.MustCompile(`^([0-9a-f]{40})\trefs/orbit/sync/(0|[A-Za-z1-9][A-Za-z0-9]{0,21})/(0|[A-Za-z1-9][A-Za-z0-9]{0,21})$`)

// The heartbeat supplies the attached clones. Keep repository I/O off the
// heartbeat and do not overlap a previous sweep.
type syncRefSweeper struct {
	next time.Time // accessed only on the heartbeat goroutine
	busy atomic.Bool
}

func (s *syncRefSweeper) post(t *Transport, dirs []AgentDirTarget, now time.Time) {
	if len(dirs) == 0 || now.Before(s.next) || !s.busy.CompareAndSwap(false, true) {
		return
	}
	s.next = now.Add(syncRefSweepInterval)
	go func() {
		defer s.busy.Store(false)
		for _, target := range dirs {
			dir := expandTilde(target.WorkDir)
			workspace := publicID(target.AgentID)
			if marker := githubWorkspaceOf(dir); marker == "" || publicID(marker) != workspace {
				continue
			}
			sweepSyncRefs(t, dir, workspace)
		}
	}()
}

func sweepSyncRefs(t *Transport, dir, workspace string) {
	out, err := networkGitReadOnly(dir, networkGitTimeout, "ls-remote", "--refs", "origin", "refs/orbit/sync/*")
	if err != nil {
		return
	}
	for _, line := range strings.Split(out, "\n") {
		m := syncRefSweepLine.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		ref := "refs/orbit/sync/" + m[2] + "/" + m[3]
		path := "/runner/workspaces/" + workspace + "/sync-refs/" + m[2] + "/" + m[3]
		var answer struct {
			Eligible bool `json:"eligible"`
		}
		if err := t.do(nil, "GET", path, nil, &answer, 30*time.Second); err != nil || !answer.Eligible {
			continue
		}
		if err := pushSyncRef(dir, ref, "", m[1]); err != nil {
			logln("orphan sync ref " + ref + " retained: " + err.Error())
		} else {
			logln("orphan sync ref " + ref + " deleted")
		}
	}
}
