package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func assertPrivateMode(t *testing.T, path string, want os.FileMode) {
	t.Helper()
	if !modeBitsMeanAccess {
		// The access list is what says it on Windows: private when the mode would admit no one else.
		problem := privateACLProblem(path)
		if want&0o077 == 0 && problem != nil {
			t.Fatalf("%s is not private: %v", path, problem)
		}
		if want&0o077 != 0 && problem == nil {
			t.Fatalf("%s admits only this account, want it as open as %04o", path, want)
		}
		return
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := info.Mode().Perm(); got != want {
		t.Fatalf("%s permissions = %04o, want %04o", path, got, want)
	}
}

func TestDefaultRunnerNameIsHostname(t *testing.T) {
	// The runner defaults to the machine hostname — non-empty, no '/' suffix.
	name := defaultRunnerName()
	if got, want := name, hostnameOr(); got != want {
		t.Fatalf("defaultRunnerName = %q, want %q (hostname)", got, want)
	}
	if name == "" || strings.ContainsAny(name, " /") {
		t.Fatalf("runner name must be non-empty with no space or '/': %q", name)
	}
}

func TestRegisterHelpDescribesCurrentRunnerNaming(t *testing.T) {
	help := cmdHelp["register"]
	for _, want := range []string{
		"Its name defaults to the machine hostname",
		"can be changed with --name",
		"Workspaces are configured separately",
		"--name <name>            Runner name (default: machine hostname)",
	} {
		if !strings.Contains(help, want) {
			t.Fatalf("register help does not contain %q:\n%s", want, help)
		}
	}
	for _, stale := range []string{"Base name for the agents", "<name>/<agentkey>"} {
		if strings.Contains(help, stale) {
			t.Fatalf("register help still contains stale naming copy %q:\n%s", stale, help)
		}
	}
}

func TestAutoInstallEnginesIsOnByDefault(t *testing.T) {
	cases := []struct {
		name  string
		bools map[string]bool
		want  bool
	}{
		{"default", nil, true},
		{"explicit on", map[string]bool{"auto-install-engines": true}, true},
		{"turned off", map[string]bool{"no-auto-install-engines": true}, false},
		{"off wins", map[string]bool{"auto-install-engines": true, "no-auto-install-engines": true}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := autoInstallEnabled(tc.bools); got != tc.want {
				t.Fatalf("autoInstallEnabled(%v) = %v, want %v", tc.bools, got, tc.want)
			}
		})
	}
}

// A runner's id as config.json keeps it, and as the web writes it in an address.
const (
	registerTestRunnerID       = "0198f5f4-8d9e-7a11-b2c3-4d5e6f708192"
	registerTestRunnerPublicID = "30tWePD4IYjCW1G8zmKpO"
)

func TestRegisterReceiptNamesTheMachineAndTheNextStep(t *testing.T) {
	host := hostnameOr()
	name := "devbox"
	if name == host {
		name = "devbox-2"
	}
	cfg := &RunnerConfig{Name: name, ServerURL: "https://orbit.example/", RunnerID: registerTestRunnerID}
	var out bytes.Buffer
	printRegisterReceipt(&out, cfg, serviceOnline, false)
	got := out.String()
	for _, want := range []string{
		"✓ Setup complete — " + name + " is online.",
		"Machine  " + name + " (" + host + ")",
		"Next     Start a session\n",
		// The address the approval page's and Add a runner's Start a session open: the id as the web spells it.
		"             https://orbit.example/runners/" + registerTestRunnerPublicID + "/new\n",
		"orbit status · orbit doctor · orbit unregister",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("receipt lacks %q:\n%s", want, got)
		}
	}
	for _, gone := range []string{"create a workspace", "/infrastructure"} {
		if strings.Contains(got, gone) {
			t.Errorf("receipt still says %q:\n%s", gone, got)
		}
	}
}

// A runner in the terminal it registered from is told how to stop it, and given the same next step.
func TestRegisterReceiptInTheForeground(t *testing.T) {
	cfg := &RunnerConfig{Name: "devbox", ServerURL: "https://orbit.example", RunnerID: registerTestRunnerID}
	var out bytes.Buffer
	printRegisterReceipt(&out, cfg, registeredOnly, true)
	got := out.String()
	for _, want := range []string{
		"Next     Start a session; Ctrl-C stops the runner.",
		"https://orbit.example/runners/" + registerTestRunnerPublicID + "/new",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("receipt lacks %q:\n%s", want, got)
		}
	}
}

