package main

// Grok Build authentication, device login, and sign-out support (docs/grok-build-runtime-contract.md).
//
// Grok Build authenticates in two ways:
//   - an xAI API key in XAI_API_KEY or GROK_CODE_XAI_API_KEY (used with `--model` and optional
//     `--xai-api-base-url` on `grok agent ... stdio`), or
//   - a Grok OAuth login created via `grok login --device-auth`, inspected via `grok whoami` and
//     stored in `~/.grok/auth.json`.
//
// Per P0 measurements, an interrupted login can leave `~/.grok/auth.json` containing `{}` while
// `grok whoami` exits 0 with "Not logged in". Neither an empty auth file nor a `grok models` listing
// alone counts as signed in.

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const (
	grokExecutable       = "grok"
	grokBaseURLVar       = "ORBIT_GROK_BASE_URL"
	grokDefaultAPIModel  = "grok-4.6"
	grokLoginLinkTimeout = 15 * time.Minute
)

var grokLoginURLRe = regexp.MustCompile(`https://[^\s"'<>]+`)

// grokDeviceCodeRe matches an optional device verification code printed beside the login URL.
var grokDeviceCodeRe = regexp.MustCompile(`(?i)\b(?:code|user[_\s-]*code)\s*[:=]\s*([A-Z0-9]{4,}(?:-[A-Z0-9]{3,})+)\b`)

func grokCLIAvailable() bool {
	_, ok := lookEngine(providerGrok)
	return ok
}

// grokHasEnvAPIKey reports whether env (or os.Environ when env is nil) carries a non-empty
// xAI API key for Grok Build.
func grokHasEnvAPIKey(env []string) bool {
	if env == nil {
		env = os.Environ()
	}
	return strings.TrimSpace(envValue(env, "XAI_API_KEY")) != "" ||
		strings.TrimSpace(envValue(env, "GROK_CODE_XAI_API_KEY")) != ""
}

// grokAuthFilePath returns ~/.grok/auth.json under the HOME selected by env (or the process's home).
func grokAuthFilePath(env []string) string {
	home := ""
	if env != nil {
		home = strings.TrimSpace(envValue(env, "HOME"))
		if home == "" {
			home = strings.TrimSpace(envValue(env, "USERPROFILE"))
		}
	}
	if home == "" {
		home, _ = os.UserHomeDir()
	}
	if home == "" {
		return ""
	}
	return filepath.Join(home, ".grok", "auth.json")
}

