package main

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

const workspaceMachineSyncCapabilityV1 = "workspace-machine-sync/v1"

// The server reserves the run and ref first. Its heartbeat and claim doors stay
// closed until the parent publishes the base SHA after a successful push.
type parentSync struct {
	ref, base, machine string
	notes              []string
}

func (p *parentSync) checkpoint(dir, description string) error {
	vetted, err := vetSyncWorktree(dir)
	if err != nil {
		return err
	}
	if err := vetted.RefusalError(); err != nil {
		return err
	}
	p.notes = vetted.Notes
	if err := stageVettedPaths(dir, vetted); err != nil {
		return err
	}
	staged, err := git(dir, "diff", "--cached", "--name-only")
	if err != nil {
		return err
	}
	if staged != "" {
		args := []string{"-c", "commit.gpgsign=false"}
		for _, field := range []struct{ key, fallback string }{{"user.name", "Orbit"}, {"user.email", "orbit@local"}} {
			if value, _ := git(dir, "config", "--get", field.key); value == "" {
				args = append(args, "-c", field.key+"="+field.fallback)
			}
		}
		message := fmt.Sprintf("chore(orbit): checkpoint before %s run (%s)", p.machine, description)
		if _, err := git(dir, append(args, "commit", "--no-verify", "-m", message)...); err != nil {
			return err
		}
	}
	p.base, err = git(dir, "rev-parse", "HEAD")
	if err != nil {
		return err
	}
	return pushSyncRef(dir, p.ref, "HEAD", "")
}

func (p *parentSync) finish(dir, resultSHA string) (note, receivedSHA string) {
	notes := append([]string(nil), p.notes...)
	expected := p.base
	if resultSHA != "" {
		// A per-run local ref keeps a diverged result reachable even after another fetch and GC.
		local := strings.Replace(p.ref, "refs/orbit/sync/", "refs/orbit/received/", 1)
		if _, err := networkGit(dir, networkGitTimeout, "fetch", "--no-tags", "origin", p.ref+":"+local); err != nil {
			return fmt.Sprintf("Could not fetch %s from %s: %v. The remote ref was retained.", resultSHA, p.ref, err), ""
		}
		fetched, err := git(dir, "rev-parse", local+"^{commit}")
		if err != nil || fetched != resultSHA {
			return fmt.Sprintf("Fetched %s at %s, expected %s. The remote ref was retained.", p.ref, fetched, resultSHA), ""
		}
		expected = fetched
		head, headErr := git(dir, "rev-parse", "HEAD")
		status, statusErr := git(dir, "status", "--porcelain=v1", "-uall")
		if headErr == nil && statusErr == nil && head == p.base && status == "" {
			_, err = git(dir, "merge", "--ff-only", "--no-overwrite-ignore", fetched)
			if err == nil {
				_, err = git(dir, "update-ref", "-d", local, fetched)
			}
		} else {
			err = errors.New("the parent working tree moved or is dirty")
		}
		if err != nil {
			notes = append(notes, fmt.Sprintf("Remote changes from %s were fetched at %s. %v. Run git merge %s or git cherry-pick %s.", p.machine, fetched, err, fetched, fetched))
		}
	}
	if err := pushSyncRef(dir, p.ref, "", expected); err != nil {
		notes = append(notes, fmt.Sprintf("Could not delete %s: %v", p.ref, err))
	}
	return strings.Join(notes, "\n"), resultSHA
}

func (s *bgJobService) prepareParentSync(run *subagentRun, created subagentCreateResponse) error {
	// An idempotent open can return a previous run after the runner restarted.
	if created.Status != "" && created.Status != subagentStatusRunning {
		return nil
	}
	remote := created.Remote
	if remote.SyncRef != "refs/orbit/sync/"+publicID(s.sessionID)+"/"+publicID(run.id) {
		return errors.New("the server returned an invalid machine sync ref")
	}
	if isReadOnlyGitSessionRole(s.currentJob().OpenedBy) {
		return errGitPushForbiddenInReadOnlySession
	}
	p := &parentSync{ref: remote.SyncRef, machine: remote.TargetWorkspaceMachineID}
	if remote.SyncBaseSHA != "" {
		p.base = remote.SyncBaseSHA
		run.parentSync = p
		return nil
	}
	if err := p.checkpoint(s.execDir, run.description); err != nil {
		return fmt.Errorf("publishing parent checkpoint: %w", err)
	}
	body := map[string]interface{}{"status": subagentStatusRunning, "syncBaseSha": p.base}
	if err := s.reportParentSync(run.id, body); err != nil {
		// The server may have received the publication. Leave the ref for the
		// target until the stop is observed, or the orphan sweep cleans it up.
		return err
	}
	run.parentSync = p
	return nil
}

// Acknowledgements are idempotent. Retry a lost response without repeating any Git work.
func (s *bgJobService) reportParentSync(runID string, body map[string]interface{}) error {
	var err error
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			time.Sleep(time.Duration(attempt) * time.Second)
		}
		err = s.t.do(nil, "PATCH", "/runner/sessions/"+s.sessionID+"/subagents/"+runID, body, nil, 30*time.Second)
		if err == nil || !isRetryableTransportError(err) {
			break
		}
	}
	return err
}
