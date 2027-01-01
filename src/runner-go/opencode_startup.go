package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// A turn's OpenCode start-up is bounded here rather than by the control plane's generic "runtime not initialized"
// watchdog, which sees only that no id arrived and so cannot say why (docs: the runtime-not-initialized plan, task 2).
// On OpenCode 2 the session is created through the turn's private server before `run`, so its id is reported at once;
// on OpenCode 1, and on 2's standalone fallback, the id comes with the first output event and only the first-output
// limit applies. At either limit the runner stops OpenCode and fails the turn with what OpenCode said: its error
// output, and the last lines it logged for this session, credentials removed.
var (
	// openCodeSessionIDTimeout bounds a turn's start to its OpenCode session id (OpenCode 2 with a private server):
	// the server's start plus POST /api/session, measured at 3.6 s on a busy machine.
	openCodeSessionIDTimeout = 60 * time.Second
	// openCodeFirstOutputTimeout bounds a turn's start to OpenCode's first output event. A provider that accepts the
	// request and never answers leaves OpenCode silent indefinitely (2.5.1, measured for 150 s); a slow first answer
	// still fits.
	openCodeFirstOutputTimeout = 5 * time.Minute
)

// errOpenCodeNoOutput is the cause a turn's OpenCode process is stopped with when it reaches
// openCodeFirstOutputTimeout without one output event.
var errOpenCodeNoOutput = errors.New("OpenCode gave no output")

const (
	openCodeStartupSubtype = "startup_timeout"
	// openCodeDiagLines is how many lines of error output and of log the failure carries.
	openCodeDiagLines = 12
	// openCodeLogTailBytes is how much of the end of each OpenCode log file is read for this session's lines.
	openCodeLogTailBytes = 1 << 20
)