// grokAuthFileHasCredentials reports whether path exists and holds a non-empty JSON credential
// object. An empty `{}` (which P0 observed after an interrupted device login) returns false.
func grokAuthFileHasCredentials(path string) bool {
	if path == "" {
		return false
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	var obj map[string]interface{}
	if json.Unmarshal(data, &obj) != nil || len(obj) == 0 {
		return false
	}
	return grokJSONHasNonEmptyString(obj)
}

func grokJSONHasNonEmptyString(v interface{}) bool {
	switch x := v.(type) {
	case string:
		return strings.TrimSpace(x) != ""
	case map[string]interface{}:
		for _, val := range x {
			if grokJSONHasNonEmptyString(val) {
				return true
			}
		}
	case []interface{}:
		for _, val := range x {
			if grokJSONHasNonEmptyString(val) {
				return true
			}
		}
	}
	return false
}

// probeGrokAuth reports Grok Build's sign-in state in env (nil means this process's environment).
// An xAI API key in env counts as authenticated immediately. Otherwise `grok whoami` is consulted:
// "Not logged in" / "Not authenticated" maps to authNo; any non-empty identity line on exit 0 maps
// to authYes. If `grok whoami` cannot be parsed or fails to run, `~/.grok/auth.json` is checked for
// stored credentials, falling back to authUnknown so doctor never falsely reports a working install
// as signed out.
func probeGrokAuth(ctx context.Context, binPath string, env []string) authState {
	if grokHasEnvAPIKey(env) {
		return authYes
	}
	cmd := engineCommandContext(ctx, binPath, "whoami")
	cmd.Env = env
	out, err := cmd.CombinedOutput()
	text := strings.TrimSpace(stripANSI(string(out)))
	lower := strings.ToLower(text)
	if strings.Contains(lower, "not logged in") || strings.Contains(lower, "not authenticated") || strings.Contains(lower, "no active session") {
		return authNo
	}
	if err == nil && text != "" {
		return authYes
	}
	if grokAuthFileHasCredentials(grokAuthFilePath(env)) {
		return authYes
	}
	return authUnknown
}

// grokLoginProgress extracts the browser sign-in URL (and optional device code) printed by
// `grok login --device-auth`. Per P0, the CLI prints "Open this URL in a browser to sign in:",
// an HTTPS URL, and "Waiting for the sign-in to finish...".
func grokLoginProgress(out string) *LoginResultRequest {
	clean := stripANSI(out)
	matches := grokLoginURLRe.FindAllString(clean, -1)
	if len(matches) == 0 {
		return nil
	}
	rawURL := strings.TrimRight(matches[len(matches)-1], ".,;:)]}>")
	if rawURL == "" {
		return nil
	}
	req := &LoginResultRequest{
		Status:    loginAwaitingApproval,
		URL:       rawURL,
		ExpiresAt: time.Now().Add(grokLoginLinkTimeout).UTC().Format(time.RFC3339),
	}
	if m := grokDeviceCodeRe.FindStringSubmatch(clean); len(m) == 2 {
		req.UserCode = m[1]
	}
	return req
}

// grokLoginOutcome interprets how `grok login --device-auth` ended once its URL appeared.
func grokLoginOutcome(run *loginRun, exitErr error, _ time.Duration) LoginResultRequest {
	if exitErr == nil {
		if path, ok := lookLoginEngine(providerGrok); ok {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			if probeGrokAuth(ctx, path, nil) == authNo {
				return LoginResultRequest{
					Status:  loginFailed,
					Message: "Grok Build sign-in exited without saving credentials — start a new sign-in and complete it in the browser",
				}
			}
		}
		return LoginResultRequest{Status: loginDone}
	}
	if errors.Is(run.ctx.Err(), context.DeadlineExceeded) {
		return LoginResultRequest{
			Status:  loginFailed,
			Message: "the Grok Build sign-in timed out before authorization completed — start a new sign-in",
			Reason:  loginReasonExpired,
		}
	}
	detail := strings.TrimSpace(lastLine(stripANSI(run.out.String())))
	if detail == "" {
		detail = firstLine(exitErr.Error())
	}
	return LoginResultRequest{
		Status:  loginFailed,
		Message: "Grok Build sign-in failed: " + detail,
	}
}

// signOutGrokDefault runs `grok logout` and verifies the runner's default Grok OAuth login is cleared.
func signOutGrokDefault(ctx context.Context) error {
	bin, ok := lookLoginEngine(providerGrok)
	if !ok {
		return errors.New("Grok Build CLI is not installed on this runner, so it cannot sign Default out")
	}
	return runEngineLogout(ctx, "Grok Build", "Default", bin, nil, func() authState {
		return probeGrokAuth(ctx, bin, nil)
	})
}

// grokLoginSessions is every session in sessionIDs on the one login Grok keeps. One on a key has a GROK_HOME of its
// own (grokSessionDir), beside the login.
func grokLoginSessions(sessionIDs []string) []string {
	var out []string
	for _, id := range sessionIDs {
		meta := readSessionMeta(filepath.Join(runDir(id), "meta.json"))
		if meta == nil || meta.Provider != providerGrok {
			continue
		}
		if _, err := os.Stat(filepath.Join(runDir(id), "grok", "home")); err != nil {
			out = append(out, id)
		}
	}
	return out
}
