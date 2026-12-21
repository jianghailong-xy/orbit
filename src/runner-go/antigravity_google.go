package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

func antigravityGoogleDir() string {
	return filepath.Join(machineHome(), "antigravity", "google")
}

func antigravityGoogleTokenPath() string {
	return antigravityTokenFile(antigravityGoogleDir())
}

// antigravityTokenFile is where agy keeps a Google sign-in in a Gemini directory (contract §16.2).
func antigravityTokenFile(geminiDir string) string {
	return filepath.Join(geminiDir, "antigravity-cli", "antigravity-oauth-token")
}

// antigravityGoogleSignInSaved is whether this runner keeps a Google sign-in for agy: a token file in
// its credential directory — or one it cannot even look at, which is no reason to fall back to a key
// either (probeAntigravityAuth).
func antigravityGoogleSignInSaved() bool {
	return antigravityGoogleSignInSavedIn(antigravityGoogleDir())
}

// antigravityGoogleSignInSavedIn is antigravityGoogleSignInSaved for one account's Gemini directory.
func antigravityGoogleSignInSavedIn(dir string) bool {
	info, err := os.Stat(antigravityTokenFile(dir))
	if err != nil {
		return !errors.Is(err, os.ErrNotExist)
	}
	return !info.IsDir()
}

// antigravityCredentialEnvKey is whether an environment variable carries a credential, or an endpoint,
// agy could run on instead of the Google sign-in Orbit gives it: API keys and tokens, OAuth settings,
// Google's application-default and gcloud credentials, Vertex, the Gemini endpoint override, and agy's
// hidden auth action. No agy that runs on the Google sign-in sees any of them.
func antigravityCredentialEnvKey(key string) bool {
	return strings.HasSuffix(key, "_API_KEY") || strings.HasSuffix(key, "_API_TOKEN") ||
		strings.HasSuffix(key, "_ACCESS_TOKEN") || strings.HasSuffix(key, "_REFRESH_TOKEN") ||
		strings.HasSuffix(key, "_AUTH_TOKEN") || strings.Contains(key, "OAUTH") ||
		strings.HasPrefix(key, "AGY_CLI_CDE_") || key == "GOOGLE_APPLICATION_CREDENTIALS" ||
		key == "CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE" || key == "GOOGLE_GEMINI_BASE_URL" ||
		key == "GEMINI_TOKEN" || key == "GOOGLE_ACCESS_TOKEN" || key == "GOOGLE_GENAI_USE_VERTEXAI"
}