func TestRegisterReceiptWhenTheServiceWasNotStarted(t *testing.T) {
	cfg := &RunnerConfig{Name: "devbox", ServerURL: "https://orbit.example", RunnerID: registerTestRunnerID}
	var out bytes.Buffer
	printRegisterReceipt(&out, cfg, registeredOnly, false)
	got := out.String()
	for _, want := range []string{
		"✓ Setup complete — devbox is registered.",
		"Next     start it with `orbit run`, then Start a session",
		"https://orbit.example/runners/" + registerTestRunnerPublicID + "/new",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("receipt lacks %q:\n%s", want, got)
		}
	}
}

func TestRegisterIdentityShowsTheHostnameOnlyWhenItDiffers(t *testing.T) {
	host := hostnameOr()
	if got := registerIdentity(host); got != host {
		t.Fatalf("registerIdentity(hostname) = %q, want %q", got, host)
	}
	name := "devbox"
	if name == host {
		name = "devbox-2"
	}
	if got, want := registerIdentity(name), name+" ("+host+")"; got != want {
		t.Fatalf("registerIdentity(%q) = %q, want %q", name, got, want)
	}
}

func TestMachineHomeHonorsOrbitHome(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("ORBIT_HOME", tmp)
	if got := machineHome(); got != tmp {
		t.Fatalf("machineHome = %q, want %q (ORBIT_HOME)", got, tmp)
	}
	if got, want := configPath(), filepath.Join(tmp, "config.json"); got != want {
		t.Fatalf("configPath = %q, want %q", got, want)
	}
}

func TestMachineHomeDefaultsToHomeOrbit(t *testing.T) {
	t.Setenv("ORBIT_HOME", "")
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home) // where Windows reads a home from
	if got, want := machineHome(), filepath.Join(home, ".orbit"); got != want {
		t.Fatalf("machineHome = %q, want %q", got, want)
	}
}

func TestSaveLoadConfigRoundTrip(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	in := &RunnerConfig{
		ServerURL: "https://example", RunnerID: "r1", RunnerToken: "tok",
		Name: "CPXG6GM7K4", Labels: []string{"sg"}, MaxConcurrent: 4, WorkDir: "/proj",
	}
	if err := saveConfig(in); err != nil {
		t.Fatal(err)
	}
	out := loadConfig()
	if out == nil {
		t.Fatal("loadConfig returned nil")
	}
	if out.Name != in.Name || out.RunnerID != "r1" || out.WorkDir != "/proj" || out.MaxConcurrent != 4 {
		t.Fatalf("round-trip mismatch: %+v", out)
	}
}

func TestSaveConfigCreatesPrivateStorage(t *testing.T) {
	home := filepath.Join(t.TempDir(), "orbit")
	t.Setenv("ORBIT_HOME", home)
	if err := saveConfig(&RunnerConfig{RunnerToken: "secret"}); err != nil {
		t.Fatal(err)
	}
	assertPrivateMode(t, home, machineHomePerm)
	assertPrivateMode(t, filepath.Join(home, "config.json"), configFilePerm)
}

