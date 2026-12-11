package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestOrphanSyncRefSweep(t *testing.T) {
	dir, remote := initSyncVetTestRepo(t), t.TempDir()
	mustGit(t, remote, "init", "--bare")
	mustGit(t, dir, "remote", "add", "origin", remote)
	prefix := "refs/orbit/sync/session/"
	for _, ref := range []string{prefix + "stale", prefix + "live", prefix + "unknown", prefix + "changed", prefix + "0stale", "refs/heads/keep"} {
		mustGit(t, dir, "push", "origin", "HEAD:"+ref)
	}
	mustGit(t, dir, "commit", "--allow-empty", "-m", "A new tip")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/runner/workspaces/workspace/sync-refs/session/stale":
			_, _ = w.Write([]byte(`{"eligible":true}`))
		case "/api/runner/workspaces/workspace/sync-refs/session/changed":
			if _, err := git(dir, "push", "origin", "HEAD:"+prefix+"changed"); err != nil {
				t.Error(err)
			}
			_, _ = w.Write([]byte(`{"eligible":true}`))
		case "/api/runner/workspaces/workspace/sync-refs/session/live":
			_, _ = w.Write([]byte(`{"eligible":false}`))
		case "/api/runner/workspaces/workspace/sync-refs/session/unknown":
			w.WriteHeader(http.StatusServiceUnavailable)
		default:
			t.Errorf("unexpected eligibility request: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	sweepSyncRefs(NewTransport(server.URL, "test"), dir, "workspace")

	refs := mustGit(t, remote, "for-each-ref", "--format=%(refname)")
	want := []string{"refs/heads/keep", prefix + "0stale", prefix + "changed", prefix + "live", prefix + "unknown"}
	if refs != strings.Join(want, "\n") {
		t.Fatalf("remaining refs:\n%s\nwant:\n%s", refs, strings.Join(want, "\n"))
	}
}

func TestOrphanSyncRefSweepCadence(t *testing.T) {
	now := time.Now()
	var s syncRefSweeper
	dirs := []AgentDirTarget{{WorkDir: t.TempDir()}}
	s.post(nil, nil, now)
	if !s.next.IsZero() {
		t.Fatal("empty heartbeat postponed the sweep")
	}
	s.post(nil, dirs, now)
	if !s.next.Equal(now.Add(24 * time.Hour)) {
		t.Fatalf("next sweep: %v", s.next)
	}
	s.post(nil, dirs, now.Add(23*time.Hour))
	if !s.next.Equal(now.Add(24 * time.Hour)) {
		t.Fatalf("early heartbeat postponed the sweep: %v", s.next)
	}
}