// antigravityGoogleCommand is the shared entry for login, auth/usage, and Google model reads.
// HOME, XDG (on Windows USERPROFILE and the AppData directories too) and the empty working directory
// last only for this invocation; the Gemini directory
// persists — Default's, or the account's env names (antigravityGoogleDirIn). An unreachable private
// D-Bus socket keeps agy away from the system's shared keyring, and on macOS and Windows SSH_CONNECTION
// keeps it off the Keychain and the Credential Manager (antigravityTokenFileOnlyEnv). Only the usage probe keeps agy's log,
// in this invocation's private temporary directory.
func antigravityGoogleCommand(ctx context.Context, binPath string, env []string, probeLog bool, args ...string) (*exec.Cmd, func(), error) {
	dir, err := filepath.Abs(antigravityGoogleDirIn(env))
	if err != nil {
		return nil, nil, err
	}
	configDir := filepath.Join(dir, "antigravity-cli")
	for _, path := range []string{dir, configDir} {
		if err := os.MkdirAll(path, machineHomePerm); err != nil {
			return nil, nil, err
		}
		if err := chmodPrivate(path, machineHomePerm); err != nil {
			return nil, nil, err
		}
	}
	if err := chmodPrivate(antigravityTokenFile(dir), 0o600); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, nil, err
	}
	settingsPath := filepath.Join(configDir, "settings.json")
	settings := map[string]interface{}{}
	if body, err := os.ReadFile(settingsPath); err == nil {
		if err := json.Unmarshal(body, &settings); err != nil {
			return nil, nil, err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, nil, err
	}
	if settings == nil {
		settings = map[string]interface{}{}
	}
	delete(settings, "modelProvider")
	settings["enableTelemetry"] = false
	settings["useG1Credits"] = false
	if err := writeAntigravityJSON(settingsPath, settings); err != nil {
		return nil, nil, err
	}
	root, err := os.MkdirTemp(filepath.Dir(dir), ".google-runtime-")
	if err != nil {
		return nil, nil, err
	}
	cleanup := func() { _ = os.RemoveAll(root) }
	for _, name := range []string{"home", "cwd", "config", "data", "cache", "state", "runtime"} {
		if err := os.Mkdir(filepath.Join(root, name), machineHomePerm); err != nil {
			cleanup()
			return nil, nil, err
		}
	}
	if env == nil {
		env = os.Environ()
	}
	cleanEnv := make([]string, 0, len(env))
	for _, entry := range env {
		key, _, _ := strings.Cut(entry, "=")
		if antigravityCredentialEnvKey(key) || key == antigravityAccountDirVar || key == "SSH_CONNECTION" ||
			key == "SSH_CLIENT" || key == "SSH_TTY" || key == "DISPLAY" || key == "WAYLAND_DISPLAY" || key == "XAUTHORITY" {
			continue
		}
		cleanEnv = append(cleanEnv, entry)
	}
	vars := map[string]string{
		"HOME": filepath.Join(root, "home"), "PWD": filepath.Join(root, "cwd"),
		"XDG_CONFIG_HOME": filepath.Join(root, "config"), "XDG_DATA_HOME": filepath.Join(root, "data"),
		"XDG_CACHE_HOME": filepath.Join(root, "cache"), "XDG_STATE_HOME": filepath.Join(root, "state"),
		"XDG_RUNTIME_DIR":             filepath.Join(root, "runtime"),
		"DBUS_SESSION_BUS_ADDRESS":    "unix:path=" + filepath.Join(root, "absent-dbus"),
		"AGY_CLI_DISABLE_AUTO_UPDATE": "true",
	}
	if runtime.GOOS == "windows" {
		// What a Windows program reads for its home and its settings (agy keeps plugin-secrets.json under
		// APPDATA): the same throwaway directories.
		vars["USERPROFILE"] = filepath.Join(root, "home")
		vars["APPDATA"] = filepath.Join(root, "config")
		vars["LOCALAPPDATA"] = filepath.Join(root, "data")
	}
	cleanEnv = replaceEnv(cleanEnv, antigravityTokenFileOnlyEnv(vars))
	logFile := os.DevNull
	if probeLog {
		logFile = filepath.Join(root, "probe.log")
	}
	argv := append([]string{"--gemini_dir=" + dir, "--log-file=" + logFile}, args...)
	cmd := exec.CommandContext(ctx, binPath, argv...)
	cmd.Env = cleanEnv
	cmd.Dir = filepath.Join(root, "cwd")
	configureSessionProcessTree(cmd)
	detachControllingTerminal(cmd)
	return cmd, cleanup, nil
}

type antigravityGoogleProbe struct {
	auth  authState
	usage *PlanUsage
	// problem is agy's own error from a /usage that did not succeed (result.error, one line), so a
	// refusal such as an unsupported account region reaches the owner instead of a generic failure.
	problem string
}