// createOpenCodeServerSession creates an OpenCode session on the turn's private OpenCode 2 server and returns its id
// (POST /api/session, which answers before any model request is made).
func createOpenCodeServerSession(ctx context.Context, running *openCodeRunningServer, title string) (string, error) {
	body := map[string]string{}
	if title = strings.TrimSpace(title); title != "" {
		body["title"] = title
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, running.url+"/api/session", bytes.NewReader(raw))
	if err != nil {
		return "", err
	}
	req.SetBasicAuth(openCodeServerUsername, running.password)
	req.Header.Set("Content-Type", "application/json")
	// The server is on loopback: never through a proxy the environment names.
	client := &http.Client{Transport: &http.Transport{Proxy: nil}}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	payload, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if resp.StatusCode/100 != 2 {
		return "", fmt.Errorf("POST /api/session: HTTP %d: %s", resp.StatusCode, firstLine(strings.TrimSpace(string(payload))))
	}
	var decoded struct {
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(payload, &decoded); err != nil {
		return "", fmt.Errorf("POST /api/session: %w", err)
	}
	if decoded.Data.ID == "" {
		return "", errors.New("POST /api/session: no session id in the answer")
	}
	return decoded.Data.ID, nil
}

// openCodeStartupFailure is what a turn stopped at a start-up limit reports: what was missed, then the last error
// OpenCode logged, its error output and its last log lines for this session.
type openCodeStartupFailure struct {
	// What is the sentence saying which limit was missed.
	What      string
	Stderr    []string
	LogLines  []string
	redactor  *integrationOutputRedactor
	lastError string
}

func newOpenCodeStartupFailure(what string, stderr []string, env []string, since time.Time, sessionID, execDir string) openCodeStartupFailure {
	f := openCodeStartupFailure{What: what, redactor: openCodeRedactor(env)}
	for _, line := range stderr {
		if line = strings.TrimSpace(line); line != "" {
			f.Stderr = append(f.Stderr, f.redactor.redact(line))
		}
	}
	f.Stderr = lastN(f.Stderr, openCodeDiagLines)
	logLines := openCodeSessionLogLines(openCodeLogDir(env), since, sessionID, execDir)
	for _, line := range logLines {
		if logfmtField(line, "level") == "ERROR" {
			f.lastError = openCodeLogError(line)
		}
	}
	for _, line := range lastN(logLines, openCodeDiagLines) {
		f.LogLines = append(f.LogLines, f.redactor.redact(line))
	}
	f.lastError = f.redactor.redact(f.lastError)
	return f
}

func (f openCodeStartupFailure) message() string {
	var b strings.Builder
	b.WriteString(f.What)
	if f.lastError != "" {
		b.WriteString("\nLast error it logged: " + f.lastError)
	}
	if len(f.Stderr) > 0 {
		b.WriteString("\nIts error output:\n  " + strings.Join(f.Stderr, "\n  "))
	}
	if len(f.LogLines) > 0 {
		b.WriteString("\nIts last log lines:\n  " + strings.Join(f.LogLines, "\n  "))
	}
	if f.lastError == "" && len(f.Stderr) == 0 && len(f.LogLines) == 0 {
		b.WriteString("\nIt wrote no error output and logged nothing for this session.")
	}
	return b.String()
}

// openCodeSilentFor is the sentence for a limit, in words: "60 seconds", "5 minutes".
func openCodeSilentFor(d time.Duration) string {
	switch {
	case d >= time.Minute && d%time.Minute == 0:
		if d == time.Minute {
			return "1 minute"
		}
		return fmt.Sprintf("%d minutes", d/time.Minute)
	case d >= time.Second && d%time.Second == 0:
		return fmt.Sprintf("%d seconds", d/time.Second)
	}
	return d.String()
}

// openCodeRedactor removes the credentials a turn's OpenCode holds from what it said: every credential-named value in
// its environment (provider keys, the private server's password, Orbit's tokens), credential values in its inline
// configuration (a provider's apiKey), and any URL's userinfo.
func openCodeRedactor(env []string) *integrationOutputRedactor {
	var extra []string
	for _, entry := range env {
		name, value, ok := strings.Cut(entry, "=")
		if ok && (credentialEnvName(name) || strings.EqualFold(name, "OPENCODE_PASSWORD")) {
			extra = append(extra, value)
		}
	}
	var config interface{}
	if json.Unmarshal([]byte(envValue(env, "OPENCODE_CONFIG_CONTENT")), &config) == nil {
		extra = append(extra, credentialConfigValues(config, "")...)
	}
	return newIntegrationOutputRedactor(extra...)
}

// credentialConfigValues is every string in an OpenCode configuration held under a key that names a credential.
func credentialConfigValues(v interface{}, key string) []string {
	var out []string
	switch current := v.(type) {
	case map[string]interface{}:
		for k, item := range current {
			out = append(out, credentialConfigValues(item, k)...)
		}
	case []interface{}:
		for _, item := range current {
			out = append(out, credentialConfigValues(item, key)...)
		}
	case string:
		lower := strings.ToLower(key)
		for _, word := range []string{"key", "token", "secret", "password", "authorization"} {
			if strings.Contains(lower, word) {
				out = append(out, current)
				break
			}
		}
	}
	return out
}

// openCodeLogDir is where OpenCode (1.x and 2.x alike) writes its log: $XDG_DATA_HOME/opencode/log, by default
// ~/.local/share/opencode/log, read from the environment the turn's OpenCode ran with.
func openCodeLogDir(env []string) string {
	data := envValue(env, "XDG_DATA_HOME")
	if data == "" {
		home := envValue(env, "HOME")
		if home == "" {
			home, _ = os.UserHomeDir()
		}
		data = filepath.Join(home, ".local", "share")
	}
	return filepath.Join(data, "opencode", "log")
}

// openCodeSessionLogLines is what OpenCode logged since `since` for this session. The log is one file shared by every
// OpenCode on the machine, each line tagged with the run (process) that wrote it, so the lines kept are those of the
// runs that named this session's id or worked in its directory: the turn's own `run`, and its private server.
func openCodeSessionLogLines(dir string, since time.Time, sessionID, execDir string) []string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	cutoff := since.Add(-time.Second)
	type logFile struct {
		path string
		mod  time.Time
	}
	var files []logFile
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".log") {
			continue
		}
		info, err := entry.Info()
		if err != nil || info.ModTime().Before(cutoff) {
			continue
		}
		files = append(files, logFile{filepath.Join(dir, entry.Name()), info.ModTime()})
	}
	sort.Slice(files, func(i, j int) bool { return files[i].mod.Before(files[j].mod) })
	var lines []string
	for _, file := range files {
		lines = append(lines, readLogTail(file.path)...)
	}

	markers := nonEmptyStrings(sessionID, execDir)
	if execDir != "" {
		if real, err := filepath.EvalSymlinks(execDir); err == nil && real != execDir {
			markers = append(markers, real)
		}
	}
	if len(markers) == 0 {
		return nil
	}
	runs := map[string]bool{}
	for _, line := range lines {
		for _, marker := range markers {
			if strings.Contains(line, marker) {
				if run := logfmtField(line, "run"); run != "" {
					runs[run] = true
				}
				break
			}
		}
	}
	type stamped struct {
		at   time.Time
		line string
	}
	var kept []stamped
	for _, line := range lines {
		if !runs[logfmtField(line, "run")] {
			continue
		}
		// OpenCode 2 logs every bus event and file watch at INFO; they would crowd out the lines that say what it did.
		if message := logfmtField(line, "message"); message == "event" || strings.HasPrefix(message, "watcher ") {
			continue
		}
		at, err := time.Parse(time.RFC3339Nano, logfmtField(line, "timestamp"))
		if err == nil && at.Before(cutoff) {
			continue
		}
		kept = append(kept, stamped{at, line})
	}
	// Several processes append to the log, each through its own buffer: file order is not time order.
	sort.SliceStable(kept, func(i, j int) bool { return kept[i].at.Before(kept[j].at) })
	out := make([]string, len(kept))
	for i, k := range kept {
		out[i] = k.line
	}
	return out
}

