package main

import (
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// A control plane that is away for longer than the first tries (a deploy) still gets the end of a run: no sweep ends
// a run whose runner is alive, so a report given up on left it RUNNING, spinning on the page, for good.
func TestARunsEndIsReportedOnceTheControlPlaneIsBack(t *testing.T) {
	saved := runEndRetryUnit
	runEndRetryUnit = time.Millisecond
	defer func() { runEndRetryUnit = saved }()

	reports := map[string]func(tr *Transport){
		"SubAgent": func(tr *Transport) {
			(&bgJobService{t: tr, sessionID: "sess1"}).patchSubagent("run1", subagentReport{Status: subagentStatusDone}, nil, true)
		},
		"workflow": func(tr *Transport) {
			(&bgJobService{t: tr, sessionID: "sess1"}).patchWorkflow("run1", map[string]interface{}{"status": subagentStatusDone})
		},
		"remote SubAgent": func(tr *Transport) {
			if reportRemoteSubagentEnd(tr, "run1", subagentStatusDone, "", nil, 0, "", nil) {
				t.Error("the remote end was called reported before the server had it")
			}
		},
	}
	for name, report := range reports {
		t.Run(name, func(t *testing.T) {
			var asked atomic.Int32
			landed := make(chan struct{}, 8)
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				if asked.Add(1) <= 8 {
					http.Error(w, "restarting", http.StatusBadGateway)
					return
				}
				_, _ = w.Write([]byte(`{}`))
				landed <- struct{}{}
			}))
			defer srv.Close()
			report(NewTransport(srv.URL, "runner-token"))
			select {
			case <-landed:
			case <-time.After(5 * time.Second):
				t.Fatalf("the end never landed: given up after %d tries", asked.Load())
			}
			time.Sleep(20 * time.Millisecond)
			if n := asked.Load(); n != 9 {
				t.Fatalf("asked %d times, want 9: none after the one that landed", n)
			}
		})
	}
}

// An answer that asking again cannot change ends it.
func TestARefusedRunEndIsNotAskedAgain(t *testing.T) {
	var asked atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked.Add(1)
		http.Error(w, "gone", http.StatusNotFound)
	}))
	defer srv.Close()
	(&bgJobService{t: NewTransport(srv.URL, "runner-token"), sessionID: "sess1"}).patchSubagent("run1", subagentReport{Status: subagentStatusDone}, nil, true)
	time.Sleep(20 * time.Millisecond)
	if n := asked.Load(); n != 1 {
		t.Fatalf("asked %d times, want 1", n)
	}
}