func probeAntigravityGoogle(ctx context.Context, binPath string, env []string) antigravityGoogleProbe {
	cmd, cleanup, err := antigravityGoogleCommand(ctx, binPath, env, true, "--print=/usage", "--output-format", "stream-json")
	if err != nil {
		return antigravityGoogleProbe{auth: authUnknown}
	}
	defer cleanup()
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	// agy treats /dev/null stdin as an interactive OAuth wait. A real pipe (including EOF)
	// selects the recorded headless authentication-required path instead.
	cmd.Stdin = strings.NewReader("")
	tried := time.Now()
	_ = cmd.Run()
	if ctx.Err() != nil {
		problem := "agy did not answer /usage in time"
		return antigravityGoogleProbe{auth: authUnknown, problem: problem, usage: antigravityUsageReadError(problem, true, tried)}
	}
	exitCode := -1
	if cmd.ProcessState != nil {
		exitCode = cmd.ProcessState.ExitCode()
	}
	probe := parseAntigravityGoogleProbe(stdout.Bytes(), stderr.String(), exitCode)
	unanswered := probe.auth != authYes && agySignInCheckUnanswered(readAgyLog(filepath.Join(filepath.Dir(cmd.Dir), "probe.log")))
	if probe.auth == authNo && unanswered {
		probe = antigravityGoogleProbe{auth: authUnknown, problem: probe.problem}
	}
	if probe.auth == authUnknown {
		problem := probe.problem
		if problem == "" {
			problem = "agy ended /usage without an answer (exit " + strconv.Itoa(exitCode) + ")"
		}
		probe.usage = antigravityUsageReadError(problem, unanswered || agyProblemLooksNetwork(problem), tried)
	}
	return probe
}

// planUsageReadErrorMax is how much of agy's error a report carries: its first line is one sentence and
// a URL, well under this; anything longer is cut rather than sent whole.
const planUsageReadErrorMax = 300

// antigravityUsageReadError is the quota report of a /usage read that ended without an answer: no
// buckets — a failed read is not a plan, nor a quota — and why, so the owner sees agy's own words
// instead of "No quota reported".
func antigravityUsageReadError(problem string, network bool, tried time.Time) *PlanUsage {
	problem = firstLine(strings.TrimSpace(problem))
	if len(problem) > planUsageReadErrorMax {
		problem = strings.ToValidUTF8(problem[:planUsageReadErrorMax], "") + "…"
	}
	return &PlanUsage{Provider: providerAntigravity, ReadError: &PlanUsageReadError{
		Message: problem, Network: network, At: tried.UTC().Format(time.RFC3339),
	}}
}

// agyProblemLooksNetwork is whether agy's error reads as the machine not reaching Google — a connection
// cut (EOF), refused or reset, a name that did not resolve, a timeout, a proxy or TLS failure — rather
// than Google answering no. Measured 2026-12-16 on a MacBook that could not reach Google: "Eligibility
// check failed: Post \"https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist\": EOF".
func agyProblemLooksNetwork(problem string) bool {
	lower := strings.ToLower(problem)
	if strings.HasSuffix(lower, ": eof") || strings.HasSuffix(lower, " eof") {
		return true
	}
	for _, marker := range []string{"connection refused", "connection reset", "no such host", "i/o timeout",
		"timed out", "deadline exceeded", "network is unreachable", "tls handshake", "proxyconnect", "dial tcp"} {
		if strings.Contains(lower, marker) {
			return true
		}
	}
	return false
}

// agySignInCheckUnanswered is whether agy's log shows its sign-in check ending without an answer from
// Google. "due to network error" alone does not say it (agy 1.5.31, google-probe-check-ends.json): agy
// calls the saved token invalid instead when a proxy answers with an HTTP error, or when the error's
// text merely contains 407, a refused proxy's port number included; and it names neither when it gives
// up on its own 15 s limit. A refresh that never got through is logged as the failed request
// (`Post "https://…": …`); one Google refused as Google's answer (`oauth2: "invalid_grant" …`).
func agySignInCheckUnanswered(agyLog []byte) bool {
	for _, line := range []string{"due to network error", "token refresh failed: Post ", "keyringAuth: timed out after"} {
		if bytes.Contains(agyLog, []byte(line)) {
			return true
		}
	}
	return false
}