func readLogTail(path string) []string {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil
	}
	offset := info.Size() - openCodeLogTailBytes
	if offset < 0 {
		offset = 0
	}
	data := make([]byte, info.Size()-offset)
	n, _ := f.ReadAt(data, offset)
	data = data[:n]
	if offset > 0 {
		if i := bytes.IndexByte(data, '\n'); i >= 0 {
			data = data[i+1:]
		}
	}
	var out []string
	for _, line := range strings.Split(string(data), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			out = append(out, line)
		}
	}
	return out
}

// openCodeLogError is the error an ERROR log line carries, first line only (a cause carries its stack after it).
func openCodeLogError(line string) string {
	for _, key := range []string{"error.error", "error", "cause", "message"} {
		if value := logfmtField(line, key); value != "" {
			if i := strings.Index(value, "\n"); i >= 0 {
				value = value[:i]
			}
			return strings.TrimSpace(value)
		}
	}
	return ""
}

// logfmtField is the value of key in a logfmt line (key=value or key="quoted \"value\""), "" when it has none.
func logfmtField(line, key string) string {
	for i := 0; i < len(line); {
		for i < len(line) && line[i] == ' ' {
			i++
		}
		start := i
		for i < len(line) && line[i] != '=' && line[i] != ' ' {
			i++
		}
		name := line[start:i]
		if i >= len(line) || line[i] != '=' {
			continue
		}
		i++
		var value string
		if i < len(line) && line[i] == '"' {
			var b strings.Builder
			i++
			for i < len(line) && line[i] != '"' {
				if line[i] == '\\' && i+1 < len(line) {
					i++
					switch line[i] {
					case 'n':
						b.WriteByte('\n')
					case 't':
						b.WriteByte('\t')
					default:
						b.WriteByte(line[i])
					}
				} else {
					b.WriteByte(line[i])
				}
				i++
			}
			i++
			value = b.String()
		} else {
			start := i
			for i < len(line) && line[i] != ' ' {
				i++
			}
			value = line[start:i]
		}
		if name == key {
			return value
		}
	}
	return ""
}

// lastN is the last n of lines.
func lastN(lines []string, n int) []string {
	if len(lines) > n {
		return lines[len(lines)-n:]
	}
	return lines
}

// failOpenCodeStartup is result failed with failure's message, reported as the turn's error. A free model's quota
// refusal found in the log keeps the code the clients offer the next free model on.
func failOpenCodeStartup(result openCodeTurnResult, failure openCodeStartupFailure, emit emitFn) openCodeTurnResult {
	message := failure.message()
	result.Status, result.Subtype, result.Error, result.Result = stFailed, openCodeStartupSubtype, message, message
	freeModel := isOpenCodeFreeModelFailure(result.Model, message)
	// An error OpenCode logged is why it was silent; the limit names the cause only when it logged none.
	if failure.lastError == "" && !freeModel && openCodeTurnFailureOf(result).Kind == "" {
		result.code = failureCodeEngineStartTimeout
	}
	payload := errorEvent(message, result.code)
	if freeModel {
		payload["code"], payload["model"] = freeModelUnavailableCode, result.Model
	}
	emit(evError, payload)
	return result
}
