package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

// capReadingServer answers worktrees-removable like the control plane: it reads only the first 1000 ids
// of a request, and keeps the ones in `open`.
func capReadingServer(t *testing.T, open map[string]bool) *Transport {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			IDs []string `json:"ids"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if len(req.IDs) > 1000 {
			req.IDs = req.IDs[:1000]
		}
		resp := WorktreesRemovableResponse{Removable: []string{}}
		for _, id := range req.IDs {
			if !open[id] {
				resp.Removable = append(resp.Removable, id)
			}
		}
		w.Header().Set("content-type", "application/json")
		_ = json.NewEncoder(w).Encode(resp)
	}))
	t.Cleanup(srv.Close)
	return NewTransport(srv.URL, "batch-token")
}

func TestGCUploadsKeepsAnOpenSessionTheServerKeeps(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	for _, id := range []string{"dormant-open", "ended", "in-pool"} {
		if err := os.MkdirAll(filepath.Join(uploadsRootDir(), id), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	tr := capReadingServer(t, map[string]bool{"dormant-open": true})
	gcUploads(tr, map[string]bool{"in-pool": true})
	for id, want := range map[string]bool{"dormant-open": true, "ended": false, "in-pool": true} {
		_, err := os.Stat(filepath.Join(uploadsRootDir(), id))
		if (err == nil) != want {
			t.Errorf("uploads dir %s present=%v, want %v", id, err == nil, want)
		}
	}
}

func TestGCUploadsKeepsEverythingWhenTheQueryFails(t *testing.T) {
	f := newGCFixture(t)
	f.unavailable = true
	if err := os.MkdirAll(filepath.Join(uploadsRootDir(), "any"), 0o755); err != nil {
		t.Fatal(err)
	}
	gcUploads(f.transport, map[string]bool{})
	if _, err := os.Stat(filepath.Join(uploadsRootDir(), "any")); err != nil {
		t.Fatal("an uploads dir was removed without the server's answer")
	}
}

func TestGCUploadsJudgesPastTheFirstThousand(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	for i := 0; i < 1005; i++ {
		if err := os.MkdirAll(filepath.Join(uploadsRootDir(), fmt.Sprintf("s%04d", i)), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	gcUploads(capReadingServer(t, map[string]bool{"s1002": true}), map[string]bool{})
	left, _ := os.ReadDir(uploadsRootDir())
	if len(left) != 1 || left[0].Name() != "s1002" {
		t.Fatalf("%d uploads dirs left, want only s1002", len(left))
	}
}

func TestGCWorktreesJudgesPastTheFirstThousand(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	for i := 0; i < 1005; i++ {
		if err := os.MkdirAll(filepath.Join(worktreesDir(), fmt.Sprintf("s%04d", i)), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	gcWorktrees(capReadingServer(t, map[string]bool{"s1002": true}), poolSupervising(), diskUnderTheFloor())
	waitForAsyncWorktreeDeletes()
	left, _ := os.ReadDir(worktreesDir())
	if len(left) != 1 || left[0].Name() != "s1002" {
		t.Fatalf("%d checkouts left, want only s1002 (names past the first 1000 must be judged)", len(left))
	}
}
