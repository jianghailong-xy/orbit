package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"
)

func TestAcceptancePreflightProgramsReportsWrappedProgram(t *testing.T) {
	got := acceptanceCommandPrograms("cd x && env A=1 pnpm test")
	if want := []string{"cd", "env", "pnpm"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("programs = %v, want %v", got, want)
	}
}

func TestAcceptancePreflightProgramsShapes(t *testing.T) {
	cases := []struct {
		command string
		want    []string
	}{
		// Pipes, lists and subshells: each simple command's program, once.
		{"go test ./... 2>&1 | tee out.log | grep -v ok", []string{"go", "tee", "grep"}},
		{"(cd src && make) || true; echo done", []string{"cd", "make", "true", "echo"}},
		{"set -o pipefail; npm test |& tail -n 50", []string{"set", "npm", "tail"}},
		// Paths are run as written, not looked up.
		{"./scripts/check.sh && /usr/local/go/bin/go vet ./... && ../bin/tool", nil},
		// Assignments and wrappers.
		{"FOO=1 BAR='a b' go test", []string{"go"}},
		{"timeout -k 5 300 go test ./...", []string{"timeout", "go"}},
		{"env -u HOME -C dir PATH=/x go version", []string{"env", "go"}},
		{"command -v pnpm || npm i -g pnpm", []string{"command", "npm"}},
		{"nohup exec -a name node index.js", []string{"nohup", "exec", "node"}},
		// Functions the command defines itself.
		{"check() { go vet ./...; }; check && check", []string{"go"}},
		{"function lint { golangci-lint run; }; lint", []string{"golangci-lint"}},
		// Expansions, quoting and redirections.
		{`"$GO" test && echo $(git rev-parse HEAD) "$(whoami)" >/dev/null 2>&1 && cat <in.txt`, []string{"echo", "git", "cat"}},
		{"bash -c 'pnpm test' && go test >&2", []string{"bash", "go"}},
		{"if [ -f go.mod ]; then go test; else echo none; fi", []string{"go", "echo"}},
		{"for d in a b; do (cd $d && make); done", []string{"cd", "make"}},
		{"# a comment\ngo test # trailing comment", []string{"go"}},
		{"go test \\\n  ./...", []string{"go"}},
		// A here-document's body is not commands; a case statement is not guessed at.
		{"cat <<EOF\nnot-a-command here\nEOF\n", []string{"cat"}},
		{"case $x in a) go test;; esac", nil},
	}
	for _, c := range cases {
		if got := acceptanceCommandPrograms(c.command); !reflect.DeepEqual(got, c.want) {
			t.Errorf("acceptanceCommandPrograms(%q) = %v, want %v", c.command, got, c.want)
		}
	}
}

// The lookup runs in the same login shell as the check: builtins, keywords and functions a login profile defines
// resolve, a program on PATH resolves, and only a name nothing provides is reported.
func TestAcceptancePreflightLookupInLoginShell(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("bash -lc lookup is exercised on Unix")
	}
	home := t.TempDir()
	if err := os.WriteFile(filepath.Join(home, ".bash_profile"),
		[]byte("echo orbit-acceptance-preflight-missing:noise\nprofilefn() { :; }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	command := "cd . && profilefn | sh -c true && [ -d . ] && env A=1 orbit-no-such-tool-x1 test; type orbit-no-such-tool-x2"
	names := acceptanceCommandPrograms(command)
	missing, err := lookupMissingPrograms(context.Background(), t.TempDir(), map[string]string{"HOME": home}, names)
	if err != nil {
		t.Fatal(err)
	}
	// `[` is left out by the parser (non-literal); the rest resolve but the unknown tool.
	if want := []string{"orbit-no-such-tool-x1"}; !reflect.DeepEqual(missing, want) {
		t.Fatalf("missing = %v (names %v), want %v", missing, names, want)
	}
}

// A missing tool is a warning: written to the transcript and reported to the control plane, and nothing else.
func TestAcceptancePreflightWarnsTranscriptAndServer(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("bash -lc lookup is exercised on Unix")
	}
	var mu sync.Mutex
	var paths []string
	var bodies []map[string][]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string][]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		paths = append(paths, r.Method+" "+r.URL.Path)
		bodies = append(bodies, body)
		mu.Unlock()
		_, _ = w.Write([]byte(`{"outcome":"WARNED"}`))
	}))
	defer srv.Close()
	tr := NewTransport(srv.URL, "tok")

	var notices []string
	emit := func(eventType string, payload map[string]interface{}) {
		if eventType == evSystem {
			notices = append(notices, payload["notice"].(string))
		}
	}
	job := &ClaimedSession{SessionID: "s1", AcceptanceCommand: "cd x && env A=1 orbit-no-such-tool-x3 test"}
	runAcceptancePreflight(context.Background(), tr, job, t.TempDir(), emit)

	if len(notices) != 1 || !strings.Contains(notices[0], "`orbit-no-such-tool-x3`") {
		t.Fatalf("notices = %v", notices)
	}
	mu.Lock()
	defer mu.Unlock()
	if want := []string{"POST /api/runner/sessions/s1/acceptance-preflight"}; !reflect.DeepEqual(paths, want) {
		t.Fatalf("requests = %v, want %v", paths, want)
	}
	if got := bodies[0]["missing"]; !reflect.DeepEqual(got, []string{"orbit-no-such-tool-x3"}) {
		t.Fatalf("missing sent = %v", got)
	}

	// Everything found, or no command at all: nothing is said.
	notices, paths = nil, nil
	runAcceptancePreflight(context.Background(), tr, &ClaimedSession{SessionID: "s2", AcceptanceCommand: "true | cat"}, t.TempDir(), emit)
	runAcceptancePreflight(context.Background(), tr, &ClaimedSession{SessionID: "s3"}, t.TempDir(), emit)
	if len(notices) != 0 || len(paths) != 0 {
		t.Fatalf("notices = %v requests = %v, want none", notices, paths)
	}
}