// parseAntigravityGoogleProbe only retains the usage command's four public bucket fields.
// A generic ERROR or a failing exit is ambiguous; the recorded authentication-error combination
// and absence of init is the only negative answer (contract §16.4–16.6).
func parseAntigravityGoogleProbe(stdout []byte, stderr string, exitCode int) antigravityGoogleProbe {
	var sawInit, success bool
	var problem string
	var buckets []PlanUsageBucket
	dec := json.NewDecoder(bytes.NewReader(stdout))
	for {
		var event struct {
			Event   string                         `json:"event"`
			Command *antigravityGoogleUsageCommand `json:"command"`
			Result  struct {
				Status  string                         `json:"status"`
				Error   string                         `json:"error"`
				Command *antigravityGoogleUsageCommand `json:"command"`
			} `json:"result"`
		}
		if err := dec.Decode(&event); errors.Is(err, io.EOF) {
			break
		} else if err != nil {
			return antigravityGoogleProbe{auth: authUnknown, problem: problem}
		}
		sawInit = sawInit || event.Event == "init"
		if event.Event == "result" && event.Result.Status == "SUCCESS" {
			success = true
		}
		if event.Event == "result" && strings.TrimSpace(event.Result.Error) != "" {
			problem = firstLine(strings.TrimSpace(event.Result.Error))
		}
		command := event.Command
		if event.Event == "result" && event.Result.Command != nil {
			command = event.Result.Command
		}
		if command != nil && command.Name == "usage" {
			buckets = nil
			for _, group := range command.Data.Groups {
				for _, bucket := range group.Buckets {
					buckets = append(buckets, PlanUsageBucket{
						ID: bucket.ID, Window: bucket.Window,
						RemainingFraction: bucket.RemainingFraction, ResetTime: bucket.ResetTime,
					})
				}
			}
		}
	}
	if success {
		return antigravityGoogleProbe{auth: authYes, usage: &PlanUsage{
			Provider: providerAntigravity, Buckets: buckets, FetchedAt: time.Now().UTC().Format(time.RFC3339),
		}}
	}
	lower := strings.ToLower(stderr)
	if exitCode == 1 && !sawInit && strings.Contains(lower, "authentication required") &&
		strings.Contains(lower, "authentication failed or timed out") {
		return antigravityGoogleProbe{auth: authNo, problem: problem}
	}
	return antigravityGoogleProbe{auth: authUnknown, problem: problem}
}

type antigravityGoogleUsageCommand struct {
	Name string `json:"name"`
	Data struct {
		Groups []struct {
			Buckets []struct {
				ID                string  `json:"id"`
				Window            string  `json:"window"`
				RemainingFraction float64 `json:"remaining_fraction"`
				ResetTime         string  `json:"reset_time"`
			} `json:"buckets"`
		} `json:"groups"`
	} `json:"data"`
}

// antigravityStoredAuth is probeAntigravityAuth's answer from what is stored alone, without asking agy: a saved
// Google sign-in reads signed in until agy's /usage says otherwise, as a Claude login with a refresh token does
// (claudeStoredSignedIn). An empty token file is not a sign-in to vouch for, nor one that cannot be read: unknown.
// The engine probe's first answer, which must not wait the 4–6 s a signed-in agy takes to answer /usage; the full
// answer follows it.
func antigravityStoredAuth(env []string) (authState, string) {
	if info, err := os.Stat(antigravityTokenFile(antigravityGoogleDirIn(env))); err == nil && !info.IsDir() {
		if info.Size() == 0 {
			return authUnknown, "google"
		}
		return authYes, "google"
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return authUnknown, "google"
	}
	if env == nil {
		env = os.Environ()
	}
	if strings.TrimSpace(envValue(env, "GEMINI_API_KEY")) != "" {
		return authYes, "env_key"
	}
	return authNo, ""
}

func probeAntigravityAuth(ctx context.Context, binPath string, env []string) (authState, string, *PlanUsage) {
	if info, err := os.Stat(antigravityTokenFile(antigravityGoogleDirIn(env))); err == nil && !info.IsDir() {
		result := probeAntigravityGoogle(ctx, binPath, env)
		return result.auth, "google", result.usage
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return authUnknown, "google", nil
	}
	if env == nil {
		env = os.Environ()
	}
	if strings.TrimSpace(envValue(env, "GEMINI_API_KEY")) != "" {
		return authYes, "env_key", nil
	}
	return authNo, "", nil
}