func TestSaveConfigMigratesLegacyPermissions(t *testing.T) {
	home := filepath.Join(t.TempDir(), "orbit")
	t.Setenv("ORBIT_HOME", home)
	if err := os.Mkdir(home, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(home, "config.json")
	if err := os.WriteFile(path, []byte(`{"runnerToken":"old"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	// Do not rely on the process umask to make the legacy permissions broad.
	if err := os.Chmod(home, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatal(err)
	}

	if err := saveConfig(&RunnerConfig{RunnerToken: "new"}); err != nil {
		t.Fatal(err)
	}
	assertPrivateMode(t, home, machineHomePerm)
	assertPrivateMode(t, path, configFilePerm)
}

func TestLoadConfigDoesNotChangeAgentSelectedStorage(t *testing.T) {
	home := filepath.Join(t.TempDir(), "orbit")
	t.Setenv("ORBIT_HOME", home)
	if err := os.Mkdir(home, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(home, "config.json")
	if err := os.WriteFile(path, []byte(`{"runnerToken":"secret"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	loosen(t, home, 0o755)
	loosen(t, path, 0o644)

	cfg := loadConfig()
	if cfg == nil || cfg.RunnerToken != "secret" {
		t.Fatalf("loadConfig = %+v, want migrated config", cfg)
	}
	// loadConfig is also used by agent-safe CLI commands. It must not chmod an
	// arbitrary ORBIT_HOME directory or file selected in the agent environment.
	assertPrivateMode(t, home, 0o755)
	assertPrivateMode(t, path, 0o644)
}

func TestLoadConfigMissingDoesNotChmodOrbitHome(t *testing.T) {
	home := filepath.Join(t.TempDir(), "agent-selected")
	if err := os.Mkdir(home, 0o755); err != nil {
		t.Fatal(err)
	}
	loosen(t, home, 0o755)
	t.Setenv("ORBIT_HOME", home)
	if cfg := loadConfig(); cfg != nil {
		t.Fatalf("want nil for a missing config, got %+v", cfg)
	}
	assertPrivateMode(t, home, 0o755)
}

func TestHardenConfigStorageMigratesTrustedRunnerHome(t *testing.T) {
	home := filepath.Join(t.TempDir(), "orbit")
	if err := os.Mkdir(home, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(home, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(home, "config.json")
	if err := os.WriteFile(path, []byte(`{"runnerToken":"secret"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ORBIT_HOME", home)
	if err := hardenConfigStorage(); err != nil {
		t.Fatal(err)
	}
	assertPrivateMode(t, home, machineHomePerm)
	assertPrivateMode(t, path, configFilePerm)
}

func TestLoadConfigMissingReturnsNil(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	if cfg := loadConfig(); cfg != nil {
		t.Fatalf("want nil for a missing config, got %+v", cfg)
	}
}

func TestServiceNames(t *testing.T) {
	// One runner per machine -> a single fixed service name (no per-agent suffix).
	if systemdService != "orbit-runner" {
		t.Errorf("systemdService = %q, want orbit-runner", systemdService)
	}
	if launchdLabel != "com.orbit.runner" {
		t.Errorf("launchdLabel = %q, want com.orbit.runner", launchdLabel)
	}
}

// The terminal half of the browser approval: it waits through pending polls and ends on what the
// approval page decided — the runner's credential, a denial that adds nothing, or a request that ran out.
func TestAwaitDeviceApprovalEndsOnTheBrowsersDecision(t *testing.T) {
	cases := []struct {
		name    string
		answers []string // the poll's answers, in order; the last one repeats
		wantErr string
	}{
		{"approved after a pending poll", []string{`{"status":"pending"}`, `{"status":"approved","runnerId":"r1","runnerToken":"tok","name":"devbox"}`}, ""},
		{"denied in the browser", []string{`{"status":"pending"}`, `{"status":"denied"}`}, "✗ Denied in the browser — nothing was added to your account"},
		{"expired before anyone decided it", []string{`{"status":"expired"}`}, "✗ This approval link expired — run `orbit register` again for a new one"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			polls := 0
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPost || r.URL.Path != "/api/runner/device/poll" {
					t.Errorf("asked %s %s", r.Method, r.URL.Path)
					http.NotFound(w, r)
					return
				}
				var body map[string]string
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body["deviceCode"] != "device-code" {
					t.Errorf("polled with %v (%v)", body, err)
				}
				answer := tc.answers[min(polls, len(tc.answers)-1)]
				polls++
				_, _ = w.Write([]byte(answer))
			}))
			defer srv.Close()

			start := &DeviceStartResponse{DeviceCode: "device-code", UserCode: "ABCDE-FGHJK", Interval: 3, ExpiresIn: 600}
			poll, err := awaitDeviceApproval(NewTransport(srv.URL, ""), start, func(time.Duration) {})
			if tc.wantErr != "" {
				if err == nil || err.Error() != tc.wantErr {
					t.Fatalf("err = %v, want %q", err, tc.wantErr)
				}
				if poll != nil {
					t.Fatalf("answered %+v beside the error", poll)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if poll.RunnerID != "r1" || poll.RunnerToken != "tok" || poll.Name != "devbox" {
				t.Fatalf("poll = %+v", poll)
			}
			if polls != 2 {
				t.Fatalf("polled %d times, want 2", polls)
			}
		})
	}
}

// A runner registered without --max-concurrent runs one session per CPU core.
func TestDefaultMaxConcurrentIsCPUCount(t *testing.T) {
	want := runtime.NumCPU()
	if got := getInt(map[string]string{}, "max-concurrent", defaultMaxConcurrent()); got != want {
		t.Fatalf("default max-concurrent = %d, want %d", got, want)
	}
	if got := getInt(map[string]string{"max-concurrent": "3"}, "max-concurrent", defaultMaxConcurrent()); got != 3 {
		t.Fatalf("--max-concurrent 3 gave %d", got)
	}
}
